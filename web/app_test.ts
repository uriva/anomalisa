import {
  assert,
  assertEquals,
  assertFalse,
  assertStringIncludes,
} from "@std/assert";
import { apiDefinition } from "../src/api.ts";

const readAppHtml = () =>
  Deno.readTextFile(new URL("./app.html", import.meta.url));

const extractSection = (
  source: string,
  startMarker: string,
  endMarker: string,
) => {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start === -1 ? 0 : start);
  return start !== -1 && end > start ? source.slice(start, end) : "";
};

Deno.test("web/app.html includes noindex, nofollow robots meta tag in head", async () => {
  const html = await readAppHtml();
  const head = extractSection(html, "<head>", "</head>");
  assert(head.length > 0, "Expected <head> in web/app.html");
  assert(
    /<meta\s+name="robots"\s+content="noindex,\s*nofollow"\s*\/?>/.test(head),
    'Expected <meta name="robots" content="noindex, nofollow"> in <head>',
  );
});

Deno.test("web/app.html puts existing projects above Create project and shows Open setup affordance", async () => {
  const html = await readAppHtml();
  const listBlock = extractSection(
    html,
    "const renderProjectList =",
    "const renderProjectDetail =",
  );
  assert(listBlock.length > 0, "Expected renderProjectList block");

  assertStringIncludes(
    listBlock,
    "insertBefore(projectsSectionEl, sectionEl)",
  );
  assertStringIncludes(
    listBlock,
    "insertBefore(sectionEl, projectsSectionEl)",
  );
  assertStringIncludes(listBlock, "Open setup");
  assertStringIncludes(listBlock, "no events yet");
  assertStringIncludes(listBlock, "project-open-badge");
});

Deno.test("web/app.html adds a Resend code button in #code-section reusing magic-code send flow", async () => {
  const html = await readAppHtml();
  const loginBlock = extractSection(
    html,
    "const renderLogin =",
    "const renderProjectList =",
  );
  assert(loginBlock.length > 0, "Expected renderLogin block");

  const codeSection = extractSection(
    loginBlock,
    'id="code-section"',
    'id="login-msg"',
  );
  assertStringIncludes(codeSection, 'id="resend-code"');
  assertStringIncludes(codeSection, "Resend code");
  assertStringIncludes(loginBlock, '"magic_code_resent"');
  assertEquals(
    loginBlock.split("db.auth.sendMagicCode(").length - 1,
    1,
    "Expected email submit and resend button to share a single sendMagicCode helper",
  );
});

Deno.test("web/app.html clarifies Send Test Anomaly Email, empty Activity copy, and test-only callout", async () => {
  const html = await readAppHtml();
  const detailBlock = extractSection(
    html,
    "const renderProjectDetail =",
    "const loadAnomalies =",
  );
  assert(detailBlock.length > 0, "Expected renderProjectDetail block");

  assertStringIncludes(detailBlock, "Send Test Anomaly Email");
  assertStringIncludes(
    detailBlock,
    "sample alert email without recording an event",
  );
  assertStringIncludes(detailBlock, "Show setup snippets");

  const loadChartsBlock = extractSection(
    html,
    "const loadCharts =",
    "const loadAnomalies =",
  );
  assertFalse(
    loadChartsBlock.includes(
      "Send events using the SDK to see activity here.",
    ),
  );
  assertStringIncludes(loadChartsBlock, "Send a test event");
  assertStringIncludes(loadChartsBlock, "SDK");
  assertStringIncludes(loadChartsBlock, "curl");
});

Deno.test("web/app.html supports mobile flex-wrap rows, scrollable anomaly table, and /docs + /guides links", async () => {
  const html = await readAppHtml();
  const styleBlock = extractSection(html, "<style>", "</style>");
  const rowRule = extractSection(styleBlock, ".row {", "}");
  assertStringIncludes(rowRule, "flex-wrap: wrap");

  const tableWrapRule = extractSection(styleBlock, ".table-wrap {", "}");
  assertStringIncludes(tableWrapRule, "overflow-x: auto");

  const anomaliesBlock = extractSection(
    html,
    "const loadAnomalies =",
    "const syncGithubUi =",
  );
  assert(
    /<div class="table-wrap">\s*<table class="anomaly-table">/.test(
      anomaliesBlock,
    ),
    "Expected .anomaly-table to be wrapped in .table-wrap",
  );

  const detailHeader = extractSection(
    html,
    "const renderProjectDetail =",
    'id="copy-token"',
  );
  assertStringIncludes(detailHeader, 'href="/docs"');
  assertStringIncludes(detailHeader, 'href="/guides"');
});

