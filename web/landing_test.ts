import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { httpHandler } from "../src/server.ts";

Deno.test("web/index.html has zero em dashes", async () => {
  const html = await Deno.readTextFile(
    new URL("./index.html", import.meta.url),
  );
  const emDashes = html.match(/[—–]/g);
  assertEquals(
    emDashes,
    null,
    "Found em dashes or en dashes in web/index.html",
  );
});

Deno.test("web/index.html contains core copy and value propositions", async () => {
  const html = await Deno.readTextFile(
    new URL("./index.html", import.meta.url),
  );
  const normalizedHtml = html.replace(/\s+/g, " ");

  // Brand and tagline
  assertStringIncludes(normalizedHtml, "anomalisa");
  assertStringIncludes(
    normalizedHtml,
    "Send events, get emailed when something weird happens. No dashboards to stare at. No thresholds to configure. Just statistics and email.",
  );
  assertStringIncludes(
    normalizedHtml,
    "You're shipping fast. Multiple projects, lots of moving parts.",
  );

  // Core features
  assertStringIncludes(normalizedHtml, "Event spike detection");
  assertStringIncludes(normalizedHtml, "Per-user anomalies");
  assertStringIncludes(normalizedHtml, "Zero configuration");
  assertStringIncludes(normalizedHtml, "Open source");

  // Detection modes
  assertStringIncludes(normalizedHtml, "totalCount");
  assertStringIncludes(normalizedHtml, "percentageSpike");
  assertStringIncludes(normalizedHtml, "userSpike");

  // Welford algorithm
  assertStringIncludes(normalizedHtml, "Welford's online algorithm");
  assertStringIncludes(
    normalizedHtml,
    "Three numbers in memory: count, mean, and sum of squared deviations",
  );

  // Honest reality
  assertStringIncludes(normalizedHtml, "The honest engineering reality");
  assertStringIncludes(
    normalizedHtml,
    "It won't catch everything. If your system fails in a way that doesn't affect event counts, you're on your own.",
  );
});

Deno.test("web/index.html contains developer quickstarts and SDK methods", async () => {
  const html = await Deno.readTextFile(
    new URL("./index.html", import.meta.url),
  );

  // Package managers
  assertStringIncludes(html, "npm i anomalisa");
  assertStringIncludes(html, "deno add npm:anomalisa");
  assertStringIncludes(html, "pnpm add anomalisa");
  assertStringIncludes(html, "bun add anomalisa");
  assertStringIncludes(html, "curl -X POST https://anomalisa.uriv.me");

  // SDK functions
  assertStringIncludes(html, "sendEvent");
  assertStringIncludes(html, "captureClientErrors");
});

Deno.test("web/index.html includes pricing section with generous free tier and active Pro upgrade", async () => {
  const html = await Deno.readTextFile(
    new URL("./index.html", import.meta.url),
  );
  const normalizedHtml = html.replace(/\s+/g, " ");

  // Pricing header and tiers
  assertStringIncludes(normalizedHtml, 'id="pricing"');
  assertStringIncludes(normalizedHtml, "Simple, transparent pricing");
  assertStringIncludes(normalizedHtml, "100,000");
  assertStringIncludes(normalizedHtml, "1,000,000");
  assertStringIncludes(normalizedHtml, "Self-Hosted");

  // Active Pro upgrade CTA
  assertStringIncludes(
    normalizedHtml,
    '<a href="/app?upgrade=pro&from=landing&cta=pricing_pro" class="btn btn-primary pricing-btn" data-landing-cta="pricing_pro">Upgrade to Pro</a>',
  );
  assertEquals(normalizedHtml.includes("Coming soon"), false);

  // 48px CTA touch targets
  assertStringIncludes(normalizedHtml, "height: 48px");
  assertStringIncludes(normalizedHtml, "min-height: 48px");
});

