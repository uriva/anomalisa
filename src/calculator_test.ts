import {
  assert,
  assertEquals,
  assertFalse,
  assertStringIncludes,
} from "@std/assert";
import {
  analyzeConversionDrop,
  analyzeEventCounts,
  analyzeUserSpikes,
  calculatorUrl,
  conversionPresets,
  countPresets,
  parseConversionRows,
  parseEventCounts,
  renderCalculatorPage,
  userSpikePresets,
} from "./calculator.ts";
import { renderGuideIndex, renderGuidePage, siteOrigin } from "./guides.ts";
import { httpHandler } from "./server.ts";

const normalizeWhitespace = (value: string) =>
  value.replace(/\s+/g, " ").trim();

const extractPosthogSnippet = (html: string) => {
  const match = html.match(
    /<script>[\s\S]*?posthog\.init\([\s\S]*?\);[\s\S]*?<\/script>/,
  );
  assert(match, "Expected PostHog init <script> block");
  return normalizeWhitespace(match[0]);
};

const metaContent = (html: string, key: string): string => {
  const match = html.match(
    new RegExp(`<meta[^>]*(?:property|name)="${key}"[^>]*content="([^"]*)"`),
  );
  assert(match, `Missing meta tag for ${key}`);
  return match[1];
};

type ParsedJsonLd = {
  "@context"?: string;
  "@type"?: string;
  name?: string;
  url?: string;
  applicationCategory?: string;
  itemListElement?: {
    "@type": string;
    position: number;
    name: string;
    item: string;
  }[];
};

const parseJsonLdScripts = (html: string): ParsedJsonLd[] =>
  Array.from(
    html.matchAll(
      /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g,
    ),
    (match) => JSON.parse(match[1]),
  );

const forbiddenVendorNames = [
  "turso",
  "instantdb",
  "forward email",
  "forwardemail",
  "deno deploy",
  "agentmail",
  "stripe",
  "cloudflare",
];

Deno.test("parseEventCounts parses comma, space, and newline separated counts", () => {
  assertEquals(parseEventCounts("10, 20, 30\n40 50\t60"), [
    10,
    20,
    30,
    40,
    50,
    60,
  ]);
  assertEquals(parseEventCounts("  45, invalid, -3, 12.6, 0 "), [45, 13, 0]);
  assertEquals(parseEventCounts(""), []);
});

Deno.test("analyzeEventCounts detects silent checkout drop via Welford + Poisson", () => {
  const preset = countPresets.find((p) => p.id === "checkout-drop");
  assert(preset, "Expected checkout-drop preset");
  const result = analyzeEventCounts(parseEventCounts(preset.data));
  assertEquals(result.verdict, "drop");
  assert(result.baselineMean > 40, "Expected baseline mean > 40");
  assert(result.baselineStdDev > 0, "Expected positive std dev");
  assert(result.poissonP < 1e-3, "Expected Poisson p < 1e-3");
  assert(result.zScore < -3, "Expected z-score < -3");
  assert(result.flaggedIndices.includes(result.values.length - 1));
});

Deno.test("analyzeEventCounts detects API error spike via near-Poisson test", () => {
  const preset = countPresets.find((p) => p.id === "api-error-spike");
  assert(preset, "Expected api-error-spike preset");
  const result = analyzeEventCounts(parseEventCounts(preset.data));
  assertEquals(result.verdict, "spike");
  assertEquals(result.overdispersed, false);
  assert(result.poissonP < 1e-3, "Expected Poisson p < 1e-3");
  assert(result.zScore > 3, "Expected z-score > 3");
  assert(result.flaggedIndices.includes(result.values.length - 1));
});

Deno.test("analyzeEventCounts stays normal on noisy overdispersed traffic", () => {
  const preset = countPresets.find((p) => p.id === "normal-noisy");
  assert(preset, "Expected normal-noisy preset");
  const result = analyzeEventCounts(parseEventCounts(preset.data));
  assertEquals(result.verdict, "normal");
  assertEquals(result.overdispersed, true);
  assertEquals(result.flaggedIndices, []);
});

Deno.test("analyzeEventCounts handles cold-start burst and short warm-up baselines", () => {
  const burst = analyzeEventCounts([0, 0, 7]);
  assertEquals(burst.verdict, "spike");
  assertEquals(burst.rule, "coldStart");

  const warmup = analyzeEventCounts([10, 12]);
  assertEquals(warmup.verdict, "normal");
  assertEquals(warmup.rule, "warmup");
});

