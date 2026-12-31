import {
  assert,
  assertEquals,
  assertFalse,
  assertStringIncludes,
} from "@std/assert";
import { posthogClientScript } from "../src/analytics.ts";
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
  env: {
    webdriver: boolean;
    userAgent: string;
    innerWidth?: number;
    innerHeight?: number;
    screen?: { width: number; height: number };
  },
): { initialized: boolean; scriptInserted: boolean } => {
  const state = { scriptInserted: false };
  const fakeWindow: {
    posthog?: { _i?: { length: number } };
    innerWidth?: number;
    innerHeight?: number;
    screen?: { width: number; height: number };
  } = {
    innerWidth: env.innerWidth,
    innerHeight: env.innerHeight,
    screen: env.screen,
  };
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
  run(fakeWindow, fakeDocument, {
    webdriver: env.webdriver,
    userAgent: env.userAgent,
  });
  const ph = fakeWindow.posthog;
  return {
    initialized: Boolean(ph && Array.isArray(ph._i) && ph._i.length > 0),
    scriptInserted: state.scriptInserted,
  };
};

Deno.test("web/index.html, web/docs.html, /calculator, and /guides share the tightened PostHog bot guard and web/app.html remains guarded", async () => {
  const [indexHtml, appHtml, docsHtml, guidesRes] = await Promise.all([
    Deno.readTextFile(new URL("./index.html", import.meta.url)),
    Deno.readTextFile(new URL("./app.html", import.meta.url)),
    Deno.readTextFile(new URL("./docs.html", import.meta.url)),
    httpHandler(new Request("https://anomalisa.uriv.me/guides")),
  ]);
  const calcHtml = renderCalculatorPage();
  const guidesHtml = await guidesRes.text();

  const expectedSnippet = normalizeWhitespace(posthogClientScript);
  assertEquals(extractPosthogSnippet(indexHtml), expectedSnippet);
  assertEquals(extractPosthogSnippet(docsHtml), expectedSnippet);
  assertEquals(extractPosthogSnippet(calcHtml), expectedSnippet);
  assertEquals(extractPosthogSnippet(guidesHtml), expectedSnippet);

  const appScriptBody = extractPosthogScriptBlock(appHtml);
  assertStringIncludes(appScriptBody, "navigator.webdriver");
  assertStringIncludes(
    appScriptBody,
    "HeadlessChrome|bot|crawler|spider|Playwright|Puppeteer|Selenium",
  );

  const scriptBody = extractPosthogScriptBlock(indexHtml);
  assertStringIncludes(scriptBody, "navigator.webdriver");
  assertStringIncludes(
    scriptBody,
    "HeadlessChrome|bot|crawler|spider|Playwright|Puppeteer|Selenium",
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
    { webdriver: false, userAgent: "Mozilla/5.0 PhantomJS/2.1.1" },
    { webdriver: false, userAgent: "Mozilla/5.0 Chrome-Lighthouse" },
    {
      webdriver: false,
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.0.0 Safari/537.36",
    },
    {
      webdriver: false,
      userAgent:
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Safari/537.36",
    },
    {
      webdriver: false,
      userAgent:
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
      innerWidth: 800,
      innerHeight: 600,
    },
    {
      webdriver: false,
      userAgent:
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
      innerWidth: 1280,
      innerHeight: 720,
      screen: { width: 800, height: 600 },
    },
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

  const allowedEnvs = [
    {
      webdriver: false,
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36",
      innerWidth: 1440,
      innerHeight: 900,
    },
    {
      webdriver: false,
      userAgent:
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/115.0.0.0 Safari/537.36",
      innerWidth: 1440,
      innerHeight: 900,
      screen: { width: 1920, height: 1080 },
    },
    {
      webdriver: false,
      userAgent:
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36",
      innerWidth: 800,
      innerHeight: 600,
    },
    {
      webdriver: false,
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
      innerWidth: 1440,
      innerHeight: 900,
    },
    {
      webdriver: false,
      userAgent:
        "Mozilla/5.0 (X11; Linux x86_64; rv:135.0) Gecko/20100101 Firefox/135.0",
      innerWidth: 1440,
      innerHeight: 900,
    },
  ];
  allowedEnvs.forEach((env) => {
    assertEquals(
      runPosthogSnippetWithEnv(scriptBody, env),
      { initialized: true, scriptInserted: true },
      `Expected PostHog init allowed for ${JSON.stringify(env)}`,
    );
  });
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
        /document\.querySelectorAll\("\[data-guide-cta\]"\)[\s\S]*?\}\);/,
      );
      assert(
        listenerMatch,
        `Expected [data-guide-cta] click listener on ${path}`,
      );
      assertStringIncludes(
        listenerMatch[0],
        'window.posthog?.capture("cta_clicked"',
      );
      assertStringIncludes(listenerMatch[0], "surface:");
      assertStringIncludes(listenerMatch[0], "cta,");
      assertStringIncludes(listenerMatch[0], "href");
      assertEquals(listenerMatch[0].includes("preventDefault"), false);
    }),
  );
});
