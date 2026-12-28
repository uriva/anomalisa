import { defaultPosthogHost, defaultPosthogKey } from "./analytics.ts";
import { escapeHtml } from "./page.ts";

export const siteOrigin = "https://anomalisa.uriv.me";

type CodeBlock = {
  label?: string;
  content: string;
};

type GuideBlock = {
  heading: string;
  paragraphs?: string[];
  bullets?: string[];
  codes?: CodeBlock[];
};

type GuideSection = GuideBlock & {
  subsections?: GuideBlock[];
};

export type Guide = {
  slug: string;
  title: string;
  shortTitle: string;
  description: string;
  category: string;
  datePublished: string;
  intro: string[];
  sections: GuideSection[];
};

export const guides: Guide[] = [
  {
    slug: "cloudflare-workers",
    title: "Anomaly alerts for Cloudflare Workers with ctx.waitUntil",
    shortTitle: "Cloudflare Workers",
    description:
      "Send non-blocking events from Cloudflare Workers to Anomalisa using ctx.waitUntil so edge latency stays low and traffic or error spikes trigger email alerts.",
    category: "Edge runtimes",
    datePublished: "2026-12-27",
    intro: [
      "Cloudflare Workers give you fast edge execution, which means you should not block HTTP responses waiting on telemetry calls. Wrapping `sendEvent` inside `ctx.waitUntil` lets the response return immediately while the Worker finishes reporting the event in the background.",
      "Anomalisa aggregates events into hourly UTC buckets and maintains decaying Welford baselines automatically, so you do not have to maintain KV counters, cron jobs, or static alert thresholds.",
    ],
    sections: [
      {
        heading: "1. Install the SDK and store your token",
        paragraphs: [
          "Install `anomalisa` from npm (zero runtime dependencies, standard `fetch` only) and save your project token from `/app` as a Worker secret.",
        ],
        codes: [
          {
            label: "Terminal",
            content: `npm i anomalisa
npx wrangler secret put ANOMALISA_TOKEN`,
          },
        ],
        bullets: [
          "Add `ANOMALISA_TOKEN: string` to your `Env` interface so TypeScript verifies secret access at compile time.",
          "Keep `eventName` low-cardinality (for example `api_5xx`, `signup_completed`, or `webhook_failed`) instead of embedding raw URLs or request IDs.",
        ],
      },
      {
        heading: "2. Report events with ctx.waitUntil",
        paragraphs: [
          "Pass the promise returned by `sendEvent` to `ctx.waitUntil` and attach `.catch(() => {})` so a transient network hiccup never creates an unhandled rejection in your Worker.",
        ],
        codes: [
          {
            label: "src/index.ts",
            content: `import { sendEvent } from "anomalisa";

export interface Env {
  ANOMALISA_TOKEN: string;
}

const reportEvent = (
  env: Env,
  ctx: ExecutionContext,
  eventName: string,
  userId?: string,
) => {
  ctx.waitUntil(
    sendEvent({
      token: env.ANOMALISA_TOKEN,
      eventName,
      ...(userId ? { userId } : {}),
    }).catch(() => {}),
  );
};

export const worker = {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const response = await handleRequest(request, env);

    if (response.status >= 500) {
      reportEvent(env, ctx, "api_5xx");
    }

    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/api/signup" && response.ok) {
      const userId = response.headers.get("x-user-id") ?? undefined;
      reportEvent(env, ctx, "signup_completed", userId);
    }

    return response;
  },
};`,
          },
        ],
        subsections: [
          {
            heading: "Zero-dependency raw HTTP option",
            paragraphs: [
              "If you prefer calling the HTTP endpoint directly without adding any package, POST the typed payload to `https://anomalisa.uriv.me` inside `ctx.waitUntil`.",
            ],
            codes: [
              {
                label: "src/telemetry.ts",
                content: `export const sendRawEvent = (
  env: { ANOMALISA_TOKEN: string },
  ctx: ExecutionContext,
  eventName: string,
  userId?: string,
) => {
  ctx.waitUntil(
    fetch("https://anomalisa.uriv.me", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        endpoint: "sendEvent",
        payload: {
          token: env.ANOMALISA_TOKEN,
          eventName,
          ...(userId ? { userId } : {}),
        },
      }),
    }).catch(() => {}),
  );
};`,
              },
            ],
          },
          {
            heading: "How retries behave in waitUntil",
            paragraphs: [
              "The `anomalisa` SDK retries failed requests up to 2 times with a 500ms initial backoff and a 5-second timeout per attempt. On Cloudflare Workers, `ctx.waitUntil` keeps the isolate alive for that work after the response is already sent to the client.",
            ],
          },
        ],
      },
      {
        heading: "3. Inspect anomalies from a scheduled Worker",
        paragraphs: [
          "Email alerts fire automatically, and you can also pull detected anomalies programmatically in a cron Worker or internal dashboard with `getAnomalies`.",
        ],
        codes: [
          {
            label: "src/cron.ts",
            content: `import { getAnomalies } from "anomalisa";

export const checkRecentAnomalies = async (token: string) => {
  const { anomalies } = await getAnomalies({ token });
  return anomalies.filter((item) => item.metric !== "userSpike");
};`,
          },
        ],
      },
      {
        heading: "What to instrument first",
        bullets: [
          "`api_5xx` and `upstream_timeout` to catch outage bursts with Poisson and `3 sigma` total-count alerts.",
          "`signup_completed` and `checkout_completed` with an opaque `userId` to unlock automatic drops and funnel monitoring.",
          "Skip passing emails or IPs as `userId`. Use an internal database ID or hashed identifier.",
        ],
      },
    ],
  },
  {
    slug: "nextjs",
    title: "Catching silent signup and checkout drops in Next.js App Router",
    shortTitle: "Next.js App Router",
    description:
      "Instrument Next.js App Router route handlers, Server Actions, and client error listeners with Anomalisa to catch broken signups and checkouts without dashboards.",
    category: "Full-stack React",
    datePublished: "2026-12-27",
    intro: [
      "Silent failures in Next.js apps rarely throw 500s everywhere. A broken webhook secret, a validation bug on a single form field, or a third-party checkout regression often shows up first as fewer `signup_completed` or `checkout_completed` events while traffic stays normal.",
      "With `anomalisa`, you send server-side funnel events from Route Handlers or Server Actions and attach `captureClientErrors` in a client component. You get emailed when hourly volume or cross-event conversion drops deviate from your own baseline.",
    ],
    sections: [
      {
        heading: "1. Install anomalisa and configure env vars",
        paragraphs: [
          "Create a project in `/app` and copy the token. Store it in `ANOMALISA_TOKEN` for server code. Only add `NEXT_PUBLIC_ANOMALISA_TOKEN` if you also call `captureClientErrors` in the browser.",
        ],
        codes: [
          {
            label: "Terminal",
            content: `npm i anomalisa`,
          },
          {
            label: ".env.local",
            content: `ANOMALISA_TOKEN=your-project-token
NEXT_PUBLIC_ANOMALISA_TOKEN=your-project-token`,
          },
        ],
      },
      {
        heading: "2. Track paired funnel events in Route Handlers",
        paragraphs: [
          "Send both the start and completion event with the same opaque `userId`. Using `after` from `next/server` (Next.js 15+) keeps the response fast while ensuring serverless runtimes finish the POST before freezing.",
        ],
        codes: [
          {
            label: "app/api/checkout/route.ts",
            content: `import { NextResponse, after } from "next/server";
import { sendEvent } from "anomalisa";

const trackServerEvent = (eventName: string, userId: string) => {
  const token = process.env.ANOMALISA_TOKEN;
  if (!token) return;
  after(() =>
    sendEvent({ token, eventName, userId }).catch(() => {}),
  );
};

export const POST = async (request: Request) => {
  const { userId } = await request.json();
  trackServerEvent("checkout_started", userId);

  const session = await createCheckoutSession(userId);
  if (!session.ok) {
    trackServerEvent("checkout_failed", userId);
    return NextResponse.json({ error: "Checkout unavailable" }, { status: 502 });
  }

  trackServerEvent("checkout_completed", userId);
  return NextResponse.json({ checkoutId: session.id });
};`,
          },
        ],
        subsections: [
          {
            heading: "On Next.js 14 or Node servers",
            paragraphs: [
              "If `after` is unavailable, `await sendEvent({ token, eventName, userId }).catch(() => {})` on serverless hosts so the function does not terminate before the event is sent. On long-lived Node containers, non-blocking `void sendEvent(...).catch(() => {})` works cleanly.",
            ],
          },
          {
            heading: "Why paired events matter",
            paragraphs: [
              "When identified users consistently fire `checkout_started` followed by `checkout_completed`, Anomalisa automatically detects that pair and tracks its rolling conversion rate. No funnel builder or manual mapping is required.",
            ],
          },
        ],
      },
      {
        heading: "3. Capture browser errors without noise",
        paragraphs: [
          "A broken client bundle can block users before your API route is ever called. Mount a tiny client component in `app/layout.tsx` that registers `captureClientErrors` once on mount.",
        ],
        codes: [
          {
            label: "components/AnomalisaErrors.tsx",
            content: `"use client";

import { useEffect } from "react";
import { captureClientErrors } from "anomalisa";

export const AnomalisaErrors = ({ userId }: { userId?: string }) => {
  useEffect(() => {
    const token = process.env.NEXT_PUBLIC_ANOMALISA_TOKEN;
    if (!token) return;
    captureClientErrors({ token, ...(userId ? { userId } : {}) });
  }, [userId]);

  return null;
};`,
          },
        ],
        bullets: [
          "`captureClientErrors` listens to global `error` and `unhandledrejection` events.",
          "It automatically filters common browser noise including extensions, `ResizeObserver`, aborted fetches, and bot user agents.",
          "Errors are emitted as `client_error` and `unhandled_rejection` counts, alerting you when client breakage spikes above baseline.",
        ],
      },
      {
        heading: "4. Verify your integration",
        paragraphs: [
          "Trigger a test event in development or call `getAnomalies` from a server script to confirm your token is valid and events are flowing.",
        ],
        codes: [
          {
            label: "scripts/checkAnomalies.ts",
            content: `import { getAnomalies } from "anomalisa";

const token = process.env.ANOMALISA_TOKEN ?? "";
const { anomalies } = await getAnomalies({ token });
console.log(anomalies);`,
          },
        ],
      },
    ],
  },
  {
    slug: "hono",
    title: "Zero-config anomaly detection middleware for Hono TypeScript APIs",
    shortTitle: "Hono API middleware",
    description:
      "Add lightweight TypeScript middleware to Hono APIs to track 5xx spikes, auth failures, and business events across Cloudflare Workers, Deno, Bun, and Node.js.",
    category: "API middleware",
    datePublished: "2026-12-27",
    intro: [
      "Hono runs across Cloudflare Workers, Deno, Bun, and Node.js with the same Web Standards API. Because `anomalisa` only depends on standard `fetch`, a single middleware module works across every Hono target.",
      "Instead of logging every request string and drowning in noisy metrics, track a handful of low-cardinality outcome events like `api_5xx`, `auth_failed`, and `rate_limited`.",
    ],
    sections: [
      {
        heading: "1. Install anomalisa",
        paragraphs: [
          "Install with your runtime's package manager. Deno users can import directly from npm without a build step.",
        ],
        codes: [
          {
            label: "Terminal",
            content: `npm i anomalisa
# or with Deno:
deno add npm:anomalisa`,
          },
        ],
      },
      {
        heading: "2. Create a typed Hono middleware",
        paragraphs: [
          "Wrap `await next()` and emit an event only for statuses you want to monitor. Pass an optional `waitUntil` callback on edge runtimes, falling back to a detached promise on Node, Bun, or Deno servers.",
        ],
        codes: [
          {
            label: "src/middleware/anomalisa.ts",
            content: `import { createMiddleware } from "hono/factory";
import { sendEvent } from "anomalisa";

type Bindings = {
  ANOMALISA_TOKEN: string;
};

const emit = (
  token: string,
  eventName: string,
  schedule: (task: Promise<void>) => void,
  userId?: string,
) => {
  schedule(
    sendEvent({
      token,
      eventName,
      ...(userId ? { userId } : {}),
    })
      .then(() => undefined)
      .catch(() => undefined),
  );
};

export const anomalyMiddleware = createMiddleware<{ Bindings: Bindings }>(
  async (c, next) => {
    await next();
    const token = c.env.ANOMALISA_TOKEN;
    if (!token) return;

    const schedule = (task: Promise<void>) => {
      if (c.executionCtx) {
        c.executionCtx.waitUntil(task);
        return;
      }
      void task;
    };

    const status = c.res.status;
    if (status >= 500) emit(token, "api_5xx", schedule);
    if (status === 401) emit(token, "auth_unauthorized", schedule);
    if (status === 429) emit(token, "api_rate_limited", schedule);
  },
);`,
          },
        ],
        subsections: [
          {
            heading: "Avoid high-cardinality event names",
            paragraphs: [
              "Do not embed dynamic paths like `/users/42` or error stack traces in `eventName`. Anomalisa maintains a statistical baseline per event name, so stable categories like `api_5xx` or `webhook_failed` build accurate hourly baselines quickly.",
            ],
          },
        ],
      },
      {
        heading: "3. Wire middleware and expose an internal check",
        paragraphs: [
          "Register the middleware globally, send domain events from specific handlers with `userId`, and optionally expose an authenticated admin route backed by `getAnomalies`.",
        ],
        codes: [
          {
            label: "src/app.ts",
            content: `import { Hono } from "hono";
import { getAnomalies, sendEvent } from "anomalisa";
import { anomalyMiddleware } from "./middleware/anomalisa.ts";

type Bindings = { ANOMALISA_TOKEN: string };
export const app = new Hono<{ Bindings: Bindings }>();

app.use("*", anomalyMiddleware);

app.post("/webhooks/billing", async (c) => {
  const userId = c.req.header("x-account-id");
  const ok = await processBillingWebhook(await c.req.text());
  if (!ok) {
    c.executionCtx.waitUntil(
      sendEvent({
        token: c.env.ANOMALISA_TOKEN,
        eventName: "billing_webhook_failed",
        ...(userId ? { userId } : {}),
      }).catch(() => {}),
    );
    return c.text("error", 500);
  }
  return c.text("ok");
});

app.get("/admin/anomalies", async (c) => {
  const { anomalies } = await getAnomalies({ token: c.env.ANOMALISA_TOKEN });
  return c.json({ anomalies });
});`,
          },
        ],
      },
      {
        heading: "4. Raw HTTP fallback",
        paragraphs: [
          "Any service that speaks HTTP can send events to the same endpoint without importing the SDK.",
        ],
        codes: [
          {
            label: "curl",
            content: `curl -X POST https://anomalisa.uriv.me \\
  -H "Content-Type: application/json" \\
  -d '{"endpoint":"sendEvent","payload":{"token":"your-project-token","eventName":"api_5xx"}}'`,
          },
        ],
      },
    ],
  },
  {
    slug: "conversion-drop-alerts",
    title:
      "Catching silent funnel drops without static thresholds or sticky-user false positives",
    shortTitle: "Conversion drop alerts",
    description:
      "How Anomalisa combines decaying Welford baselines, Poisson tests, and two-way user-cluster conversion drop detection without static thresholds or sticky-user noise.",
    category: "Detection math",
    datePublished: "2026-12-27",
    intro: [
      "Static threshold rules like 'alert if checkouts drop below 10 per hour' break the moment your product grows or hits a quiet weekend. Naive conversion-rate z-scores have the opposite problem: they page you for normal variance caused by a few sticky power users returning every day.",
      "Anomalisa solves both problems in two layers using only the events you already send with `sendEvent`. No funnel definitions, dashboards, or threshold tuning required.",
    ],
    sections: [
      {
        heading: "1. Hourly count alerts: Welford + Poisson",
        paragraphs: [
          "For every event name, Anomalisa counts events in hourly UTC buckets (`YYYY-MM-DDTHH`) and maintains a decaying Welford's online baseline (`statsDecay = 0.98`, `minDataPoints = 3`, `minColdStartCount = 5`).",
        ],
        bullets: [
          "`totalCount`: Runs a two-sided Poisson test (`p < 1e-3`) when variance is near-Poisson, switching to `3 sigma` when overdispersed (`stdDev > max(1, sqrt(mean))`). Also tracks `byHour:<HH>` seasonality and cold-start bursts.",
          "`percentageSpike`: Fires when an hourly count exceeds `100%` above the rolling mean (`diff >= 3`, `mean >= 10`, `z >= 2.5`) and is not explained by hour-of-day seasonality.",
          "`percentageDrop`: Fires on single-hour `>50%` drops (`mean >= 30`, `diff >= 3`, `z >= 1.05`) or rolling 2h/6h/24h drops compared against the prior 3 to 6 days (`z >= 2.5`, skipped for error/failure events).",
          "`userSpike`: Tracks the highest single-user count per hour in a per-user Welford baseline (`0.98` decay) and alerts when any user exceeds `3.5 sigma` (`count >= 3`, or `count >= 5` when `0 < mean < 1`).",
        ],
      },
      {
        heading: "2. Cross-event funnel detection (conversionDrop)",
        paragraphs: [
          "Raw volume alerts miss bugs where traffic grows while conversion quietly falls. Every day, `conversionDrop` inspects daily unique identified users (ignoring `anonymous`, empty `userId`, and error/failure/timeout event names) to automatically discover strongly coupled event pairs `A -> B`.",
        ],
        bullets: [
          "Candidate pairs require at least `25%` baseline conversion, `5` active baseline days, `100` baseline exposure user-days, `80` recent exposure user-days, and `15` distinct users, with target volume bounded by `1.15x` of source volume.",
          "Rolling `2`, `3`, or `4`-day recent windows are compared against the prior `14`-day baseline.",
          "A drop must be at least `8` percentage points absolute AND `10%` relative, and stay below baseline across at least `2` active recent days.",
        ],
        subsections: [
          {
            heading:
              "Why naive binomial tests trigger false positives on sticky users",
            paragraphs: [
              "If the same loyal user opens your app every day for 14 days, a naive binomial test treats those as 14 independent coin flips. When a handful of heavy users change habits, the test dramatically underestimates variance and fires false alerts.",
              "Anomalisa computes a two-way overdispersed z-score (`z <= -3.0`) combining day-level Pearson dispersion (`phi`, capped at `20`) with a user-level cluster design effect (`deff`) derived from repeated user-days (each user's exposure days, converted days, and their second moments). Sticky returning users widen the variance honestly instead of inflating statistical confidence.",
            ],
          },
          {
            heading: "Filtering denominator-only cohort dilution",
            paragraphs: [
              "Marketing pushes and viral links often bring in curious visitors who trigger step `A` (`signup_started` or `page_view`) without intending to complete step `B`. The headline ratio dips even though nothing is broken.",
              "Anomalisa skips pure cohort-dilution alerts when daily paired conversions did not drop and the regular returning cohort (users active on `>= 2` baseline days with `>= 50%` baseline conversion, representing at least `40%` of recent exposure user-days) dropped by less than `4` percentage points.",
            ],
          },
          {
            heading: "Root-cause deduplication",
            paragraphs: [
              "When a multi-step funnel breaks at step `B`, downstream steps `C` and `D` drop too. Anomalisa deduplicates alerts by target event and prunes downstream drops that are explained by a healthy upstream intermediate link (`>= 80%` baseline conversion with `< 5` percentage points drop).",
            ],
          },
        ],
      },
      {
        heading: "3. Instrumenting a funnel for conversionDrop",
        paragraphs: [
          "The only requirement is passing a consistent, non-PII `userId` on both steps. Anomalisa discovers the relationship automatically once enough daily history accumulates.",
        ],
        codes: [
          {
            label: "src/funnel.ts",
            content: `import { getAnomalies, sendEvent } from "anomalisa";

export const recordCheckoutStart = (token: string, userId: string) =>
  sendEvent({ token, userId, eventName: "checkout_started" });

export const recordCheckoutComplete = (token: string, userId: string) =>
  sendEvent({ token, userId, eventName: "checkout_completed" });

export const getFunnelDrops = async (token: string) => {
  const { anomalies } = await getAnomalies({ token });
  return anomalies.filter((item) => item.metric === "conversionDrop");
};`,
          },
        ],
      },
    ],
  },
];