Deno.test("parseConversionRows parses CSV with optional headers or day labels", () => {
  const parsed = parseConversionRows(
    "exposures,conversions\n100,50\nDay 2,120,62\n80,95",
  );
  assertEquals(parsed, [
    { label: "Day 1", exposures: 100, conversions: 50 },
    { label: "Day 2", exposures: 120, conversions: 62 },
    { label: "Day 3", exposures: 80, conversions: 80 },
  ]);
});

Deno.test("analyzeConversionDrop distinguishes repeat-user false alarm from real broken signup flow", () => {
  const stickyPreset = conversionPresets.find((p) => p.id === "sticky-repeat");
  assert(stickyPreset, "Expected sticky-repeat preset");
  const stickyResult = analyzeConversionDrop({
    rows: parseConversionRows(stickyPreset.data),
    repeatMultiplier: stickyPreset.repeatMultiplier,
    recentWindowDays: stickyPreset.recentWindowDays,
  });
  assertEquals(stickyResult.naiveAlert, true);
  assert(stickyResult.naiveZ <= -3.0, "Expected naive z <= -3.0");
  assertEquals(stickyResult.adjustedAlert, false);
  assert(stickyResult.adjustedZ > -3.0, "Expected adjusted z > -3.0");
  assert(stickyResult.phi > 1, "Expected day-to-day overdispersion phi > 1");
  assert(
    stickyResult.deffBaseline > 1,
    "Expected repeat-user design effect > 1",
  );

  const brokenPreset = conversionPresets.find((p) => p.id === "broken-signup");
  assert(brokenPreset, "Expected broken-signup preset");
  const brokenResult = analyzeConversionDrop({
    rows: parseConversionRows(brokenPreset.data),
    repeatMultiplier: brokenPreset.repeatMultiplier,
    recentWindowDays: brokenPreset.recentWindowDays,
  });
  assertEquals(brokenResult.naiveAlert, true);
  assertEquals(brokenResult.adjustedAlert, true);
  assert(brokenResult.adjustedZ <= -3.0, "Expected adjusted z <= -3.0");
  assert(brokenResult.absDrop >= 0.08, "Expected >= 8pp drop");
  assert(brokenResult.relDrop >= 0.1, "Expected >= 10% relative drop");
  assertEquals(brokenResult.sustainedDailyDrop, true);

  const uniqueUsers = analyzeConversionDrop({
    rows: parseConversionRows(stickyPreset.data),
    repeatMultiplier: 1.0,
    recentWindowDays: stickyPreset.recentWindowDays,
  });
  assertEquals(uniqueUsers.naiveZ, stickyResult.naiveZ);
  assert(
    Math.abs(stickyResult.adjustedZ) < Math.abs(uniqueUsers.adjustedZ),
    "Higher repeat multiplier must shrink adjusted |z|",
  );
});

