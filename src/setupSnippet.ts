import { context } from "@uri/inject";
import { z } from "zod/v4";
import { captureServerEvent } from "./analytics.ts";
import {
  type AuthenticatedUser,
  type ProjectWithOwner,
  withOwnedProject,
} from "./db.ts";
import { emailFetch } from "./email.ts";
import { hourMs, msToBucket } from "./format.ts";
import { siteOrigin } from "./guides.ts";
import { escapeHtml } from "./page.ts";
import { getTurso } from "./turso.ts";

export const maxSetupSnippetEmailsPerHour = 5;

export type QuickstartStack = "ts" | "nextjs" | "edge" | "batching" | "curl";

export type QuickstartMode = "count" | "conversion" | "userSpike";

const quickstartStackSchema = z.enum([
  "ts",
  "nextjs",
  "edge",
  "batching",
  "curl",
]);

const stackLabels: Record<QuickstartStack, string> = {
  ts: "TypeScript / JavaScript",
  nextjs: "Next.js",
  edge: "Cloudflare / Hono",
  batching: "Batching",
  curl: "cURL",
};

const agentmailBaseUrl = "https://api.theagentmail.net/v1";
const defaultAgentmailAccountId = "12dece4a-771d-4bbf-b374-8bc2d8870c7b";
const rateLimitProjectKey = "__setup_snippet__";
const rateLimitEventKey = "setup_snippet";

const setupSnippetBodySchema = z.object({
  token: z.string().min(1).optional(),
  projectToken: z.string().min(1).optional(),
  stack: z.string().optional().catch(undefined),
  mode: z.string().optional().catch(undefined),
  event: z.string().optional().catch(undefined),
  eventName: z.string().optional().catch(undefined),
});

export const normalizeQuickstartStack = (
  raw: string | undefined,
): QuickstartStack => {
  const parsed = quickstartStackSchema.safeParse(raw?.trim().toLowerCase());
  return parsed.success ? parsed.data : "ts";
};

export const normalizeQuickstartMode = (
  raw: string | undefined,
): QuickstartMode => {
  const normalized = raw?.trim().toLowerCase();
  return normalized === "conversion"
    ? "conversion"
    : normalized === "userspike" || normalized === "user-spike" ||
        normalized === "user_spike"
    ? "userSpike"
    : "count";
};

export const normalizeQuickstartEvent = (
  raw: string | undefined,
): string | undefined => {
  const cleaned = raw?.replace(/[\r\n\t]+/g, " ").trim().slice(0, 120) ?? "";
  return cleaned.length > 0 ? cleaned : undefined;
};