Deno.test("web/index.html includes all key outbound and navigation links", async () => {
  const html = await Deno.readTextFile(
    new URL("./index.html", import.meta.url),
  );

  assertStringIncludes(html, 'href="/app?from=landing&cta=nav"');
  assertStringIncludes(html, 'href="/app?from=landing&cta=hero"');
  assertStringIncludes(html, 'href="/app?from=landing&cta=quickstart"');
  assertStringIncludes(html, 'href="/app?from=landing&cta=pricing"');
  assertStringIncludes(html, 'href="/app?from=landing&cta=bottom"');
  assertStringIncludes(html, 'href="/docs"');
  assertStringIncludes(html, 'href="https://github.com/uriva/anomalisa"');
  assertStringIncludes(html, 'href="https://www.npmjs.com/package/anomalisa"');
  assertStringIncludes(
    html,
    'href="https://uriv.me/blog/anomaly-detection-with-welford-and-kv"',
  );
});

Deno.test("web/index.html keeps green dot on logo and omits it on hero chip", async () => {
  const html = await Deno.readTextFile(
    new URL("./index.html", import.meta.url),
  );
  assertStringIncludes(html, 'class="brand-dot"');
  assertEquals(html.includes("badge-status"), false);
  const chipMatch = html.match(
    /<div class="badge-pill">([\s\S]*?)<\/div>/,
  );
  assert(chipMatch, "Expected .badge-pill element");
  assertStringIncludes(
    chipMatch[1],
    "Zero-config statistical anomaly alerts via email",
  );
  assertEquals(chipMatch[1].includes("<div"), false);
});

Deno.test("web/index.html does not mention internal third-party services", async () => {
  const html = await Deno.readTextFile(
    new URL("./index.html", import.meta.url),
  );
  const normalized = html.toLowerCase();
  assertEquals(normalized.includes("forward email"), false);
  assertEquals(normalized.includes("forwardemail"), false);
  assertEquals(normalized.includes("turso"), false);
  assertEquals(normalized.includes("instantdb"), false);
  assertEquals(normalized.includes("deno deploy"), false);
});

Deno.test("GET /robots.txt returns text/plain with sitemap", async () => {
  const res = await httpHandler(
    new Request("https://anomalisa.uriv.me/robots.txt"),
  );
  assertEquals(res.status, 200);
  assertStringIncludes(res.headers.get("content-type") ?? "", "text/plain");
  assertEquals(
    (await res.text()).trim(),
    "User-agent: *\nAllow: /\nSitemap: https://anomalisa.uriv.me/sitemap.xml",
  );
});

Deno.test("GET /sitemap.xml returns application/xml with landing and docs URLs", async () => {
  const res = await httpHandler(
    new Request("https://anomalisa.uriv.me/sitemap.xml"),
  );
  assertEquals(res.status, 200);
  assertStringIncludes(
    res.headers.get("content-type") ?? "",
    "application/xml",
  );
  const body = await res.text();
  assertStringIncludes(body, "<loc>https://anomalisa.uriv.me/</loc>");
  assertStringIncludes(body, "<loc>https://anomalisa.uriv.me/docs</loc>");
});

Deno.test("web/docs.html documents captureClientErrors, raw HTTP curl, and accurate thresholds in image alt", async () => {
  const html = await Deno.readTextFile(
    new URL("./docs.html", import.meta.url),
  );
  assertStringIncludes(html, "captureClientErrors");
  assertStringIncludes(html, "curl -X POST https://anomalisa.uriv.me");
  assertEquals(html.includes("2 sigma"), false);
  assertStringIncludes(html, "3σ/3.5σ and Poisson thresholds");
});

