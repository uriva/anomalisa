import {
  assert,
  assertEquals,
  assertFalse,
  assertStringIncludes,
} from "@std/assert";
import { z } from "zod/v4";
import { apiDefinition } from "../src/api.ts";

const curlBodyPattern =
  /curl -X POST https:\/\/anomalisa\.uriv\.me[\s\S]*?-d <span class="str">'([^']+)'<\/span>/;

const sendEventRequestSchema = z.object({
  endpoint: z.literal("sendEvent"),
  payload: apiDefinition.sendEvent.input,
}).strict();

const extractCurlBody = (html: string) => {
  const match = html.match(curlBodyPattern);
  assert(match, "Expected curl example with -d JSON body in web/docs.html");
  return match[1];
};

Deno.test("web/docs.html curl example sends a valid typed-api sendEvent payload", async () => {
  const html = await Deno.readTextFile(new URL("./docs.html", import.meta.url));
  assertFalse(html.toLowerCase().includes("jsonrpc"));
  assertFalse(html.toLowerCase().includes("json-rpc"));
  const parsed = sendEventRequestSchema.parse(
    JSON.parse(extractCurlBody(html)),
  );
  assertEquals(parsed.endpoint, "sendEvent");
  assert(parsed.payload.token.length > 0);
  assert(parsed.payload.eventName.length > 0);
});
Deno.test("web/docs.html documents SDK additions, webhooks, frameworks, and self-hosting anchor", async () => {
  const html = await Deno.readTextFile(new URL("./docs.html", import.meta.url));
  assertStringIncludes(html, "conversionDrop");
  assertStringIncludes(html, "getEventCounts");
  assertStringIncludes(html, "baseUrl");
  assertStringIncludes(html, "X-Anomalisa-Signature");
  assertStringIncludes(html, "verifyWebhookSignature");
  assertStringIncludes(html, "Cloudflare Workers");
  assertStringIncludes(html, "Next.js App Router");
  assertStringIncludes(html, "Hono");
  assertStringIncludes(html, "Express");
  assertStringIncludes(html, 'id="self-hosting"');
  assertStringIncludes(html, "STRIPE_SECRET_KEY");
  assertStringIncludes(html, "STRIPE_WEBHOOK_SECRET");
  assertStringIncludes(html, "STRIPE_PRO_PRICE_ID");
});

Deno.test("web/docs.html has clean plain punctuation without em/en dashes or prose -- separators", async () => {
  const html = await Deno.readTextFile(new URL("./docs.html", import.meta.url));
  assertEquals(html.match(/[—–]/g), null);
  assertEquals(html.match(/\s--\s/g), null);
});

Deno.test("README.md mentions conversionDrop and does not point to missing webhook docs", async () => {
  const readme = await Deno.readTextFile(
    new URL("../README.md", import.meta.url),
  );
  assertStringIncludes(readme, "conversionDrop");
  assertFalse(readme.toLowerCase().includes("missing webhook"));
});

Deno.test("web/docs.html links to all 14 framework, problem, and use-case guides", async () => {
  const html = await Deno.readTextFile(new URL("./docs.html", import.meta.url));
  assertStringIncludes(html, "Framework &amp; use-case guides");
  [
    "/guides",
    "/guides/cloudflare-workers",
    "/guides/nextjs",
    "/guides/hono",
    "/guides/conversion-drop-alerts",
    "/guides/stripe-webhook-payment-drop-alerts",
    "/guides/nodejs-express-fastify",
    "/guides/cron-background-job-monitoring",
    "/guides/slack-discord-pagerduty-webhook-alerts",
    "/guides/silent-conversion-drop-alerts",
    "/guides/lightweight-anomaly-detection-without-prometheus",
    "/guides/welford-poisson-anomaly-detection-typescript",
    "/guides/api-abuse-retry-loop-detection",
    "/guides/vercel-serverless-event-monitoring",
    "/guides/error-tracking-vs-business-event-anomaly-alerts",
  ].forEach((href) => assertStringIncludes(html, `href="${href}"`));
});

