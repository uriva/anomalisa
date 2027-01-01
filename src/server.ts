import { apiHandler, type ApiImplementation } from "@uri/typed-api";
import { isBotUserAgent } from "../mod.ts";
import { type Api, apiDefinition } from "./api.ts";
import {
  type Anomaly,
  checkAllEmptyBuckets,
  cleanExpiredData,
  drainOutgoingAlerts,
  enqueueOutgoingAlerts,
  type EventIncrement,
  getAnomalies,
  getEventCounts,
  getMaxUserCounts,
  recordAdminNotificationOnce,
  recordEvents,
} from "./anomaly.ts";
import {
  authenticateRequest,
  getInstantClientConfig,
  lookupProjectById,
  lookupProjectByToken,
  type ProjectWithOwner,
  renderAppHtml,
  withOwnedProject,
} from "./db.ts";
import {
  sendAdminNotification,
  sendAnomalyAlerts,
  sendQuotaNotification,
} from "./email.ts";
import { handleSetupSnippetRequest } from "./setupSnippet.ts";
import { handleTestAnomalyRequest } from "./testAnomaly.ts";
import { handleTestWebhookRequest } from "./testWebhook.ts";
import {
  alreadyProErrorName,
  createBillingPortalSession,
  createCheckoutSession,
  getBillingStatus,
  getProjectAlertSettings,
  handleProjectSettingsRequest,
  handleStripeWebhook,
  incrementAndCheckMonthlyQuota,
  makeQuotaExceededError,
  quotaExceededErrorName,
  resolveEffectivePlan,
  syncCheckoutSession,
} from "./billing.ts";
import {
  captureServerEvent,
  defaultPosthogHost,
  defaultPosthogKey,
} from "./analytics.ts";
import { checkAllConversionDrops } from "./conversionDrop.ts";
import { initTursoSchema, withScopedTurso } from "./turso.ts";
import { sendWebhook } from "./webhook.ts";
import { handleFeedback } from "./feedback.ts";
import { handleProjectGithubRequest } from "./github.ts";
import {
  handleInvestigate,
  handleInvestigatePost,
  type InvestigateResponse,
} from "./investigate.ts";
import { iconImageResponse, ogImageResponse } from "./og.ts";
import { centerPageStyles, escapeHtml, renderPage } from "./page.ts";
import {
  guides,
  guidesLastmod,
  guideUrl,
  renderGuideIndex,
  renderGuidePage,
  siteOrigin,
} from "./guides.ts";
import { calculatorUrl, renderCalculatorPage } from "./calculator.ts";

const resolveProject = async (token: string) => {
  const project = await lookupProjectByToken(token);
  if (!project) throw new Error("Invalid token");
  return project;
};

const lookupProjectName = (projectId: string) =>
  lookupProjectById(projectId)
    .then((project) => project?.name ?? "")
    .catch(() => "");

const logError = (label: string) => (err: unknown) =>
  console.error(`Failed to ${label}:`, err);

const maxAlertAgeMs = 24 * 60 * 60 * 1000;
const quickstartTestEventName = "quickstart_test";

const isSyntheticQuickstartEvent = ({ eventName }: EventIncrement) =>
  eventName === quickstartTestEventName;

