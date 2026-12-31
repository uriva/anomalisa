import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import * as anomalisaSdk from "../mod.ts";
import {
  guides,
  guidesLastmod,
  guideUrl,
  renderGuideIndex,
  renderGuidePage,
  siteOrigin,
} from "./guides.ts";

const expectedSlugs = [
  "cloudflare-workers",
  "nextjs",
  "hono",
  "conversion-drop-alerts",
  "stripe-webhook-payment-drop-alerts",
  "nodejs-express-fastify",
  "cron-background-job-monitoring",
  "slack-discord-pagerduty-webhook-alerts",
  "silent-conversion-drop-alerts",
  "lightweight-anomaly-detection-without-prometheus",
  "welford-poisson-anomaly-detection-typescript",
  "api-abuse-retry-loop-detection",
  "vercel-serverless-event-monitoring",
  "error-tracking-vs-business-event-anomaly-alerts",
];

const expectedCalculatorModes: Record<string, "counts" | "conversion"> = {
  "cloudflare-workers": "counts",
  "nextjs": "counts",
  "hono": "counts",
  "conversion-drop-alerts": "conversion",
  "stripe-webhook-payment-drop-alerts": "conversion",
  "nodejs-express-fastify": "counts",
  "cron-background-job-monitoring": "counts",
  "slack-discord-pagerduty-webhook-alerts": "counts",
  "silent-conversion-drop-alerts": "conversion",
  "lightweight-anomaly-detection-without-prometheus": "counts",
  "welford-poisson-anomaly-detection-typescript": "counts",
  "api-abuse-retry-loop-detection": "counts",
  "vercel-serverless-event-monitoring": "counts",
  "error-tracking-vs-business-event-anomaly-alerts": "conversion",
};

type ParsedJsonLd = {
  "@context"?: string;
  "@type"?: string;
  headline?: string;
  url?: string;
  image?: string;
  itemListElement?: {
    "@type": string;
    position: number;
    name: string;
    item?: string;
    url?: string;
  }[];
  mainEntity?: {
    "@type": string;
    numberOfItems: number;
    itemListElement: {
      "@type": string;
      position: number;
      name: string;
      url: string;
    }[];
  };
};

const parseJsonLdScripts = (html: string): ParsedJsonLd[] =>
  Array.from(
    html.matchAll(
      /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g,
    ),
    (match) => JSON.parse(match[1]),
  );

const metaContent = (html: string, key: string): string => {
  const match = html.match(
    new RegExp(`<meta[^>]*(?:property|name)="${key}"[^>]*content="([^"]*)"`),
  );
  assert(match, `Missing meta tag for ${key}`);
  return match[1];
};

const extractSdkImports = (code: string): string[] =>
  Array.from(
    code.matchAll(/import\s*\{([^}]+)\}\s*from\s*["']anomalisa["']/g),
    (match) =>
      match[1]
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part.length > 0 && !part.startsWith("type "))
        .map((part) => part.split(/\s+as\s+/)[0].trim()),
  ).flat();

const sdkExportNames = new Set(Object.keys(anomalisaSdk));

Deno.test("guides list contains all 14 expected guides with unique slugs, calculatorMode, and verified SDK imports", () => {
  assertEquals(guidesLastmod, "2026-12-31");
  assertEquals(
    guides.map(({ slug }) => slug),
    expectedSlugs,
  );
  assertEquals(new Set(guides.map(({ slug }) => slug)).size, 14);
  guides.forEach((guide) =>
    assertEquals(
      guide.calculatorMode,
      expectedCalculatorModes[guide.slug],
      `Unexpected calculatorMode for ${guide.slug}`,
    )
  );

  const importedNames = guides.flatMap((guide) =>
    guide.sections.flatMap((section) => [
      ...(section.codes ?? []).flatMap((code) =>
        extractSdkImports(code.content)
      ),
      ...(section.subsections ?? []).flatMap((sub) =>
        (sub.codes ?? []).flatMap((code) => extractSdkImports(code.content))
      ),
    ])
  );

  assert(importedNames.length > 0, "Expected SDK imports in guide snippets");
  importedNames.forEach((name) =>
    assert(
      sdkExportNames.has(name),
      `Guide snippet imports non-existent export "${name}" from "anomalisa"`,
    )
  );
});