Deno.test("web/app.html only shows Welcome to Anomalisa Pro banner when plan is pro", async () => {
  const html = await Deno.readTextFile(
    new URL("./app.html", import.meta.url),
  );
  const syncBlock = html.match(
    /if \(syncRes\.ok\) \{[\s\S]*?Welcome to Anomalisa Pro!/,
  );
  assert(syncBlock, "Expected syncRes.ok block with Pro welcome banner");
  assertStringIncludes(syncBlock[0], 'billingStatus.plan === "pro"');
});

const channelLuminance = (hex: string, offset: number) => {
  const c = parseInt(hex.slice(offset, offset + 2), 16) / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

const relativeLuminance = (hex: string) =>
  0.2126 * channelLuminance(hex, 1) +
  0.7152 * channelLuminance(hex, 3) +
  0.0722 * channelLuminance(hex, 5);

const contrastRatio = (fg: string, bg: string) => {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
};

Deno.test("web/index.html includes SoftwareApplication JSON-LD structured data", async () => {
  const html = await Deno.readTextFile(
    new URL("./index.html", import.meta.url),
  );
  const match = html.match(
    /<script type="application\/ld\+json">([\s\S]*?)<\/script>/,
  );
  assert(match, "Expected application/ld+json script in web/index.html");
  const ld = JSON.parse(match[1]);
  assertEquals(ld["@context"], "https://schema.org");
  assertEquals(ld["@type"], "SoftwareApplication");
  assertEquals(ld.name, "Anomalisa");
  assertEquals(ld.applicationCategory, "DeveloperApplication");
  assertEquals(ld.url, "https://anomalisa.uriv.me");
  assert(typeof ld.description === "string" && ld.description.length > 0);
});

Deno.test("web/index.html maintains sequential heading levels without skipping levels", async () => {
  const html = await Deno.readTextFile(
    new URL("./index.html", import.meta.url),
  );
  const levels = Array.from(html.matchAll(/<h([1-6])\b/g), (m) => Number(m[1]));
  assert(levels.length > 0, "Expected headings in web/index.html");
  assertEquals(levels[0], 1);
  levels.slice(1).forEach((level, index) => {
    const prev = levels[index];
    assert(
      level <= prev + 1,
      `Heading level skipped from h${prev} to h${level}`,
    );
  });
});

Deno.test("web/index.html makes all scrollable code blocks keyboard-focusable", async () => {
  const html = await Deno.readTextFile(
    new URL("./index.html", import.meta.url),
  );
  const tags = Array.from(
    html.matchAll(/<pre\b[^>]*class="code-block"[^>]*>/g),
    (m) => m[0],
  );
  assert(tags.length >= 7, "Expected code-block <pre> elements");
  tags.forEach((tag) =>
    assertStringIncludes(
      tag,
      'tabindex="0"',
      `Missing tabindex="0" on ${tag}`,
    )
  );
});

Deno.test("web/index.html muted text and code comments meet WCAG AA 4.5:1 contrast", async () => {
  const html = await Deno.readTextFile(
    new URL("./index.html", import.meta.url),
  );
  const mutedMatch = html.match(/--text-muted:\s*(#[0-9a-fA-F]{6})/);
  const commentMatch = html.match(
    /\.code-block\s+\.comment\s*\{[^}]*color:\s*(#[0-9a-fA-F]{6})/,
  );
  assert(mutedMatch, "Expected --text-muted hex color");
  assert(commentMatch, "Expected .code-block .comment hex color");
  const muted = mutedMatch[1];
  const comment = commentMatch[1];
  assert(
    contrastRatio(muted, "#101014") >= 4.5,
    `--text-muted (${muted}) fails 4.5:1 on #101014`,
  );
  assert(
    contrastRatio(muted, "#0e0e12") >= 4.5,
    `--text-muted (${muted}) fails 4.5:1 on #0e0e12`,
  );
  assert(
    contrastRatio(comment, "#0b0b0e") >= 4.5,
    `.code-block .comment (${comment}) fails 4.5:1 on #0b0b0e`,
  );
});

Deno.test("web/index.html includes interactive anomaly playground with 4 presets, trigger button, SVG sparkline, and Welford stats", async () => {
  const html = await Deno.readTextFile(
    new URL("./index.html", import.meta.url),
  );
  assertStringIncludes(html, 'id="playground"');
  assertStringIncludes(html, "Checkout conversion drop");
  assertStringIncludes(html, "Traffic spike");
  assertStringIncludes(html, "2am silent outage");
  assertStringIncludes(html, "Retry-loop bot");
  assertStringIncludes(html, "aria-pressed=");
  assertStringIncludes(html, 'id="pg-trigger-btn"');
  assertStringIncludes(html, 'id="pg-sparkline"');
  assertStringIncludes(html, 'id="pg-email-preview"');
  assertStringIncludes(html, "welfordUpdate");
  assertStringIncludes(html, "poissonTail");
  assertStringIncludes(html, "conversionDrop");
});

Deno.test("web/index.html documents conversionDrop detection mode accurately", async () => {
  const html = await Deno.readTextFile(
    new URL("./index.html", import.meta.url),
  );
  const normalizedHtml = html.replace(/\s+/g, " ");
  assertStringIncludes(
    normalizedHtml,
    '<div class="mode-pill">conversionDrop</div>',
  );
  assertStringIncludes(normalizedHtml, "same-day");
  assertStringIncludes(normalizedHtml, "cohort dilution");
});

Deno.test("web/index.html self-hosting snippet replaces misleading env vars with .env.example and /docs#self-hosting link", async () => {
  const html = await Deno.readTextFile(
    new URL("./index.html", import.meta.url),
  );
  assertEquals(html.includes("DATABASE_URL="), false);
  assertEquals(html.includes("DATABASE_AUTH_TOKEN="), false);
  assertEquals(html.includes("EMAIL_API_KEY="), false);
  assertStringIncludes(html, "cp .env.example .env");
  assertStringIncludes(html, 'href="/docs#self-hosting"');
});

Deno.test("web/index.html links to /guides in top nav, quickstart, and footer", async () => {
  const html = await Deno.readTextFile(
    new URL("./index.html", import.meta.url),
  );
  const navMatch = html.match(/<nav class="nav-links">([\s\S]*?)<\/nav>/);
  const quickstartMatch = html.match(
    /<!-- Three lines to get started -->([\s\S]*?)<\/section>/,
  );
  const footerMatch = html.match(/<footer class="footer">([\s\S]*?)<\/footer>/);
  assert(navMatch, "Expected top nav in web/index.html");
  assert(quickstartMatch, "Expected quickstart section in web/index.html");
  assert(footerMatch, "Expected footer in web/index.html");
  assertStringIncludes(navMatch[1], 'href="/guides"');
  assertStringIncludes(quickstartMatch[1], 'href="/guides"');
  assertStringIncludes(footerMatch[1], 'href="/guides"');
});

Deno.test("web/index.html uses HTTP API naming instead of stale JSON-RPC label", async () => {
  const html = await Deno.readTextFile(
    new URL("./index.html", import.meta.url),
  );
  assertEquals(html.toLowerCase().includes("json-rpc"), false);
  assertEquals(html.toLowerCase().includes("jsonrpc"), false);
  assertStringIncludes(html, "# Raw HTTP API endpoint");
});

Deno.test("web/index.html playground ends with /app and /guides/conversion-drop-alerts CTAs", async () => {
  const html = await Deno.readTextFile(
    new URL("./index.html", import.meta.url),
  );
  const playgroundMatch = html.match(
    /<section class="section" id="playground">([\s\S]*?)<\/section>/,
  );
  assert(playgroundMatch, "Expected #playground section in web/index.html");
  const normalized = playgroundMatch[1].replace(/\s+/g, " ");
  assertStringIncludes(normalized, 'href="/app?from=landing&cta=playground"');
  assertStringIncludes(normalized, "Try this on your own events");
  assertStringIncludes(normalized, 'href="/guides/conversion-drop-alerts"');
  assertStringIncludes(
    normalized,
    "Read how conversion-drop detection avoids repeat-user false alarms",
  );
});

const readLandingHtml = () =>
  Deno.readTextFile(new URL("./index.html", import.meta.url));

const extractMobileMedia = (html: string) => {
  const match = html.match(
    /@media\s*\(max-width:\s*680px\)\s*\{([\s\S]*?)<\/style>/,
  );
  assert(match, "Expected @media (max-width: 680px) block");
  return match[1];
};

Deno.test("web/index.html preserves Docs and Guides in mobile top nav with primary-only", async () => {
  const html = await readLandingHtml();
  const navMatch = html.match(/<nav class="nav-links">([\s\S]*?)<\/nav>/);
  const mobileMedia = extractMobileMedia(html);
  assert(navMatch, "Expected top nav in web/index.html");
  assertStringIncludes(
    navMatch[1],
    '<a href="/docs" class="nav-link primary-only">Docs</a>',
  );
  assertStringIncludes(
    navMatch[1],
    '<a href="/guides" class="nav-link primary-only">Guides</a>',
  );
  assertStringIncludes(mobileMedia, "white-space: nowrap");
});

Deno.test("web/index.html hero includes secondary jump link to #playground", async () => {
  const html = await readLandingHtml();
  const heroMatch = html.match(/<section class="hero">([\s\S]*?)<\/section>/);
  assert(heroMatch, "Expected .hero section in web/index.html");
  const normalized = heroMatch[1].replace(/\s+/g, " ");
  assertStringIncludes(normalized, 'href="#playground"');
  assertStringIncludes(normalized, "Try live simulator");
});

Deno.test("web/index.html playground uses readable HTML axis labels, 44px mobile buttons, interactive cue, and playground_viewed observer", async () => {
  const html = await readLandingHtml();
  const playgroundMatch = html.match(
    /<section class="section" id="playground">([\s\S]*?)<\/section>/,
  );
  const mobileMedia = extractMobileMedia(html);
  assert(playgroundMatch, "Expected #playground section in web/index.html");

  assertStringIncludes(playgroundMatch[1], 'id="pg-y-axis"');
  assertStringIncludes(playgroundMatch[1], 'id="pg-x-axis"');
  assertStringIncludes(playgroundMatch[1], 'class="pg-cue"');
  assertEquals(html.includes('font-size="10"'), false);
  assertEquals(html.includes('font-size="9.5"'), false);

  assertStringIncludes(mobileMedia, ".pg-preset");
  assertStringIncludes(mobileMedia, ".pg-trigger");
  assertStringIncludes(mobileMedia, "min-height: 44px");

  assertStringIncludes(html, "IntersectionObserver");
  assertStringIncludes(html, "window.posthog && window.posthog.capture");
  assertStringIncludes(html, '"playground_viewed"');
});

Deno.test("web/index.html quickstart includes inline /app token link above code snippet", async () => {
  const html = await readLandingHtml();
  const quickstartMatch = html.match(
    /<!-- Three lines to get started -->([\s\S]*?)<\/section>/,
  );
  assert(quickstartMatch, "Expected quickstart section in web/index.html");
  const quickstart = quickstartMatch[1];
  const tokenLinkIdx = quickstart.indexOf("Get a free project token in /app");
  const snippetIdx = quickstart.indexOf('id="snippet-npm"');
  assert(tokenLinkIdx >= 0, "Expected inline token CTA copy in quickstart");
  assert(snippetIdx >= 0, "Expected snippet-npm in quickstart");
  assert(
    tokenLinkIdx < snippetIdx,
    "Expected inline /app token CTA before quickstart code snippet",
  );
  assertStringIncludes(quickstart, 'href="/app?from=landing&cta=quickstart"');
});

Deno.test("web/index.html tracks cta_clicked across landing /app CTAs without blocking navigation", async () => {
  const html = await readLandingHtml();
  [
    "nav",
    "hero",
    "quickstart",
    "playground",
    "pricing",
    "pricing_pro",
    "bottom",
  ]
    .forEach((cta) => assertStringIncludes(html, `data-landing-cta="${cta}"`));
  const listenerMatch = html.match(
    /document\.querySelectorAll\("\[data-landing-cta\]"\)[\s\S]*?\}\);/,
  );
  assert(listenerMatch, "Expected click listener on [data-landing-cta] links");
  assertStringIncludes(
    listenerMatch[0],
    'window.posthog?.capture("cta_clicked"',
  );
  assertStringIncludes(listenerMatch[0], 'page: "landing"');
  assertStringIncludes(listenerMatch[0], "cta:");
  assertStringIncludes(listenerMatch[0], "target:");
  assertEquals(listenerMatch[0].includes("preventDefault"), false);
});

Deno.test("web/index.html includes FAQPage JSON-LD matching visible FAQ items", async () => {
  const html = await readLandingHtml();
  const jsonLdBlocks = Array.from(
    html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g),
    (m) => JSON.parse(m[1]),
  );
  const faqLd = jsonLdBlocks.find((item) => item["@type"] === "FAQPage");
  assert(faqLd, "Expected FAQPage JSON-LD script in web/index.html");
  assertEquals(faqLd["@context"], "https://schema.org");

  const visibleQuestions = Array.from(
    html.matchAll(/<div\s+class="faq-q">([\s\S]*?)<\/div>/g),
    (m) => m[1].replace(/\s+/g, " ").trim(),
  );
  assertEquals(visibleQuestions.length, 4);
  assertEquals(faqLd.mainEntity.length, visibleQuestions.length);

  visibleQuestions.forEach((question, idx) => {
    const entry = faqLd.mainEntity[idx];
    assertEquals(entry["@type"], "Question");
    assertEquals(entry.name, question);
    assertEquals(entry.acceptedAnswer["@type"], "Answer");
    assert(
      typeof entry.acceptedAnswer.text === "string" &&
        entry.acceptedAnswer.text.length > 20,
      `Expected non-empty answer text for "${question}"`,
    );
  });
});

Deno.test("web/index.html does not mention stale max_user_counts", async () => {
  const html = await readLandingHtml();
  assertEquals(html.includes("max_user_counts"), false);
});

Deno.test("web/index.html places #playground above quickstart code blocks", async () => {
  const html = await readLandingHtml();
  const playgroundIdx = html.indexOf('id="playground"');
  const quickstartIdx = html.indexOf("<!-- Three lines to get started -->");
  const snippetIdx = html.indexOf('id="snippet-npm"');
  assert(playgroundIdx >= 0, "Expected #playground section");
  assert(quickstartIdx >= 0, "Expected quickstart section");
  assert(snippetIdx >= 0, "Expected quickstart #snippet-npm code block");
  assert(
    playgroundIdx < quickstartIdx && playgroundIdx < snippetIdx,
    "Expected #playground to appear before the quickstart code blocks",
  );
});

Deno.test("web/index.html hero includes a clear CTA link to /calculator?from=hero_cta", async () => {
  const html = await readLandingHtml();
  const heroMatch = html.match(/<section class="hero">([\s\S]*?)<\/section>/);
  assert(heroMatch, "Expected .hero section in web/index.html");
  const normalized = heroMatch[1].replace(/\s+/g, " ");
  assertStringIncludes(normalized, 'href="/calculator?from=hero_cta"');
  assertStringIncludes(normalized, 'data-landing-cta="hero_calculator"');
});

Deno.test("web/index.html tightens mobile hero CTA layout with full-width primary button and compact wrapped secondary links", async () => {
  const html = await readLandingHtml();
  const mobileMedia = extractMobileMedia(html);
  const heroCtaRowMatch = mobileMedia.match(/\.hero\s+\.cta-row\s*\{[^}]*\}/);
  assert(
    heroCtaRowMatch,
    "Expected mobile .hero .cta-row rule in @media (max-width: 680px)",
  );
  assertStringIncludes(heroCtaRowMatch[0], "flex-direction: row");
  assertStringIncludes(heroCtaRowMatch[0], "flex-wrap: wrap");

  const primaryRuleMatch = mobileMedia.match(
    /\.hero\s+\.cta-row\s+\.btn-primary\s*\{[^}]*\}/,
  );
  assert(
    primaryRuleMatch,
    "Expected mobile .hero .cta-row .btn-primary rule in @media (max-width: 680px)",
  );
  assertStringIncludes(primaryRuleMatch[0], "width: 100%");

  const ghostRuleMatch = mobileMedia.match(
    /\.hero\s+\.cta-row\s+\.btn-ghost\s*\{[^}]*\}/,
  );
  assert(
    ghostRuleMatch,
    "Expected mobile .hero .cta-row .btn-ghost rule in @media (max-width: 680px)",
  );
  assertStringIncludes(ghostRuleMatch[0], "width: auto");
  assertStringIncludes(ghostRuleMatch[0], "min-height: 44px");
  assertEquals(
    /\.cta-row\s*,\s*\.cta-banner-buttons\s*\{[^}]*flex-direction:\s*column/
      .test(
        mobileMedia,
      ),
    false,
    "Expected .cta-row not to stack all buttons vertically on mobile",
  );
});

Deno.test("web/index.html accurately comments five detection modes matching its five mode cards", async () => {
  const html = await readLandingHtml();
  const modeCards = Array.from(html.matchAll(/<div class="mode-card">/g));
  assertEquals(modeCards.length, 5);
  assertStringIncludes(html, "<!-- Five detection modes -->");
  assertEquals(html.includes("<!-- Four detection modes -->"), false);
});