Deno.test("GET and HEAD /calculator serve 200 SEO-ready page with valid JSON-LD, PostHog, and clean copy", async () => {
  const [res, slashRes, headRes, indexHtml] = await Promise.all([
    httpHandler(new Request("https://anomalisa.uriv.me/calculator")),
    httpHandler(new Request("https://anomalisa.uriv.me/calculator/")),
    httpHandler(
      new Request("https://anomalisa.uriv.me/calculator", { method: "HEAD" }),
    ),
    Deno.readTextFile(new URL("../web/index.html", import.meta.url)),
  ]);

  assertEquals(res.status, 200);
  assertEquals(slashRes.status, 200);
  assertEquals(headRes.status, 200);
  assertEquals(await headRes.text(), "");
  assertStringIncludes(res.headers.get("content-type") ?? "", "text/html");

  const html = await res.text();
  assertEquals(html, renderCalculatorPage());
  assertEquals(html.match(/[—–]/g), null, "Found em/en dash on /calculator");

  const lower = html.toLowerCase();
  forbiddenVendorNames.forEach((vendor) =>
    assertFalse(
      lower.includes(vendor),
      `Found forbidden vendor name "${vendor}" on /calculator`,
    )
  );

  assertStringIncludes(
    html,
    `<link rel="canonical" href="${calculatorUrl}" />`,
  );
  assertEquals(
    metaContent(html, "twitter:image:alt"),
    metaContent(html, "og:image:alt"),
  );
  assertEquals(metaContent(html, "og:url"), calculatorUrl);

  const blocks = parseJsonLdScripts(html);
  assertEquals(blocks.length, 2);
  const [webApp, breadcrumb] = blocks;
  assertEquals(webApp["@context"], "https://schema.org");
  assertEquals(webApp["@type"], "WebApplication");
  assertEquals(webApp.url, calculatorUrl);
  assertEquals(breadcrumb["@context"], "https://schema.org");
  assertEquals(breadcrumb["@type"], "BreadcrumbList");
  assertEquals(breadcrumb.itemListElement, [
    { "@type": "ListItem", position: 1, name: "Home", item: `${siteOrigin}/` },
    {
      "@type": "ListItem",
      position: 2,
      name: "Calculator",
      item: calculatorUrl,
    },
  ]);

  const levels = Array.from(html.matchAll(/<h([1-6])\b/g), (m) => Number(m[1]));
  assertEquals(levels[0], 1);
  levels.slice(1).forEach((level, index) =>
    assert(
      level <= levels[index] + 1,
      `Heading level skipped from h${levels[index]} to h${level}`,
    )
  );

  assertEquals(
    extractPosthogSnippet(html),
    extractPosthogSnippet(indexHtml),
  );
  [
    "calculator_run",
    "calculator_mode_switched",
    "calculator_preset_loaded",
    "calculator_share_copied",
    "cta_clicked",
  ].forEach((eventName) => assertStringIncludes(html, eventName));
  assertFalse(
    html.includes("calculator_cta_clicked"),
    "Expected deduplicated single cta_clicked event without calculator_cta_clicked",
  );

  assertStringIncludes(html, "Your data never leaves your browser");
  assertStringIncludes(html, "Copy shareable link");
  assertStringIncludes(html, "100,000 events/month");
  assertStringIncludes(
    html,
    'href="/app?from=calculator&amp;mode=counts&amp;cta=nav"',
  );
  assertStringIncludes(html, 'surface: "calculator"');
  assertStringIncludes(html, 'page: "calculator"');
  assertStringIncludes(html, '"/app?from=calculator&mode=" + state.mode');
  assertStringIncludes(html, 'href="/docs"');
  assertStringIncludes(html, "@media (max-width: 680px)");
  assertStringIncludes(html, "min-height: 44px");

  const scriptMatches = Array.from(
    html.matchAll(/<script>([\s\S]*?)<\/script>/g),
    (match) => match[1],
  );
  assert(scriptMatches.length >= 2, "Expected PostHog and calculator scripts");
  scriptMatches.forEach((scriptSource) => {
    const compiled = new Function(scriptSource);
    assertEquals(typeof compiled, "function");
  });
});

Deno.test("sitemap.xml, llms.txt, landing page, and guides link cleanly to /calculator", async () => {
  const [sitemapRes, llmsRes, indexHtml] = await Promise.all([
    httpHandler(new Request("https://anomalisa.uriv.me/sitemap.xml")),
    httpHandler(new Request("https://anomalisa.uriv.me/llms.txt")),
    Deno.readTextFile(new URL("../web/index.html", import.meta.url)),
  ]);

  const sitemap = await sitemapRes.text();
  assertStringIncludes(sitemap, `<loc>${calculatorUrl}</loc>`);

  const llms = await llmsRes.text();
  assertStringIncludes(llms, calculatorUrl);

  const navMatch = indexHtml.match(/<nav class="nav-links">([\s\S]*?)<\/nav>/);
  assert(navMatch, "Expected top nav in web/index.html");
  assertStringIncludes(
    navMatch[1],
    '<a href="/calculator" class="nav-link primary-only">Calculator</a>',
  );

  const playgroundMatch = indexHtml.match(
    /<section class="section" id="playground">([\s\S]*?)<\/section>/,
  );
  assert(playgroundMatch, "Expected #playground section in web/index.html");
  assertStringIncludes(playgroundMatch[1], 'href="/calculator"');

  assertStringIncludes(renderGuideIndex(), 'href="/calculator"');
  const guideHtml = renderGuidePage("conversion-drop-alerts") ?? "";
  assertStringIncludes(guideHtml, 'href="/calculator"');
});

const extractAnchorTags = (html: string): string[] =>
  Array.from(html.matchAll(/<a\b[^>]*>/g), (match) => match[0]);

const attrValue = (tag: string, name: string): string | null => {
  const match = tag.match(new RegExp(`${name}="([^"]*)"`));
  return match ? match[1] : null;
};