Deno.test("web/docs.html documents authToken for read APIs, sendEvents, createEventBatcher, and omits max_user_counts", async () => {
  const html = await Deno.readTextFile(new URL("./docs.html", import.meta.url));
  assertStringIncludes(html, "authToken");
  assertStringIncludes(html, "Authorization: Bearer");
  assertStringIncludes(html, "sendEvents");
  assertStringIncludes(html, "createEventBatcher");
  assertFalse(html.includes("max_user_counts"));

  const preTexts = Array.from(
    html.matchAll(/<pre\s+class="code-block"[^>]*>([\s\S]*?)<\/pre>/g),
    (match) => match[1].replace(/<[^>]+>/g, ""),
  );
  const readCalls = preTexts.flatMap((text) =>
    Array.from(
      text.matchAll(/\b(getAnomalies|getEventCounts)\s*\(\s*\{[^}]*\}/g),
      (match) => match[0],
    )
  );
  assert(
    readCalls.length >= 2,
    `Expected getAnomalies and getEventCounts snippets in web/docs.html`,
  );
  readCalls.forEach((call) =>
    assert(
      call.includes("authToken"),
      `Docs snippet calls ${call} without authToken`,
    )
  );
});

Deno.test("web/docs.html includes a semantic h1, sequential headings, and top nav links", async () => {
  const html = await Deno.readTextFile(new URL("./docs.html", import.meta.url));
  const levels = Array.from(
    html.matchAll(/<h([1-6])\b/g),
    (m) => Number(m[1]),
  );
  assert(levels.length > 1, "Expected headings in web/docs.html");
  assertEquals(
    levels[0],
    1,
    "Expected first heading in web/docs.html to be h1",
  );
  levels.slice(1).forEach((level, index) => {
    const prev = levels[index];
    assert(
      level <= prev + 1,
      `Heading level skipped from h${prev} to h${level}`,
    );
  });
  const navMatch = html.match(/<nav\b[^>]*>([\s\S]*?)<\/nav>/);
  assert(navMatch, "Expected top <nav> in web/docs.html");
  assertStringIncludes(navMatch[1], 'href="/calculator"');
  assertStringIncludes(navMatch[1], 'href="/guides"');
  assertStringIncludes(navMatch[1], 'href="/app?from=docs&amp;cta=nav"');
});

Deno.test("web/docs.html renders semantic pre code blocks with accessible Copy buttons and PostHog capture", async () => {
  const html = await Deno.readTextFile(new URL("./docs.html", import.meta.url));
  const preBlocks = Array.from(
    html.matchAll(/<pre\s+class="code-block"[^>]*>([\s\S]*?)<\/pre>/g),
  );
  assert(
    preBlocks.length >= 16,
    `Expected at least 16 <pre class="code-block"> blocks, found ${preBlocks.length}`,
  );
  assertFalse(
    html.includes('<div class="code-block"'),
    "Expected all code blocks to use semantic <pre> instead of <div>",
  );
  preBlocks.forEach((match) =>
    assertFalse(
      match[1].includes("&nbsp;"),
      "Expected <pre> code blocks to use plain spaces instead of &nbsp;",
    )
  );
  assertStringIncludes(html, "navigator.clipboard.writeText");
  assertStringIncludes(html, '"Copied"');
  assertStringIncludes(html, "docs_snippet_copied");
  assertStringIncludes(html, "aria-label");
  assertStringIncludes(html, 'btn.type = "button"');
});