const resolveFunnelEvents = (
  eventName: string | undefined,
): [string, string] => {
  const parts = (eventName ?? "")
    .split(/->|,/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return parts.length >= 2
    ? [parts[0], parts[1]]
    : ["checkout_started", "checkout_completed"];
};

const parseJsonText = (text: string) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const parseSetupSnippetBody = (
  bodyText: string,
): {
  token: string;
  stack: QuickstartStack;
  mode: QuickstartMode;
  eventName?: string;
} | null => {
  const parsed = setupSnippetBodySchema.safeParse(parseJsonText(bodyText));
  const token = parsed.success
    ? (parsed.data.token ?? parsed.data.projectToken ?? "").trim()
    : "";
  const eventName = parsed.success
    ? normalizeQuickstartEvent(parsed.data.event ?? parsed.data.eventName)
    : undefined;
  return token
    ? {
      token,
      stack: normalizeQuickstartStack(
        parsed.success ? parsed.data.stack : undefined,
      ),
      mode: normalizeQuickstartMode(
        parsed.success ? parsed.data.mode : undefined,
      ),
      ...(eventName ? { eventName } : {}),
    }
    : null;
};

type CurlSnippetBody =
  | {
    endpoint: "sendEvent";
    payload: { token: string; userId: string; eventName: string };
  }
  | {
    endpoint: "sendEvents";
    payload: {
      token: string;
      events: { eventName: string; userId: string }[];
    };
  };

const formatCurlCommand = (body: CurlSnippetBody): string =>
  `curl -X POST ${siteOrigin}/ \\
  -H "Content-Type: application/json" \\
  -d '${JSON.stringify(body).replaceAll("'", "'\\''")}'`;

const buildCurlSnippet = (
  projectToken: string,
  mode: QuickstartMode,
  eventName?: string,
): string => {
  if (mode === "conversion") {
    const [startEvent, endEvent] = resolveFunnelEvents(eventName);
    return formatCurlCommand({
      endpoint: "sendEvents",
      payload: {
        token: projectToken,
        events: [
          { eventName: startEvent, userId: "user-1" },
          { eventName: endEvent, userId: "user-1" },
        ],
      },
    });
  }
  const resolvedEvent = normalizeQuickstartEvent(eventName) ??
    (mode === "userSpike" ? "api_request" : "signup");
  return formatCurlCommand({
    endpoint: "sendEvent",
    payload: {
      token: projectToken,
      userId: "user-1",
      eventName: resolvedEvent,
    },
  });
};

const buildConversionStackSnippet = (
  stack: QuickstartStack,
  projectToken: string,
  eventName?: string,
): string => {
  const tokenJson = JSON.stringify(projectToken);
  const [startEvent, endEvent] = resolveFunnelEvents(eventName);
  const startJson = JSON.stringify(startEvent);
  const endJson = JSON.stringify(endEvent);
  return stack === "nextjs"
    ? `// npm install anomalisa - app/api/checkout/route.ts
import { NextResponse, after } from "next/server";
import { sendEvent } from "anomalisa";

export const POST = async (req: Request) => {
  const { userId, step } = await req.json();
  after(() =>
    sendEvent({
      token: ${tokenJson},
      userId,
      eventName: step === "completed" ? ${endJson} : ${startJson},
    }).catch(() => {}),
  );
  return NextResponse.json({ ok: true });
};`
    : stack === "edge"
    ? `// npm install anomalisa
import { Hono } from "hono";
import { sendEvent } from "anomalisa";

const app = new Hono();

app.post("/api/checkout", async (c) => {
  const { userId, step } = await c.req.json();
  c.executionCtx.waitUntil(
    sendEvent({
      token: ${tokenJson},
      userId,
      eventName: step === "completed" ? ${endJson} : ${startJson},
    }).catch(() => {}),
  );
  return c.json({ ok: true });
});

export default app;`
    : stack === "batching"
    ? `// npm install anomalisa
import { createEventBatcher, sendEvents } from "anomalisa";

const batcher = createEventBatcher({
  token: ${tokenJson},
  flushIntervalMs: 10_000,
});

batcher.record(${startJson}, "user-1");
batcher.record(${endJson}, "user-1");
await batcher.flush();

// Or send paired funnel events in one batch:
await sendEvents({
  token: ${tokenJson},
  events: [
    { eventName: ${startJson}, userId: "user-1", count: 1 },
    { eventName: ${endJson}, userId: "user-1", count: 1 },
  ],
});`
    : stack === "curl"
    ? buildCurlSnippet(projectToken, "conversion", eventName)
    : `npm install anomalisa

import { sendEvent } from "anomalisa";

// Track paired funnel events with the same userId for automatic conversion-drop alerts:
await sendEvent({
  token: ${tokenJson},
  userId: "user-1",
  eventName: ${startJson},
});

await sendEvent({
  token: ${tokenJson},
  userId: "user-1",
  eventName: ${endJson},
});`;
};

const buildUserSpikeStackSnippet = (
  stack: QuickstartStack,
  projectToken: string,
  eventName?: string,
): string => {
  const tokenJson = JSON.stringify(projectToken);
  const eventJson = JSON.stringify(
    normalizeQuickstartEvent(eventName) ?? "api_request",
  );
  return stack === "nextjs"
    ? `// npm install anomalisa - app/api/events/route.ts
import { NextResponse, after } from "next/server";
import { sendEvent } from "anomalisa";

export const POST = async (req: Request) => {
  const { userId } = await req.json();
  after(() =>
    sendEvent({
      token: ${tokenJson},
      userId,
      eventName: ${eventJson},
    }).catch(() => {}),
  );
  return NextResponse.json({ ok: true });
};`
    : stack === "edge"
    ? `// npm install anomalisa
import { Hono } from "hono";
import { sendEvent } from "anomalisa";

const app = new Hono();

app.post("/api/events", async (c) => {
  const { userId } = await c.req.json();
  c.executionCtx.waitUntil(
    sendEvent({
      token: ${tokenJson},
      userId,
      eventName: ${eventJson},
    }).catch(() => {}),
  );
  return c.json({ ok: true });
});

export default app;`
    : stack === "batching"
    ? `// npm install anomalisa
import { createEventBatcher, sendEvents } from "anomalisa";

const batcher = createEventBatcher({
  token: ${tokenJson},
  flushIntervalMs: 10_000,
});

// Include userId to coalesce counts per user and flag 3.5-sigma per-user spikes:
batcher.record(${eventJson}, "user-1");
await batcher.flush();

// Or send a batch directly:
await sendEvents({
  token: ${tokenJson},
  events: [{ eventName: ${eventJson}, userId: "user-1", count: 1 }],
});`
    : stack === "curl"
    ? buildCurlSnippet(projectToken, "userSpike", eventName)
    : `npm install anomalisa

import { sendEvent } from "anomalisa";

// Pass userId on every event so Anomalisa detects per-user hourly spikes (3.5 sigma):
await sendEvent({
  token: ${tokenJson},
  userId: "user-1",
  eventName: ${eventJson},
});`;
};

const buildStackSnippet = (
  stack: QuickstartStack,
  projectToken: string,
  mode: QuickstartMode,
  eventName?: string,
): string => {
  if (mode === "conversion") {
    return buildConversionStackSnippet(stack, projectToken, eventName);
  }
  if (mode === "userSpike") {
    return buildUserSpikeStackSnippet(stack, projectToken, eventName);
  }
  const tokenJson = JSON.stringify(projectToken);
  const eventJson = JSON.stringify(
    normalizeQuickstartEvent(eventName) ?? "signup",
  );
  return stack === "nextjs"
    ? `// npm install anomalisa - app/api/signup/route.ts
import { NextResponse, after } from "next/server";
import { sendEvent } from "anomalisa";

export const POST = async (req: Request) => {
  const { userId } = await req.json();
  after(() =>
    sendEvent({
      token: ${tokenJson},
      userId,
      eventName: ${eventJson},
    }).catch(() => {}),
  );
  return NextResponse.json({ ok: true });
};`
    : stack === "edge"
    ? `// npm install anomalisa
import { Hono } from "hono";
import { sendEvent } from "anomalisa";

const app = new Hono();

app.post("/api/signup", (c) => {
  c.executionCtx.waitUntil(
    sendEvent({
      token: ${tokenJson},
      userId: c.req.header("cf-ray") ?? "anon",
      eventName: ${eventJson},
    }).catch(() => {}),
  );
  return c.json({ ok: true });
});

export default app;`
    : stack === "batching"
    ? `// npm install anomalisa
import { createEventBatcher, sendEvents } from "anomalisa";

const batcher = createEventBatcher({
  token: ${tokenJson},
  flushIntervalMs: 10_000,
});

batcher.record(${eventJson}, "user-1");
await batcher.flush();

// Or send a batch directly:
await sendEvents({
  token: ${tokenJson},
  events: [{ eventName: ${eventJson}, userId: "user-1", count: 1 }],
});`
    : stack === "curl"
    ? buildCurlSnippet(projectToken, "count", eventName)
    : `npm install anomalisa

import { sendEvent } from "anomalisa";

await sendEvent({
  token: ${tokenJson},
  userId: "user-1",
  eventName: ${eventJson},
});`;
};

export const buildSetupSnippetEmailText = (
  projectName: string,
  projectToken: string,
  stack: QuickstartStack,
  mode?: QuickstartMode,
  eventName?: string,
): string => {
  const resolvedMode = normalizeQuickstartMode(mode);
  const primary = buildStackSnippet(
    stack,
    projectToken,
    resolvedMode,
    eventName,
  );
  const label = stackLabels[stack];
  return [
    `Anomalisa setup snippet for ${projectName}`,
    "",
    `Project token: ${projectToken}`,
    "",
    resolvedMode === "conversion"
      ? `1. Send paired funnel events (${label}):`
      : resolvedMode === "userSpike"
      ? `1. Send events with userId for per-user spike detection (${label}):`
      : `1. Send your first event (${label}):`,
    "",
    primary,
    ...(stack === "curl" ? [] : [
      "",
      "2. Or test right away with cURL:",
      "",
      buildCurlSnippet(projectToken, resolvedMode, eventName),
    ]),
    "",
    `Dashboard: ${siteOrigin}/app`,
    `Docs: ${siteOrigin}/docs`,
  ].join("\n");
};

export const buildSetupSnippetEmailHtml = (
  projectName: string,
  projectToken: string,
  stack: QuickstartStack,
  mode?: QuickstartMode,
  eventName?: string,
): string => {
  const resolvedMode = normalizeQuickstartMode(mode);
  const safeName = escapeHtml(projectName);
  const safeToken = escapeHtml(projectToken);
  const safeLabel = escapeHtml(stackLabels[stack]);
  const safePrimary = escapeHtml(
    buildStackSnippet(stack, projectToken, resolvedMode, eventName),
  );
  const codeBlockStyle =
    "background-color: #0f172a; color: #e2e8f0; border-radius: 6px; padding: 14px; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 12px; line-height: 1.5; overflow-x: auto; white-space: pre; margin: 8px 0 16px 0;";
  const curlSection = stack === "curl"
    ? ""
    : `<div style="font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: #64748b;">cURL</div>
          <pre style="${codeBlockStyle}">${
      escapeHtml(buildCurlSnippet(projectToken, resolvedMode, eventName))
    }</pre>`;
  return `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f8fafc; padding: 24px;">
      <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden;">
        <div style="background-color: #0f172a; padding: 24px; color: #ffffff;">
          <div style="font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em; font-weight: 600; color: #94a3b8; margin-bottom: 4px;">anomalisa setup</div>
          <h1 style="margin: 0; font-size: 20px; font-weight: 700; color: #ffffff; line-height: 1.2;">Setup snippet for ${safeName}</h1>
        </div>
        <div style="padding: 24px; color: #1e293b; font-size: 14px; line-height: 1.6;">
          <p style="margin: 0 0 12px 0;">Here is your project token and copy-paste setup snippet so you can wire up <strong>${safeName}</strong> from your laptop:</p>
          <p style="margin: 0 0 16px 0; font-size: 13px;"><strong>Project token:</strong> <code style="background-color: #f1f5f9; padding: 2px 6px; border-radius: 4px; word-break: break-all;">${safeToken}</code></p>
          <div style="font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: #64748b;">${safeLabel}</div>
          <pre style="${codeBlockStyle}">${safePrimary}</pre>
          ${curlSection}
          <div style="margin-top: 20px; padding-top: 16px; border-top: 1px solid #f1f5f9; font-size: 13px;">
            <a href="${siteOrigin}/app" style="color: #1d4ed8; font-weight: 600; text-decoration: none; margin-right: 16px;">Open Dashboard</a>
            <a href="${siteOrigin}/docs" style="color: #1d4ed8; font-weight: 600; text-decoration: none;">Read Docs</a>
          </div>
        </div>
      </div>
    </div>`;
};

const sendStackSetupSnippetEmail = async (
  toEmail: string,
  projectName: string,
  projectToken: string,
  stack: QuickstartStack,
  mode: QuickstartMode,
  eventName?: string,
): Promise<Response> => {
  const accountId = Deno.env.get("AGENTMAIL_ACCOUNT_ID") ??
    defaultAgentmailAccountId;
  const response = await emailFetch(
    `${agentmailBaseUrl}/accounts/${accountId}/messages`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${Deno.env.get("AGENTMAIL_API_KEY") ?? ""}`,
      },
      body: JSON.stringify({
        to: [toEmail],
        subject: `[Anomalisa] Setup snippet for ${projectName}`,
        html: buildSetupSnippetEmailHtml(
          projectName,
          projectToken,
          stack,
          mode,
          eventName,
        ),
        text: buildSetupSnippetEmailText(
          projectName,
          projectToken,
          stack,
          mode,
          eventName,
        ),
      }),
    },
  );
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(
      `Email send failed: ${response.status} ${response.statusText} ${body}`,
    );
  }
  return response;
};

const consumeSetupSnippetQuotaDb = async (
  userId: string,
  nowMs: number,
): Promise<boolean> => {
  const res = await getTurso().execute({
    sql:
      `INSERT INTO email_rate_limits (to_email, project_name, event_name, day_bucket, count, expires_at)
       VALUES (?, ?, ?, ?, 1, ?)
       ON CONFLICT (to_email, project_name, event_name, day_bucket)
       DO UPDATE SET count = count + 1, expires_at = excluded.expires_at
       RETURNING count;`,
    args: [
      `user:${userId}`,
      rateLimitProjectKey,
      rateLimitEventKey,
      msToBucket(nowMs),
      nowMs + hourMs,
    ],
  });
  return Number(res.rows[0]?.count ?? 0) <= maxSetupSnippetEmailsPerHour;
};

export const {
  inject: injectConsumeSetupSnippetQuota,
  access: consumeSetupSnippetQuota,
} = context(consumeSetupSnippetQuotaDb);

export type SetupSnippetResult = {
  status: number;
  body: Record<string, string | boolean>;
};

const sendSnippetForOwnedProject = (
  project: ProjectWithOwner,
  user: AuthenticatedUser,
  stack: QuickstartStack,
  mode: QuickstartMode,
  eventName?: string,
): Promise<SetupSnippetResult> =>
  consumeSetupSnippetQuota(user.id, Date.now())
    .then((allowed): Promise<SetupSnippetResult> =>
      allowed
        ? sendStackSetupSnippetEmail(
          user.email,
          project.name,
          project.token,
          stack,
          mode,
          eventName,
        )
          .then(() =>
            captureServerEvent(user.email, "setup_snippet_emailed", {
              projectId: project.id,
              projectName: project.name,
              stack,
              ...(mode !== "count" ? { mode } : {}),
              ...(eventName ? { eventName } : {}),
            })
          )
          .then(() => ({
            status: 200,
            body: { ok: true, sentTo: user.email },
          }))
        : Promise.resolve({
          status: 429,
          body: {
            error: "Too many setup snippet emails sent. Try again in an hour.",
          },
        })
    )
    .catch((err) => ({
      status: 500,
      body: {
        error: err instanceof Error
          ? err.message
          : "Failed to send setup snippet email",
      },
    }));

export const handleSetupSnippetRequest = (
  req: Request,
  bodyText: string,
): Promise<SetupSnippetResult> =>
  withOwnedProject(
    req,
    () => parseSetupSnippetBody(bodyText),
    (project, data, user) =>
      sendSnippetForOwnedProject(
        project,
        user,
        data.stack,
        data.mode,
        data.eventName,
      ),
  );
