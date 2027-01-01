import { context } from "@uri/inject";
import {
  formatAnomalyPeriod,
  formatMetricValue,
  metricLabel,
  msToBucket,
} from "./format.ts";
import { withRetry } from "./retry.ts";
import type { Anomaly } from "./types.ts";

export const webhookTimeoutMs = 5_000;
const defaultAppUrl = "https://anomalisa.uriv.me/app";
export const invalidWebhookUrlError =
  "Webhook URL must be a valid public https:// URL.";

export type WebhookFormat = "slack" | "discord" | "json";

export type WebhookUrlValidation =
  | { valid: true; url: string; format: WebhookFormat | null }
  | { valid: false; error: string };

export type WebhookOptions = {
  secret?: string;
  retries?: number;
  retryDelayMs?: number;
  timestampSeconds?: number;
  projectName?: string;
  isTest?: boolean;
  appUrl?: string;
};

export type TestWebhookDeliveryResult = {
  ok: boolean;
  format: WebhookFormat;
  status: number;
  error?: string;
};

const slackWebhookHosts = new Set([
  "hooks.slack.com",
  "hooks.gov-slack.com",
]);

const discordWebhookHosts = new Set([
  "discord.com",
  "discordapp.com",
  "canary.discord.com",
  "ptb.discord.com",
]);

const discordWebhookPathPrefix = "/api/webhooks/";

const parseUrl = (rawUrl: string): URL | null => {
  try {
    return new URL(rawUrl.trim());
  } catch {
    return null;
  }
};

const normalizeHostname = (hostname: string): string =>
  hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");

const isPrivateOrReservedIpv4 = (host: string): boolean => {
  const parts = host.split(".");
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p))) {
    return false;
  }
  const [a, b, c, d] = parts.map(Number);
  return [a, b, c, d].some((n) => n < 0 || n > 255) ||
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224;
};

const isUnsafeIpv6 = (host: string): boolean =>
  host === "::" ||
  host === "::1" ||
  host.includes("%") ||
  host.includes("::ffff:") ||
  /^fe[89ab]/i.test(host) ||
  /^f[cd]/i.test(host) ||
  host.startsWith("ff");