Deno.test("web/docs.html renders top CTA bar, detection math, and footer /calculator links with attribution, cta_clicked, and bot guard", async () => {
  const html = await Deno.readTextFile(new URL("./docs.html", import.meta.url));
  const ctaMatch = html.match(
    /<div class="docs-cta-bar"[^>]*>([\s\S]*?)<\/div>/,
  );
  assert(ctaMatch, "Expected .docs-cta-bar near top of web/docs.html");
  const installIdx = html.indexOf("<h2>Install</h2>");
  assert(
    ctaMatch.index !== undefined && ctaMatch.index < installIdx,
    "Expected .docs-cta-bar to appear before <h2>Install</h2>",
  );
  assertStringIncludes(ctaMatch[1], 'href="/app?from=docs&amp;cta=app"');
  assertStringIncludes(ctaMatch[1], "Get a free project token");
  assertStringIncludes(ctaMatch[1], 'href="/calculator"');
  assertStringIncludes(ctaMatch[1], 'href="/#playground"');
  assertStringIncludes(ctaMatch[1], "Try live simulator");
  assertStringIncludes(ctaMatch[1], 'href="/guides"');
  assertStringIncludes(ctaMatch[1], "Integration guides");

  const mathStart = html.indexOf("<h2>How detection works</h2>");
  const selfHostStart = html.indexOf('<h2 id="self-hosting">');
  assert(mathStart > 0 && selfHostStart > mathStart);
  assertStringIncludes(
    html.slice(mathStart, selfHostStart),
    'href="/calculator',
  );

  const footerMatch = html.match(
    /<div class="footer">([\s\S]*?)<\/div>\s*<\/div>/,
  );
  assert(footerMatch, "Expected .footer in web/docs.html");
  assertStringIncludes(footerMatch[1], 'href="/calculator"');

  assertStringIncludes(html, '"cta_clicked"');
  assertStringIncludes(html, "navigator.webdriver");
  assertStringIncludes(
    html,
    "HeadlessChrome|bot|crawler|spider|Playwright|Puppeteer|Selenium",
  );
});

Deno.test("web/docs.html wraps every .field-table in an overflow-x: auto container", async () => {
  const html = await Deno.readTextFile(new URL("./docs.html", import.meta.url));
  const tableWrapRule = html.match(/\.table-wrap\s*\{[^}]*\}/);
  assert(tableWrapRule, "Expected .table-wrap CSS rule in web/docs.html");
  assertStringIncludes(tableWrapRule[0], "overflow-x: auto");

  const totalTables = Array.from(
    html.matchAll(/<table class="field-table">/g),
  ).length;
  const wrappedTables = Array.from(
    html.matchAll(/<div class="table-wrap">\s*<table class="field-table">/g),
  ).length;
  assert(
    totalTables >= 5,
    `Expected at least 5 field tables, found ${totalTables}`,
  );
  assertEquals(
    wrappedTables,
    totalTables,
    "Expected every .field-table to be wrapped in .table-wrap",
  );
});

Deno.test("README.md includes top product links, curl quickstart, getEventCounts, and Stripe env vars", async () => {
  const readme = await Deno.readTextFile(
    new URL("../README.md", import.meta.url),
  );
  const howItWorksIdx = readme.indexOf("## how it works");
  assert(howItWorksIdx > 0, "Expected ## how it works section in README.md");
  const intro = readme.slice(0, howItWorksIdx);
  [
    "https://anomalisa.uriv.me/app",
    "https://anomalisa.uriv.me/calculator",
    "https://anomalisa.uriv.me/#playground",
    "https://anomalisa.uriv.me/guides",
  ].forEach((url) => assertStringIncludes(intro, url));

  const readmeCurlMatch = readme.match(
    /curl -X POST https:\/\/anomalisa\.uriv\.me[\s\S]*?-d '([^']+)'/,
  );
  assert(
    readmeCurlMatch,
    "Expected copyable curl quickstart snippet in README.md",
  );
  const parsed = sendEventRequestSchema.parse(JSON.parse(readmeCurlMatch[1]));
  assertEquals(parsed.endpoint, "sendEvent");

  assertStringIncludes(readme, "getEventCounts");
  assertStringIncludes(readme, "authToken");
  assertStringIncludes(readme, "sendEvents");
  assertStringIncludes(readme, "createEventBatcher");
  assertFalse(readme.includes("max_user_counts"));
  const readmeReadCalls = Array.from(
    readme.matchAll(/\b(getAnomalies|getEventCounts)\s*\(\s*\{[^}]*\}/g),
    (match) => match[0],
  );
  assert(readmeReadCalls.length >= 2);
  readmeReadCalls.forEach((call) =>
    assert(
      call.includes("authToken"),
      `README snippet calls ${call} without authToken`,
    )
  );
  assertStringIncludes(readme, "STRIPE_SECRET_KEY");
  assertStringIncludes(readme, "STRIPE_WEBHOOK_SECRET");
  assertStringIncludes(readme, "STRIPE_PRO_PRICE_ID");
});