const guideStyles = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: system-ui, -apple-system, sans-serif;
      background: #0a0a0a;
      color: #e0e0e0;
      min-height: 100vh;
      line-height: 1.65;
    }
    a { color: #7eb8ff; text-decoration: none; }
    a:hover { text-decoration: underline; }
    .page { max-width: 720px; margin: 0 auto; padding: 3rem 1.5rem; }
    .topbar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 1rem;
      flex-wrap: wrap;
      margin-bottom: 2.5rem;
    }
    .logo {
      font-size: 1.35rem;
      font-weight: 700;
      letter-spacing: -0.03em;
    }
    .logo a { color: #fff; }
    .logo a:hover { text-decoration: none; opacity: 0.85; }
    .logo-sub {
      font-size: 0.85rem;
      color: #a1a1aa;
      font-weight: 400;
      margin-left: 0.35rem;
    }
    .topnav { display: flex; gap: 1.25rem; font-size: 0.85rem; }
    .topnav a { color: #a1a1aa; }
    .topnav a:hover { color: #fff; }
    .category {
      display: inline-block;
      font-size: 0.72rem;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      color: #a1a1aa;
      margin-bottom: 0.65rem;
      font-weight: 600;
    }
    h1 {
      font-size: clamp(1.6rem, 3.5vw, 2.1rem);
      color: #fff;
      line-height: 1.2;
      letter-spacing: -0.025em;
      margin-bottom: 1rem;
    }
    h2 {
      font-size: 1.2rem;
      color: #fff;
      margin: 2.25rem 0 0.75rem;
      font-weight: 600;
      letter-spacing: -0.015em;
    }
    h3 {
      font-size: 1rem;
      color: #e4e4e7;
      margin: 1.5rem 0 0.5rem;
      font-weight: 600;
    }
    p {
      font-size: 0.94rem;
      color: #b4b4bd;
      margin-bottom: 0.9rem;
    }
    ul {
      margin: 0.25rem 0 1rem 1.25rem;
      color: #b4b4bd;
      font-size: 0.92rem;
    }
    li { margin-bottom: 0.45rem; }
    code {
      font-family: "SF Mono", "Fira Code", ui-monospace, monospace;
      background: #1a1a1f;
      color: #e4e4e7;
      padding: 0.12rem 0.35rem;
      border-radius: 4px;
      font-size: 0.85em;
    }
    .code-wrap { margin: 1rem 0 1.5rem; }
    .code-label {
      font-family: "SF Mono", "Fira Code", ui-monospace, monospace;
      font-size: 0.75rem;
      color: #a1a1aa;
      background: #16161a;
      border: 1px solid #222228;
      border-bottom: none;
      border-radius: 8px 8px 0 0;
      padding: 0.45rem 0.9rem;
    }
    pre.code-block {
      background: #111114;
      border: 1px solid #222228;
      border-radius: 8px;
      padding: 1rem 1.15rem;
      overflow-x: auto;
      font-family: "SF Mono", "Fira Code", ui-monospace, monospace;
      font-size: 0.82rem;
      line-height: 1.6;
      color: #d4dce6;
    }
    .code-label + pre.code-block { border-radius: 0 0 8px 8px; }
    pre.code-block code {
      background: none;
      padding: 0;
      font-size: inherit;
      color: inherit;
    }
    pre.code-block:focus {
      outline: 2px solid #7eb8ff;
      outline-offset: 2px;
    }
    .cta-box {
      background: #141417;
      border: 1px solid #26262c;
      border-radius: 10px;
      padding: 1.5rem;
      margin: 2.5rem 0 2rem;
    }
    .cta-box h2 { margin: 0 0 0.5rem; font-size: 1.05rem; }
    .cta-box p { margin-bottom: 1rem; font-size: 0.9rem; }
    .cta-actions { display: flex; gap: 0.75rem; flex-wrap: wrap; }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 0.65rem 1.15rem;
      border-radius: 6px;
      font-size: 0.88rem;
      font-weight: 600;
      text-decoration: none;
    }
    .btn:hover { text-decoration: none; }
    .btn-primary {
      background: #fff;
      color: #0a0a0a;
    }
    .btn-primary:hover { background: #e4e4e7; }
    .btn-secondary {
      background: #1f1f24;
      color: #f4f4f5;
      border: 1px solid #3f3f46;
    }
    .btn-secondary:hover { background: #2c2c33; }
    .guide-grid {
      display: grid;
      grid-template-columns: 1fr;
      gap: 0.9rem;
      margin: 1.5rem 0 2rem;
    }
    .guide-card {
      display: block;
      background: #141417;
      border: 1px solid #222228;
      border-radius: 10px;
      padding: 1.15rem 1.25rem;
      color: inherit;
    }
    .guide-card:hover {
      border-color: #3f3f46;
      text-decoration: none;
    }
    .guide-card h2 {
      margin: 0 0 0.35rem;
      font-size: 1rem;
      color: #fff;
    }
    .guide-card p {
      margin: 0;
      font-size: 0.88rem;
      color: #a1a1aa;
    }
    .related {
      border-top: 1px solid #1e1e24;
      padding-top: 1.5rem;
      margin-top: 2rem;
    }
    .related h2 { margin-top: 0; font-size: 1rem; }
    .related-links {
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
      font-size: 0.9rem;
    }
    .footer {
      border-top: 1px solid #1e1e24;
      padding-top: 1.75rem;
      margin-top: 2.5rem;
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 0.82rem;
      color: #a1a1aa;
      flex-wrap: wrap;
      gap: 1rem;
    }
    .footer-links { display: flex; gap: 1.25rem; flex-wrap: wrap; }
    .footer a { color: #a1a1aa; }
    .footer a:hover { color: #fff; }
    @media (max-width: 560px) {
      .page { padding: 2rem 1rem; }
    }
`;

const renderRichText = (text: string) =>
  escapeHtml(text).replace(/`([^`]+)`/g, "<code>$1</code>");

const renderCode = (code: CodeBlock) =>
  `<div class="code-wrap">${
    code.label ? `<div class="code-label">${escapeHtml(code.label)}</div>` : ""
  }<pre class="code-block" tabindex="0"><code>${
    escapeHtml(code.content)
  }</code></pre></div>`;

const renderBlockContent = ({ paragraphs, bullets, codes }: GuideBlock) =>
  [
    ...(paragraphs ?? []).map((p) => `<p>${renderRichText(p)}</p>`),
    ...(bullets?.length
      ? [`<ul>${
        bullets.map((b) => `<li>${renderRichText(b)}</li>`).join("")
      }</ul>`]
      : []),
    ...(codes ?? []).map(renderCode),
  ].join("\n");

const renderSection = (section: GuideSection) =>
  [
    `<h2>${renderRichText(section.heading)}</h2>`,
    renderBlockContent(section),
    ...(section.subsections ?? []).map(
      (sub) =>
        `<h3>${renderRichText(sub.heading)}</h3>\n${renderBlockContent(sub)}`,
    ),
  ].join("\n");

type TechArticleJsonLd = {
  "@context": "https://schema.org";
  "@type": "TechArticle";
  headline: string;
  description: string;
  url: string;
  datePublished: string;
  author: { "@type": "Organization"; name: string; url: string };
  publisher: { "@type": "Organization"; name: string; url: string };
};

const posthogScript = `<script>
    !function (t, e) {
      var o, n, p, r;
      e.__SV || (window.posthog = e,
        e._i = [],
        e.init = function (i, s, a) {
          function g(t, e) {
            var o = e.split(".");
            2 == o.length && (t = t[o[0]], e = o[1]),
              t[e] = function () {
                t.push([e].concat(Array.prototype.slice.call(arguments, 0)));
              };
          }
          (p = t.createElement("script")).type = "text/javascript",
            p.crossOrigin = "anonymous",
            p.async = !0,
            p.src = s.api_host.replace(".i.posthog.com", "-assets.i.posthog.com") +
              "/static/array.js",
            (r = t.getElementsByTagName("script")[0]).parentNode.insertBefore(p, r);
          var u = e;
          for (
            void 0 !== a ? u = e[a] = [] : a = "posthog",
              u.people = u.people || [],
              u.toString = function (t) {
                var e = "posthog";
                return "posthog" !== a && (e += "." + a), t || (e += " (stub)"), e;
              },
              u.people.toString = function () {
                return u.toString(1) + ".people (stub)";
              },
              o =
                "init capture register register_once register_for_session unregister unregister_for_session getFeatureFlag getFeatureFlagPayload isFeatureEnabled reloadFeatureFlags updateEarlyAccessFeatureEnrollment getEarlyAccessFeatures on onFeatureFlags onSessionId getSurveys getActiveMatchingSurveys renderSurvey canRenderSurvey getNextSurveyStep identify setPersonProperties group resetGroups setPersonPropertiesForFlags resetPersonPropertiesForFlags setGroupPropertiesForFlags resetGroupPropertiesForFlags reset get_distinct_id getGroups get_session_id get_session_replay_url alias set_config startSessionRecording stopSessionRecording sessionRecordingStarted captureException loadToolbar get_property getSessionProperty createPersonProfile opt_in_capturing opt_out_capturing has_opted_in_capturing has_opted_out_capturing clear_opt_in_out_capturing debug getPageViewId"
                  .split(" "),
              n = 0;
            n < o.length;
            n++
          ) g(u, o[n]);
          e._i.push([i, s, a]);
        },
        e.__SV = 1);
    }(document, window.posthog || []);
    posthog.init("${defaultPosthogKey}", {
      api_host: "${defaultPosthogHost}",
      person_profiles: "identified_only",
      capture_pageview: true,
      capture_exceptions: true,
      before_send: function (event) {
        if (event && event.event === "$exception") {
          var msg = (event.properties && event.properties.$exception_message) || "";
          if (
            msg.includes("ResizeObserver") || msg.includes("Script error.") ||
            msg.includes("chrome-extension://") ||
            msg.includes("moz-extension://") ||
            msg.includes("Object Not Found Matching Id")
          ) {
            return null;
          }
        }
        return event;
      },
    });
    </script>`;

const guideCtaScript = `<script>
    document.querySelectorAll(".cta-box a").forEach((link) => {
      link.addEventListener("click", () => {
        const href = link.getAttribute("href") ?? "";
        window.posthog?.capture("guide_cta_clicked", {
          target: link.dataset.guideCta ?? href,
          href,
          path: window.location.pathname,
        });
      });
    });
    </script>`;

const renderCtaBox = (heading: string, description: string) =>
  `      <section class="cta-box">
        <h2>${escapeHtml(heading)}</h2>
        <p>${renderRichText(description)}</p>
        <div class="cta-actions">
          <a class="btn btn-primary" href="/app" data-guide-cta="app">Open dashboard</a>
          <a class="btn btn-secondary" href="/docs" data-guide-cta="docs">Read API docs</a>
        </div>
      </section>`;

const renderShell = ({
  title,
  description,
  canonicalUrl,
  ogType,
  jsonLd,
  body,
}: {
  title: string;
  description: string;
  canonicalUrl: string;
  ogType: "website" | "article";
  jsonLd?: TechArticleJsonLd;
  body: string;
}) =>
  `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}" />
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}" />
  <meta property="og:type" content="${ogType}" />
  <meta property="og:site_name" content="anomalisa" />
  <meta property="og:title" content="${escapeHtml(title)}" />
  <meta property="og:description" content="${escapeHtml(description)}" />
  <meta property="og:url" content="${escapeHtml(canonicalUrl)}" />
  <meta property="og:image" content="${siteOrigin}/og.png" />
  <meta property="og:image:type" content="image/png" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content="anomalisa: zero-config statistical anomaly detection" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtml(title)}" />
  <meta name="twitter:description" content="${escapeHtml(description)}" />
  <meta name="twitter:image" content="${siteOrigin}/og.png" />
  ${
    jsonLd
      ? `<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>`
      : ""
  }
  ${posthogScript}
  <style>${guideStyles}</style>
</head>
<body>
  <div class="page">
    <header class="topbar">
      <div class="logo"><a href="/">anomalisa</a><span class="logo-sub">guides</span></div>
      <nav class="topnav" aria-label="Primary navigation">
        <a href="/">Home</a>
        <a href="/guides">Guides</a>
        <a href="/docs">Docs</a>
        <a href="/app">Dashboard</a>
      </nav>
    </header>
    <main>
${body}
    </main>
    <footer class="footer">
      <span>anomalisa</span>
      <div class="footer-links">
        <a href="/">Home</a>
        <a href="/guides">Guides</a>
        <a href="/docs">Docs</a>
        <a href="/app">Dashboard</a>
        <a href="/privacy">Privacy</a>
        <a href="/terms">Terms</a>
      </div>
    </footer>
  </div>
  ${guideCtaScript}
</body>
</html>`;

const guideBySlug = new Map(guides.map((guide) => [guide.slug, guide]));

export const guideUrl = (slug: string) => `${siteOrigin}/guides/${slug}`;

export const renderGuideIndex = () => {
  const canonicalUrl = `${siteOrigin}/guides`;
  const title = "TypeScript integration guides | anomalisa";
  const description =
    "Focused TypeScript guides for integrating Anomalisa with Cloudflare Workers, Next.js App Router, Hono APIs, and zero-config conversion drop alerts.";
  const cards = guides
    .map(
      (guide) =>
        `<a class="guide-card" href="/guides/${escapeHtml(guide.slug)}">
        <div class="category">${escapeHtml(guide.category)}</div>
        <h2>${escapeHtml(guide.title)}</h2>
        <p>${escapeHtml(guide.description)}</p>
      </a>`,
    )
    .join("\n");
  return renderShell({
    title,
    description,
    canonicalUrl,
    ogType: "website",
    body: `      <div class="category">Integration guides</div>
      <h1>Anomalisa TypeScript guides</h1>
      <p>Short, practical setup guides for sending events and catching silent production drops across modern TypeScript stacks.</p>
      <div class="guide-grid">
${cards}
      </div>
${
      renderCtaBox(
        "Ready to monitor your first event stream?",
        "Create a free project for a token, send events with `sendEvent`, and get emailed when baselines break.",
      )
    }`,
  });
};

export const renderGuidePage = (slug: string): string | null => {
  const guide = guideBySlug.get(slug);
  if (!guide) return null;
  const canonicalUrl = guideUrl(guide.slug);
  const title = `${guide.title} | anomalisa`;
  const related = guides
    .filter((other) => other.slug !== guide.slug)
    .map(
      (other) =>
        `<a href="/guides/${escapeHtml(other.slug)}">${
          escapeHtml(other.title)
        }</a>`,
    )
    .join("\n");
  const jsonLd: TechArticleJsonLd = {
    "@context": "https://schema.org",
    "@type": "TechArticle",
    headline: guide.title,
    description: guide.description,
    url: canonicalUrl,
    datePublished: guide.datePublished,
    author: { "@type": "Organization", name: "Anomalisa", url: siteOrigin },
    publisher: { "@type": "Organization", name: "Anomalisa", url: siteOrigin },
  };
  return renderShell({
    title,
    description: guide.description,
    canonicalUrl,
    ogType: "article",
    jsonLd,
    body: `      <div class="category">${escapeHtml(guide.category)}</div>
      <h1>${escapeHtml(guide.title)}</h1>
      ${guide.intro.map((p) => `<p>${renderRichText(p)}</p>`).join("\n")}
      ${guide.sections.map(renderSection).join("\n")}
${
      renderCtaBox(
        "Start catching anomalies in minutes",
        "Get a project token from the dashboard, install `anomalisa`, and let decaying baselines handle the thresholds.",
      )
    }
      <section class="related">
        <h2>Related guides</h2>
        <div class="related-links">
${related}
        </div>
      </section>`,
  });
};