Deno.test("renderGuideIndex emits CollectionPage + ItemList JSON-LD and twitter:image:alt", () => {
  const html = renderGuideIndex();
  assertEquals(html.match(/[—–]/g), null);
  assertEquals(
    metaContent(html, "twitter:image:alt"),
    metaContent(html, "og:image:alt"),
  );

  const blocks = parseJsonLdScripts(html);
  assertEquals(blocks.length, 1);
  const collection = blocks[0];
  assertEquals(collection["@context"], "https://schema.org");
  assertEquals(collection["@type"], "CollectionPage");
  assertEquals(collection.url, `${siteOrigin}/guides`);

  const itemList = collection.mainEntity;
  assert(itemList, "Expected mainEntity ItemList");
  assertEquals(itemList["@type"], "ItemList");
  assertEquals(itemList.numberOfItems, expectedSlugs.length);
  assertEquals(
    itemList.itemListElement.map((item) => [item.position, item.url]),
    expectedSlugs.map((slug, index) => [index + 1, guideUrl(slug)]),
  );
});

Deno.test("renderGuidePage emits TechArticle with image, BreadcrumbList, twitter:image:alt, and copy buttons", () => {
  guides.forEach((guide) => {
    const html = renderGuidePage(guide.slug);
    assert(html, `Expected HTML for ${guide.slug}`);
    assertEquals(html.match(/[—–]/g), null, `Found dash in ${guide.slug}`);

    assertEquals(
      metaContent(html, "twitter:image:alt"),
      metaContent(html, "og:image:alt"),
    );

    const blocks = parseJsonLdScripts(html);
    assertEquals(
      blocks.length,
      2,
      `Expected TechArticle and BreadcrumbList on ${guide.slug}`,
    );

    const [article, breadcrumb] = blocks;
    assertEquals(article["@context"], "https://schema.org");
    assertEquals(article["@type"], "TechArticle");
    assertEquals(article.headline, guide.title);
    assertEquals(article.url, guideUrl(guide.slug));
    assertEquals(article.image, `${siteOrigin}/og.png`);

    assertEquals(breadcrumb["@context"], "https://schema.org");
    assertEquals(breadcrumb["@type"], "BreadcrumbList");
    assertEquals(breadcrumb.itemListElement, [
      {
        "@type": "ListItem",
        position: 1,
        name: "Home",
        item: `${siteOrigin}/`,
      },
      {
        "@type": "ListItem",
        position: 2,
        name: "Guides",
        item: `${siteOrigin}/guides`,
      },
      {
        "@type": "ListItem",
        position: 3,
        name: guide.title,
        item: guideUrl(guide.slug),
      },
    ]);

    const preCount = Array.from(html.matchAll(/<pre\b[^>]*>/g)).length;
    const copyButtonCount = Array.from(
      html.matchAll(/class="btn-copy-code"/g),
    ).length;
    assertEquals(
      copyButtonCount,
      preCount,
      `Expected one copy button per code block on ${guide.slug}`,
    );
    assertStringIncludes(html, "guide_snippet_copied");
    assertStringIncludes(html, '"cta_clicked"');
    assertEquals(html.includes("guide_cta_clicked"), false);
    assertStringIncludes(
      html,
      `href="/calculator?mode=${guide.calculatorMode}"`,
    );
    assertStringIncludes(
      html,
      `href="/app?from=guide&amp;slug=${guide.slug}&amp;cta=app"`,
    );
    assertStringIncludes(html, "navigator.webdriver");
    assertStringIncludes(
      html,
      "HeadlessChrome|bot|crawler|spider|Playwright|Puppeteer|Selenium",
    );
  });
});