const notifyFirstProjectEvent = async (
  project: ProjectWithOwner,
  events: EventIncrement[],
) => {
  const firstReal = events.find((e) => !isSyntheticQuickstartEvent(e));
  if (firstReal) {
    const isFirstEvent = await recordAdminNotificationOnce(
      `first_event:${project.id}`,
    ).catch(() => false);
    if (!isFirstEvent) return;
    await Promise.all([
      sendAdminNotification({
        subject:
          `[Anomalisa] First event received: ${project.name} (${project.owner.email})`,
        html: `<p>Project <strong>${escapeHtml(project.name)}</strong> (${
          escapeHtml(project.owner.email)
        }) received its very first event: <code>${
          escapeHtml(firstReal.eventName)
        }</code>.</p><p>Token: <code>${
          escapeHtml(project.token)
        }</code><br>User ID: <code>${
          escapeHtml(firstReal.userId ?? "none")
        }</code></p>`,
        text:
          `Project '${project.name}' (${project.owner.email}) received its very first event: '${firstReal.eventName}'. Token: ${project.token}, User ID: ${
            firstReal.userId ?? "none"
          }`,
      }).catch(logError("send first event admin notification")),
      captureServerEvent(project.owner.email, "first_event_received", {
        projectId: project.id,
        projectName: project.name,
        eventName: firstReal.eventName,
        userId: firstReal.userId,
      }),
    ]);
    return;
  }

  const firstTest = events.find(isSyntheticQuickstartEvent);
  if (!firstTest) return;
  const isFirstTestEvent = await recordAdminNotificationOnce(
    `first_test_event:${project.id}`,
  ).catch(() => false);
  if (!isFirstTestEvent) return;
  await captureServerEvent(project.owner.email, "first_test_event_received", {
    projectId: project.id,
    projectName: project.name,
    eventName: firstTest.eventName,
    userId: firstTest.userId,
  });
};

const notifyAnomalies = async (
  projectId: string,
  anomalies: Anomaly[],
) => {
  const now = Date.now();
  const freshAnomalies = anomalies.filter((a) => {
    try {
      const bucketMs = new Date(a.bucket + ":00:00Z").getTime();
      return now - bucketMs < maxAlertAgeMs;
    } catch {
      return true;
    }
  });
  if (freshAnomalies.length === 0) return;
  await enqueueOutgoingAlerts(projectId, freshAnomalies).catch(
    logError("enqueue outgoing alerts"),
  );
};

const ingestProjectEvents = async (
  token: string,
  events: EventIncrement[],
) => {
  const project = await resolveProject(token);
  const totalDelta = events.reduce((sum, e) => sum + (e.count ?? 1), 0);
  const quota = await incrementAndCheckMonthlyQuota(
    project.owner.id,
    project.owner.email,
    Date.now(),
    totalDelta,
  );
  if (!quota.allowed) {
    const shouldNotifyQuota = await recordAdminNotificationOnce(
      `quota_exceeded:${project.owner.id}:${quota.monthBucket}`,
    ).catch(() => false);
    if (shouldNotifyQuota) {
      await sendQuotaNotification({
        to: project.owner.email,
        plan: quota.plan,
        limit: quota.limit,
        reached: true,
      }).catch(logError("send quota exceeded email"));
    }
    throw makeQuotaExceededError(quota.plan, quota.limit);
  }
  const warningThreshold = Math.floor(quota.limit * 0.8);
  if (
    quota.count - totalDelta < warningThreshold &&
    quota.count >= warningThreshold
  ) {
    const shouldWarnQuota = await recordAdminNotificationOnce(
      `quota_warning_80:${project.owner.id}:${quota.monthBucket}`,
    ).catch(() => false);
    if (shouldWarnQuota) {
      await sendQuotaNotification({
        to: project.owner.email,
        plan: quota.plan,
        limit: quota.limit,
        reached: false,
      }).catch(logError("send quota warning email"));
    }
  }
  const anomalies = await recordEvents(project.id, events);
  await notifyAnomalies(project.id, anomalies);
  await notifyFirstProjectEvent(project, events);

  const isNewUser = await recordAdminNotificationOnce(
    `signup:${project.owner.email.toLowerCase()}`,
  ).catch(() => false);
  if (isNewUser) {
    await Promise.all([
      sendAdminNotification({
        subject: `[Anomalisa] New user signup: ${project.owner.email}`,
        html: `<p>New user active on Anomalisa: <strong>${
          escapeHtml(project.owner.email)
        }</strong>.</p>`,
        text: `New user active on Anomalisa: ${project.owner.email}.`,
      }).catch(logError("send signup admin notification")),
      captureServerEvent(project.owner.email, "user_signup", {
        email: project.owner.email,
      }),
    ]);
  }

  return {};
};