Deno.test("renderCalculatorPage attributes every /app CTA and fires a single cta_clicked event per click", () => {
  const html = renderCalculatorPage();
  const appAnchors = extractAnchorTags(html).filter((tag) =>
    (attrValue(tag, "href") ?? "").startsWith("/app")
  );
  assertEquals(appAnchors.length, 6);

  const expectedCtas = [
    "nav",
    "inline-app",
    "inline-app",
    "inline-app",
    "bottom-app",
    "footer",
  ];
  assertEquals(
    appAnchors.map((tag) => attrValue(tag, "data-calc-cta")),
    expectedCtas,
  );
  appAnchors.forEach((tag, index) => {
    const rawHref = attrValue(tag, "href") ?? "";
    const parsed = new URL(rawHref.replaceAll("&amp;", "&"), siteOrigin);
    assertEquals(parsed.pathname, "/app");
    assertEquals(parsed.searchParams.get("from"), "calculator");
    assertEquals(parsed.searchParams.get("mode"), "counts");
    assertEquals(parsed.searchParams.get("cta"), expectedCtas[index]);
    assertEquals(attrValue(tag, "data-calc-app-cta"), "true");
  });

  const ctaListenerMatches = Array.from(
    html.matchAll(
      /document\.querySelectorAll\("\[data-calc-(?:app-)?cta\]"\)\.forEach\(\(link\) => \{\s*link\.addEventListener\("click"/g,
    ),
  );
  assertEquals(
    ctaListenerMatches.length,
    1,
    "Expected a single click listener across calculator CTAs",
  );
  assertFalse(html.includes("calculator_cta_clicked"));

  const helperMatch = html.match(/const buildAppCtaHref =[\s\S]*?;\n/);
  const listenerMatch = html.match(
    /document\.querySelectorAll\("\[data-calc-cta\]"\)[\s\S]*?\}\);\n\s*\}\);\n\s*\}\);/,
  );
  assert(helperMatch, "Expected buildAppCtaHref helper");
  assert(listenerMatch, "Expected [data-calc-cta] click listener");

  const captured: { event: string; props: Record<string, string> }[] = [];
  const makeFakeLink = (cta: string, initialHref: string, isApp: boolean) => {
    const attrs: Record<string, string> = {
      href: initialHref,
      ...(isApp ? { "data-calc-app-cta": "true" } : {}),
    };
    const handlers: (() => void)[] = [];
    return {
      dataset: { calcCta: cta },
      hasAttribute: (k: string) => k in attrs,
      getAttribute: (k: string) => attrs[k] ?? null,
      setAttribute: (k: string, v: string) => {
        attrs[k] = v;
      },
      addEventListener: (_event: string, fn: () => void) => {
        handlers.push(fn);
      },
      click: () => handlers.forEach((fn) => fn()),
    };
  };
  const inlineApp = makeFakeLink(
    "inline-app",
    "/app?from=calculator&mode=counts&cta=inline-app",
    true,
  );
  const inlineDocs = makeFakeLink("inline-docs", "/docs", false);
  const fakeWindow = {
    posthog: {
      capture: (event: string, props: Record<string, string>) => {
        captured.push({ event, props });
      },
    },
  };
  const fakeDocument = {
    querySelectorAll: (sel: string) =>
      sel === "[data-calc-cta]" ? [inlineApp, inlineDocs] : [],
  };
  const run = new Function(
    "window",
    "document",
    "state",
    `${helperMatch[0]}\n${listenerMatch[0]}`,
  );
  run(fakeWindow, fakeDocument, { mode: "conversion" });

  inlineApp.click();
  inlineDocs.click();
  assertEquals(captured, [
    {
      event: "cta_clicked",
      props: {
        surface: "calculator",
        page: "calculator",
        cta: "inline-app",
        mode: "conversion",
        target: "/app",
        href: "/app?from=calculator&mode=conversion&cta=inline-app",
      },
    },
    {
      event: "cta_clicked",
      props: {
        surface: "calculator",
        page: "calculator",
        cta: "inline-docs",
        mode: "conversion",
        target: "/docs",
        href: "/docs",
      },
    },
  ]);
  assertEquals(
    inlineApp.getAttribute("href"),
    "/app?from=calculator&mode=conversion&cta=inline-app",
  );
});