Deno.test("web/app.html sends authenticated Bearer headers on every admin, project-data, and signup request", async () => {
  const html = await readAppHtml();
  const script = extractSection(html, '<script type="module">', "</script>");
  assert(script.length > 0, "Expected module script in web/app.html");

  const bareJsonHeader = 'headers: { "Content-Type": "application/json" }';
  assertFalse(
    script.includes(bareJsonHeader),
    "Expected all dashboard fetch calls to use authHeaders() instead of unauthenticated headers",
  );
  assertStringIncludes(script, 'fetch("/project-settings"');
  assertStringIncludes(script, 'fetch("/project-github"');
  assertStringIncludes(script, 'fetch("/api/test-anomaly"');
  assertStringIncludes(script, 'fetch("/api/send-setup-snippet"');
  assertStringIncludes(script, 'fetch("/notify-signup"');
  assertStringIncludes(script, "headers: authHeaders()");
  assertStringIncludes(script, "headers: authHeaders(refreshToken)");
});

Deno.test("web/app.html quickstart includes TypeScript, Next.js, Cloudflare / Hono, Batching, and cURL tabs", async () => {
  const html = await readAppHtml();
  const snippetsBlock = extractSection(
    html,
    "const buildQuickstartSnippets =",
    "const isIgnoredClientError =",
  );
  assert(snippetsBlock.length > 0, "Expected buildQuickstartSnippets block");
  assertStringIncludes(snippetsBlock, "sendEvent");
  assertStringIncludes(snippetsBlock, "next/server");
  assertStringIncludes(snippetsBlock, "hono");
  assertStringIncludes(snippetsBlock, "createEventBatcher");
  assertStringIncludes(snippetsBlock, "sendEvents");
  assertStringIncludes(snippetsBlock, "curl -X POST");

  const tabsBlock = extractSection(
    html,
    '<div class="quickstart-tabs">',
    '<div class="quickstart-code-wrap">',
  );
  assertStringIncludes(tabsBlock, ">TypeScript<");
  assertStringIncludes(tabsBlock, ">Next.js<");
  assertStringIncludes(tabsBlock, ">Cloudflare / Hono<");
  assertStringIncludes(tabsBlock, ">Batching<");
  assertStringIncludes(tabsBlock, ">cURL<");
});

Deno.test("web/app.html wires Email me this setup snippet button with stack param and avoids client double-count", async () => {
  const html = await readAppHtml();
  const detailBlock = extractSection(
    html,
    "const renderProjectDetail =",
    "const loadCharts =",
  );
  assertStringIncludes(detailBlock, 'id="email-quickstart"');
  assertStringIncludes(detailBlock, "Email me this setup snippet");
  assertStringIncludes(detailBlock, 'fetch("/api/send-setup-snippet"');
  assertStringIncludes(detailBlock, "stack: activeQuickstartTab");
  assertStringIncludes(detailBlock, "mode: quickstartContext.mode");
  assertStringIncludes(detailBlock, "event: quickstartContext.event");
  assertFalse(
    html.includes('"setup_snippet_emailed"'),
    "setup_snippet_emailed must only be captured server-side to avoid PostHog double-counting",
  );
  assertFalse(
    html.includes('"test_anomaly_sent"'),
    "test_anomaly_sent must only be captured server-side to avoid PostHog double-counting",
  );
  assertStringIncludes(detailBlock, '"quickstart_tab_switched"');

  const fetchIdx = detailBlock.indexOf('fetch("/api/send-setup-snippet"');
  assertStringIncludes(
    detailBlock.slice(fetchIdx, fetchIdx + 160),
    "headers: authHeaders()",
  );
});

