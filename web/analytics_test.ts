import {
  assert,
  assertEquals,
  assertFalse,
  assertStringIncludes,
} from "@std/assert";
import { renderCalculatorPage } from "../src/calculator.ts";
import { guides } from "../src/guides.ts";
import { httpHandler } from "../src/server.ts";

const normalizeWhitespace = (value: string) =>
  value.replace(/\s+/g, " ").trim();

const extractPosthogScriptBlock = (html: string) => {
  const match = html.match(
    /<script>([\s\S]*?posthog\.init\([\s\S]*?\);[\s\S]*?)<\/script>/,
  );
  assert(match, "Expected PostHog init <script> block");
  return match[1];
};

const extractPosthogSnippet = (html: string) =>
  normalizeWhitespace(`<script>${extractPosthogScriptBlock(html)}</script>`);

const runPosthogSnippetWithEnv = (
  scriptSource: string,
  env: { webdriver: boolean; userAgent: string },
): { initialized: boolean; scriptInserted: boolean } => {
  const state = { scriptInserted: false };
  const fakeWindow: { posthog?: { _i?: { length: number } } } = {};
  const fakeDocument = {
    createElement: () => ({
      type: "",
      crossOrigin: "",
      async: false,
      src: "",
    }),
    getElementsByTagName: () => [{
      parentNode: {
        insertBefore: () => {
          state.scriptInserted = true;
        },
      },
    }],
  };
  const run = new Function("window", "document", "navigator", scriptSource);
  run(fakeWindow, fakeDocument, env);
  const ph = fakeWindow.posthog;
  return {
    initialized: Boolean(ph && Array.isArray(ph._i) && ph._i.length > 0),
    scriptInserted: state.scriptInserted,
  };
};

Deno.test("web/index.html, web/app.html, web/docs.html, /calculator, and /guides share the bot/webdriver-guarded PostHog init", async () => {
  const [indexHtml, appHtml, docsHtml, guidesRes] = await Promise.all([
    Deno.readTextFile(new URL("./index.html", import.meta.url)),
    Deno.readTextFile(new URL("./app.html", import.meta.url)),
    Deno.readTextFile(new URL("./docs.html", import.meta.url)),
    httpHandler(new Request("https://anomalisa.uriv.me/guides")),
  ]);
  const calcHtml = renderCalculatorPage();
  const guidesHtml = await guidesRes.text();

  const indexSnippet = extractPosthogSnippet(indexHtml);
  assertEquals(extractPosthogSnippet(appHtml), indexSnippet);
  assertEquals(extractPosthogSnippet(docsHtml), indexSnippet);
  assertEquals(extractPosthogSnippet(calcHtml), indexSnippet);
  assertEquals(extractPosthogSnippet(guidesHtml), indexSnippet);

  const scriptBody = extractPosthogScriptBlock(indexHtml);
  assertStringIncludes(scriptBody, "navigator.webdriver");
  assertStringIncludes(
    scriptBody,
    "/HeadlessChrome|bot|crawler|spider|Playwright|Puppeteer|Selenium/i",
  );

  const blockedEnvs = [
    { webdriver: true, userAgent: "Mozilla/5.0 Chrome/120.0.0.0" },
    { webdriver: false, userAgent: "Mozilla/5.0 HeadlessChrome/120.0.0.0" },
    { webdriver: false, userAgent: "Googlebot/2.1" },
    { webdriver: false, userAgent: "CustomCrawler/1.0" },
    { webdriver: false, userAgent: "Baiduspider/2.0" },
    { webdriver: false, userAgent: "Playwright/1.44" },
    { webdriver: false, userAgent: "Puppeteer/22.0" },
    { webdriver: false, userAgent: "Selenium/4.0" },
  ];
  blockedEnvs.forEach((env) => {
    const result = runPosthogSnippetWithEnv(scriptBody, env);
    assertFalse(
      result.initialized,
      `Expected PostHog init skipped for ${JSON.stringify(env)}`,
    );
    assertFalse(
      result.scriptInserted,
      `Expected PostHog script not inserted for ${JSON.stringify(env)}`,
    );
  });

  const normalResult = runPosthogSnippetWithEnv(scriptBody, {
    webdriver: false,
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36",
  });
  assertEquals(normalResult, { initialized: true, scriptInserted: true });
});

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
  assertStringIncludes(html, 'window.posthog?.capture("cta_clicked"');
});

Deno.test("web/index.html tracks playground_cta_clicked on simulator CTAs without blocking navigation", async () => {
  const html = await Deno.readTextFile(
    new URL("./index.html", import.meta.url),
  );
  const pgCtaMatch = html.match(/<div class="pg-cta">([\s\S]*?)<\/div>/);
  assert(pgCtaMatch, "Expected .pg-cta container in web/index.html");
  assertStringIncludes(
    pgCtaMatch[1],
    'href="/app?from=landing&cta=playground"',
  );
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

Deno.test("GET /guides and /guides/:slug include the PostHog snippet used by /docs plus CTA click tracking", async () => {
  const docsHtml = await Deno.readTextFile(
    new URL("./docs.html", import.meta.url),
  );
  const expectedSnippet = extractPosthogSnippet(docsHtml);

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