Deno.test("analyzeUserSpikes matches anomaly.ts per-user Welford 3.5-sigma rules and guards", () => {
  const retryPreset = userSpikePresets.find((p) => p.id === "retry-storm");
  assert(retryPreset, "Expected retry-storm preset");
  const retryResult = analyzeUserSpikes(parseEventCounts(retryPreset.data));
  assertEquals(retryResult.verdict, "spike");
  assertEquals(retryResult.rule, "userSpike (3.5 sigma)");
  assert(retryResult.zScore > 3.5, "Expected z-score > 3.5");
  assert(retryResult.flaggedIndices.includes(retryResult.values.length - 1));

  const normalPreset = userSpikePresets.find((p) =>
    p.id === "normal-power-user"
  );
  assert(normalPreset, "Expected normal-power-user preset");
  const normalResult = analyzeUserSpikes(parseEventCounts(normalPreset.data));
  assertEquals(normalResult.verdict, "normal");
  assertEquals(normalResult.flaggedIndices, []);

  // Warmup: fewer than 3 prior data points must not alert.
  const warmup = analyzeUserSpikes([2, 2, 50]);
  assertEquals(warmup.verdict, "normal");
  assertEquals(warmup.rule, "warmup");

  // Guard: count < 3 must not alert even if z > 3.5.
  const lowCount = analyzeUserSpikes([0, 0, 0, 0, 0, 2]);
  assertEquals(lowCount.verdict, "normal");

  // Guard: 0 < mean < 1 requires count >= 5.
  const lowMeanCount4 = analyzeUserSpikes([0, 0, 1, 0, 0, 4]);
  assertEquals(lowMeanCount4.verdict, "normal");
  const lowMeanCount5 = analyzeUserSpikes([0, 0, 1, 0, 0, 5]);
  assertEquals(lowMeanCount5.verdict, "spike");
  assertEquals(lowMeanCount5.rule, "userSpike (3.5 sigma)");
});

Deno.test("renderCalculatorPage includes userSpike mode, CSV upload/drop, and pre-filled SDK + npx anomalisa snippet", () => {
  const html = renderCalculatorPage();

  // 3rd mode tab & panel + URL aliases
  assertStringIncludes(html, 'id="tab-user-spike"');
  assertStringIncludes(html, 'id="panel-user-spike"');
  assertStringIncludes(html, "Per-User Spike / Abuse");
  assertStringIncludes(html, '"userSpike"');
  assertStringIncludes(html, '"user-spike"');

  // CSV file upload & drag-and-drop handlers
  assertStringIncludes(html, 'type="file"');
  assertStringIncludes(html, 'accept=".csv,.txt,text/csv,text/plain"');
  assertStringIncludes(html, "dragover");
  assertStringIncludes(html, "drop");
  assertStringIncludes(html, "calculator_csv_uploaded");

  // Pre-filled SDK + npx anomalisa check snippet section
  assertStringIncludes(html, 'id="calc-event-name"');
  assertStringIncludes(html, 'id="calc-sdk-snippet"');
  assertStringIncludes(html, 'id="calc-cli-snippet"');
  assertStringIncludes(html, 'id="copy-sdk-snippet"');
  assertStringIncludes(html, 'id="copy-cli-snippet"');
  assertStringIncludes(html, "npx anomalisa check");
  assertStringIncludes(html, "npx anomalisa check --user-spike ");
  assertStringIncludes(html, "sendEvent");
  assertStringIncludes(html, "createClient");
  assertStringIncludes(html, "calculator_snippet_copied");
});

Deno.test("calculator buildAppCtaHref forwards sanitized event name alongside mode and from", () => {
  const html = renderCalculatorPage();
  const helperMatch = html.match(/const buildAppCtaHref =[\s\S]*?;\n/);
  assert(helperMatch, "Expected buildAppCtaHref helper");

  const evalHref = new Function(
    "state",
    "cta",
    `${helperMatch[0]}\nreturn buildAppCtaHref(cta);`,
  );

  assertEquals(
    evalHref(
      { mode: "userSpike", eventNames: { userSpike: "  api_request\n" } },
      "inline-app",
    ),
    "/app?from=calculator&mode=userSpike&cta=inline-app&event=api_request",
  );
  assertEquals(
    evalHref(
      {
        mode: "conversion",
        eventNames: { conversion: "signup_started -> signup_completed" },
      },
      "bottom-app",
    ),
    "/app?from=calculator&mode=conversion&cta=bottom-app&event=signup_started%20-%3E%20signup_completed",
  );
  assertEquals(
    evalHref(
      { mode: "counts", eventNames: { counts: "   " } },
      "nav",
    ),
    "/app?from=calculator&mode=counts&cta=nav",
  );
});