const endpoints: ApiImplementation<null, Api> = {
  authenticate: () => Promise.resolve(null),
  handlers: {
    sendEvent: ({ token, eventName, userId, count }) =>
      ingestProjectEvents(token, [{ eventName, userId, count }]),
    sendEvents: ({ token, events }) => ingestProjectEvents(token, events),
    getAnomalies: () => Promise.reject(new Error("Unauthorized")),
    getEventCounts: () => Promise.reject(new Error("Unauthorized")),
    sendTestAnomaly: () => Promise.reject(new Error("Unauthorized")),
  },
};

const parseJsonBody = (
  text: string,
): { ok: true; value: ReturnType<typeof JSON.parse> } | { ok: false } => {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (_) {
    return { ok: false };
  }
};

const parseTokenPayload = (payload: unknown) => {
  const parsed = apiDefinition.getAnomalies.input.safeParse(payload);
  return parsed.success && parsed.data.token.trim() ? parsed.data : null;
};

const handleGetAnomaliesRequest = (req: Request, payload: unknown) =>
  withOwnedProject(
    req,
    () => parseTokenPayload(payload),
    async (project) => ({
      status: 200,
      body: { anomalies: await getAnomalies(project.id) },
    }),
  );

const handleGetEventCountsRequest = (req: Request, payload: unknown) =>
  withOwnedProject(
    req,
    () => parseTokenPayload(payload),
    async (project) => ({
      status: 200,
      body: { events: await getEventCounts(project.id) },
    }),
  );

const corsHeaders = {
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Origin": "*",
};

const readWebFile = (name: string) =>
  Deno.readTextFile(
    import.meta.url
      ? new URL(`../web/${name}`, import.meta.url)
      : `../web/${name}`,
  );

type HtmlPages = {
  landingHtml: string;
  appHtml: string;
  docsHtml: string;
  privacyHtml: string;
  termsHtml: string;
};

const htmlCacheKey = "pages";
const htmlCache = new Map<string, HtmlPages>();

const getHtml = async (): Promise<HtmlPages> => {
  const cached = htmlCache.get(htmlCacheKey);
  if (cached) return cached;
  const [landingHtml, appHtml, docsHtml, privacyHtml, termsHtml] = await Promise
    .all(
      ["index.html", "app.html", "docs.html", "privacy.html", "terms.html"].map(
        readWebFile,
      ),
    );
  const pages = { landingHtml, appHtml, docsHtml, privacyHtml, termsHtml };
  htmlCache.set(htmlCacheKey, pages);
  return pages;
};