Deno.test("web/app.html persists source attribution params in sessionStorage and attaches them to funnel events", async () => {
  const html = await readAppHtml();
  assertStringIncludes(html, "sessionStorage");
  assertStringIncludes(html, '"app_entry_source"');
  ["from", "cta", "slug", "mode", "event"].forEach((key) =>
    assertStringIncludes(html, `"${key}"`)
  );
  const loginBlock = extractSection(
    html,
    "const renderLogin =",
    "const renderProjectList =",
  );
  assertStringIncludes(loginBlock, "...entrySource");
  const listBlock = extractSection(
    html,
    "const renderProjectList =",
    "const renderProjectDetail =",
  );
  assertStringIncludes(listBlock, "...entrySource");
});

Deno.test("web/app.html login screen includes free-tier expectation, spam-folder hint, and zero-login escape hatch", async () => {
  const html = await readAppHtml();
  const loginBlock = extractSection(
    html,
    "const renderLogin =",
    "const renderProjectList =",
  );
  assertStringIncludes(
    loginBlock,
    "Free for 100,000 events/month, no credit card needed",
  );
  assertStringIncludes(loginBlock, "Just exploring?");
  assertStringIncludes(loginBlock, 'href="/calculator"');
  assertStringIncludes(loginBlock, "Try the no-login calculator");
  assertStringIncludes(loginBlock, 'href="/docs"');
  assertStringIncludes(loginBlock, "read the docs");
  const codeSection = extractSection(
    loginBlock,
    'id="code-section"',
    'id="login-msg"',
  );
  assertStringIncludes(codeSection.toLowerCase(), "spam");
});

Deno.test("web/app.html displays per-event baseline warm-up progress for events with fewer than 3 hourly buckets", async () => {
  const html = await readAppHtml();
  assertStringIncludes(html, "const minBaselineBuckets = 3;");
  assertStringIncludes(html, "const baselineWarmupMessage =");
  assertStringIncludes(html, "Baseline warming up:");
  assertStringIncludes(
    html,
    "hourly buckets collected before anomaly alerts activate",
  );
  const loadChartsBlock = extractSection(
    html,
    "const loadCharts =",
    "const loadAnomalies =",
  );
  assertStringIncludes(loadChartsBlock, "baselineWarmupMessage(");
  assertStringIncludes(loadChartsBlock, "warmup-badge");

  const helperSource = extractSection(
    html,
    "const minBaselineBuckets = 3;",
    "const formatBucket =",
  );
  const evalWarmup = new Function(
    "buckets",
    `${helperSource}\nreturn baselineWarmupMessage(buckets);`,
  );
  assertEquals(evalWarmup([]), "");
  assertEquals(evalWarmup([{ bucket: "2026-12-29T10", count: 0 }]), "");
  assertEquals(
    evalWarmup([{ bucket: "2026-12-29T10", count: 4 }]),
    "Baseline warming up: 1 of 3 hourly buckets collected before anomaly alerts activate",
  );
  assertEquals(
    evalWarmup([
      { bucket: "2026-12-29T10", count: 4 },
      { bucket: "2026-12-29T10", count: 2 },
      { bucket: "2026-12-29T11", count: 1 },
    ]),
    "Baseline warming up: 2 of 3 hourly buckets collected before anomaly alerts activate",
  );
  assertEquals(
    evalWarmup([
      { bucket: "2026-12-29T10", count: 4 },
      { bucket: "2026-12-29T11", count: 1 },
      { bucket: "2026-12-29T12", count: 3 },
    ]),
    "",
  );
});

Deno.test("web/app.html mobile media query (<= 680px) enforces >= 44px tap targets and prevents overflow", async () => {
  const html = await readAppHtml();
  const styleBlock = extractSection(html, "<style>", "</style>");
  const idx = styleBlock.indexOf("@media (max-width: 680px)");
  assert(idx !== -1, "Expected @media (max-width: 680px) in web/app.html");
  const mediaBlock = styleBlock.slice(idx);
  assertStringIncludes(mediaBlock, "min-height: 44px");
  assertStringIncludes(mediaBlock, "overflow-x: auto");
});