Deno.test("scripts/buildNpm.ts and deno.json configure v0.2.1 discoverability keywords", async () => {
  const [buildNpm, denoJsonRaw] = await Promise.all([
    Deno.readTextFile(new URL("../scripts/buildNpm.ts", import.meta.url)),
    Deno.readTextFile(new URL("../deno.json", import.meta.url)),
  ]);
  const denoJson = JSON.parse(denoJsonRaw);
  const [major, minor, patch] = String(denoJson.version).split(".").map(Number);
  assert(
    major > 0 || minor > 2 || (minor === 2 && patch >= 1),
    `Expected deno.json version >= 0.2.1, got ${denoJson.version}`,
  );
  [
    "typescript",
    "cloudflare-workers",
    "nextjs",
    "hono",
    "nodejs",
    "bun",
    "deno",
    "webhooks",
    "conversion-rate",
    "zero-config",
    "poisson",
  ].forEach((kw) => assertStringIncludes(buildNpm, `"${kw}"`));
});

const extractAnchorTags = (html: string): string[] =>
  Array.from(html.matchAll(/<a\b[^>]*>/g), (match) => match[0]);

const attrValue = (tag: string, name: string): string | null => {
  const match = tag.match(new RegExp(`${name}="([^"]*)"`));
  return match ? match[1] : null;
};

Deno.test("web/docs.html attributes every /app link with from=docs and cta and tracks surface=docs", async () => {
  const html = await Deno.readTextFile(new URL("./docs.html", import.meta.url));
  const appAnchors = extractAnchorTags(html).filter((tag) =>
    (attrValue(tag, "href") ?? "").startsWith("/app")
  );
  assert(
    appAnchors.length >= 10,
    `Expected at least 10 /app links in web/docs.html, found ${appAnchors.length}`,
  );
  assertFalse(
    html.includes('href="/app"'),
    "Expected zero bare /app links without ?from=docs&cta= attribution",
  );
  appAnchors.forEach((tag) => {
    const rawHref = attrValue(tag, "href") ?? "";
    const parsed = new URL(
      rawHref.replaceAll("&amp;", "&"),
      "https://anomalisa.uriv.me",
    );
    const cta = parsed.searchParams.get("cta") ?? "";
    assertEquals(parsed.pathname, "/app");
    assertEquals(parsed.searchParams.get("from"), "docs");
    assert(cta.length > 0, `Missing cta param on ${tag}`);
    assertEquals(
      attrValue(tag, "data-docs-cta"),
      cta,
      `Expected matching data-docs-cta on ${tag}`,
    );
  });

  const listenerMatch = html.match(
    /document\.querySelectorAll\("\[data-docs-cta\]"\)[\s\S]*?\}\);/,
  );
  assert(listenerMatch, "Expected [data-docs-cta] click listener");
  assertStringIncludes(
    listenerMatch[0],
    'window.posthog?.capture("cta_clicked"',
  );
  assertStringIncludes(listenerMatch[0], 'surface: "docs"');
  assertStringIncludes(listenerMatch[0], "cta");
  assertFalse(listenerMatch[0].includes("preventDefault"));
});

const extractCodeBlocks = (html: string): string[] =>
  Array.from(
    html.matchAll(/<pre\s+class="code-block"[^>]*>([\s\S]*?)<\/pre>/g),
    (match) =>
      match[1]
        .replace(/<[^>]+>/g, "")
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">"),
  );