const jsonResponse = (data: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const htmlResponse = (html: string, status = 200) =>
  new Response(html, {
    status,
    headers: { ...corsHeaders, "Content-Type": "text/html; charset=utf-8" },
  });

const investigateHttpResponse = (res: InvestigateResponse) =>
  res.kind === "redirect"
    ? new Response(null, {
      status: 303,
      headers: { ...corsHeaders, Location: res.location },
    })
    : htmlResponse(res.html, res.status);

const getHtmlByPath = async () => {
  const { landingHtml, appHtml, docsHtml, privacyHtml, termsHtml } =
    await getHtml();
  return new Map<string, string>([
    ["/", landingHtml],
    ["/app", renderAppHtml(appHtml, getInstantClientConfig())],
    ["/docs", docsHtml],
    ["/privacy", privacyHtml],
    ["/terms", termsHtml],
  ]);
};

const normalizePathname = (pathname: string) =>
  pathname.length > 1 && pathname.endsWith("/")
    ? pathname.slice(0, -1)
    : pathname;

const notFoundHtml = renderPage({
  title: "404 - Page Not Found | anomalisa",
  styles: centerPageStyles,
  body: `  <main class="card">
    <div class="brand">anomalisa</div>
    <h1>404 - Page not found</h1>
    <p>The page you are looking for does not exist or has been moved.</p>
    <p style="margin-top: 1.5rem;">
      <a class="btn-primary" href="/">Back to Home</a>
    </p>
    <p style="margin-top: 1rem;">
      <a class="home-link" href="/docs">Read Documentation</a>
    </p>
  </main>`,
});

const handleBillingGet = async (req: Request) => {
  const user = await authenticateRequest(req);
  if (!user) return jsonResponse({ error: "Unauthorized" }, 401);
  return jsonResponse(await getBillingStatus(user.id, user.email));
};

const handleBillingPost = async (
  req: Request,
  url: URL,
  bodyText: string,
) => {
  const user = await authenticateRequest(req);
  if (!user) return jsonResponse({ error: "Unauthorized" }, 401);
  try {
    if (url.pathname === "/api/billing/checkout") {
      return jsonResponse(
        await createCheckoutSession({
          userId: user.id,
          email: user.email,
          origin: url.origin,
        }),
      );
    }
    if (url.pathname === "/api/billing/portal") {
      return jsonResponse(
        await createBillingPortalSession({
          userId: user.id,
          origin: url.origin,
        }),
      );
    }
    if (url.pathname === "/api/billing/sync") {
      const parsed = JSON.parse(bodyText || "{}");
      const sessionId = typeof parsed?.sessionId === "string"
        ? parsed.sessionId.trim()
        : "";
      if (!sessionId) return jsonResponse({ error: "Missing sessionId" }, 400);
      return jsonResponse(
        await syncCheckoutSession({
          userId: user.id,
          email: user.email,
          sessionId,
        }),
      );
    }
    return jsonResponse({ error: "Not found" }, 404);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Billing error";
    return jsonResponse(
      { error: message },
      err instanceof Error && err.name === alreadyProErrorName ? 409 : 400,
    );
  }
};

const robotsTxt = [
  "User-agent: *",
  "Allow: /",
  "Sitemap: https://anomalisa.uriv.me/sitemap.xml",
].join("\n");

const renderSitemapUrl = (loc: string) =>
  `  <url>\n    <loc>${loc}</loc>\n    <lastmod>${guidesLastmod}</lastmod>\n  </url>`;

const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${
  [
    `${siteOrigin}/`,
    `${siteOrigin}/docs`,
    calculatorUrl,
    `${siteOrigin}/guides`,
    ...guides.map(({ slug }) => guideUrl(slug)),
  ].map(renderSitemapUrl).join("\n")
}
</urlset>`;

const llmsTxt = `# Anomalisa

> Zero-config statistical anomaly detection for your event streams. Send events, get emailed when something weird happens. No dashboards to stare at, no thresholds to configure.

## Quickstart SDK

Install via npm, Deno, pnpm, or Bun:

\`\`\`bash
npm i anomalisa
# or: deno add npm:anomalisa
\`\`\`

Send single or batched events, inspect anomalies or hourly counts with owner authentication, capture browser errors, and verify signed webhook alerts:

\`\`\`ts
import {
  sendEvent,
  sendEvents,
  createEventBatcher,
  getAnomalies,
  getEventCounts,
  verifyWebhookSignature,
  captureClientErrors,
} from "anomalisa";

await sendEvent({
  token: "your-project-token",
  userId: "user-123",
  eventName: "purchase",
});

await sendEvents({
  token: "your-project-token",
  events: [
    { eventName: "purchase", userId: "user-123" },
    { eventName: "api_request", count: 10 },
  ],
});

const batcher = createEventBatcher({ token: "your-project-token" });
batcher.record("api_request", "user-123");
await batcher.stop();

const { anomalies } = await getAnomalies({
  token: "your-project-token",
  authToken: process.env.ANOMALISA_AUTH_TOKEN ?? "",
});
const { events } = await getEventCounts({
  token: "your-project-token",
  authToken: process.env.ANOMALISA_AUTH_TOKEN ?? "",
});

const valid = await verifyWebhookSignature({
  payload: rawBody,
  signature: req.headers.get("x-anomalisa-signature") ?? "",
  secret: process.env.ANOMALISA_WEBHOOK_SECRET ?? "",
});

captureClientErrors({ token: "your-project-token" });
\`\`\`

Verified SDK exports (\`mod.ts\`):
- \`sendEvent({ token, eventName, userId?, count?, baseUrl? })\` -> \`Promise<Record<string, never>>\`
- \`sendEvents({ token, events, baseUrl? })\` -> \`Promise<Record<string, never>>\` (1 to 500 \`{ eventName, userId?, count? }\` items per call)
- \`createEventBatcher({ token, baseUrl?, flushIntervalMs?, maxBatchSize?, maxPendingEvents?, onError?, send? })\` -> \`{ record, flush, stop }\` (coalesces counts per \`(eventName, userId)\` in memory and flushes via \`sendEvents\`)
- \`getAnomalies({ token, authToken, baseUrl? })\` -> \`Promise<{ anomalies: Anomaly[] }>\` (requires owner session \`Authorization: Bearer <authToken>\`; returns 401 without valid owner auth)
- \`getEventCounts({ token, authToken, baseUrl? })\` -> \`Promise<{ events: Record<string, { bucket: string, count: number }[]> }>\` (requires owner session \`Authorization: Bearer <authToken>\`; returns 401 without valid owner auth)
- \`verifyWebhookSignature({ payload, signature, secret })\` -> \`Promise<boolean>\` (verifies \`X-Anomalisa-Signature: t=<unix>,v1=<hmac_sha256_hex>\`)
- \`captureClientErrors({ token, userId?, baseUrl? })\` -> \`(eventName: string) => void\`

## Raw HTTP API

Endpoint: \`POST https://anomalisa.uriv.me\` with \`Content-Type: application/json\`.

\`\`\`bash
curl -X POST https://anomalisa.uriv.me \\
  -H "Content-Type: application/json" \\
  -d '{"endpoint":"sendEvent","payload":{"token":"your-project-token","userId":"user-123","eventName":"purchase"}}'
\`\`\`

Supported RPC endpoints:
- \`sendEvent\`: \`{ token: string, eventName: string, userId?: string, count?: number }\` -> \`{}\` (public project ingest token)
- \`sendEvents\`: \`{ token: string, events: { eventName: string, userId?: string, count?: number }[] }\` -> \`{}\` (public project ingest token, 1 to 500 items)
- \`getAnomalies\`: \`{ token: string }\` -> \`{ anomalies: Anomaly[] }\` (requires \`Authorization: Bearer <authToken>\` owner session header)
- \`getEventCounts\`: \`{ token: string }\` -> \`{ events: Record<string, { bucket: string, count: number }[]> }\` (requires \`Authorization: Bearer <authToken>\` owner session header)

## Detection Modes

Anomalisa counts events in hourly UTC buckets (\`YYYY-MM-DDTHH\`) and maintains decaying Welford's online algorithm baselines (\`statsDecay = 0.98\`, \`minDataPoints = 3\`, \`minColdStartCount = 5\`):
- \`totalCount\`: Two-sided Poisson test (\`p < 1e-3\`) or \`3 sigma\` when overdispersed, plus cold-start bursts and \`byHour:<HH>\` seasonality.
- \`percentageSpike\`: Hourly count >100% above rolling mean (\`diff >= 3\`, \`mean >= 10\`, \`z >= 2.5\`).
- \`percentageDrop\`: Single-hour >50% drop or rolling 2h/6h/24h drops against prior 3-6 days.
- \`userSpike\`: Any single user exceeding the per-user hourly max baseline by >3.5 sigma.
- \`conversionDrop\`: Zero-config cross-event funnel drop detection between strongly coupled daily user events.

## Pricing

- Free: $0/month, 100,000 events/month, unlimited projects, email alerts, webhooks, frontend error SDK.
- Pro: $15/month, 1,000,000 events/month, multiple email recipients, signed webhooks with retries, automated AI GitHub issue investigation, 30-day counts / 90-day anomaly history.
- Self-Hosted: Free (MIT License), unlimited events and projects.

## Links

- [Homepage](https://anomalisa.uriv.me/): Product overview, quickstart, detection modes, pricing, and FAQ
- [Calculator](${calculatorUrl}): Zero-login browser calculator for Welford + Poisson event anomaly detection and repeat-user dispersion-adjusted conversion drops
- [Documentation](https://anomalisa.uriv.me/docs): Full SDK reference, HTTP API, detection math, and self-hosting guide
- [Guides](https://anomalisa.uriv.me/guides): TypeScript integration guides and detection deep dives
${
  guides
    .map(
      (guide) =>
        `- [${guide.shortTitle}](${
          guideUrl(guide.slug)
        }): ${guide.description}`,
    )
    .join("\n")
}
- [Dashboard](https://anomalisa.uriv.me/app): Manage projects, tokens, alerts, webhooks, and billing
- [GitHub](https://github.com/uriva/anomalisa): Open-source repository (MIT License)
- [npm Package](https://www.npmjs.com/package/anomalisa): Zero-dependency ESM client SDK
- [Privacy Policy](https://anomalisa.uriv.me/privacy): Data handling and retention details
- [Terms of Service](https://anomalisa.uriv.me/terms): Service terms
`;

const textResponse = (body: string, contentType: string, status = 200) =>
  new Response(body, {
    status,
    headers: { ...corsHeaders, "Content-Type": contentType },
  });

const handleGet = async (req: Request, url: URL) => {
  if (url.pathname === "/og.png") return await ogImageResponse();
  if (url.pathname === "/icon.png" || url.pathname === "/favicon.ico") {
    return await iconImageResponse();
  }
  if (url.pathname === "/robots.txt") {
    return textResponse(robotsTxt, "text/plain");
  }
  if (url.pathname === "/sitemap.xml") {
    return textResponse(sitemapXml, "application/xml");
  }
  if (url.pathname === "/llms.txt") {
    return textResponse(llmsTxt, "text/plain; charset=utf-8");
  }
  if (url.pathname === "/api/billing/status") return handleBillingGet(req);
  if (url.pathname === "/config") {
    const { appId, apiURI, websocketURI } = getInstantClientConfig();
    return jsonResponse({
      instantdbAppId: appId,
      ...(apiURI ? { instantdbApiUri: apiURI } : {}),
      ...(websocketURI ? { instantdbWebsocketUri: websocketURI } : {}),
      posthogKey: Deno.env.get("POSTHOG_API_KEY") ??
        Deno.env.get("POSTHOG_KEY") ??
        defaultPosthogKey,
      posthogHost: Deno.env.get("POSTHOG_HOST") ?? defaultPosthogHost,
    });
  }
  if (url.pathname === "/feedback") {
    const { html, status } = await handleFeedback(
      url,
      (projectId, eventName, bucket, vote) => {
        captureServerEvent(projectId, "alert_feedback", {
          projectId,
          eventName,
          bucket,
          rating: vote,
        });
      },
    );
    return htmlResponse(html, status);
  }
  if (url.pathname === "/investigate") {
    return investigateHttpResponse(
      await handleInvestigate(url, lookupProjectName),
    );
  }
  const normalizedPath = normalizePathname(url.pathname);
  if (normalizedPath === "/calculator") {
    return htmlResponse(renderCalculatorPage());
  }
  if (normalizedPath === "/guides") return htmlResponse(renderGuideIndex());
  if (normalizedPath.startsWith("/guides/")) {
    const guideHtml = renderGuidePage(normalizedPath.slice("/guides/".length));
    return guideHtml
      ? htmlResponse(guideHtml)
      : htmlResponse(notFoundHtml, 404);
  }
  const html = (await getHtmlByPath()).get(normalizedPath);
  return html ? htmlResponse(html) : htmlResponse(notFoundHtml, 404);
};

const handlePost = async (req: Request, url: URL) => {
  const bodyText = await req.text();

  if (url.pathname === "/api/stripe/webhook") {
    const { status, body } = await handleStripeWebhook(
      bodyText,
      req.headers.get("stripe-signature"),
    );
    return jsonResponse(body, status);
  }

  if (
    url.pathname === "/api/billing/checkout" ||
    url.pathname === "/api/billing/portal" ||
    url.pathname === "/api/billing/sync"
  ) {
    return handleBillingPost(req, url, bodyText);
  }

  if (url.pathname === "/project-settings") {
    const { status, body } = await handleProjectSettingsRequest(req, bodyText);
    return jsonResponse(body, status);
  }

  if (url.pathname === "/investigate") {
    return investigateHttpResponse(
      await handleInvestigatePost(bodyText, lookupProjectName),
    );
  }

  if (url.pathname === "/project-github") {
    const { status, body } = await handleProjectGithubRequest(req, bodyText);
    return jsonResponse(body, status);
  }

  if (url.pathname === "/api/test-anomaly") {
    const { status, body } = await handleTestAnomalyRequest(req, bodyText);
    return jsonResponse(body, status);
  }

  if (url.pathname === "/api/test-webhook") {
    const { status, body } = await handleTestWebhookRequest(req, bodyText);
    return jsonResponse(body, status);
  }

  if (url.pathname === "/api/send-setup-snippet") {
    const { status, body } = await handleSetupSnippetRequest(req, bodyText);
    return jsonResponse(body, status);
  }

  if (url.pathname === "/notify-signup") {
    const user = await authenticateRequest(req);
    if (!user) return jsonResponse({ error: "Unauthorized" }, 401);
    const email = user.email.trim();
    const isNew = await recordAdminNotificationOnce(
      `signup:${email.toLowerCase()}`,
    ).catch(() => false);
    if (isNew) {
      await Promise.all([
        sendAdminNotification({
          subject: `[Anomalisa] New user signup: ${email}`,
          html: `<p>New user signed up on Anomalisa: <strong>${
            escapeHtml(email)
          }</strong> at ${new Date().toISOString()}.</p>`,
          text: `New user signed up on Anomalisa: ${email} at ${
            new Date().toISOString()
          }.`,
        }).catch(logError("send signup admin notification")),
        captureServerEvent(email, "user_signup", { email }),
      ]);
    }
    return jsonResponse({ ok: true });
  }

  const parsedBody = parseJsonBody(bodyText);
  if (!parsedBody.ok) {
    return new Response(null, { status: 400, headers: corsHeaders });
  }
  const json = parsedBody.value;
  try {
    if (
      json?.endpoint === "sendEvent" &&
      isBotUserAgent(req.headers.get("user-agent") ?? "")
    ) {
      return new Response(JSON.stringify({}), { headers: corsHeaders });
    }
    if (json?.endpoint === "sendTestAnomaly") {
      const { status, body } = await handleTestAnomalyRequest(
        req,
        JSON.stringify(json.payload ?? {}),
      );
      return jsonResponse(body, status);
    }
    if (json?.endpoint === "getAnomalies") {
      const { status, body } = await handleGetAnomaliesRequest(
        req,
        json.payload,
      );
      return jsonResponse(body, status);
    }
    if (json?.endpoint === "getEventCounts") {
      const { status, body } = await handleGetEventCountsRequest(
        req,
        json.payload,
      );
      return jsonResponse(body, status);
    }
    return new Response(
      JSON.stringify(await apiHandler(apiDefinition, endpoints, json)),
      { headers: corsHeaders },
    );
  } catch (error) {
    if (
      error instanceof Error &&
      error.name === quotaExceededErrorName
    ) {
      return jsonResponse({ error: error.message }, 429);
    }
    if (
      error instanceof Error &&
      (error.name === "ValidationError" || error.message === "Invalid token")
    ) {
      return jsonResponse({ error: error.message }, 400);
    }
    console.error(error, json);
    return new Response(null, { status: 500, headers: corsHeaders });
  }
};

const handleHead = async (req: Request, url: URL) => {
  const { status, headers } = await handleGet(req, url);
  return new Response(null, { status, headers });
};

const handleHttpRequest = async (req: Request) => {
  const url = new URL(req.url);
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  if (req.method === "GET") return await handleGet(req, url);
  if (req.method === "HEAD") return await handleHead(req, url);
  if (req.method === "POST") return await handlePost(req, url);
  return new Response(null, { status: 405, headers: corsHeaders });
};

export const httpHandler = (req: Request) =>
  withScopedTurso(() => handleHttpRequest(req));

export const checkEmptyBucketsCron = () =>
  withScopedTurso(async () => {
    const anomaliesByProject = await checkAllEmptyBuckets();
    for (const [projectId, anomalies] of Object.entries(anomaliesByProject)) {
      await notifyAnomalies(projectId, anomalies);
    }
  });

export const checkConversionDropsCron = () =>
  withScopedTurso(async () => {
    const anomaliesByProject = await checkAllConversionDrops();
    await Promise.all(
      Object.entries(anomaliesByProject).map(([projectId, anomalies]) =>
        notifyAnomalies(projectId, anomalies)
      ),
    );
  });

export const drainOutgoingAlertsCron = () =>
  withScopedTurso(async () => {
    const byProject = await drainOutgoingAlerts();
    for (const [projectId, anomalies] of Object.entries(byProject)) {
      try {
        const project = await lookupProjectById(projectId);
        if (project) {
          const [counts, maxUserCounts, plan] = await Promise.all([
            getEventCounts(projectId).catch(() => undefined),
            getMaxUserCounts(projectId).catch(() => undefined),
            resolveEffectivePlan(project.owner.id, project.owner.email).catch(
              () => "free" as const,
            ),
          ]);
          const isPro = plan === "pro";
          const alertSettings = isPro
            ? await getProjectAlertSettings(projectId).catch(() => ({
              alertEmails: [],
              webhookSecret: "",
            }))
            : { alertEmails: [], webhookSecret: "" };
          await sendAnomalyAlerts(
            project.owner.email,
            project.name,
            anomalies,
            counts,
            maxUserCounts,
            {
              extraEmails: alertSettings.alertEmails,
              enableAutoGithubIssues: isPro,
            },
          ).catch(logError("send anomaly email"));
          if (project.webhookUrl) {
            const webhookUrl = project.webhookUrl;
            const webhookOptions = {
              projectName: project.name,
              ...(isPro ? { retries: 2 } : {}),
              ...(isPro && alertSettings.webhookSecret
                ? { secret: alertSettings.webhookSecret }
                : {}),
            };
            await Promise.all(
              anomalies.map((a) =>
                sendWebhook(webhookUrl, a, webhookOptions).catch(
                  logError("send webhook"),
                )
              ),
            );
          }
        }
      } catch (e) {
        console.error(`Failed to drain alerts for ${projectId}:`, e);
      }
    }
  });

export const cleanExpiredDataCron = () =>
  withScopedTurso(() =>
    cleanExpiredData().catch(logError("clean expired data"))
  );

if (import.meta.main) {
  initTursoSchema().catch(logError("init turso schema"));
  Deno.serve(httpHandler);
  console.log("server.ts executing...");
}