Deno.test("web/app.html places #charts-section above collapsible settings and keeps quickstart open with settings collapsed after quickstart_test", async () => {
  const html = await readAppHtml();
  const detailBlock = extractSection(
    html,
    "const renderProjectDetail =",
    "const loadAnomalies =",
  );
  assert(detailBlock.length > 0, "Expected renderProjectDetail block");

  const chartsIdx = detailBlock.indexOf('id="charts-section"');
  const webhookIdx = detailBlock.indexOf('data-settings-section="webhook"');
  const emailsIdx = detailBlock.indexOf('data-settings-section="emails"');
  const githubIdx = detailBlock.indexOf('data-settings-section="github"');
  assert(chartsIdx !== -1, "Expected #charts-section");
  assert(
    chartsIdx < webhookIdx && chartsIdx < emailsIdx && chartsIdx < githubIdx,
    "Expected #charts-section above Webhook, Team alert emails, and GitHub settings panels",
  );

  const compactDetail = detailBlock.replaceAll(/\s+/g, " ");
  assertStringIncludes(detailBlock, "hasRealEventNames");
  assertStringIncludes(detailBlock, "hasCachedRealEvents");
  assertStringIncludes(detailBlock, 'hasCachedRealEvents ? " open" : ""');
  assertStringIncludes(detailBlock, "? !hasRealEventNames(names)");
  assertStringIncludes(detailBlock, "Test event received");
  assertStringIncludes(
    compactDetail,
    "insertBefore( chartsSectionEl, quickstartEl, )",
  );
});