Deno.test("problem and comparison guides cover target topics, deep-links, and canonical blog link", () => {
  const silentHtml = renderGuidePage("silent-conversion-drop-alerts") ?? "";
  assertStringIncludes(silentHtml, "conversionDrop");
  assertStringIncludes(silentHtml, "percentageDrop");
  assertStringIncludes(silentHtml, "sendEvent");
  assertStringIncludes(silentHtml, "/calculator?mode=conversion");

  const promHtml = renderGuidePage(
    "lightweight-anomaly-detection-without-prometheus",
  ) ?? "";
  assertStringIncludes(promHtml, "Prometheus");
  assertStringIncludes(promHtml, "Grafana");
  assertStringIncludes(promHtml, "Welford");
  assertStringIncludes(promHtml, "Poisson");
  assertStringIncludes(promHtml, "sendEvent");
  assertStringIncludes(promHtml, "/calculator?mode=counts");

  const welfordHtml = renderGuidePage(
    "welford-poisson-anomaly-detection-typescript",
  ) ?? "";
  assertStringIncludes(welfordHtml, "Welford");
  assertStringIncludes(welfordHtml, "Poisson");
  assertStringIncludes(
    welfordHtml,
    'href="https://uriv.me/blog/anomaly-detection-with-welford-and-kv"',
  );
  assertStringIncludes(welfordHtml, "/calculator?mode=counts");

  const abuseHtml = renderGuidePage("api-abuse-retry-loop-detection") ?? "";
  assertStringIncludes(abuseHtml, "userSpike");
  assertStringIncludes(abuseHtml, "userId");
  assertStringIncludes(abuseHtml, "3.5 sigma");
  assertStringIncludes(abuseHtml, "sendEvent");
  assertStringIncludes(abuseHtml, "/calculator?mode=counts");

  const vercelHtml = renderGuidePage("vercel-serverless-event-monitoring") ??
    "";
  assertStringIncludes(vercelHtml, "waitUntil");
  assertStringIncludes(vercelHtml, "sendEvent");
  assertStringIncludes(vercelHtml, "sendEvents");
  assertStringIncludes(vercelHtml, "percentageDrop");
  assertStringIncludes(vercelHtml, "/calculator?mode=counts");

  const errorVsBizHtml = renderGuidePage(
    "error-tracking-vs-business-event-anomaly-alerts",
  ) ?? "";
  assertStringIncludes(errorVsBizHtml, "Welford");
  assertStringIncludes(errorVsBizHtml, "Poisson");
  assertStringIncludes(errorVsBizHtml, "conversionDrop");
  assertStringIncludes(errorVsBizHtml, "captureClientErrors");
  assertStringIncludes(errorVsBizHtml, "sendEvent");
  assertStringIncludes(errorVsBizHtml, "/calculator?mode=conversion");
});

Deno.test("new guides cover target topics and verified APIs", () => {
  const stripeHtml = renderGuidePage("stripe-webhook-payment-drop-alerts") ??
    "";
  assertStringIncludes(stripeHtml, "sendEvent");
  assertStringIncludes(stripeHtml, "conversionDrop");
  assertStringIncludes(stripeHtml, "verifyWebhookSignature");
  assertStringIncludes(stripeHtml, "X-Anomalisa-Signature");

  const nodeHtml = renderGuidePage("nodejs-express-fastify") ?? "";
  assertStringIncludes(nodeHtml, "Express");
  assertStringIncludes(nodeHtml, "Fastify");
  assertStringIncludes(nodeHtml, "Bun");
  assertStringIncludes(nodeHtml, "sendEvent");
  assertStringIncludes(nodeHtml, "userSpike");
  assertStringIncludes(nodeHtml, "Prometheus");

  const cronHtml = renderGuidePage("cron-background-job-monitoring") ?? "";
  assertStringIncludes(cronHtml, "percentageDrop");
  assertStringIncludes(cronHtml, "2h");
  assertStringIncludes(cronHtml, "6h");
  assertStringIncludes(cronHtml, "24h");
  assertStringIncludes(cronHtml, "curl");
  assertStringIncludes(cronHtml, "sendEvent");

  const webhookHtml = renderGuidePage(
    "slack-discord-pagerduty-webhook-alerts",
  ) ?? "";
  assertStringIncludes(webhookHtml, "verifyWebhookSignature");
  assertStringIncludes(webhookHtml, "X-Anomalisa-Signature");
  assertStringIncludes(webhookHtml, "Slack");
  assertStringIncludes(webhookHtml, "Discord");
  assertStringIncludes(webhookHtml, "PagerDuty");
  assertStringIncludes(webhookHtml, "GitHub");
});

