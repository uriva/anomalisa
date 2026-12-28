import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { guides } from "../src/guides.ts";
import { httpHandler } from "../src/server.ts";

const normalizeWhitespace = (value: string) =>
  value.replace(/\s+/g, " ").trim();

const extractPosthogSnippet = (html: string) => {
  const match = html.match(
    /<script>\s*!function \(t, e\) \{[\s\S]*?posthog\.init\([\s\S]*?\);\s*<\/script>/,
  );
  assert(match, "Expected PostHog init <script> block");
  return normalizeWhitespace(match[0]);
};

Deno.test("web/index.html includes PostHog script with exception capture", async () => {
  const html = await Deno.readTextFile(
    new URL("./index.html", import.meta.url),
  );
  assertStringIncludes(html, "posthog");
  assertStringIncludes(
    html,
    "phc_rjtFQTqewBSkcMXu7VwMPjzojSSLdxygumxwrxDcZVaU",
  );
  assertStringIncludes(html, "capture_exceptions: true");
  assertStringIncludes(html, "upgrade_clicked");
});

Deno.test("web/index.html tracks playground_cta_clicked on simulator CTAs without blocking navigation", async () => {
  const html = await Deno.readTextFile(
    new URL("./index.html", import.meta.url),
  );
  const pgCtaMatch = html.match(/<div class="pg-cta">([\s\S]*?)<\/div>/);
  assert(pgCtaMatch, "Expected .pg-cta container in web/index.html");
  assertStringIncludes(pgCtaMatch[1], 'href="/app"');
  assertStringIncludes(pgCtaMatch[1], 'data-pg-cta="app"');
  assertStringIncludes(pgCtaMatch[1], 'href="/guides/conversion-drop-alerts"');
  assertStringIncludes(pgCtaMatch[1], 'data-pg-cta="conversion-drop-guide"');

  const listenerMatch = html.match(
    /document\.querySelectorAll\("\.pg-cta a"\)[\s\S]*?\}\);/,
  );
  assert(listenerMatch, "Expected click listener on .pg-cta a links");
  assertStringIncludes(
    listenerMatch[0],
    'window.posthog?.capture("playground_cta_clicked"',
  );
  assertStringIncludes(listenerMatch[0], "target:");
  assertStringIncludes(listenerMatch[0], "href");
  assertEquals(listenerMatch[0].includes("preventDefault"), false);
});

Deno.test("web/app.html includes PostHog with user identification and client error capture", async () => {
  const html = await Deno.readTextFile(
    new URL("./app.html", import.meta.url),
  );
  assertStringIncludes(html, "posthog");
  assertStringIncludes(
    html,
    "phc_rjtFQTqewBSkcMXu7VwMPjzojSSLdxygumxwrxDcZVaU",
  );
  assertStringIncludes(html, "capture_exceptions: true");
  assertStringIncludes(html, "posthog.identify");
  assertStringIncludes(html, "posthog.reset");
  assertStringIncludes(html, "app_authenticated");
  assertStringIncludes(html, "test_anomaly_clicked");
  assertStringIncludes(html, "upgrade_clicked");
});

Deno.test("web/docs.html includes PostHog script with exception capture", async () => {
  const html = await Deno.readTextFile(
    new URL("./docs.html", import.meta.url),
  );
  assertStringIncludes(html, "posthog");
  assertStringIncludes(
    html,
    "phc_rjtFQTqewBSkcMXu7VwMPjzojSSLdxygumxwrxDcZVaU",
  );
  assertStringIncludes(html, "capture_exceptions: true");
});

Deno.test("GET /guides and /guides/:slug include the exact PostHog snippet used by / and /docs plus CTA click tracking", async () => {
  const [indexHtml, docsHtml] = await Promise.all([
    Deno.readTextFile(new URL("./index.html", import.meta.url)),
    Deno.readTextFile(new URL("./docs.html", import.meta.url)),
  ]);
  const expectedSnippet = extractPosthogSnippet(indexHtml);
  assertEquals(extractPosthogSnippet(docsHtml), expectedSnippet);

  const paths = ["/guides", ...guides.map(({ slug }) => `/guides/${slug}`)];
  await Promise.all(
    paths.map(async (path) => {
      const res = await httpHandler(
        new Request(`https://anomalisa.uriv.me${path}`),
      );
      assertEquals(res.status, 200);
      const html = await res.text();
      assertEquals(
        extractPosthogSnippet(html),
        expectedSnippet,
        `PostHog snippet mismatch on ${path}`,
      );
      const ctaMatch = html.match(
        /<div class="cta-actions">([\s\S]*?)<\/div>/,
      );
      assert(ctaMatch, `Expected .cta-actions on ${path}`);
      assertStringIncludes(ctaMatch[1], 'data-guide-cta="app"');
      assertStringIncludes(ctaMatch[1], 'data-guide-cta="docs"');

      const listenerMatch = html.match(
        /document\.querySelectorAll\("\.cta-box a"\)[\s\S]*?\}\);/,
      );
      assert(listenerMatch, `Expected .cta-box a click listener on ${path}`);
      assertStringIncludes(
        listenerMatch[0],
        'window.posthog?.capture("guide_cta_clicked"',
      );
      assertStringIncludes(listenerMatch[0], "target:");
      assertStringIncludes(listenerMatch[0], "href");
      assertEquals(listenerMatch[0].includes("preventDefault"), false);
    }),
  );
});
