import { assert, assertEquals, assertStringIncludes } from "@std/assert";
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

Deno.test("web/app.html opens newly created project detail view immediately", async () => {
  const html = await readAppHtml();
  const createBlock = extractSection(
    html,
    'document.getElementById("create-project")',
    "db.subscribeQuery(",
  );
  assert(createBlock.length > 0, "Expected create-project handler");
  assertStringIncludes(createBlock, "selectedProjectId = projectId");
  assertStringIncludes(createBlock, "renderProjectDetail()");
  assertStringIncludes(createBlock, "projects = [...projects");
  assertStringIncludes(html, "stopProjectsSubscription");
});

Deno.test("web/app.html adds copy button on project token with PostHog capture", async () => {
  const html = await readAppHtml();
  assertStringIncludes(html, 'id="copy-token"');
  assertStringIncludes(html, '"Copied!"');
  assertStringIncludes(html, '"token_copied"');
});

Deno.test("web/app.html places pre-filled quickstart card above project settings", async () => {
  const html = await readAppHtml();
  const detailBlock = extractSection(
    html,
    "const renderProjectDetail =",
    "const loadCharts =",
  );
  assert(detailBlock.length > 0, "Expected renderProjectDetail");

  const quickstartIdx = detailBlock.indexOf('id="quickstart-section"');
  const webhookIdx = detailBlock.indexOf("<h2>Webhook</h2>");
  const teamIdx = detailBlock.indexOf("Team alert emails");
  const githubIdx = detailBlock.indexOf("<h2>GitHub");

  assert(quickstartIdx !== -1, "Expected quickstart-section in detail view");
  assert(
    quickstartIdx < webhookIdx &&
      quickstartIdx < teamIdx &&
      quickstartIdx < githubIdx,
    "Expected quickstart card above Webhook, Team, and GitHub settings",
  );

  assertStringIncludes(detailBlock, 'data-quickstart-tab="curl"');
  assertStringIncludes(detailBlock, 'data-quickstart-tab="js"');
  assertStringIncludes(detailBlock, 'id="copy-quickstart"');
  assertStringIncludes(detailBlock, '"quickstart_snippet_copied"');
  assertStringIncludes(detailBlock, "Send Test Anomaly");
});

Deno.test("web/app.html quickstart snippets match live sendEvent API", async () => {
  const html = await readAppHtml();
  assertStringIncludes(html, "https://anomalisa.uriv.me/");
  assertStringIncludes(html, 'endpoint: "sendEvent"');
  assertStringIncludes(html, "npm i anomalisa");
  assertStringIncludes(html, 'import { sendEvent } from "anomalisa"');
  assertStringIncludes(html, 'userId: "user-1"');
  assertStringIncludes(html, 'eventName: "signup"');
  assertEquals(html.includes('"jsonrpc"'), false);

  const syntheticPayload = {
    token: "00000000-0000-4000-8000-000000000001",
    userId: "user-1",
    eventName: "signup",
  };
  assertEquals(
    apiDefinition.sendEvent.input.safeParse(syntheticPayload).success,
    true,
  );
});

Deno.test("web/app.html hides quickstart once events exist and escapes project fields", async () => {
  const html = await readAppHtml();
  assertStringIncludes(html, "const escapeHtml =");
  assertStringIncludes(html, "escapeHtml(project.name)");
  assertStringIncludes(html, "escapeHtml(project.token)");
  assertStringIncludes(html, "escapeHtml(p.name)");
  assertStringIncludes(html, "quickstartManualOverride === null");
  assertStringIncludes(html, "? names.length === 0");
  assertStringIncludes(
    html,
    'quickstartEl.style.display = visible ? "" : "none"',
  );
});

Deno.test("web/app.html does not cache empty event counts and always fetches fresh when empty", async () => {
  const html = await readAppHtml();
  assertEquals(
    html.includes("eventCountsCache[p.token] = events;"),
    false,
    "Should not blindly cache empty event maps in renderProjectList",
  );
  assertEquals(
    html.includes("eventCountsCache[project.token] = events;"),
    false,
    "Should not blindly cache empty event maps in loadCharts",
  );
  const loadChartsBlock = extractSection(
    html,
    "const loadCharts =",
    "const loadAnomalies =",
  );
  assert(loadChartsBlock.length > 0, "Expected loadCharts");
  assertStringIncludes(loadChartsBlock, "hasEvents(cached)");
  assertStringIncludes(loadChartsBlock, "forceFresh");
});

Deno.test("web/app.html provides 1-click Send a test event button wired to sendEvent", async () => {
  const html = await readAppHtml();
  const detailBlock = extractSection(
    html,
    "const renderProjectDetail =",
    "const loadCharts =",
  );
  assertStringIncludes(detailBlock, 'id="send-test-event"');
  assertStringIncludes(detailBlock, "Send a test event");
  assertStringIncludes(detailBlock, '"quickstart_test"');
  assertStringIncludes(detailBlock, '"quickstart-test"');
  assertStringIncludes(detailBlock, '"quickstart_test_event_sent"');
  assertStringIncludes(detailBlock, "loadCharts(true)");

  const syntheticPayload = {
    token: "00000000-0000-4000-8000-000000000002",
    userId: "quickstart-test",
    eventName: "quickstart_test",
  };
  assertEquals(
    apiDefinition.sendEvent.input.safeParse(syntheticPayload).success,
    true,
  );
});