Deno.test("web/app.html maps /guides/* and /calculator entrySource to initial quickstart tab and conversion funnel snippets", async () => {
  const html = await readAppHtml();
  const helperSource = extractSection(
    html,
    "const resolveQuickstartContext =",
    "const isIgnoredClientError =",
  );
  assert(
    helperSource.length > 0,
    "Expected resolveQuickstartContext + buildQuickstartSnippets helpers",
  );

  const evalHelpers = new Function(
    "apiUrl",
    "token",
    "source",
    `const quickstartEndpointUrl = () => apiUrl && apiUrl.startsWith("http") ? apiUrl + "/" : "https://anomalisa.uriv.me/";\n${helperSource}\nreturn { ctx: resolveQuickstartContext(source), snippets: buildQuickstartSnippets(token, source) };`,
  );

  const token = "tok-synthetic-ctx-1";
  const nextjsRes = evalHelpers("https://anomalisa.uriv.me", token, {
    from: "guide",
    slug: "nextjs",
  });
  assertEquals(nextjsRes.ctx, { tab: "nextjs", mode: "counts" });

  const nextjsApiRes = evalHelpers("https://anomalisa.uriv.me", token, {
    from: "guide",
    slug: "nextjs-api",
  });
  assertEquals(nextjsApiRes.ctx, { tab: "nextjs", mode: "counts" });

  const cfRes = evalHelpers("https://anomalisa.uriv.me", token, {
    from: "guide",
    slug: "cloudflare-workers",
  });
  assertEquals(cfRes.ctx, { tab: "edge", mode: "counts" });

  const honoRes = evalHelpers("https://anomalisa.uriv.me", token, {
    from: "guide",
    slug: "hono",
  });
  assertEquals(honoRes.ctx, { tab: "edge", mode: "counts" });

  const batchingRes = evalHelpers("https://anomalisa.uriv.me", token, {
    from: "guide",
    slug: "batching",
  });
  assertEquals(batchingRes.ctx, { tab: "batching", mode: "counts" });

  const curlRes = evalHelpers("https://anomalisa.uriv.me", token, {
    from: "docs",
    slug: "curl",
  });
  assertEquals(curlRes.ctx, { tab: "curl", mode: "counts" });

  const calcConversionRes = evalHelpers("https://anomalisa.uriv.me", token, {
    from: "calculator",
    mode: "conversion",
  });
  assertEquals(calcConversionRes.ctx, { tab: "ts", mode: "conversion" });
  assertStringIncludes(calcConversionRes.snippets.ts, "checkout_started");
  assertStringIncludes(calcConversionRes.snippets.ts, "checkout_completed");
  assertStringIncludes(calcConversionRes.snippets.batching, "checkout_started");
  assertStringIncludes(
    calcConversionRes.snippets.batching,
    "checkout_completed",
  );
  assertStringIncludes(calcConversionRes.snippets.curl, "checkout_started");
  assertStringIncludes(calcConversionRes.snippets.curl, "checkout_completed");
  const curlPayloadMatch = calcConversionRes.snippets.curl.match(/-d '(.+)'$/);
  assert(curlPayloadMatch, "Expected JSON body in conversion cURL snippet");
  const curlBody = JSON.parse(curlPayloadMatch[1]);
  assertEquals(curlBody.endpoint, "sendEvents");
  assertEquals(
    apiDefinition.sendEvents.input.safeParse(curlBody.payload).success,
    true,
  );

  const guideConversionRes = evalHelpers("https://anomalisa.uriv.me", token, {
    from: "guide",
    slug: "conversion-drop-alerts",
  });
  assertEquals(guideConversionRes.ctx, { tab: "ts", mode: "conversion" });

  const stripeDropRes = evalHelpers("https://anomalisa.uriv.me", token, {
    from: "guide",
    slug: "stripe-webhook-payment-drop-alerts",
  });
  assertEquals(stripeDropRes.ctx, { tab: "ts", mode: "conversion" });

  const defaultRes = evalHelpers("https://anomalisa.uriv.me", token, {});
  assertEquals(defaultRes.ctx, { tab: "ts", mode: "counts" });
  assertStringIncludes(defaultRes.snippets.ts, 'eventName: "signup"');

  const userSpikeRes = evalHelpers("https://anomalisa.uriv.me", token, {
    from: "calculator",
    mode: "userSpike",
  });
  assertEquals(userSpikeRes.ctx, { tab: "ts", mode: "userSpike" });
  assertStringIncludes(userSpikeRes.snippets.ts, 'userId: "user-1"');
  assertStringIncludes(userSpikeRes.snippets.ts, 'eventName: "api_request"');
  assertStringIncludes(userSpikeRes.snippets.ts, "3.5 sigma");
  assertStringIncludes(userSpikeRes.snippets.batching, '"api_request"');
  const userSpikeCurlMatch = userSpikeRes.snippets.curl.match(/-d '(.+)'$/);
  assert(userSpikeCurlMatch, "Expected JSON body in userSpike cURL snippet");
  const userSpikeCurlBody = JSON.parse(userSpikeCurlMatch[1]);
  assertEquals(userSpikeCurlBody.endpoint, "sendEvent");
  assertEquals(userSpikeCurlBody.payload.eventName, "api_request");
  assertEquals(userSpikeCurlBody.payload.userId, "user-1");
  assertEquals(
    apiDefinition.sendEvent.input.safeParse(userSpikeCurlBody.payload).success,
    true,
  );

  const userSpikeHyphenEventRes = evalHelpers(
    "https://anomalisa.uriv.me",
    token,
    {
      from: "calculator",
      mode: "user-spike",
      event: "search_query",
    },
  );
  assertEquals(userSpikeHyphenEventRes.ctx, {
    tab: "ts",
    mode: "userSpike",
    event: "search_query",
  });
  assertStringIncludes(
    userSpikeHyphenEventRes.snippets.ts,
    'eventName: "search_query"',
  );
  assertStringIncludes(
    userSpikeHyphenEventRes.snippets.nextjs,
    'eventName: "search_query"',
  );
  assertStringIncludes(
    userSpikeHyphenEventRes.snippets.edge,
    'eventName: "search_query"',
  );
  assertStringIncludes(
    userSpikeHyphenEventRes.snippets.curl,
    '"eventName":"search_query"',
  );

  const customCountEventRes = evalHelpers("https://anomalisa.uriv.me", token, {
    from: "calculator",
    mode: "counts",
    event: "checkout_completed",
  });
  assertEquals(customCountEventRes.ctx, {
    tab: "ts",
    mode: "counts",
    event: "checkout_completed",
  });
  assertStringIncludes(
    customCountEventRes.snippets.ts,
    'eventName: "checkout_completed"',
  );

  const customConvEventRes = evalHelpers("https://anomalisa.uriv.me", token, {
    from: "calculator",
    mode: "conversion",
    event: "signup_started -> signup_completed",
  });
  assertEquals(customConvEventRes.ctx, {
    tab: "ts",
    mode: "conversion",
    event: "signup_started -> signup_completed",
  });
  assertStringIncludes(
    customConvEventRes.snippets.ts,
    'eventName: "signup_started"',
  );
  assertStringIncludes(
    customConvEventRes.snippets.ts,
    'eventName: "signup_completed"',
  );

  const detailBlock = extractSection(
    html,
    "const renderProjectDetail =",
    "const loadCharts =",
  );
  const compactDetail = detailBlock.replaceAll(/\s+/g, " ");
  assertStringIncludes(compactDetail, "resolveQuickstartContext(entrySource)");
  assertStringIncludes(
    compactDetail,
    "buildQuickstartSnippets( project.token, entrySource, )",
  );
});

