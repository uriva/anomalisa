import {
  assert,
  assertEquals,
  assertFalse,
  assertStringIncludes,
} from "@std/assert";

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
  assertStringIncludes(script, 'fetch("/notify-signup"');
  assertStringIncludes(script, "headers: authHeaders()");
  assertStringIncludes(script, "headers: authHeaders(refreshToken)");
});