Deno.test("web/app.html auto-polls empty projects every 3s and cleans up timer on navigation/logout", async () => {
  const html = await readAppHtml();
  assertStringIncludes(html, "Listening for your first event...");
  assertStringIncludes(html, "stopEventPolling");
  assertStringIncludes(html, "3000");
  assertStringIncludes(html, 'id="first-event-banner"');

  const cleanupCount = html.split("stopEventPolling()").length - 1;
  assert(
    cleanupCount >= 6,
    `Expected stopEventPolling() cleanup across exit paths, found ${cleanupCount}`,
  );
});

Deno.test("web/app.html supports Enter-key submission on email, code, and project-name inputs", async () => {
  const html = await readAppHtml();
  const authModalBlock = extractSection(
    html,
    "const showAuthModal =",
    "const timeAgo =",
  );
  assertStringIncludes(authModalBlock, 'id="email-form"');
  assertStringIncludes(authModalBlock, 'id="code-form"');
  assert(
    /addEventListener\(\s*"submit"/.test(authModalBlock),
    "Expected submit event listener in auth modal",
  );
  assertStringIncludes(authModalBlock, "e.preventDefault()");

  const listBlock = extractSection(
    html,
    "const renderProjectList =",
    "const renderProjectDetail =",
  );
  assertStringIncludes(listBlock, 'id="create-project-form"');
  assert(
    /addEventListener\(\s*"submit"/.test(listBlock),
    "Expected submit event listener in project list",
  );
  assertStringIncludes(listBlock, "e.preventDefault()");
});

Deno.test("web/app.html collapses advanced settings sections inside details when project has 0 events", async () => {
  const html = await readAppHtml();
  const detailBlock = extractSection(
    html,
    "const renderProjectDetail =",
    "const loadCharts =",
  );
  assertStringIncludes(detailBlock, 'data-settings-section="webhook"');
  assertStringIncludes(detailBlock, 'data-settings-section="emails"');
  assertStringIncludes(detailBlock, 'data-settings-section="github"');
  assertStringIncludes(detailBlock, "<details");
  assertStringIncludes(detailBlock, "<summary");
  assertStringIncludes(detailBlock, 'hasCachedEvents ? " open" : ""');
});

Deno.test("web/app.html includes curl, TypeScript, Cloudflare Workers, and Browser errors quickstart tabs", async () => {
  const html = await readAppHtml();
  const detailBlock = extractSection(
    html,
    "const renderProjectDetail =",
    "const loadCharts =",
  );
  assertStringIncludes(detailBlock, 'data-quickstart-tab="curl"');
  assertStringIncludes(detailBlock, 'data-quickstart-tab="js"');
  assertStringIncludes(detailBlock, 'data-quickstart-tab="worker"');
  assertStringIncludes(detailBlock, 'data-quickstart-tab="browser"');
  assertStringIncludes(detailBlock, "TypeScript");
  assertStringIncludes(detailBlock, "Cloudflare Workers");
  assertStringIncludes(detailBlock, "Browser errors");
  assertStringIncludes(html, "captureClientErrors");
  assertStringIncludes(html, "waitUntil");
});

Deno.test("web/app.html exposes canonical link for /app", async () => {
  const html = await readAppHtml();
  assertStringIncludes(
    html,
    '<link rel="canonical" href="https://anomalisa.uriv.me/app" />',
  );
});

Deno.test("web/app.html lets developers reopen setup snippets and prompts after quickstart_test only", async () => {
  const html = await readAppHtml();
  const detailBlock = extractSection(
    html,
    "const renderProjectDetail =",
    "const loadAnomalies =",
  );
  assert(detailBlock.length > 0, "Expected renderProjectDetail");

  assertStringIncludes(detailBlock, 'id="toggle-quickstart"');
  assertStringIncludes(detailBlock, 'aria-controls="quickstart-section"');
  assertStringIncludes(detailBlock, "aria-expanded");
  assertStringIncludes(detailBlock, "Setup snippet");
  assertStringIncludes(detailBlock, "Hide setup");
  assertStringIncludes(detailBlock, 'id="test-only-callout"');
  assertStringIncludes(detailBlock, 'id="open-setup-from-callout"');
  assertStringIncludes(detailBlock, "isTestEventOnly");
  assertStringIncludes(detailBlock, "syncQuickstartUi");
});

Deno.test("web/app.html waits for loadBillingStatus before pendingUpgrade and skips checkout for Pro accounts", async () => {
  const html = await readAppHtml();
  const authBlock = extractSection(
    html,
    "db.subscribeAuth(",
    "</html>",
  );
  assert(authBlock.length > 0, "Expected subscribeAuth block");
  const pendingIdx = authBlock.indexOf("if (pendingUpgrade)");
  assert(pendingIdx !== -1, "Expected pendingUpgrade handling");
  const pendingBlock = authBlock.slice(pendingIdx);

  const loadIdx = pendingBlock.indexOf("await loadBillingStatus()");
  const checkoutIdx = pendingBlock.indexOf("startProCheckout(");
  assert(
    loadIdx !== -1,
    "Expected pendingUpgrade to await loadBillingStatus()",
  );
  assert(
    checkoutIdx !== -1 && loadIdx < checkoutIdx,
    "Expected loadBillingStatus() to resolve before startProCheckout()",
  );
  assertStringIncludes(pendingBlock, "isProBillingStatus");
  assertStringIncludes(pendingBlock, "billingBanner =");

  const checkoutFnBlock = extractSection(
    html,
    "const startProCheckout =",
    "const openBillingPortal =",
  );
  assertStringIncludes(checkoutFnBlock, "isProBillingStatus");
});
