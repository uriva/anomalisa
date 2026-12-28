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

Deno.test("web/docs.html links to all framework and use-case guides", async () => {
  const html = await Deno.readTextFile(new URL("./docs.html", import.meta.url));
  assertStringIncludes(html, "Framework &amp; use-case guides");
  [
    "/guides",
    "/guides/cloudflare-workers",
    "/guides/nextjs",
    "/guides/hono",
    "/guides/conversion-drop-alerts",
  ].forEach((href) => assertStringIncludes(html, `href="${href}"`));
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
  assertStringIncludes(navMatch[1], 'href="/guides"');
  assertStringIncludes(navMatch[1], 'href="/app"');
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