const allGuideCodeBlocks = () =>
  guides.flatMap((guide) =>
    guide.sections.flatMap((section) => [
      ...(section.codes ?? []).map((code) => ({
        slug: guide.slug,
        label: code.label ?? "",
        content: code.content,
      })),
      ...(section.subsections ?? []).flatMap((sub) =>
        (sub.codes ?? []).map((code) => ({
          slug: guide.slug,
          label: code.label ?? "",
          content: code.content,
        }))
      ),
    ])
  );

Deno.test("guide snippets calling getAnomalies or getEventCounts always include authToken and omit stale max_user_counts", () => {
  const readCalls = allGuideCodeBlocks().flatMap(({ slug, label, content }) =>
    Array.from(
      content.matchAll(/\b(getAnomalies|getEventCounts)\s*\(\s*\{[^}]*\}/g),
      (match) => ({ slug, label, call: match[0] }),
    )
  );
  assert(
    readCalls.length >= 7,
    `Expected at least 7 getAnomalies/getEventCounts calls in guides, found ${readCalls.length}`,
  );
  readCalls.forEach(({ slug, label, call }) =>
    assert(
      call.includes("authToken"),
      `Guide "${slug}" (${label}) calls ${call} without authToken (would fail with HTTP 401)`,
    )
  );

  guides.forEach((guide) => {
    const html = renderGuidePage(guide.slug) ?? "";
    assertEquals(
      html.includes("max_user_counts"),
      false,
      `Found stale max_user_counts in guide "${guide.slug}"`,
    );
  });

  const nodeHtml = renderGuidePage("nodejs-express-fastify") ?? "";
  assertStringIncludes(nodeHtml, "createEventBatcher");
  assertStringIncludes(nodeHtml, "sendEvents");
});

const extractAnchorTags = (html: string): string[] =>
  Array.from(html.matchAll(/<a\b[^>]*>/g), (match) => match[0]);

const attrValue = (tag: string, name: string): string | null => {
  const match = tag.match(new RegExp(`${name}="([^"]*)"`));
  return match ? match[1] : null;
};

Deno.test("renderGuideIndex and renderGuidePage attribute every /app link and track cta_clicked with surface and slug", () => {
  const indexHtml = renderGuideIndex();
  const indexAppAnchors = extractAnchorTags(indexHtml).filter((tag) =>
    (attrValue(tag, "href") ?? "").startsWith("/app")
  );
  assertEquals(indexAppAnchors.length, 3);
  assertEquals(indexHtml.includes('href="/app"'), false);
  assertEquals(
    indexAppAnchors.map((tag) => attrValue(tag, "data-guide-cta")),
    ["nav", "app", "footer"],
  );
  indexAppAnchors.forEach((tag) => {
    const rawHref = attrValue(tag, "href") ?? "";
    const parsed = new URL(rawHref.replaceAll("&amp;", "&"), siteOrigin);
    assertEquals(parsed.pathname, "/app");
    assertEquals(parsed.searchParams.get("from"), "guides");
    assertEquals(
      parsed.searchParams.get("cta"),
      attrValue(tag, "data-guide-cta"),
    );
    assertEquals(parsed.searchParams.get("slug"), null);
  });
  assertStringIncludes(indexHtml, 'surface: "guides"');
  assertEquals(indexHtml.includes("guide_cta_clicked"), false);

  guides.forEach(({ slug }) => {
    const html = renderGuidePage(slug) ?? "";
    const appAnchors = extractAnchorTags(html).filter((tag) =>
      (attrValue(tag, "href") ?? "").startsWith("/app")
    );
    assertEquals(appAnchors.length, 3, `Expected 3 /app links on ${slug}`);
    assertEquals(html.includes('href="/app"'), false);
    assertEquals(
      appAnchors.map((tag) => attrValue(tag, "data-guide-cta")),
      ["nav", "app", "footer"],
    );
    appAnchors.forEach((tag) => {
      const rawHref = attrValue(tag, "href") ?? "";
      const parsed = new URL(rawHref.replaceAll("&amp;", "&"), siteOrigin);
      assertEquals(parsed.pathname, "/app");
      assertEquals(parsed.searchParams.get("from"), "guide");
      assertEquals(parsed.searchParams.get("slug"), slug);
      assertEquals(
        parsed.searchParams.get("cta"),
        attrValue(tag, "data-guide-cta"),
      );
    });
    assertStringIncludes(html, 'surface: "guide"');
    assertStringIncludes(html, `slug: "${slug}"`);
  });
});
