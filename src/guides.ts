import { posthogClientScript } from "./analytics.ts";
import { escapeHtml } from "./page.ts";

export const siteOrigin = "https://anomalisa.uriv.me";
export const guidesLastmod = "2026-12-31";

const ogImageUrl = `${siteOrigin}/og.png`;
const ogImageAlt = "anomalisa: zero-config statistical anomaly detection";
const schemaContext = "https://schema.org";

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

export type CalculatorMode = "counts" | "conversion";

export type Guide = {
  slug: string;
  title: string;
  shortTitle: string;
  description: string;
  category: string;
  calculatorMode: CalculatorMode;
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
    calculatorMode: "counts",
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
            heading: "Batch multiple events per request with sendEvents",
            paragraphs: [
              "If a single Worker request emits multiple events, batch them into one HTTP call with `sendEvents` (up to 500 items per request) inside `ctx.waitUntil`.",
            ],
            codes: [
              {
                label: "src/batch.ts",
                content: `import { sendEvents } from "anomalisa";

export const reportRequestOutcome = (
  env: { ANOMALISA_TOKEN: string },
  ctx: ExecutionContext,
  userId: string,
) => {
  ctx.waitUntil(
    sendEvents({
      token: env.ANOMALISA_TOKEN,
      events: [
        { eventName: "api_request", userId },
        { eventName: "checkout_completed", userId },
      ],
    }).catch(() => {}),
  );
};`,
              },
            ],
          },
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
          "Email alerts fire automatically and anomalies are visible in `/app`. To pull detected anomalies programmatically in a cron Worker or internal dashboard, pass both your project `token` and your project owner session `authToken` (sent as `Authorization: Bearer <authToken>`; omitting `authToken` returns `HTTP 401`).",
        ],
        codes: [
          {
            label: "src/cron.ts",
            content: `import { getAnomalies } from "anomalisa";

export const checkRecentAnomalies = async (
  token: string,
  authToken: string,
) => {
  const { anomalies } = await getAnomalies({ token, authToken });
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
    calculatorMode: "counts",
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
          "Trigger a test event in development and view live counts in `/app`, or call `getAnomalies` from a server script with your project owner session `authToken` (`Authorization: Bearer <authToken>`).",
        ],
        codes: [
          {
            label: "scripts/checkAnomalies.ts",
            content: `import { getAnomalies } from "anomalisa";

const token = process.env.ANOMALISA_TOKEN ?? "";
const authToken = process.env.ANOMALISA_AUTH_TOKEN ?? "";
const { anomalies } = await getAnomalies({ token, authToken });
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
    calculatorMode: "counts",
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
          "Register the middleware globally, send domain events from specific handlers with `userId`, and optionally expose an authenticated admin route backed by `getAnomalies` using your project owner session `authToken` (`Authorization: Bearer <authToken>`).",
        ],
        codes: [
          {
            label: "src/app.ts",
            content: `import { Hono } from "hono";
import { getAnomalies, sendEvent } from "anomalisa";
import { anomalyMiddleware } from "./middleware/anomalisa.ts";

type Bindings = {
  ANOMALISA_TOKEN: string;
  ANOMALISA_AUTH_TOKEN: string;
};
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
  const { anomalies } = await getAnomalies({
    token: c.env.ANOMALISA_TOKEN,
    authToken: c.env.ANOMALISA_AUTH_TOKEN,
  });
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
    calculatorMode: "conversion",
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
          "The only requirement is passing a consistent, non-PII `userId` on both steps. Anomalisa discovers the relationship automatically once enough daily history accumulates. View alerts in `/app` or pass your owner session `authToken` to `getAnomalies`.",
        ],
        codes: [
          {
            label: "src/funnel.ts",
            content: `import { getAnomalies, sendEvent } from "anomalisa";

export const recordCheckoutStart = (token: string, userId: string) =>
  sendEvent({ token, userId, eventName: "checkout_started" });

export const recordCheckoutComplete = (token: string, userId: string) =>
  sendEvent({ token, userId, eventName: "checkout_completed" });

export const getFunnelDrops = async (token: string, authToken: string) => {
  const { anomalies } = await getAnomalies({ token, authToken });
  return anomalies.filter((item) => item.metric === "conversionDrop");
};`,
          },
        ],
      },
    ],
  },
  {
    slug: "stripe-webhook-payment-drop-alerts",
    title: "Catch silent Stripe payment drops and webhook failures",
    shortTitle: "Stripe payments & webhooks",
    description:
      "Track Stripe checkout starts, payment completions, and webhook failures with sendEvent, catch silent checkout regressions with conversionDrop, and verify signed Anomalisa webhook alerts.",
    category: "Payments & billing",
    calculatorMode: "conversion",
    datePublished: "2026-12-28",
    intro: [
      "Payment bugs rarely announce themselves with a clean spike of HTTP 500s. An expired Stripe webhook secret, a broken price ID after a deploy, or a silently failing 3DS redirect can cut completed payments in half while your site still returns 200 OK.",
      "With `anomalisa`, you emit low-cardinality checkout and payment events via `sendEvent`, let `conversionDrop` learn your `checkout_started` to `payment_succeeded` baseline automatically, and verify signed Anomalisa webhook alerts with `verifyWebhookSignature`.",
    ],
    sections: [
      {
        heading: "1. Track checkout starts and Stripe webhook outcomes",
        paragraphs: [
          "Pass the same opaque customer or account ID as `userId` on both checkout creation and your Stripe webhook handler. Never pass raw email addresses or card details.",
        ],
        codes: [
          {
            label: "src/billing/checkout.ts",
            content: `import { sendEvent } from "anomalisa";

const token = process.env.ANOMALISA_TOKEN ?? "";

const trackBillingEvent = (eventName: string, userId?: string) => {
  if (!token) return;
  void sendEvent({
    token,
    eventName,
    ...(userId ? { userId } : {}),
  }).catch(() => {});
};

export const startStripeCheckout = async (accountId: string) => {
  trackBillingEvent("checkout_started", accountId);
  const session = await createStripeSession(accountId);
  if (!session.url) {
    trackBillingEvent("checkout_session_failed", accountId);
    throw new Error("Stripe checkout session missing URL");
  }
  return session.url;
};`,
          },
          {
            label: "src/billing/stripeWebhook.ts",
            content: `import { sendEvent } from "anomalisa";

const token = process.env.ANOMALISA_TOKEN ?? "";

export const handleStripeWebhook = async (
  rawBody: string,
  stripeSignature: string | null,
) => {
  const event = verifyStripeSignature(rawBody, stripeSignature);
  if (!event) {
    await sendEvent({ token, eventName: "stripe_webhook_invalid_signature" })
      .catch(() => {});
    return new Response("Invalid signature", { status: 400 });
  }

  const accountId = event.data.object.client_reference_id ?? undefined;

  if (event.type === "checkout.session.completed") {
    await sendEvent({
      token,
      eventName: "payment_succeeded",
      ...(accountId ? { userId: accountId } : {}),
    }).catch(() => {});
  }

  if (event.type === "invoice.payment_failed") {
    await sendEvent({
      token,
      eventName: "payment_failed",
      ...(accountId ? { userId: accountId } : {}),
    }).catch(() => {});
  }

  return new Response("ok", { status: 200 });
};`,
          },
        ],
        bullets: [
          "Track `stripe_webhook_invalid_signature` and `payment_failed` to catch misconfigured webhook secrets or processor incidents via `totalCount` and `percentageSpike`.",
          "Track `checkout_started` and `payment_succeeded` with the same opaque `userId` so Anomalisa discovers the funnel automatically.",
        ],
      },
      {
        heading: "2. How conversionDrop catches silent checkout regressions",
        paragraphs: [
          "If traffic rises during a launch while Stripe payments quietly fail for a subset of customers, total payment count might look flat while conversion collapses. Anomalisa's daily `conversionDrop` detector automatically pairs `checkout_started -> payment_succeeded` using unique identified user-days.",
        ],
        bullets: [
          "Compares rolling 2, 3, or 4-day recent windows against the prior 14-day baseline.",
          "Alerts only when conversion drops at least 8 percentage points absolute and 10% relative (`z <= -3.0`) with day-level and user-cluster dispersion adjustment so repeat buyers do not trigger false alarms.",
          "Skips error and failure event names automatically when pairing funnels, so `payment_failed` spikes stay on hourly count detectors instead of polluting conversion ratios.",
        ],
      },
      {
        heading: "3. Verify signed Anomalisa alert webhooks",
        paragraphs: [
          "On Pro, configure a project webhook URL and secret in `/app` so Anomalisa POSTs every detected billing anomaly with an `X-Anomalisa-Signature` header (`t=<unix_seconds>,v1=<hmac_sha256_hex>`). Verify the raw body with `verifyWebhookSignature` before paging on-call or pausing a bad deploy.",
        ],
        codes: [
          {
            label: "src/billing/anomalisaAlertWebhook.ts",
            content:
              `import { type Anomaly, verifyWebhookSignature } from "anomalisa";

const webhookSecret = process.env.ANOMALISA_WEBHOOK_SECRET ?? "";

export const handleAnomalisaAlert = async (req: Request) => {
  const payload = await req.text();
  const signature = req.headers.get("x-anomalisa-signature") ?? "";

  const valid = await verifyWebhookSignature({
    payload,
    signature,
    secret: webhookSecret,
  });
  if (!valid) return new Response("Invalid signature", { status: 401 });

  const anomaly: Anomaly = JSON.parse(payload);
  if (
    anomaly.metric === "conversionDrop" ||
    anomaly.eventName.startsWith("payment_") ||
    anomaly.eventName.startsWith("stripe_webhook_")
  ) {
    await notifyBillingOncall(anomaly);
  }

  return new Response("ok", { status: 200 });
};`,
          },
        ],
      },
      {
        heading: "4. Smoke-test from the terminal",
        paragraphs: [
          "Verify your project token and event names with a quick `curl` call before shipping to production.",
        ],
        codes: [
          {
            label: "curl",
            content: `curl -X POST https://anomalisa.uriv.me \\
  -H "Content-Type: application/json" \\
  -d '{"endpoint":"sendEvent","payload":{"token":"your-project-token","userId":"acct_123","eventName":"payment_succeeded"}}'`,
          },
        ],
      },
    ],
  },
  {
    slug: "nodejs-express-fastify",
    title:
      "Anomaly detection for Node.js, Bun, Express, and Fastify without Prometheus",
    shortTitle: "Node.js, Express & Fastify",
    description:
      "Add non-blocking anomaly detection to Node.js, Bun, Express, and Fastify APIs with sendEvent to catch 5xx spikes, per-user abuse (userSpike), and silent route drops without Prometheus.",
    category: "Backend APIs",
    calculatorMode: "counts",
    datePublished: "2026-12-28",
    intro: [
      "Standing up Prometheus, Alertmanager, Grafana, and custom PromQL rules just to learn when an Express or Fastify API starts throwing 500s or gets hammered by one abusive account is heavy operational overhead for small teams.",
      "With `anomalisa`, a tiny non-blocking helper around `sendEvent` tracks low-cardinality API outcomes across Node.js and Bun. Decaying Welford baselines alert you to 5xx spikes, single-user abuse (`userSpike`), and silent traffic drops (`percentageDrop`) with zero metric servers to maintain.",
    ],
    sections: [
      {
        heading: "1. Install the zero-dependency SDK",
        paragraphs: [
          "`anomalisa` uses standard `fetch` (built into Node.js 18+ and Bun) and ships zero runtime dependencies. Store your project token from `/app` in `ANOMALISA_TOKEN`.",
        ],
        codes: [
          {
            label: "Terminal",
            content: `npm i anomalisa
# or with Bun:
bun add anomalisa`,
          },
        ],
      },
      {
        heading: "2. Create a non-blocking reporter helper",
        paragraphs: [
          "Never block HTTP responses waiting on telemetry. Wrap `sendEvent` in a tiny helper that swallows transient errors and keeps event names low-cardinality. The SDK automatically retries failed requests up to 2 times with a 500ms initial backoff and a 5-second timeout.",
        ],
        codes: [
          {
            label: "src/telemetry.ts",
            content: `import { sendEvent } from "anomalisa";

const token = process.env.ANOMALISA_TOKEN ?? "";

export const reportApiEvent = (eventName: string, userId?: string) => {
  if (!token) return;
  void sendEvent({
    token,
    eventName,
    ...(userId ? { userId } : {}),
  }).catch(() => {});
};`,
          },
        ],
        bullets: [
          "Emit `api_5xx` for server errors and `api_429` or `auth_failed` for abuse and credential-stuffing bursts.",
          "Pass an opaque authenticated `userId` on sensitive routes like `search_executed` or `export_requested` so `userSpike` flags any single account exceeding `3.5 sigma` above the normal per-user hourly max.",
          "Emit a healthy route completion event like `orders_api_ok` so `percentageDrop` catches silent upstream routing or DNS failures when traffic disappears.",
        ],
      },
      {
        heading: "3. Wire into Express or Fastify",
        paragraphs: [
          "Hook into response completion so latency stays untouched and every route inherits anomaly monitoring automatically.",
        ],
        codes: [
          {
            label: "Express middleware (src/expressApp.ts)",
            content: `import express from "express";
import { reportApiEvent } from "./telemetry.ts";

export const app = express();

app.use((req, res, next) => {
  res.on("finish", () => {
    const userId = req.header("x-user-id") ?? undefined;
    if (res.statusCode >= 500) reportApiEvent("api_5xx", userId);
    if (res.statusCode === 401) reportApiEvent("auth_failed", userId);
    if (res.statusCode === 429) reportApiEvent("api_rate_limited", userId);
  });
  next();
});

app.post("/api/orders", (req, res) => {
  const userId = req.header("x-user-id") ?? undefined;
  reportApiEvent("order_created", userId);
  res.status(201).json({ ok: true });
});`,
          },
          {
            label: "Fastify hook (src/fastifyApp.ts)",
            content: `import Fastify from "fastify";
import { reportApiEvent } from "./telemetry.ts";

export const fastify = Fastify();

fastify.addHook("onResponse", (request, reply, done) => {
  const header = request.headers["x-user-id"];
  const userId = typeof header === "string" ? header : undefined;
  if (reply.statusCode >= 500) reportApiEvent("api_5xx", userId);
  if (reply.statusCode === 401) reportApiEvent("auth_failed", userId);
  if (reply.statusCode === 429) reportApiEvent("api_rate_limited", userId);
  done();
});

fastify.post("/api/orders", async (request) => {
  const header = request.headers["x-user-id"];
  const userId = typeof header === "string" ? header : undefined;
  reportApiEvent("order_created", userId);
  return { ok: true };
});`,
          },
        ],
        subsections: [
          {
            heading:
              "Batch high-throughput traffic with createEventBatcher and sendEvents",
            paragraphs: [
              "On busy Express or Fastify servers, use `createEventBatcher` to coalesce counts per `(eventName, userId)` in memory and flush them periodically via `sendEvents` instead of issuing one HTTP request per event. Call `await batcher.stop()` during graceful shutdown.",
            ],
            codes: [
              {
                label: "src/batchTelemetry.ts",
                content:
                  `import { createEventBatcher, sendEvents } from "anomalisa";

const token = process.env.ANOMALISA_TOKEN ?? "";

export const batcher = createEventBatcher({
  token,
  flushIntervalMs: 10_000,
  maxBatchSize: 100,
  maxPendingEvents: 500,
});

export const flushExplicitBatch = () =>
  sendEvents({
    token,
    events: [
      { eventName: "order_created", userId: "user-123", count: 2 },
      { eventName: "api_5xx", count: 1 },
    ],
  });

process.on("SIGTERM", async () => {
  await batcher.stop();
  process.exit(0);
});`,
              },
            ],
          },
          {
            heading: "Avoiding high-cardinality paths",
            paragraphs: [
              "Group events by outcome (`api_5xx`, `order_created`, `pdf_export`) rather than raw URLs containing IDs like `/users/9182`. Stable event names build tight Welford baselines within a few hours.",
            ],
          },
        ],
      },
      {
        heading: "4. Query anomalies or hourly counts from a health script",
        paragraphs: [
          "Because Anomalisa stores hourly UTC counts and detected anomalies for your project, you can inspect them in `/app` or from any Node.js or Bun script using `getAnomalies` and `getEventCounts` with your project owner session `authToken` (`Authorization: Bearer <authToken>`) without maintaining a Prometheus instance.",
        ],
        codes: [
          {
            label: "scripts/inspectApiHealth.ts",
            content: `import { getAnomalies, getEventCounts } from "anomalisa";

const token = process.env.ANOMALISA_TOKEN ?? "";
const authToken = process.env.ANOMALISA_AUTH_TOKEN ?? "";

const [{ anomalies }, { events }] = await Promise.all([
  getAnomalies({ token, authToken }),
  getEventCounts({ token, authToken }),
]);

const abuseAlerts = anomalies.filter((item) => item.metric === "userSpike");
console.log({
  recentAnomalies: anomalies.length,
  abuseAlerts,
  trackedEvents: Object.keys(events),
});`,
          },
        ],
      },
    ],
  },
  {
    slug: "cron-background-job-monitoring",
    title: "Monitor cron jobs, stalled queues, and retry storms with one line",
    shortTitle: "Cron & background jobs",
    description:
      "Catch stalled background queues, silent cron drops with percentageDrop 2h/6h/24h rolling windows, and retry storms using a single curl command or sendEvent call.",
    category: "Jobs & queues",
    calculatorMode: "counts",
    datePublished: "2026-12-28",
    intro: [
      "Background workers and cron schedules fail silently more often than web servers. A dead queue consumer, an expired DB credential, or a stuck lock leaves zero HTTP errors while emails, invoice syncs, or data pipelines quietly stop running.",
      "Sending a single completion event at the end of every job run turns Anomalisa into a zero-config dead-man's switch and retry-storm detector. You do not need to hardcode expected job cadence or maintain separate heartbeat monitors.",
    ],
    sections: [
      {
        heading: "1. One-line curl heartbeat for cron jobs and shell scripts",
        paragraphs: [
          "Append one `curl` call after a cron script succeeds. Anomalisa counts every completion in hourly UTC buckets and learns your schedule automatically.",
        ],
        codes: [
          {
            label: "crontab / bash",
            content:
              `run_nightly_sync && curl -fsS -X POST https://anomalisa.uriv.me \\
  -H "Content-Type: application/json" \\
  -d '{"endpoint":"sendEvent","payload":{"token":"'"$ANOMALISA_TOKEN"'","eventName":"nightly_sync_completed"}}'`,
          },
        ],
        bullets: [
          "Use a positive completion name such as `nightly_sync_completed` or `email_job_processed`.",
          "Avoid naming your success heartbeat with words like `error`, `fail`, `rejection`, or `exception`, because Anomalisa intentionally skips `percentageDrop` alerts on error-named events.",
        ],
      },
      {
        heading: "2. Instrument queue workers to catch stalls and retry storms",
        paragraphs: [
          "In BullMQ, SQS, Cloudflare Queues, or custom TypeScript workers, report both job completions (`job_completed`) and retries (`job_retried`). Completions alert when a queue stalls; retries alert when a downstream dependency triggers a retry storm.",
        ],
        codes: [
          {
            label: "src/worker/jobWrapper.ts",
            content: `import { sendEvent } from "anomalisa";

const token = process.env.ANOMALISA_TOKEN ?? "";

const ping = (eventName: string, tenantId?: string) =>
  token
    ? sendEvent({
      token,
      eventName,
      ...(tenantId ? { userId: tenantId } : {}),
    }).catch(() => {})
    : Promise.resolve();

export const runMonitoredJob = async (
  job: { name: string; attemptsMade: number; tenantId?: string },
  execute: () => Promise<void>,
) => {
  if (job.attemptsMade > 0) {
    await ping(\`\${job.name}_retried\`, job.tenantId);
  }
  try {
    await execute();
    await ping(\`\${job.name}_completed\`, job.tenantId);
  } catch (err) {
    await ping(\`\${job.name}_failed\`, job.tenantId);
    throw err;
  }
};`,
          },
        ],
      },
      {
        heading:
          "3. How percentageDrop 2h, 6h, and 24h windows catch silent stalls",
        paragraphs: [
          "When a queue slows down or stops completely, a single quiet hour might look noisy on low-volume jobs, while a stalled worker over 2, 6, or 24 hours is unmistakable. Anomalisa runs hourly empty-bucket checks and compares three rolling windows against the same hours over the prior 3 to 6 days (`z >= 2.5`).",
        ],
        bullets: [
          "`2h` rolling window: alerts on a `>= 90%` drop when the prior 2-hour window mean is at least `16` events (absolute drop `>= 14`). Catches sudden worker crashes fast.",
          "`6h` rolling window: alerts on a `>= 75%` drop when the prior 6-hour window mean is at least `25` events (absolute drop `>= 20`). Catches partial consumer degradation.",
          "`24h` rolling window: alerts on a `>= 70%` drop when the prior 24-hour window mean is at least `50` events (absolute drop `>= 30`). Catches daily cron and batch pipeline stalls.",
          "High-volume queues (`mean >= 30/hr`) also trigger single-hour `percentageDrop` alerts on `>50%` drops, while retry storms trigger `totalCount`, `percentageSpike`, and per-tenant `userSpike` alerts.",
        ],
      },
      {
        heading: "4. Audit recent hourly job throughput with getEventCounts",
        paragraphs: [
          "Check hourly UTC bucket counts in `/app` or pull them from your ops CLI or deploy check using `getEventCounts` with your project owner session `authToken` (`Authorization: Bearer <authToken>`).",
        ],
        codes: [
          {
            label: "scripts/checkJobBuckets.ts",
            content: `import { getEventCounts } from "anomalisa";

const token = process.env.ANOMALISA_TOKEN ?? "";
const authToken = process.env.ANOMALISA_AUTH_TOKEN ?? "";
const { events } = await getEventCounts({ token, authToken });
const recentBuckets = (events.email_job_completed ?? []).slice(-6);
console.log(recentBuckets);`,
          },
        ],
      },
    ],
  },
  {
    slug: "slack-discord-pagerduty-webhook-alerts",
    title:
      "Send Anomalisa anomaly alerts to Slack, Discord, PagerDuty, and GitHub",
    shortTitle: "Slack, Discord & PagerDuty",
    description:
      "Connect Slack or Discord incoming webhooks directly with no relay server, verify X-Anomalisa-Signature payloads for PagerDuty or custom relays, and enable automated AI GitHub issue investigation.",
    category: "Alert routing",
    calculatorMode: "counts",
    datePublished: "2026-12-28",
    intro: [
      "Every Anomalisa project sends anomaly alerts by email out of the box, and Slack and Discord incoming webhook URLs work directly in `/app` with no relay server needed. Paste your `https://hooks.slack.com/...` or `https://discord.com/api/webhooks/...` URL, click Send test webhook, and alerts arrive formatted for chat immediately.",
      "For PagerDuty or custom endpoints, Anomalisa POSTs the raw `Anomaly` JSON payload. On Pro, Anomalisa retries failed deliveries on 5xx and network errors, signs custom JSON webhooks with `X-Anomalisa-Signature`, and can open GitHub investigation issues directly when an anomaly looks like a real production bug or outage.",
    ],
    sections: [
      {
        heading: "1. Connect Slack or Discord directly (no relay server)",
        paragraphs: [
          'Anomalisa validates that every webhook URL is a public `https://` endpoint and auto-detects the payload format from the URL. Slack incoming webhooks (`hooks.slack.com`, `hooks.gov-slack.com`) receive `{ text: "..." }` messages, and Discord incoming webhooks (`discord.com/api/webhooks/`, `discordapp.com/api/webhooks/`, `canary.discord.com/api/webhooks/`, `ptb.discord.com/api/webhooks/`) receive `{ content: "..." }` messages containing the project name, event name, spike or drop direction, actual vs expected counts, timestamp, and dashboard link.',
          "Any other `https://` URL receives an HTTP `POST` with `Content-Type: application/json`, a 5-second timeout, and the raw `Anomaly` object below. On Pro, failed deliveries retry up to 2 times (500ms initial backoff) on 5xx and network errors (4xx responses fail immediately), and custom JSON webhooks with a configured secret include `X-Anomalisa-Signature: t=<unix_seconds>,v1=<hmac_sha256_hex>` computed over `${timestamp}.${rawBody}`.",
        ],
        codes: [
          {
            label: "Sample custom webhook JSON payload",
            content: `{
  "projectId": "proj_123",
  "eventName": "payment_succeeded",
  "bucket": "2026-12-28T14",
  "expected": 48,
  "actual": 4,
  "zScore": -3.9,
  "detectedAt": "2026-12-28T15:00:02.000Z",
  "metric": "percentageDrop"
}`,
          },
        ],
      },
      {
        heading:
          "2. Verify X-Anomalisa-Signature for PagerDuty or custom multi-destination relays",
        paragraphs: [
          "If you want to trigger PagerDuty incidents or fan out a single signed webhook to multiple downstream tools, point your project webhook URL at your own HTTPS endpoint and verify the raw request body using `verifyWebhookSignature` from `anomalisa` before parsing JSON.",
        ],
        codes: [
          {
            label: "src/alertRouter.ts",
            content:
              `import { type Anomaly, verifyWebhookSignature } from "anomalisa";

const formatSummary = (a: Anomaly) =>
  \`[Anomalisa] \${a.eventName} (\${a.metric}): actual \${a.actual} vs expected \${a.expected} (z=\${a.zScore}) in \${a.bucket} UTC\`;

const sendToSlack = (webhookUrl: string, anomaly: Anomaly) =>
  fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: formatSummary(anomaly) }),
  });

const sendToDiscord = (webhookUrl: string, anomaly: Anomaly) =>
  fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content: formatSummary(anomaly) }),
  });

const triggerPagerDuty = (routingKey: string, anomaly: Anomaly) =>
  fetch("https://events.pagerduty.com/v2/enqueue", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      routing_key: routingKey,
      event_action: "trigger",
      dedup_key: \`anomalisa:\${anomaly.projectId}:\${anomaly.eventName}:\${anomaly.bucket}\`,
      payload: {
        summary: formatSummary(anomaly),
        source: "anomalisa",
        severity: anomaly.metric === "conversionDrop" ? "critical" : "error",
        custom_details: anomaly,
      },
    }),
  });

export const handleAnomalisaWebhook = async (req: Request): Promise<Response> => {
  const payload = await req.text();
  const signature = req.headers.get("x-anomalisa-signature") ?? "";
  const secret = process.env.ANOMALISA_WEBHOOK_SECRET ?? "";

  const isValid = await verifyWebhookSignature({ payload, signature, secret });
  if (!isValid) return new Response("Invalid signature", { status: 401 });

  const anomaly: Anomaly = JSON.parse(payload);
  const deliveries: Promise<Response>[] = [];

  if (process.env.SLACK_WEBHOOK_URL) {
    deliveries.push(sendToSlack(process.env.SLACK_WEBHOOK_URL, anomaly));
  }
  if (process.env.DISCORD_WEBHOOK_URL) {
    deliveries.push(sendToDiscord(process.env.DISCORD_WEBHOOK_URL, anomaly));
  }
  if (
    process.env.PAGERDUTY_ROUTING_KEY &&
    (anomaly.metric === "conversionDrop" || anomaly.eventName === "api_5xx")
  ) {
    deliveries.push(triggerPagerDuty(process.env.PAGERDUTY_ROUTING_KEY, anomaly));
  }

  await Promise.all(deliveries);
  return new Response("ok", { status: 200 });
};`,
          },
        ],
        subsections: [
          {
            heading: "Why verify before parsing",
            paragraphs: [
              "`verifyWebhookSignature` checks the HMAC-SHA256 digest in constant time against the exact raw string Anomalisa signed. Re-serializing parsed JSON can change whitespace or key order and break signature verification.",
            ],
          },
        ],
      },
      {
        heading: "3. Enable automated GitHub issue investigation",
        paragraphs: [
          "In `/app`, connect a GitHub repository and token to your project. Every alert email includes a one-click Create GitHub issue link (`/investigate`) prefilled with the anomaly summary, recent hourly counts, and an investigation prompt.",
        ],
        bullets: [
          "On Pro, Anomalisa also evaluates incoming alerts automatically and opens a GitHub issue when the alert reflects an error spike, a complete drop to `actual = 0` on a core healthy event, or a statistically significant `conversionDrop`.",
          "Healthy usage spikes, partial off-peak drops (`actual > 0`), and expected rate-limit/guardrail events are skipped automatically.",
          "Issues are deduplicated against any GitHub issue opened for the same incident in the last 24 hours, and opened issue links appear directly inside your alert email.",
        ],
      },
      {
        heading: "4. Test your alert pipeline",
        paragraphs: [
          "Click Send test webhook in `/app` to send a sample anomaly to your Slack, Discord, or custom webhook URL and confirm the detected format and HTTP status immediately, or call `getAnomalies` with your project owner session `authToken` (`Authorization: Bearer <authToken>`) from your deployment pipeline.",
        ],
        codes: [
          {
            label: "scripts/verifyAlerts.ts",
            content: `import { getAnomalies } from "anomalisa";

const token = process.env.ANOMALISA_TOKEN ?? "";
const authToken = process.env.ANOMALISA_AUTH_TOKEN ?? "";
const { anomalies } = await getAnomalies({ token, authToken });
console.log(\`Found \${anomalies.length} stored anomalies\`);`,
          },
        ],
      },
    ],
  },
  {
    slug: "silent-conversion-drop-alerts",
    title:
      "Why error trackers miss silent signup and checkout drops (and how to alert on missing events)",
    shortTitle: "Silent signup & checkout drops",
    description:
      "Learn why exception trackers stay green when signups or checkouts fall to zero, and how hourly Welford + Poisson baselines and conversionDrop catch silent regressions in TypeScript.",
    category: "Silent failures",
    calculatorMode: "conversion",
    datePublished: "2026-12-30",
    intro: [
      "Your error tracker only wakes you up when code throws an unhandled exception or returns HTTP 500. Yet some of the most expensive production regressions produce zero exceptions: a broken OAuth redirect, an overly strict form validator, an expired third-party API key handled gracefully as 4xx, or a Stripe price mismatch.",
      "Everything in your monitoring dashboard looks green while `signup_completed` and `checkout_completed` quietly fall to zero. Catching silent failures requires alerting on missing positive events, not just loud crashes.",
    ],
    sections: [
      {
        heading: "1. Why exception trackers stay green during broken funnels",
        paragraphs: [
          "Traditional APM and error monitoring instruments failures you did not catch. Modern apps handle most third-party and validation failures gracefully so users see a friendly message instead of a stack trace.",
        ],
        bullets: [
          "Frontend form bugs or disabled submit buttons prevent requests from ever reaching your backend, leaving server logs completely quiet.",
          "Broken webhook secrets or misconfigured redirect URLs return clean 400 or 302 responses rather than 500s.",
          "A marketing surge can hide a partial checkout failure: total checkouts stay flat while the percentage of visitors who finish checkout drops in half.",
        ],
      },
      {
        heading:
          "2. How hourly baselines and Poisson checks catch missing events",
        paragraphs: [
          "Instead of waiting for stack traces, report positive business completions like `signup_completed` and `checkout_completed`. Anomalisa aggregates events into hourly UTC buckets and detects missing volume across two complementary layers.",
        ],
        bullets: [
          "Hourly count drops (`totalCount` and `percentageDrop`): when variance is near-Poisson, Anomalisa runs a two-sided Poisson tail test (`p < 1e-3`), switching to `3 sigma` when overdispersed. Empty-bucket cron checks also run rolling `2h`, `6h`, and `24h` `percentageDrop` comparisons against the prior 3 to 6 days (`z >= 2.5`).",
          "Cross-event funnel drops (`conversionDrop`): when you pass a non-PII `userId` on both `signup_started` and `signup_completed`, Anomalisa automatically learns the baseline conversion rate over 14 days and alerts when a rolling 2 to 4 day window drops by at least `8` percentage points and `10%` relative (`z <= -3.0`), adjusting for day-to-day overdispersion and repeat-user clustering.",
          "Name positive funnel events without words like `error`, `fail`, or `exception`, because Anomalisa intentionally skips `percentageDrop` and `conversionDrop` on error-named events.",
        ],
      },
      {
        heading: "3. Instrument signup and checkout steps in TypeScript",
        paragraphs: [
          "Wrap your key transitions with `sendEvent` using a consistent, opaque `userId` (never raw email addresses or PII). You can also inspect detected drops programmatically with `getAnomalies` using your project owner session `authToken` (`Authorization: Bearer <authToken>`).",
        ],
        codes: [
          {
            label: "src/funnelEvents.ts",
            content: `import { getAnomalies, sendEvent } from "anomalisa";

const token = process.env.ANOMALISA_TOKEN ?? "";

const trackFunnel = (eventName: string, userId: string) =>
  token
    ? sendEvent({ token, eventName, userId }).catch(() => {})
    : Promise.resolve();

export const onSignupStarted = (userId: string) =>
  trackFunnel("signup_started", userId);

export const onSignupCompleted = (userId: string) =>
  trackFunnel("signup_completed", userId);

export const onCheckoutStarted = (userId: string) =>
  trackFunnel("checkout_started", userId);

export const onCheckoutCompleted = (userId: string) =>
  trackFunnel("checkout_completed", userId);

export const fetchSilentDrops = async (authToken: string) => {
  const { anomalies } = await getAnomalies({ token, authToken });
  return anomalies.filter(
    (item) =>
      item.metric === "conversionDrop" || item.metric === "percentageDrop",
  );
};`,
          },
        ],
      },
      {
        heading: "4. Sanity-check your own funnel math before shipping",
        paragraphs: [
          "Before wiring alerts, paste two weeks of daily `exposures,conversions` rows into the [conversion-drop calculator](/calculator?mode=conversion) to see how two-way dispersion compares against a naive binomial z-test on your actual traffic.",
        ],
      },
    ],
  },
  {
    slug: "lightweight-anomaly-detection-without-prometheus",
    title:
      "Lightweight event anomaly alerts without Prometheus, Grafana, or static thresholds",
    shortTitle: "Anomaly alerts without Prometheus",
    description:
      "Alert on traffic drops, error spikes, and per-user abuse without operating Prometheus, Alertmanager, Grafana, or brittle static thresholds using Welford + Poisson baselines in TypeScript.",
    category: "Zero-config alerting",
    calculatorMode: "counts",
    datePublished: "2026-12-30",
    intro: [
      "Prometheus, Alertmanager, and Grafana are great when you have a dedicated infrastructure team monitoring cluster CPU, memory, and p99 latency histograms. For solo founders and small product teams who just want an email when signups stop or 5xx errors spike, maintaining a time-series stack and hand-tuned PromQL rules is heavy overhead.",
      "Static thresholds are even worse: `rate(signups[1h]) < 10` wakes you up every Sunday at 3am, and once your app grows 5x, the same threshold stops firing when half your checkout flow breaks.",
    ],
    sections: [
      {
        heading: "1. Why static thresholds fail on real product traffic",
        paragraphs: [
          "Product event streams are non-stationary. Traffic rises after launches, dips overnight, and shifts on weekends. Every hand-picked threshold eventually drifts into alert fatigue or silent blind spots.",
        ],
        bullets: [
          "Fixed upper bounds page constantly after normal growth, training teams to mute alert channels.",
          "Fixed lower bounds miss 60% drops during peak hours because the threshold was lowered to stay quiet overnight.",
          "Maintaining separate scrape targets, retention disks, dashboards, and PromQL expressions steals hours from shipping product.",
        ],
      },
      {
        heading: "2. How Welford + Poisson adapts automatically",
        paragraphs: [
          "Anomalisa replaces metric servers and static alert rules with a single HTTP endpoint and decaying online statistics (`statsDecay = 0.98`, `minDataPoints = 3`, `minColdStartCount = 5`).",
        ],
        bullets: [
          "Hourly seasonality (`byHour:<HH>`): tracks separate baselines for each hour of the UTC day so predictable daytime peaks do not trigger false `totalCount` or `percentageSpike` alerts.",
          "Adaptive dispersion: uses an exact two-sided Poisson tail test (`p < 1e-3`) for steady count streams and switches automatically to `3 sigma` Welford bounds when traffic is naturally bursty (`stdDev > max(1, sqrt(mean))`).",
          "Built-in abuse and funnel coverage: tracks `userSpike` (`> 3.5 sigma` per-user max), rolling `2h`/`6h`/`24h` `percentageDrop`, and daily `conversionDrop` without writing a single query.",
          "48-hour directional cooldown: suppresses duplicate emails for the same ongoing incident unless severity escalates by more than 2x.",
        ],
      },
      {
        heading: "3. Drop-in TypeScript setup in under five minutes",
        paragraphs: [
          "Install the zero-dependency `anomalisa` package, send low-cardinality events with `sendEvent`, or coalesce busy endpoints with `createEventBatcher` and `sendEvents`. Query stored anomalies or hourly counts anytime with `getAnomalies` and `getEventCounts` using your project owner session `authToken`.",
        ],
        codes: [
          {
            label: "src/monitoring.ts",
            content: `import {
  createEventBatcher,
  getAnomalies,
  getEventCounts,
  sendEvent,
} from "anomalisa";

const token = process.env.ANOMALISA_TOKEN ?? "";

export const batcher = createEventBatcher({
  token,
  flushIntervalMs: 10_000,
  maxBatchSize: 100,
  maxPendingEvents: 500,
});

export const trackRequest = (userId?: string) => {
  if (!token) return;
  batcher.record("api_request", userId);
};

export const trackCriticalError = (userId?: string) =>
  token
    ? sendEvent({
      token,
      eventName: "api_5xx",
      ...(userId ? { userId } : {}),
    }).catch(() => {})
    : Promise.resolve();

export const loadStatusSnapshot = async (authToken: string) => {
  const [{ anomalies }, { events }] = await Promise.all([
    getAnomalies({ token, authToken }),
    getEventCounts({ token, authToken }),
  ]);
  return { anomalyCount: anomalies.length, trackedEvents: Object.keys(events) };
};`,
          },
        ],
      },
      {
        heading: "4. When to keep Prometheus vs. use lightweight event alerts",
        paragraphs: [
          "Keep Prometheus or OpenTelemetry when you need high-resolution host telemetry, container CPU/memory graphs, or distributed traces. Pair or replace custom business-metric PromQL alerts with Anomalisa when you want zero-config email and webhook notifications on event counts and funnels. You can test your own hourly counts immediately in the [anomaly calculator](/calculator?mode=counts).",
        ],
      },
    ],
  },
  {
    slug: "welford-poisson-anomaly-detection-typescript",
    title:
      "Welford's algorithm and Poisson tail checks for hourly event streams in TypeScript",
    shortTitle: "Welford & Poisson in TypeScript",
    description:
      "Walkthrough of decaying Welford online mean and variance, log-space Poisson tail p-values, overdispersion fallback, and low-volume guards for hourly event streams in TypeScript.",
    category: "Detection math",
    calculatorMode: "counts",
    datePublished: "2026-12-30",
    intro: [
      "Detecting anomalies in hourly event counts sounds simple until you hit real production edge cases: storing long rolling histories gets expensive, normal z-scores misfire on low discrete counts, and pure Poisson models over-alert when traffic is bursty.",
      "This guide walks through the exact online math Anomalisa runs on hourly UTC buckets (`YYYY-MM-DDTHH`): exponentially decayed Welford statistics, a variance-ratio switch between exact Poisson tail checks and `3 sigma`, and practical low-volume guards. For the original architectural deep dive and edge-storage backstory, read [Anomaly Detection with Welford's Algorithm and KV](https://uriv.me/blog/anomaly-detection-with-welford-and-kv).",
    ],
    sections: [
      {
        heading: "1. Decaying Welford online mean and variance in O(1) memory",
        paragraphs: [
          "Welford's online algorithm updates a running mean and sum of squared deviations (`m2`) in a single pass with three numbers (`mean`, `m2`, `n`) and avoids catastrophic floating-point cancellation. Applying an exponential decay (`statsDecay = 0.98`) lets the baseline adapt smoothly as traffic grows while keeping memory constant per event.",
        ],
        bullets: [
          "Effective sample size decays each hour: `n_next = n * decay + 1` (converging around `1 / (1 - 0.98) = 50` effective hours).",
          "Mean update: `delta = x - mean`, `mean_next = mean + delta / n_next`.",
          "Variance accumulator update: `delta2 = x - mean_next`, `m2_next = m2 * decay + delta * delta2`, with sample standard deviation `stdDev = sqrt(m2 / (n - 1))` for `n >= 2`.",
        ],
      },
      {
        heading: "2. Choosing between Poisson tail p-values and 3 sigma",
        paragraphs: [
          "A Gaussian `3 sigma` check breaks down on low-count events because counts are discrete, non-negative, and right-skewed. Conversely, a pure Poisson model assumes `variance = mean` (`stdDev = sqrt(mean)`), which causes false alarms on bursty human traffic where variance exceeds the mean.",
        ],
        bullets: [
          "Overdispersion gate: compute `overdispersed = stdDev > max(1, sqrt(mean))`.",
          "When near-Poisson (`!overdispersed`): evaluate the exact two-sided Poisson tail probability in log space using Lanczos `lnGamma` and `logSumExp` so large counts never overflow `k!`, and flag when `p < 1e-3`.",
          "When overdispersed (`overdispersed`): fall back to `|count - mean| / stdDev > 3` (`zScoreThreshold = 3`) so naturally bursty events widen their own envelope.",
        ],
      },
      {
        heading: "3. Low-volume and cold-start guards",
        paragraphs: [
          "Without explicit low-volume guards, an event that normally fires `0.1` times per hour would page on a single occurrence. Anomalisa applies narrow statistical guardrails before raising a `totalCount` alert:",
        ],
        bullets: [
          "Warm-up (`minDataPoints = 3`): wait for 3 hourly observations before normal detection, except for cold-start bursts where prior mean is `0` and `count >= 5` (`minColdStartCount = 5`).",
          "Single-event suppression: never alert when `0 < count < 2`.",
          "Rare-event floor: when `0 < mean < 1`, require `count >= 5` before flagging.",
          "Minimum Poisson magnitude: when `mean >= 1`, require `|count - mean| >= 10` for Poisson alerts so small integer fluctuations do not page.",
        ],
      },
      {
        heading: "4. TypeScript implementation walkthrough",
        paragraphs: [
          "Here is a compact, pure TypeScript implementation of the decaying Welford update, log-space Poisson PMF, and overdispersion switch. You can experiment with these exact equations interactively in the [event-count anomaly calculator](/calculator?mode=counts).",
        ],
        codes: [
          {
            label: "src/welfordPoisson.ts",
            content: `export type WelfordState = {
  mean: number;
  m2: number;
  n: number;
};

export const updateWelford = (
  state: WelfordState,
  value: number,
  decay: number,
): WelfordState => {
  const n = state.n * decay + 1;
  const delta = value - state.mean;
  const mean = state.mean + delta / n;
  const delta2 = value - mean;
  const m2 = state.m2 * decay + delta * delta2;
  return { mean, m2, n };
};

export const welfordStdDev = ({ m2, n }: WelfordState): number =>
  n < 2 ? 0 : Math.sqrt(Math.max(0, m2 / (n - 1)));

export const isOverdispersed = (state: WelfordState): boolean =>
  welfordStdDev(state) > Math.max(1, Math.sqrt(Math.max(0, state.mean)));

const lanczos = [
  676.5203681218851,
  -1259.1392167224028,
  771.32342877765313,
  -176.61502916214059,
  12.507343278686905,
  -0.13857109526572012,
  9.9843695780195716e-6,
  1.5056327351493116e-7,
];

const lnGamma = (x: number): number => {
  const z = x - 1;
  const sum = lanczos.reduce(
    (acc, coeff, idx) => acc + coeff / (z + idx + 1),
    0.99999999999980993,
  );
  const t = z + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t +
    Math.log(sum);
};

export const lnPoissonPmf = (k: number, lambda: number): number =>
  lambda <= 0
    ? k === 0 ? 0 : -Infinity
    : k * Math.log(lambda) - lambda - lnGamma(k + 1);`,
          },
        ],
        subsections: [
          {
            heading: "Running this in production without building the pipeline",
            paragraphs: [
              "If you would rather not operate hourly bucket storage, empty-bucket drop crons, hour-of-day seasonality, and 48-hour alert cooldowns yourself, send events directly with `anomalisa` and inspect buckets anytime with `getEventCounts` (passing your owner session `authToken`).",
            ],
            codes: [
              {
                label: "src/streamCheck.ts",
                content: `import { getEventCounts, sendEvent } from "anomalisa";

const token = process.env.ANOMALISA_TOKEN ?? "";

export const emitAndInspect = async (authToken: string) => {
  await sendEvent({ token, eventName: "job_completed" });
  const { events } = await getEventCounts({ token, authToken });
  return events.job_completed ?? [];
};`,
              },
            ],
          },
        ],
      },
    ],
  },
  {
    slug: "api-abuse-retry-loop-detection",
    title:
      "Catch single-user API abuse, scraping bursts, and retry loops with per-user anomaly alerts",
    shortTitle: "API abuse & retry loops",
    description:
      "Detect single-account scraping bursts, credential abuse, and runaway client retry loops using Anomalisa's per-user userSpike baseline without noisy global thresholds.",
    category: "Abuse & reliability",
    calculatorMode: "counts",
    datePublished: guidesLastmod,
    intro: [
      "A single buggy mobile client stuck in a retry loop or one compromised API key scraping your search endpoint rarely moves your global request chart enough to trip a static traffic alarm. By the time aggregate volume looks unusual, that one actor has already burned through your database connections or third-party AI quota.",
      "Passing an opaque `userId` to `sendEvent` unlocks Anomalisa's `userSpike` detector automatically. Instead of guessing static per-user rate limits for every endpoint, Anomalisa learns the normal hourly maximum per user and alerts you when one account breaks far above it.",
    ],
    sections: [
      {
        heading: "1. Why global traffic thresholds miss single-user abuse",
        paragraphs: [
          "Aggregate request counters blend thousands of normal users together. If your API handles 4,000 requests per hour and one runaway integration starts hammering an expensive export route 120 times per hour, total traffic only rises by 3%.",
        ],
        bullets: [
          "Raising global thresholds to survive normal daytime traffic hides targeted scraping, token abuse, and broken webhook retry loops.",
          "Hardcoding static per-user caps requires maintaining separate rules for every endpoint and breaks whenever power users grow.",
          "Tracking per-user maxima statistically catches both malicious scrapers and accidental `useEffect` or queue retry loops on the first bad hour.",
        ],
      },
      {
        heading: "2. How per-user userSpike detection works",
        paragraphs: [
          "Whenever you include `userId` on an event, Anomalisa tracks per-user hourly counts alongside the event total and updates a decaying Welford baseline (`statsDecay = 0.98`, `minDataPoints = 3`) over the highest single-user count seen each hour.",
        ],
        bullets: [
          "Triggers `userSpike` when any single user exceeds the per-user hourly max baseline by more than `3.5 sigma`.",
          "Applies low-volume guards so tiny blips never page: requires `count >= 3`, and requires `count >= 5` when the historical hourly max mean is between `0` and `1`.",
          "Identifies the offending opaque `userId` directly in the anomaly record and alert email so you can inspect or throttle that account immediately.",
        ],
      },
      {
        heading: "3. Instrument sensitive routes and inspect userSpike alerts",
        paragraphs: [
          "Attach an opaque account ID, API key ID, or hashed tenant identifier as `userId` on high-cost endpoints (never raw emails or IP addresses). Use `createEventBatcher` on busy API servers to coalesce counts per `(eventName, userId)` in memory, or `sendEvent` directly for lower-volume routes.",
        ],
        codes: [
          {
            label: "src/abuseMonitor.ts",
            content:
              `import { createEventBatcher, getAnomalies, sendEvent } from "anomalisa";

const token = process.env.ANOMALISA_TOKEN ?? "";

export const apiBatcher = createEventBatcher({
  token,
  flushIntervalMs: 10_000,
  maxBatchSize: 100,
  maxPendingEvents: 500,
});

export const recordSearchQuery = (accountId: string) => {
  if (!token) return;
  apiBatcher.record("search_executed", accountId);
};

export const recordRateLimitHit = (accountId: string) =>
  token
    ? sendEvent({
      token,
      eventName: "api_rate_limited",
      userId: accountId,
    }).catch(() => {})
    : Promise.resolve();

export const listUserSpikeAlerts = async (authToken: string) => {
  const { anomalies } = await getAnomalies({ token, authToken });
  return anomalies.filter((item) => item.metric === "userSpike");
};`,
          },
        ],
        subsections: [
          {
            heading: "Which events pair best with userId",
            bullets: [
              "`search_executed`, `report_exported`, and `ai_completion_requested` to catch scraping and runaway quota burn.",
              "`auth_failed` and `api_rate_limited` with an opaque key or session hash to spot credential stuffing and broken retry clients.",
              "Keep `eventName` low-cardinality and test how your hourly counts behave against Welford + Poisson bounds in the [event-count anomaly calculator](/calculator?mode=counts).",
            ],
          },
        ],
      },
    ],
  },
  {
    slug: "vercel-serverless-event-monitoring",
    title:
      "Monitor Vercel serverless functions, webhooks, and API routes without dropping telemetry",
    shortTitle: "Vercel serverless functions",
    description:
      "Use waitUntil and non-blocking batching in Vercel serverless Node and TypeScript functions so cold starts or early freezes never drop signup, webhook, or API route alerts.",
    category: "Serverless functions",
    calculatorMode: "counts",
    datePublished: guidesLastmod,
    intro: [
      "Serverless functions freeze execution the moment they return an HTTP response. If you call `sendEvent` as a bare fire-and-forget promise in a Vercel Function, the runtime can suspend the container before the outbound POST finishes, silently dropping telemetry during traffic bursts or cold starts.",
      "Wrapping `sendEvent` or `sendEvents` in `waitUntil` from `@vercel/functions` keeps responses fast while guaranteeing that Anomalisa receives every signup, webhook, and route event before the invocation shuts down.",
    ],
    sections: [
      {
        heading: "1. Install anomalisa and @vercel/functions",
        paragraphs: [
          "`anomalisa` ships zero runtime dependencies and uses standard `fetch`. Store your project token from `/app` as `ANOMALISA_TOKEN` in your Vercel project environment variables.",
        ],
        codes: [
          {
            label: "Terminal",
            content: `npm i anomalisa @vercel/functions`,
          },
        ],
      },
      {
        heading: "2. Send non-blocking events with waitUntil",
        paragraphs: [
          "Pass the `sendEvent` promise to `waitUntil` and attach `.catch(() => {})` so a transient network blip never fails a user request or leaves an unhandled rejection. The SDK retries failed POSTs up to 2 times with a 500ms initial backoff and a 5-second per-attempt timeout.",
        ],
        codes: [
          {
            label: "api/signup.ts",
            content: `import { waitUntil } from "@vercel/functions";
import { sendEvent } from "anomalisa";

const token = process.env.ANOMALISA_TOKEN ?? "";

const trackInBackground = (eventName: string, userId?: string) => {
  if (!token) return;
  waitUntil(
    sendEvent({
      token,
      eventName,
      ...(userId ? { userId } : {}),
    }).catch(() => {}),
  );
};

export const POST = async (request: Request): Promise<Response> => {
  const { userId } = await request.json();
  trackInBackground("signup_started", userId);

  const created = await createAccount(userId);
  if (!created.ok) {
    trackInBackground("signup_failed", userId);
    return Response.json({ error: "Signup failed" }, { status: 500 });
  }

  trackInBackground("signup_completed", userId);
  return Response.json({ ok: true }, { status: 201 });
};`,
          },
        ],
        subsections: [
          {
            heading: "Batch multiple events per invocation with sendEvents",
            paragraphs: [
              "Avoid long-lived interval timers inside short-lived serverless functions. When a webhook handler or API route produces several events in one invocation, send them in a single `sendEvents` call inside `waitUntil` so every event flushes cleanly before the function freezes.",
            ],
            codes: [
              {
                label: "api/webhooks/billing.ts",
                content: `import { waitUntil } from "@vercel/functions";
import { sendEvents } from "anomalisa";

const token = process.env.ANOMALISA_TOKEN ?? "";

export const POST = async (request: Request): Promise<Response> => {
  const accountId = request.headers.get("x-account-id") ?? undefined;
  const ok = await processBillingWebhook(await request.text());

  if (token) {
    waitUntil(
      sendEvents({
        token,
        events: ok
          ? [
            { eventName: "webhook_received", userId: accountId },
            { eventName: "invoice_paid", userId: accountId },
          ]
          : [
            { eventName: "webhook_received", userId: accountId },
            { eventName: "webhook_failed", userId: accountId },
          ],
      }).catch(() => {}),
    );
  }

  return new Response(ok ? "ok" : "error", { status: ok ? 200 : 500 });
};`,
              },
            ],
          },
        ],
      },
      {
        heading: "3. Catch silent route drops and verify buckets",
        paragraphs: [
          "Once your serverless routes report positive completions like `signup_completed` and `webhook_received`, Anomalisa's hourly empty-bucket checks run `percentageDrop` across rolling `2h`, `6h`, and `24h` windows alongside Welford + Poisson `totalCount` checks. If a bad Vercel deployment breaks routing, middleware, or environment variables, you get emailed even when zero exceptions are logged.",
        ],
        codes: [
          {
            label: "scripts/checkServerlessCounts.ts",
            content: `import { getAnomalies, getEventCounts } from "anomalisa";

const token = process.env.ANOMALISA_TOKEN ?? "";
const authToken = process.env.ANOMALISA_AUTH_TOKEN ?? "";

const [{ anomalies }, { events }] = await Promise.all([
  getAnomalies({ token, authToken }),
  getEventCounts({ token, authToken }),
]);

console.log({
  anomalies: anomalies.length,
  signupBuckets: (events.signup_completed ?? []).slice(-6),
});`,
          },
        ],
        bullets: [
          "Use Next.js `after()` from `next/server` in Next.js 15+ App Router routes, or `waitUntil` from `@vercel/functions` in standalone Vercel Functions.",
          "Preview how hourly drop and spike thresholds react to your route volume in the [event-count anomaly calculator](/calculator?mode=counts).",
        ],
      },
    ],
  },
  {
    slug: "error-tracking-vs-business-event-anomaly-alerts",
    title:
      "Error tracking vs. business-event anomaly alerts: closing the silent-failure blind spot",
    shortTitle: "Error tracking vs. event alerts",
    description:
      "Compare exception tracking against Welford/Poisson business-event anomaly monitoring to see why error dashboards stay green when signups, OAuth callbacks, or checkouts drop to zero.",
    category: "Silent failures",
    calculatorMode: "conversion",
    datePublished: guidesLastmod,
    intro: [
      "Error tracking tools are built to capture loud failures: uncaught exceptions, rejected promises, and HTTP 500 stack traces. They are essential for debugging crashes, but they have a fundamental blind spot: they cannot alert you about events that never happened.",
      "When an OAuth redirect URI breaks after a domain change, a form validation rule rejects valid inputs with HTTP 400, or a billing webhook secret expires, your error tracker stays completely green while signups and checkouts drop to zero. Pairing exception monitoring with statistical business-event anomaly alerts closes that gap.",
    ],
    sections: [
      {
        heading: "1. What error tracking catches vs. what it misses",
        paragraphs: [
          "Most production revenue leaks look like normal handled responses to an exception monitor. Comparing both signals makes the blind spot obvious:",
        ],
        bullets: [
          "Error tracking catches: uncaught TypeScript exceptions, database connection crashes, HTTP 500 spikes, and client runtime throws.",
          "Error tracking misses: OAuth callback loops returning 302, expired third-party API tokens handled with a graceful fallback, disabled submit buttons, stalled background workers, and checkout conversion drops caused by a misconfigured price or feature flag.",
          "Business-event anomaly alerts catch: missing positive completions (`signup_completed`, `oauth_completed`, `checkout_completed`), silent rolling drops over `2h`/`6h`/`24h`, and funnel conversion collapses even when traffic is growing.",
        ],
      },
      {
        heading: "2. How Welford/Poisson and conversionDrop close the gap",
        paragraphs: [
          "Anomalisa tracks positive outcome events in hourly UTC buckets with decaying Welford baselines (`statsDecay = 0.98`) and two complementary layers:",
        ],
        bullets: [
          "Volume layer (`totalCount` and `percentageDrop`): runs exact two-sided Poisson tail checks (`p < 1e-3`) for steady counts, switches to `3 sigma` when overdispersed, and checks rolling `2h`, `6h`, and `24h` drops against the prior 3 to 6 days so silent outages alert even when `actual = 0`.",
          "Funnel layer (`conversionDrop`): automatically pairs coupled daily user events such as `oauth_started -> oauth_completed` or `checkout_started -> checkout_completed` when both include an opaque `userId`. Alerts require at least an 8 percentage-point absolute and 10% relative drop (`z <= -3.0`) with day-level dispersion and repeat-user clustering so sticky users do not cause false alarms.",
          "Client crash layer (`captureClientErrors`): listens to browser `error` and `unhandledrejection` events while filtering extensions, bots, and aborted fetches so you still catch frontend breakages in the same stream.",
        ],
      },
      {
        heading: "3. Pair browser error capture with business-event funnels",
        paragraphs: [
          "Keep your existing stack-trace workflow for debugging crashes, and add a thin business-event layer on your critical user transitions. You can inspect both client error spikes and conversion drops via `/app` or `getAnomalies` using your owner session `authToken`.",
        ],
        codes: [
          {
            label: "src/pairedMonitoring.ts",
            content:
              `import { captureClientErrors, getAnomalies, sendEvent } from "anomalisa";

const token = process.env.ANOMALISA_TOKEN ?? "";

export const initBrowserErrors = (userId?: string) => {
  if (!token) return;
  captureClientErrors({ token, ...(userId ? { userId } : {}) });
};

export const trackOAuthStart = (userId: string) =>
  token
    ? sendEvent({ token, eventName: "oauth_started", userId }).catch(() => {})
    : Promise.resolve();

export const trackOAuthComplete = (userId: string) =>
  token
    ? sendEvent({ token, eventName: "oauth_completed", userId }).catch(() => {})
    : Promise.resolve();

export const fetchBusinessAndErrorAlerts = async (authToken: string) => {
  const { anomalies } = await getAnomalies({ token, authToken });
  return {
    funnelDrops: anomalies.filter((item) => item.metric === "conversionDrop"),
    silentVolumeDrops: anomalies.filter(
      (item) => item.metric === "percentageDrop",
    ),
    clientErrorSpikes: anomalies.filter((item) =>
      item.eventName === "client_error" ||
      item.eventName === "unhandled_rejection"
    ),
  };
};`,
          },
        ],
      },
      {
        heading: "4. Test your funnel sensitivity before deploying",
        paragraphs: [
          "Paste two weeks of daily `exposures,conversions` data from your signup, OAuth, or checkout flow into the [conversion-drop calculator](/calculator?mode=conversion) to see how two-way dispersion separates real conversion regressions from normal repeat-user variance.",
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
    .code-pre-wrap { position: relative; }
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
      padding: 1rem 4.75rem 1rem 1.15rem;
      overflow-x: auto;
      font-family: "SF Mono", "Fira Code", ui-monospace, monospace;
      font-size: 0.82rem;
      line-height: 1.6;
      color: #d4dce6;
    }
    .code-label + .code-pre-wrap pre.code-block { border-radius: 0 0 8px 8px; }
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
    .btn-copy-code {
      position: absolute;
      top: 0.65rem;
      right: 0.65rem;
      background: #1a1a1f;
      color: #b4b4bd;
      border: 1px solid #2c2c34;
      border-radius: 5px;
      padding: 0.25rem 0.6rem;
      font-size: 0.75rem;
      font-family: inherit;
      cursor: pointer;
      transition: background 0.15s, color 0.15s, border-color 0.15s;
    }
    .btn-copy-code:hover {
      background: #24242b;
      color: #fff;
      border-color: #3f3f46;
    }
    .btn-copy-code:focus-visible {
      outline: 2px solid #7eb8ff;
      outline-offset: 2px;
    }
    .btn-copy-code[data-copied="true"] {
      color: #6ee7b7;
      border-color: rgba(16, 185, 129, 0.45);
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

const renderRichLink = (_match: string, label: string, href: string) =>
  href.startsWith("https://")
    ? `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`
    : `<a href="${href}">${label}</a>`;

const renderRichText = (text: string) =>
  escapeHtml(text)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\[([^\]]+)\]\(((?:https:\/\/|\/)[^\s)]+)\)/g, renderRichLink);

const renderCode = (code: CodeBlock) =>
  `<div class="code-wrap">${
    code.label ? `<div class="code-label">${escapeHtml(code.label)}</div>` : ""
  }<div class="code-pre-wrap"><pre class="code-block" tabindex="0"><code>${
    escapeHtml(code.content)
  }</code></pre><button type="button" class="btn-copy-code" aria-label="${
    escapeHtml(
      code.label ? `Copy ${code.label} code snippet` : "Copy code snippet",
    )
  }" data-code-label="${
    escapeHtml(code.label ?? "")
  }">Copy</button></div></div>`;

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

type OrganizationJsonLd = {
  "@type": "Organization";
  name: string;
  url: string;
};

type TechArticleJsonLd = {
  "@context": typeof schemaContext;
  "@type": "TechArticle";
  headline: string;
  description: string;
  url: string;
  image: string;
  datePublished: string;
  author: OrganizationJsonLd;
  publisher: OrganizationJsonLd;
};

type BreadcrumbItemJsonLd = {
  "@type": "ListItem";
  position: number;
  name: string;
  item: string;
};

type BreadcrumbListJsonLd = {
  "@context": typeof schemaContext;
  "@type": "BreadcrumbList";
  itemListElement: BreadcrumbItemJsonLd[];
};

type GuideListItemJsonLd = {
  "@type": "ListItem";
  position: number;
  name: string;
  url: string;
};

type CollectionPageJsonLd = {
  "@context": typeof schemaContext;
  "@type": "CollectionPage";
  name: string;
  description: string;
  url: string;
  mainEntity: {
    "@type": "ItemList";
    numberOfItems: number;
    itemListElement: GuideListItemJsonLd[];
  };
};

type JsonLdBlock =
  | TechArticleJsonLd
  | BreadcrumbListJsonLd
  | CollectionPageJsonLd;

const orgEntity: OrganizationJsonLd = {
  "@type": "Organization",
  name: "Anomalisa",
  url: siteOrigin,
};

const guideAppHref = (cta: string, slug?: string) =>
  slug
    ? `/app?from=guide&slug=${encodeURIComponent(slug)}&cta=${
      encodeURIComponent(cta)
    }`
    : `/app?from=guides&cta=${encodeURIComponent(cta)}`;

const renderGuideCtaScript = (slug?: string) => {
  const surface = slug ? "guide" : "guides";
  const slugProp = slug ? `\n          slug: ${JSON.stringify(slug)},` : "";
  return `<script>
    document.querySelectorAll("[data-guide-cta]").forEach((link) => {
      link.addEventListener("click", () => {
        const href = link.getAttribute("href") ?? "";
        const cta = link.dataset.guideCta ?? href;
        window.posthog?.capture("cta_clicked", {
          surface: ${JSON.stringify(surface)},
          page: ${JSON.stringify(surface)},${slugProp}
          cta,
          target: cta,
          href,
          path: window.location.pathname,
        });
      });
    });
    document.querySelectorAll(".btn-copy-code").forEach((btn, index) => {
      btn.addEventListener("click", async () => {
        const codeEl = btn.parentElement?.querySelector("code");
        const text = (codeEl?.textContent ?? "").trim();
        if (!text) return;
        try {
          await navigator.clipboard.writeText(text);
          btn.textContent = "Copied";
          btn.dataset.copied = "true";
          window.posthog?.capture("guide_snippet_copied", {
            label: btn.dataset.codeLabel ?? "",
            index,
            path: window.location.pathname,
          });
          clearTimeout(Number(btn.dataset.copyTimer || 0));
          btn.dataset.copyTimer = String(
            setTimeout(() => {
              if (btn.isConnected) {
                btn.textContent = "Copy";
                delete btn.dataset.copied;
              }
            }, 1500),
          );
        } catch {
          // Ignore clipboard permission errors.
        }
      });
    });
    </script>`;
};

const renderCtaBox = ({
  heading,
  description,
  appHref,
  calculatorHref,
}: {
  heading: string;
  description: string;
  appHref: string;
  calculatorHref: string;
}) =>
  `      <section class="cta-box">
        <h2>${escapeHtml(heading)}</h2>
        <p>${renderRichText(description)}</p>
        <div class="cta-actions">
          <a class="btn btn-primary" href="${
    escapeHtml(appHref)
  }" data-guide-cta="app">Open dashboard</a>
          <a class="btn btn-secondary" href="${
    escapeHtml(calculatorHref)
  }" data-guide-cta="calculator">Try anomaly calculator</a>
          <a class="btn btn-secondary" href="/docs" data-guide-cta="docs">Read API docs</a>
        </div>
      </section>`;

const renderJsonLdBlocks = (blocks: JsonLdBlock[]) =>
  blocks
    .map(
      (block) =>
        `<script type="application/ld+json">${JSON.stringify(block)}</script>`,
    )
    .join("\n  ");

const renderShell = ({
  title,
  description,
  canonicalUrl,
  ogType,
  jsonLd = [],
  slug,
  body,
}: {
  title: string;
  description: string;
  canonicalUrl: string;
  ogType: "website" | "article";
  jsonLd?: JsonLdBlock[];
  slug?: string;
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
  <meta property="og:image" content="${ogImageUrl}" />
  <meta property="og:image:type" content="image/png" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content="${ogImageAlt}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtml(title)}" />
  <meta name="twitter:description" content="${escapeHtml(description)}" />
  <meta name="twitter:image" content="${ogImageUrl}" />
  <meta name="twitter:image:alt" content="${ogImageAlt}" />
  ${renderJsonLdBlocks(jsonLd)}
  ${posthogClientScript}
  <style>${guideStyles}</style>
</head>
<body>
  <div class="page">
    <header class="topbar">
      <div class="logo"><a href="/">anomalisa</a><span class="logo-sub">guides</span></div>
      <nav class="topnav" aria-label="Primary navigation">
        <a href="/">Home</a>
        <a href="/calculator">Calculator</a>
        <a href="/guides">Guides</a>
        <a href="/docs">Docs</a>
        <a href="${
    escapeHtml(guideAppHref("nav", slug))
  }" data-guide-cta="nav">Dashboard</a>
      </nav>
    </header>
    <main>
${body}
    </main>
    <footer class="footer">
      <span>anomalisa</span>
      <div class="footer-links">
        <a href="/">Home</a>
        <a href="/calculator">Calculator</a>
        <a href="/guides">Guides</a>
        <a href="/docs">Docs</a>
        <a href="${
    escapeHtml(guideAppHref("footer", slug))
  }" data-guide-cta="footer">Dashboard</a>
        <a href="/privacy">Privacy</a>
        <a href="/terms">Terms</a>
      </div>
    </footer>
  </div>
  ${renderGuideCtaScript(slug)}
</body>
</html>`;

const guideBySlug = new Map(guides.map((guide) => [guide.slug, guide]));

export const guideUrl = (slug: string) => `${siteOrigin}/guides/${slug}`;

export const renderGuideIndex = () => {
  const canonicalUrl = `${siteOrigin}/guides`;
  const title = "TypeScript integration guides | anomalisa";
  const description =
    "Practical guides for integrating Anomalisa with Cloudflare Workers, Next.js, Hono, Node.js, Express, Fastify, Stripe payments, cron jobs, and Slack, Discord, or PagerDuty webhooks.";
  const collectionJsonLd: CollectionPageJsonLd = {
    "@context": schemaContext,
    "@type": "CollectionPage",
    name: title,
    description,
    url: canonicalUrl,
    mainEntity: {
      "@type": "ItemList",
      numberOfItems: guides.length,
      itemListElement: guides.map((guide, index) => ({
        "@type": "ListItem",
        position: index + 1,
        name: guide.title,
        url: guideUrl(guide.slug),
      })),
    },
  };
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
    jsonLd: [collectionJsonLd],
    body: `      <div class="category">Integration guides</div>
      <h1>Anomalisa TypeScript guides</h1>
      <p>Short, practical setup guides for sending events, routing signed webhook alerts, and catching silent production drops across modern stacks.</p>
      <div class="guide-grid">
${cards}
      </div>
${
      renderCtaBox({
        heading: "Ready to monitor your first event stream?",
        description:
          "Create a free project for a token, send events with `sendEvent`, and get emailed when baselines break.",
        appHref: guideAppHref("app"),
        calculatorHref: "/calculator",
      })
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
  const articleJsonLd: TechArticleJsonLd = {
    "@context": schemaContext,
    "@type": "TechArticle",
    headline: guide.title,
    description: guide.description,
    url: canonicalUrl,
    image: ogImageUrl,
    datePublished: guide.datePublished,
    author: orgEntity,
    publisher: orgEntity,
  };
  const breadcrumbJsonLd: BreadcrumbListJsonLd = {
    "@context": schemaContext,
    "@type": "BreadcrumbList",
    itemListElement: [
      {
        "@type": "ListItem",
        position: 1,
        name: "Home",
        item: `${siteOrigin}/`,
      },
      {
        "@type": "ListItem",
        position: 2,
        name: "Guides",
        item: `${siteOrigin}/guides`,
      },
      {
        "@type": "ListItem",
        position: 3,
        name: guide.title,
        item: canonicalUrl,
      },
    ],
  };
  return renderShell({
    title,
    description: guide.description,
    canonicalUrl,
    ogType: "article",
    jsonLd: [articleJsonLd, breadcrumbJsonLd],
    slug: guide.slug,
    body: `      <div class="category">${escapeHtml(guide.category)}</div>
      <h1>${escapeHtml(guide.title)}</h1>
      ${guide.intro.map((p) => `<p>${renderRichText(p)}</p>`).join("\n")}
      ${guide.sections.map(renderSection).join("\n")}
${
      renderCtaBox({
        heading: "Start catching anomalies in minutes",
        description:
          "Get a project token from the dashboard, install `anomalisa`, and let decaying baselines handle the thresholds.",
        appHref: guideAppHref("app", guide.slug),
        calculatorHref: `/calculator?mode=${guide.calculatorMode}`,
      })
    }
      <section class="related">
        <h2>Related guides</h2>
        <div class="related-links">
${related}
        </div>
      </section>`,
  });
};
