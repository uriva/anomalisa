import { context } from "@uri/inject";
import type { Anomaly } from "./anomaly.ts";
import { withRetry } from "./retry.ts";

export const webhookTimeoutMs = 5_000;

const isPrivateOrReservedIpv4 = (host: string): boolean => {
  const parts = host.split(".");
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p))) {
    return false;
  }
  const [a, b, c, d] = parts.map(Number);
  if ([a, b, c, d].some((n) => n < 0 || n > 255)) return true;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
};

export const isSafeWebhookUrl = (rawUrl: string): boolean => {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(
    /\.+$/,
    "",
  );
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata" ||
    /^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(host) ||
    isPrivateOrReservedIpv4(host)
  ) {
    return false;
  }
  if (host.includes(":")) {
    return !(
      host === "::" ||
      host === "::1" ||
      host.includes("%") ||
      host.includes("::ffff:") ||
      /^fe[89ab]/i.test(host) ||
      /^f[cd]/i.test(host) ||
      host.startsWith("ff")
    );
  }
  return true;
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

export type WebhookOptions = {
  secret?: string;
  retries?: number;
  retryDelayMs?: number;
  timestampSeconds?: number;
};

export const signWebhookPayload = async (
  body: string,
  secret: string,
  timestampSeconds = Math.floor(Date.now() / 1000),
): Promise<string> =>
  `t=${timestampSeconds},v1=${
    await hmacSha256Hex(secret, `${timestampSeconds}.${body}`)
  }`;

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
  return res.ok
    ? res
    : Promise.reject(new Error(`Webhook HTTP ${res.status}`));
};

export const sendWebhook = async (
  url: string,
  anomaly: Anomaly,
  options?: WebhookOptions,
): Promise<Response> => {
  if (!isSafeWebhookUrl(url)) {
    throw new Error("Blocked unsafe webhook URL");
  }
  const body = JSON.stringify(anomaly);
  const secret = options?.secret?.trim();
  if (!secret) {
    return fetchWithTimeout(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
  }
  const signature = await signWebhookPayload(
    body,
    secret,
    options?.timestampSeconds,
  );
  const headers = {
    "Content-Type": "application/json",
    "X-Anomalisa-Signature": signature,
  };
  return withRetry(
    options?.retries ?? 2,
    options?.retryDelayMs ?? 500,
    postWebhookOnce,
  )({ url, headers, body });
};