Deno.test("web/app.html auto-opens a returning user's single empty project while preserving back navigation", async () => {
  const html = await readAppHtml();
  const helperSource = extractSection(
    html,
    "const isSyntheticTestEvent =",
    "let eventPollTimer =",
  );
  assert(
    helperSource.length > 0,
    "Expected event-classification and auto-open helpers in web/app.html",
  );

  const evalAutoOpen = new Function(
    "input",
    `${helperSource}\nreturn shouldAutoOpenSingleEmptyProject(input);`,
  );

  const singleProject = [{ id: "p-1", name: "Solo App", token: "tok-1" }];
  assertEquals(
    evalAutoOpen({
      projectsList: singleProject,
      selectedId: null,
      alreadyAutoOpened: false,
      upgradePending: false,
      projectId: "p-1",
      events: {},
    }),
    true,
  );
  assertEquals(
    evalAutoOpen({
      projectsList: singleProject,
      selectedId: null,
      alreadyAutoOpened: false,
      upgradePending: false,
      projectId: "p-1",
      events: { quickstart_test: [{ bucket: "2026-12-30T10", count: 1 }] },
    }),
    true,
  );
  assertEquals(
    evalAutoOpen({
      projectsList: singleProject,
      selectedId: null,
      alreadyAutoOpened: false,
      upgradePending: false,
      projectId: "p-1",
      events: { signup: [{ bucket: "2026-12-30T10", count: 3 }] },
    }),
    false,
  );
  assertEquals(
    evalAutoOpen({
      projectsList: singleProject,
      selectedId: null,
      alreadyAutoOpened: true,
      upgradePending: false,
      projectId: "p-1",
      events: {},
    }),
    false,
  );
  assertEquals(
    evalAutoOpen({
      projectsList: [
        ...singleProject,
        { id: "p-2", name: "Second App", token: "tok-2" },
      ],
      selectedId: null,
      alreadyAutoOpened: false,
      upgradePending: false,
      projectId: "p-1",
      events: {},
    }),
    false,
  );
  assertEquals(
    evalAutoOpen({
      projectsList: singleProject,
      selectedId: null,
      alreadyAutoOpened: false,
      upgradePending: true,
      projectId: "p-1",
      events: {},
    }),
    false,
  );

  const detailBlock = extractSection(
    html,
    "const renderProjectDetail =",
    "const loadCharts =",
  );
  assertStringIncludes(detailBlock, "autoOpenedSingleEmptyProject = true");
  const listBlock = extractSection(
    html,
    "const renderProjectList =",
    "const renderProjectDetail =",
  );
  assertStringIncludes(listBlock, "shouldAutoOpenSingleEmptyProject(");
});

Deno.test("web/app.html requires a non-empty project name and displays inline validation feedback", async () => {
  const html = await readAppHtml();
  const listBlock = extractSection(
    html,
    "const renderProjectList =",
    "const renderProjectDetail =",
  );
  assert(listBlock.length > 0, "Expected renderProjectList block");

  const formHtml = extractSection(
    listBlock,
    '<form class="row" id="create-project-form">',
    "</div>",
  );
  assertStringIncludes(formHtml, 'id="project-name"');
  assertStringIncludes(formHtml, " required");
  assertStringIncludes(formHtml, 'id="create-msg"');
  assertStringIncludes(formHtml, 'role="alert"');
  assertStringIncludes(listBlock, "Please enter a project name.");
  assertStringIncludes(listBlock, "aria-invalid");
  assertFalse(
    listBlock.includes("if (!name) return;"),
    "Empty project name submit must display inline validation feedback instead of silently returning",
  );
});