export const isSafeWebhookUrl = (rawUrl: string): boolean => {
  const parsed = parseUrl(rawUrl);
  if (!parsed || parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  const host = normalizeHostname(parsed.hostname);
  return Boolean(host) &&
    host !== "localhost" &&
    !host.endsWith(".localhost") &&
    !host.endsWith(".local") &&
    !host.endsWith(".internal") &&
    host !== "metadata" &&
    !/^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(host) &&
    !isPrivateOrReservedIpv4(host) &&
    (!host.includes(":") || !isUnsafeIpv6(host));
};

export const detectWebhookFormat = (rawUrl: string): WebhookFormat => {
  const parsed = parseUrl(rawUrl);
  if (!parsed || parsed.protocol !== "https:") return "json";
  const host = normalizeHostname(parsed.hostname);
  return slackWebhookHosts.has(host)
    ? "slack"
    : discordWebhookHosts.has(host) &&
        parsed.pathname.toLowerCase().startsWith(discordWebhookPathPrefix)
    ? "discord"
    : "json";
};

export const validateWebhookUrl = (rawUrl: string): WebhookUrlValidation => {
  const trimmed = rawUrl.trim();
  return !trimmed
    ? { valid: true, url: "", format: null }
    : isSafeWebhookUrl(trimmed)
    ? { valid: true, url: trimmed, format: detectWebhookFormat(trimmed) }
    : { valid: false, error: invalidWebhookUrlError };
};

type ChatStyle = {
  bold: (text: string) => string;
  link: (url: string, label: string) => string;
};

const slackStyle: ChatStyle = {
  bold: (text) => `*${text}*`,
  link: (url, label) => `<${url}|${label}>`,
};

const discordStyle: ChatStyle = {
  bold: (text) => `**${text}**`,
  link: (url, label) => `[${label}](${url})`,
};

const formatChatMessage = (
  { bold, link }: ChatStyle,
  anomaly: Anomaly,
  options?: Pick<WebhookOptions, "projectName" | "isTest" | "appUrl">,
): string => {
  const prefix = options?.isTest ? "[Anomalisa Test]" : "[Anomalisa]";
  const projectLabel = options?.projectName?.trim() || anomaly.projectId;
  const direction = anomaly.actual > anomaly.expected ? "spike" : "drop";
  const label = metricLabel(anomaly.metric);
  const actual = formatMetricValue(anomaly.metric, anomaly.actual);
  const expected = formatMetricValue(anomaly.metric, anomaly.expected);
  const period = formatAnomalyPeriod(
    anomaly.metric,
    anomaly.bucket,
    anomaly.trend,
  );
  const userPart = anomaly.userId ? ` · User: \`${anomaly.userId}\`` : "";
  const testNote = options?.isTest ? " (sample test alert)" : "";
  const appUrl = options?.appUrl ?? defaultAppUrl;
  return `${
    bold(`${prefix} ${projectLabel}: \`${anomaly.eventName}\` ${direction}`)
  } (${label})${testNote}\n` +
    `Actual: ${bold(actual)} vs expected ${
      bold(expected)
    } (z=${anomaly.zScore})${userPart}\n` +
    `Period: ${period} · Detected: ${anomaly.detectedAt} · ${
      link(appUrl, "Open dashboard")
    }`;
};

export const formatWebhookPayload = (
  url: string,
  anomaly: Anomaly,
  options?: Pick<WebhookOptions, "projectName" | "isTest" | "appUrl">,
): { format: WebhookFormat; body: string } => {
  const format = detectWebhookFormat(url);
  return format === "slack"
    ? {
      format,
      body: JSON.stringify({
        text: formatChatMessage(slackStyle, anomaly, options),
      }),
    }
    : format === "discord"
    ? {
      format,
      body: JSON.stringify({
        content: formatChatMessage(discordStyle, anomaly, options),
      }),
    }
    : { format: "json", body: JSON.stringify(anomaly) };
};

const hmacSha256Hex = async (
  secret: string,
  message: string,
): Promise<string> => {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(message),
  );
  return Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
};

export const {
  inject: injectWebhookFetch,
  access: webhookFetch,
} = context(
  (url: string, init?: RequestInit): Promise<Response> => fetch(url, init),
);

export const signWebhookPayload = async (
  body: string,
  secret: string,
  timestampSeconds = Math.floor(Date.now() / 1000),
): Promise<string> =>
  `t=${timestampSeconds},v1=${await hmacSha256Hex(
    secret,
    `${timestampSeconds}.${body}`,
  )}`;

const fetchWithTimeout = (
  url: string,
  init: RequestInit,
): Promise<Response> => {
  const controller = new AbortController();
  const timer = setTimeout(
    () =>
      controller.abort(
        new DOMException(
          `Webhook request timeout after ${webhookTimeoutMs}ms`,
          "TimeoutError",
        ),
      ),
    webhookTimeoutMs,
  );
  return webhookFetch(url, {
    ...init,
    redirect: "manual",
    signal: controller.signal,
  }).finally(
    () => clearTimeout(timer),
  );
};

const postWebhookOnce = async ({
  url,
  headers,
  body,
}: {
  url: string;
  headers: Record<string, string>;
  body: string;
}): Promise<Response> => {
  const res = await fetchWithTimeout(url, { method: "POST", headers, body });
  return res.ok ? res : Promise.reject(new Error(`Webhook HTTP ${res.status}`));
};

export const sendWebhook = async (
  url: string,
  anomaly: Anomaly,
  options?: WebhookOptions,
): Promise<Response> => {
  if (!isSafeWebhookUrl(url)) {
    throw new Error("Blocked unsafe webhook URL");
  }
  const { format, body } = formatWebhookPayload(url, anomaly, options);
  const secret = format === "json" ? options?.secret?.trim() : "";
  const headers: Record<string, string> = secret
    ? {
      "Content-Type": "application/json",
      "X-Anomalisa-Signature": await signWebhookPayload(
        body,
        secret,
        options?.timestampSeconds,
      ),
    }
    : { "Content-Type": "application/json" };
  const retries = options?.retries ?? (secret ? 2 : 0);
  return retries > 0
    ? withRetry(
      retries,
      options?.retryDelayMs ?? 500,
      postWebhookOnce,
    )({ url, headers, body })
    : fetchWithTimeout(url, { method: "POST", headers, body });
};

export const buildSampleTestWebhookAnomaly = (
  projectId: string,
  nowMs?: number,
): Anomaly => {
  const ts = nowMs ?? Date.now();
  return {
    projectId,
    eventName: "checkout_error",
    bucket: msToBucket(ts),
    expected: 12,
    actual: 48,
    zScore: 4.5,
    detectedAt: new Date(ts).toISOString(),
    metric: "totalCount",
  };
};

export const deliverTestWebhook = async (
  url: string,
  anomaly: Anomaly,
  options?: WebhookOptions,
): Promise<TestWebhookDeliveryResult> => {
  const format = detectWebhookFormat(url);
  if (!isSafeWebhookUrl(url)) {
    return { ok: false, format, status: 0, error: invalidWebhookUrlError };
  }
  try {
    const res = await sendWebhook(url, anomaly, {
      ...options,
      isTest: true,
      retries: 0,
    });
    return res.ok ? { ok: true, format, status: res.status } : {
      ok: false,
      format,
      status: res.status,
      error: `Webhook endpoint returned HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      ok: false,
      format,
      status: 0,
      error: err instanceof Error
        ? err.message
        : "Failed to reach webhook endpoint",
    };
  }
};
