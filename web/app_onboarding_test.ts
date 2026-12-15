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
  assertStringIncludes(
    html,
    'quickstartEl.style.display = names.length === 0 ? "" : "none"',
  );
});