const parseJsonLdBlocks = (html: string): Record<string, unknown>[] =>
  Array.from(
    html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g),
    (match) => JSON.parse(match[1]),
  );

Deno.test("web/docs.html documents typed createClient<EventName> and includes it in the SDK import list", async () => {
  const html = await Deno.readTextFile(new URL("./docs.html", import.meta.url));
  const codeBlocks = extractCodeBlocks(html);
  const importBlock = codeBlocks.find((block) =>
    block.includes('from "anomalisa"') && block.includes("sendEvent")
  );
  assert(importBlock, "Expected SDK import snippet in web/docs.html");
  assertStringIncludes(importBlock, "createClient");

  assertStringIncludes(html, "<h2>createClient</h2>");
  const typedClientBlock = codeBlocks.find((block) =>
    block.includes("createClient<") && block.includes("token:")
  );
  assert(
    typedClientBlock,
    "Expected copyable createClient<EventName>({ token }) snippet in web/docs.html",
  );
  assertStringIncludes(typedClientBlock, "sendEvent(");
  assertStringIncludes(typedClientBlock, "createEventBatcher(");
});

Deno.test("web/docs.html documents zero-install npx anomalisa CLI commands with copyable code blocks", async () => {
  const html = await Deno.readTextFile(new URL("./docs.html", import.meta.url));
  assertStringIncludes(html, "<h2>CLI (npx anomalisa)</h2>");
  const codeBlocks = extractCodeBlocks(html);
  assert(
    codeBlocks.some((block) =>
      block.includes("npx anomalisa check ") &&
      !block.includes("--conversion")
    ),
    "Expected copyable npx anomalisa check snippet in web/docs.html",
  );
  assert(
    codeBlocks.some((block) =>
      block.includes("npx anomalisa check --conversion")
    ),
    "Expected copyable npx anomalisa check --conversion snippet in web/docs.html",
  );
  assert(
    codeBlocks.some((block) => block.includes("npx anomalisa send")),
    "Expected copyable npx anomalisa send snippet in web/docs.html",
  );
  assertStringIncludes(html, "--json");
  assertStringIncludes(html, "ANOMALISA_TOKEN");
  assertStringIncludes(html, "Exit codes");
});

Deno.test("web/docs.html includes SVG favicon and valid TechArticle + BreadcrumbList JSON-LD", async () => {
  const html = await Deno.readTextFile(new URL("./docs.html", import.meta.url));
  assertStringIncludes(html, '<link rel="icon"');
  assertStringIncludes(html, "data:image/svg+xml");

  const blocks = parseJsonLdBlocks(html);
  const article = blocks.find((item) => item["@type"] === "TechArticle");
  assert(article, "Expected TechArticle JSON-LD block in web/docs.html");
  assertEquals(article["@context"], "https://schema.org");
  assertEquals(article.url, "https://anomalisa.uriv.me/docs");
  assertEquals(article.image, "https://anomalisa.uriv.me/og.png");
  assert(
    typeof article.headline === "string" && article.headline.length > 0,
    "Expected non-empty TechArticle headline",
  );
  assert(
    typeof article.description === "string" && article.description.length > 0,
    "Expected non-empty TechArticle description",
  );

  const breadcrumb = blocks.find((item) => item["@type"] === "BreadcrumbList");
  assert(breadcrumb, "Expected BreadcrumbList JSON-LD block in web/docs.html");
  assertEquals(breadcrumb["@context"], "https://schema.org");
  assert(Array.isArray(breadcrumb.itemListElement));
  assertEquals(breadcrumb.itemListElement.length, 2);
  assertEquals(breadcrumb.itemListElement[0], {
    "@type": "ListItem",
    position: 1,
    name: "Home",
    item: "https://anomalisa.uriv.me/",
  });
  assertEquals(breadcrumb.itemListElement[1], {
    "@type": "ListItem",
    position: 2,
    name: "Docs",
    item: "https://anomalisa.uriv.me/docs",
  });
});
