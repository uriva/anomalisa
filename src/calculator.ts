import { empty } from "gamla";
import { defaultPosthogHost, defaultPosthogKey } from "./analytics.ts";
import { escapeHtml } from "./page.ts";
import { siteOrigin } from "./guides.ts";

export const calculatorUrl = `${siteOrigin}/calculator`;

const ogImageUrl = `${siteOrigin}/og.png`;
const ogImageAlt = "anomalisa: zero-config statistical anomaly detection";
const schemaContext = "https://schema.org";

const statsDecay = 0.98;
const minDataPoints = 3;
const minColdStartCount = 5;
const zScoreThreshold = 3;
const percentageThreshold = 1.0;
const minAbsoluteDiff = 3;
const minPercentageDropMean = 30;
const minPercentageDropZScore = 1.05;
const minPercentageSpikeMean = 10;
const minPercentageSpikeZScore = 2.5;
const poissonPThreshold = 1e-3;
const lnPoissonPThreshold = Math.log(poissonPThreshold);

const conversionDropZThreshold = 3.0;
const naiveZThreshold = 1.96;
const minAbsDrop = 0.08;
const minRelDrop = 0.1;
const sustainedDayDropMargin = 0.02;
const minDayUsers = 10;
const maxOverdispersionPhi = 20;

export type CountVerdict = "normal" | "spike" | "drop";

export type CountRule =
  | "warmup"
  | "coldStart"
  | "totalCount (Poisson)"
  | "totalCount (3 sigma)"
  | "percentageSpike"
  | "percentageDrop"
  | "normal";

export type CountPreset = {
  id: string;
  label: string;
  eventName: string;
  data: string;
};

export type ConversionPreset = {
  id: string;
  label: string;
  funnelName: string;
  repeatMultiplier: number;
  recentWindowDays: number;
  data: string;
};

export type CountPointEvaluation = {
  index: number;
  value: number;
  baselineN: number;
  baselineMean: number;
  baselineStdDev: number;
  overdispersed: boolean;
  zScore: number;
  poissonP: number;
  verdict: CountVerdict;
  rule: CountRule;
};

export type CountAnalysis = {
  values: number[];
  points: CountPointEvaluation[];
  flaggedIndices: number[];
  latest: number;
  baselineN: number;
  baselineMean: number;
  baselineStdDev: number;
  overdispersed: boolean;
  zScore: number;
  poissonP: number;
  verdict: CountVerdict;
  rule: CountRule;
};

export type ConversionRow = {
  label: string;
  exposures: number;
  conversions: number;
};

export type ConversionAnalysis = {
  rows: ConversionRow[];
  baselineDays: number;
  recentDays: number;
  n0: number;
  c0: number;
  p0: number;
  n1: number;
  c1: number;
  p1: number;
  absDrop: number;
  relDrop: number;
  phi: number;
  deffBaseline: number;
  deffRecent: number;
  repeatMultiplier: number;
  naiveSe: number;
  naiveZ: number;
  naiveP: number;
  naiveAlert: boolean;
  adjustedSe: number;
  adjustedZ: number;
  adjustedP: number;
  sustainedDailyDrop: boolean;
  adjustedAlert: boolean;
};

export const countPresets: CountPreset[] = [
  {
    id: "checkout-drop",
    label: "Silent checkout drop",
    eventName: "checkout_completed",
    data:
      "46, 51, 44, 53, 47, 49, 45, 52, 48, 50, 46, 54, 49, 47, 51, 45, 48, 4",
  },
  {
    id: "api-error-spike",
    label: "API error spike",
    eventName: "api_5xx",
    data: "2, 4, 3, 2, 5, 3, 2, 4, 3, 2, 3, 4, 2, 3, 4, 2, 3, 24",
  },
  {
    id: "normal-noisy",
    label: "Normal noisy traffic",
    eventName: "signup_completed",
    data:
      "38, 54, 42, 61, 47, 35, 58, 44, 52, 39, 63, 48, 41, 55, 46, 37, 59, 51",
  },
];

export const conversionPresets: ConversionPreset[] = [
  {
    id: "sticky-repeat",
    label: "False alarm from sticky repeat users",
    funnelName: "session_started -> feature_used",
    repeatMultiplier: 4.5,
    recentWindowDays: 3,
    data: [
      "exposures,conversions",
      "120,70",
      "118,49",
      "122,71",
      "116,48",
      "124,72",
      "119,50",
      "121,69",
      "117,49",
      "123,71",
      "120,51",
      "118,68",
      "122,50",
      "125,72",
      "119,50",
      "122,49",
      "119,46",
      "124,49",
    ].join("\n"),
  },
  {
    id: "broken-signup",
    label: "Real broken signup flow",
    funnelName: "signup_started -> signup_completed",
    repeatMultiplier: 2.0,
    recentWindowDays: 3,
    data: [
      "exposures,conversions",
      "130,68",
      "126,65",
      "134,70",
      "128,67",
      "132,68",
      "129,67",
      "131,69",
      "127,66",
      "135,70",
      "130,67",
      "128,66",
      "133,70",
      "129,67",
      "131,68",
      "132,32",
      "128,30",
      "131,31",
    ].join("\n"),
  },
];

type WelfordState = {
  mean: number;
  m2: number;
  n: number;
};

const emptyWelford: WelfordState = { mean: 0, m2: 0, n: 0 };

const updateWelford = (
  state: WelfordState,
  value: number,
  decay: number,
): WelfordState => {
  const n = state.n * decay + 1;
  const delta = value - state.mean;
  const mean = state.mean + delta / n;
  const delta2 = value - mean;
  const m2 = state.m2 * decay + delta * delta2;
  return { mean, m2, n };
};

const welfordStdDev = ({ m2, n }: WelfordState): number =>
  n < 2 ? 0 : Math.sqrt(Math.max(0, m2 / (n - 1)));

const lanczosCoeffs = [
  676.5203681218851,
  -1259.1392167224028,
  771.32342877765313,
  -176.61502916214059,
  12.507343278686905,
  -0.13857109526572012,
  9.9843695780195716e-6,
  1.5056327351493116e-7,
];

const lnGammaUpper = (z: number): number => {
  const a = lanczosCoeffs.reduce(
    (sum, coeff, idx) => sum + coeff / (z + idx + 1),
    0.99999999999980993,
  );
  const t = z + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t +
    Math.log(a);
};

const lnGamma = (x: number): number =>
  x < 0.5
    ? Math.log(Math.PI / Math.sin(Math.PI * x)) - lnGamma(1 - x)
    : lnGammaUpper(x - 1);

const lnPoissonPmf = (k: number, lambda: number): number =>
  lambda <= 0
    ? k === 0 ? 0 : -Infinity
    : k * Math.log(lambda) - lambda - lnGamma(k + 1);

const logSumExp = (a: number, b: number): number =>
  a === -Infinity ? b : b === -Infinity ? a : Math.max(a, b) +
    Math.log(Math.exp(a - Math.max(a, b)) + Math.exp(b - Math.max(a, b)));

const lnPoissonRangeMass = (
  lambda: number,
  from: number,
  length: number,
): number =>
  Array.from({ length }).reduce<number>(
    (logSum, _, i) => logSumExp(logSum, lnPoissonPmf(from + i, lambda)),
    -Infinity,
  );

const lnPoissonTwoSidedP = (count: number, lambda: number): number =>
  lambda <= 0 ? count === 0 ? 0 : -Infinity : Math.min(
    0,
    Math.LN2 +
      (count >= lambda
        ? lnPoissonRangeMass(
          lambda,
          Math.max(0, count),
          Math.ceil(10 * Math.sqrt(lambda)) + 10,
        )
        : count < 0
        ? -Infinity
        : lnPoissonRangeMass(lambda, 0, count + 1)),
  );

const erfcApprox = (x: number): number => {
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const poly =
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) *
        t + 0.254829592) * t) * Math.exp(-ax * ax);
  return x >= 0 ? poly : 2 - poly;
};

const normalTwoSidedP = (z: number): number =>
  Number.isFinite(z) ? erfcApprox(Math.abs(z) / Math.SQRT2) : 0;

const directionOf = (value: number, mean: number): CountVerdict =>
  value >= mean ? "spike" : "drop";

const evaluateCountDecision = (
  stats: WelfordState,
  value: number,
  sd: number,
  overdispersed: boolean,
  zScore: number,
  lnP: number,
): { verdict: CountVerdict; rule: CountRule } => {
  if (stats.n < minDataPoints) {
    return stats.n > 0 && stats.mean === 0 && value >= minColdStartCount
      ? { verdict: "spike", rule: "coldStart" }
      : { verdict: "normal", rule: "warmup" };
  }
  const smallPositive = value > 0 && value < 2;
  const overdispersedTriggered = !smallPositive &&
    overdispersed &&
    !(stats.mean > 0 && stats.mean < 1 && value < 5) &&
    Math.abs(zScore) > zScoreThreshold;
  if (overdispersedTriggered) {
    return {
      verdict: directionOf(value, stats.mean),
      rule: "totalCount (3 sigma)",
    };
  }
  const passesPoissonDiff = stats.mean > 0 && stats.mean < 1
    ? value >= 5
    : stats.mean >= 1
    ? Math.abs(value - stats.mean) >= 10
    : true;
  if (
    !smallPositive && !overdispersed && passesPoissonDiff &&
    lnP < lnPoissonPThreshold
  ) {
    return {
      verdict: directionOf(value, stats.mean),
      rule: "totalCount (Poisson)",
    };
  }
  const pctSpikeTriggered = stats.mean >= minPercentageSpikeMean &&
    zScore >= minPercentageSpikeZScore &&
    (value - stats.mean) / stats.mean > percentageThreshold &&
    value - stats.mean >= minAbsoluteDiff;
  if (pctSpikeTriggered) {
    return { verdict: "spike", rule: "percentageSpike" };
  }
  const dropZ = sd > 0 ? (stats.mean - value) / sd : Infinity;
  const pctDropTriggered = stats.mean >= minPercentageDropMean &&
    dropZ >= minPercentageDropZScore &&
    (stats.mean - value) / stats.mean > percentageThreshold / 2 &&
    stats.mean - value >= minAbsoluteDiff;
  if (pctDropTriggered) {
    return { verdict: "drop", rule: "percentageDrop" };
  }
  return { verdict: "normal", rule: "normal" };
};

const evaluateCountStep = (
  acc: { state: WelfordState; points: CountPointEvaluation[] },
  value: number,
  index: number,
): { state: WelfordState; points: CountPointEvaluation[] } => {
  const stats = acc.state;
  const sd = welfordStdDev(stats);
  const overdispersed = sd > Math.max(1, Math.sqrt(Math.max(0, stats.mean)));
  const zScore = stats.n < 2
    ? 0
    : sd > 0
    ? (value - stats.mean) / sd
    : value === stats.mean
    ? 0
    : value > stats.mean
    ? Infinity
    : -Infinity;
  const lnP = stats.n === 0 ? 0 : lnPoissonTwoSidedP(value, stats.mean);
  const poissonP = Math.exp(lnP);
  const { verdict, rule } = evaluateCountDecision(
    stats,
    value,
    sd,
    overdispersed,
    zScore,
    lnP,
  );
  return {
    state: updateWelford(stats, value, statsDecay),
    points: [
      ...acc.points,
      {
        index,
        value,
        baselineN: stats.n,
        baselineMean: stats.mean,
        baselineStdDev: sd,
        overdispersed,
        zScore,
        poissonP,
        verdict,
        rule,
      },
    ],
  };
};

export const parseEventCounts = (raw: string): number[] =>
  raw
    .trim()
    .split(/[\s,;]+/)
    .filter((token) => token.length > 0)
    .map((token) => Number(token))
    .filter((n) => Number.isFinite(n) && n >= 0)
    .map((n) => Math.round(n));

export const analyzeEventCounts = (values: number[]): CountAnalysis => {
  if (empty(values)) {
    return {
      values: [],
      points: [],
      flaggedIndices: [],
      latest: 0,
      baselineN: 0,
      baselineMean: 0,
      baselineStdDev: 0,
      overdispersed: false,
      zScore: 0,
      poissonP: 1,
      verdict: "normal",
      rule: "warmup",
    };
  }
  const { points } = values.reduce(evaluateCountStep, {
    state: emptyWelford,
    points: [],
  });
  const latestPoint = points[points.length - 1];
  return {
    values,
    points,
    flaggedIndices: points
      .filter((p) => p.verdict !== "normal")
      .map((p) => p.index),
    latest: latestPoint.value,
    baselineN: latestPoint.baselineN,
    baselineMean: latestPoint.baselineMean,
    baselineStdDev: latestPoint.baselineStdDev,
    overdispersed: latestPoint.overdispersed,
    zScore: latestPoint.zScore,
    poissonP: latestPoint.poissonP,
    verdict: latestPoint.verdict,
    rule: latestPoint.rule,
  };
};

const parseConversionLine = (
  line: string,
  rowIndex: number,
): ConversionRow | null => {
  const trimmed = line.trim();
  if (!trimmed) return null;
  const parts =
    (trimmed.includes(",") || trimmed.includes("\t")
      ? trimmed.split(/[,\t]+/)
      : trimmed.split(/\s+/))
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
  if (parts.length < 2) return null;
  const firstNum = Number(parts[0]);
  const hasLabel = parts.length >= 3 && !Number.isFinite(firstNum);
  const exposures = Number(hasLabel ? parts[1] : parts[0]);
  const conversions = Number(hasLabel ? parts[2] : parts[1]);
  if (
    !Number.isFinite(exposures) ||
    !Number.isFinite(conversions) ||
    exposures <= 0 ||
    conversions < 0
  ) {
    return null;
  }
  const roundedExp = Math.round(exposures);
  const roundedConv = Math.min(
    roundedExp,
    Math.max(0, Math.round(conversions)),
  );
  return {
    label: hasLabel ? parts[0] : `Day ${rowIndex + 1}`,
    exposures: roundedExp,
    conversions: roundedConv,
  };
};

export const parseConversionRows = (raw: string): ConversionRow[] =>
  raw
    .split(/\r?\n/)
    .reduce<ConversionRow[]>((acc, line) => {
      const parsed = parseConversionLine(line, acc.length);
      return parsed ? [...acc, parsed] : acc;
    }, []);

const computePearsonPhi = (
  baselineRows: ConversionRow[],
  p0: number,
): number => {
  const eligible = baselineRows.filter((r) => r.exposures >= minDayUsers);
  const dispRows = eligible.length >= 2 ? eligible : baselineRows;
  if (dispRows.length < 2 || p0 <= 0 || p0 >= 1) return 1;
  const denom = p0 * (1 - p0);
  const chi2 = dispRows.reduce((acc, { exposures, conversions }) => {
    const rate = conversions / exposures;
    return acc + (exposures * (rate - p0) ** 2) / denom;
  }, 0);
  return Math.max(1, chi2 / (dispRows.length - 1));
};

const checkSustainedDailyDrop = (
  recentRows: ConversionRow[],
  p0: number,
): boolean => {
  const active = recentRows.filter((r) => r.exposures >= minDayUsers);
  const target = active.length > 0 ? active : recentRows;
  return (
    target.length >= Math.min(2, recentRows.length) &&
    target.every(
      ({ exposures, conversions }) =>
        conversions / exposures < p0 - sustainedDayDropMargin,
    )
  );
};

export const analyzeConversionDrop = ({
  rows,
  repeatMultiplier,
  recentWindowDays,
}: {
  rows: ConversionRow[];
  repeatMultiplier: number;
  recentWindowDays: number;
}): ConversionAnalysis => {
  if (rows.length < 2) {
    return {
      rows,
      baselineDays: 0,
      recentDays: 0,
      n0: 0,
      c0: 0,
      p0: 0,
      n1: 0,
      c1: 0,
      p1: 0,
      absDrop: 0,
      relDrop: 0,
      phi: 1,
      deffBaseline: 1,
      deffRecent: 1,
      repeatMultiplier: Math.max(1, repeatMultiplier),
      naiveSe: 0,
      naiveZ: 0,
      naiveP: 1,
      naiveAlert: false,
      adjustedSe: 0,
      adjustedZ: 0,
      adjustedP: 1,
      sustainedDailyDrop: false,
      adjustedAlert: false,
    };
  }
  const recentDays = Math.min(
    Math.max(1, Math.round(recentWindowDays)),
    rows.length - 1,
  );
  const baselineRows = rows.slice(0, rows.length - recentDays);
  const recentRows = rows.slice(rows.length - recentDays);
  const n0 = baselineRows.reduce((acc, r) => acc + r.exposures, 0);
  const c0 = baselineRows.reduce((acc, r) => acc + r.conversions, 0);
  const n1 = recentRows.reduce((acc, r) => acc + r.exposures, 0);
  const c1 = recentRows.reduce((acc, r) => acc + r.conversions, 0);
  const p0 = n0 > 0 ? c0 / n0 : 0;
  const p1 = n1 > 0 ? c1 / n1 : 0;
  const absDrop = p0 - p1;
  const relDrop = p0 > 0 ? absDrop / p0 : 0;
  const pPool = (c0 + c1) / (n0 + n1);
  const vBinom = pPool * (1 - pPool) * (1 / n0 + 1 / n1);
  const naiveSe = vBinom > 0 ? Math.sqrt(vBinom) : 0;
  const naiveZ = naiveSe > 0 ? (p1 - p0) / naiveSe : 0;
  const naiveP = normalTwoSidedP(naiveZ);
  const naiveAlert = naiveZ <= -naiveZThreshold;

  const phi = computePearsonPhi(baselineRows, p0);
  const clampedRepeat = Math.max(1, repeatMultiplier);
  const deffBaseline = Math.min(baselineRows.length, clampedRepeat);
  const deffRecent = Math.min(recentRows.length, clampedRepeat);
  const vTwoWay = pPool * (1 - pPool) *
    ((phi + deffBaseline - 1) / n0 + (phi + deffRecent - 1) / n1);
  const adjustedSe = vTwoWay > 0 ? Math.sqrt(vTwoWay) : 0;
  const adjustedZ = adjustedSe > 0 ? (p1 - p0) / adjustedSe : 0;
  const adjustedP = normalTwoSidedP(adjustedZ);
  const sustainedDailyDrop = checkSustainedDailyDrop(recentRows, p0);
  const adjustedAlert = adjustedZ <= -conversionDropZThreshold &&
    absDrop >= minAbsDrop &&
    relDrop >= minRelDrop &&
    sustainedDailyDrop &&
    phi <= maxOverdispersionPhi;

  return {
    rows,
    baselineDays: baselineRows.length,
    recentDays: recentRows.length,
    n0,
    c0,
    p0,
    n1,
    c1,
    p1,
    absDrop,
    relDrop,
    phi,
    deffBaseline,
    deffRecent,
    repeatMultiplier: clampedRepeat,
    naiveSe,
    naiveZ,
    naiveP,
    naiveAlert,
    adjustedSe,
    adjustedZ,
    adjustedP,
    sustainedDailyDrop,
    adjustedAlert,
  };
};

const posthogScript = `<script>
    if (
      !navigator.webdriver &&
      !/HeadlessChrome|bot|crawler|spider|Playwright|Puppeteer|Selenium/i.test(
        navigator.userAgent || "",
      )
    ) {
      !function (t, e) {
        var o, n, p, r;
        e.__SV || (window.posthog = e,
          e._i = [],
          e.init = function (i, s, a) {
            function g(t, e) {
              var o = e.split(".");
              2 == o.length && (t = t[o[0]], e = o[1]),
                t[e] = function () {
                  t.push([e].concat(Array.prototype.slice.call(arguments, 0)));
                };
            }
            (p = t.createElement("script")).type = "text/javascript",
              p.crossOrigin = "anonymous",
              p.async = !0,
              p.src = s.api_host.replace(".i.posthog.com", "-assets.i.posthog.com") +
                "/static/array.js",
              (r = t.getElementsByTagName("script")[0]).parentNode.insertBefore(p, r);
            var u = e;
            for (
              void 0 !== a ? u = e[a] = [] : a = "posthog",
                u.people = u.people || [],
                u.toString = function (t) {
                  var e = "posthog";
                  return "posthog" !== a && (e += "." + a), t || (e += " (stub)"), e;
                },
                u.people.toString = function () {
                  return u.toString(1) + ".people (stub)";
                },
                o =
                  "init capture register register_once register_for_session unregister unregister_for_session getFeatureFlag getFeatureFlagPayload isFeatureEnabled reloadFeatureFlags updateEarlyAccessFeatureEnrollment getEarlyAccessFeatures on onFeatureFlags onSessionId getSurveys getActiveMatchingSurveys renderSurvey canRenderSurvey getNextSurveyStep identify setPersonProperties group resetGroups setPersonPropertiesForFlags resetPersonPropertiesForFlags setGroupPropertiesForFlags resetGroupPropertiesForFlags reset get_distinct_id getGroups get_session_id get_session_replay_url alias set_config startSessionRecording stopSessionRecording sessionRecordingStarted captureException loadToolbar get_property getSessionProperty createPersonProfile opt_in_capturing opt_out_capturing has_opted_in_capturing has_opted_out_capturing clear_opt_in_out_capturing debug getPageViewId"
                    .split(" "),
                n = 0;
              n < o.length;
              n++
            ) g(u, o[n]);
            e._i.push([i, s, a]);
          },
          e.__SV = 1);
      }(document, window.posthog || []);
      window.posthog.init("${defaultPosthogKey}", {
        api_host: "${defaultPosthogHost}",
        person_profiles: "identified_only",
        capture_pageview: true,
        capture_exceptions: true,
        before_send: function (event) {
          if (event && event.event === "$exception") {
            var msg = (event.properties && event.properties.$exception_message) || "";
            if (
              msg.includes("ResizeObserver") || msg.includes("Script error.") ||
              msg.includes("chrome-extension://") ||
              msg.includes("moz-extension://") ||
              msg.includes("Object Not Found Matching Id")
            ) {
              return null;
            }
          }
          return event;
        },
      });
    }
    </script>`;

const calculatorStyles = `
    :root {
      --bg: #08080a;
      --bg-subtle: #0d0d10;
      --surface: #101014;
      --surface-hover: #15151b;
      --border: #1e1e24;
      --border-subtle: #15151a;
      --border-hover: #2d2d37;
      --text: #f4f4f5;
      --text-secondary: #a1a1aa;
      --text-muted: #8b8b96;
      --accent-light: #93c5fd;
      --green: #10b981;
      --red: #f43f5e;
      --amber: #f59e0b;
      --mono: "JetBrains Mono", ui-monospace, "SF Mono", "Fira Code", Menlo, Monaco, Consolas, monospace;
      --sans: "IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      --radius: 6px;
      --radius-lg: 8px;
    }

    * { box-sizing: border-box; margin: 0; padding: 0; }

    html {
      background-color: var(--bg);
      color: var(--text);
      font-family: var(--sans);
      line-height: 1.6;
      -webkit-font-smoothing: antialiased;
      -moz-osx-font-smoothing: grayscale;
    }

    body {
      min-height: 100vh;
      overflow-x: hidden;
      background-image: radial-gradient(
        rgba(255, 255, 255, 0.035) 1px,
        transparent 1px
      );
      background-size: 20px 20px;
    }

    a {
      color: var(--accent-light);
      text-decoration: none;
      transition: color 0.15s ease;
    }

    a:hover { color: #fff; text-decoration: underline; }

    code, pre, .mono { font-family: var(--mono); }

    .nav-wrap {
      position: sticky;
      top: 0;
      z-index: 50;
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
      background: rgba(8, 8, 10, 0.86);
      border-bottom: 1px solid var(--border-subtle);
    }

    .nav-container {
      max-width: 820px;
      margin: 0 auto;
      padding: 0 1.5rem;
      height: 56px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
    }

    .brand {
      display: flex;
      align-items: center;
      gap: 0.55rem;
      font-family: var(--mono);
      font-size: 0.98rem;
      font-weight: 600;
      color: #fff;
      letter-spacing: -0.02em;
      text-decoration: none;
    }

    .brand:hover { text-decoration: none; opacity: 0.85; }

    .brand-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--green);
      box-shadow: 0 0 8px rgba(16, 185, 129, 0.55);
      flex-shrink: 0;
    }

    .nav-links {
      display: flex;
      align-items: center;
      gap: 1.15rem;
      font-size: 0.84rem;
      font-family: var(--mono);
    }

    .nav-link {
      color: var(--text-secondary);
      text-decoration: none;
    }

    .nav-link:hover, .nav-link[aria-current="page"] {
      color: #fff;
      text-decoration: none;
    }

    .nav-cta {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      height: 32px;
      padding: 0 0.85rem;
      background: #f4f4f5;
      color: #08080a;
      border-radius: 4px;
      font-family: var(--sans);
      font-weight: 600;
      font-size: 0.82rem;
      text-decoration: none;
      white-space: nowrap;
    }

    .nav-cta:hover { background: #fff; color: #08080a; text-decoration: none; }

    .container {
      max-width: 820px;
      margin: 0 auto;
      padding: 2.75rem 1.5rem 4.5rem;
    }

    .hero { margin-bottom: 1.75rem; }

    .privacy-pill {
      display: inline-flex;
      align-items: center;
      gap: 0.45rem;
      font-family: var(--mono);
      font-size: 0.75rem;
      color: #6ee7b7;
      background: rgba(16, 185, 129, 0.1);
      border: 1px solid rgba(16, 185, 129, 0.28);
      padding: 0.28rem 0.65rem;
      border-radius: 999px;
      margin-bottom: 1rem;
    }

    .privacy-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--green);
      flex-shrink: 0;
    }

    h1 {
      font-size: clamp(1.75rem, 4vw, 2.35rem);
      color: #fff;
      line-height: 1.16;
      letter-spacing: -0.03em;
      margin-bottom: 0.7rem;
      font-weight: 700;
    }

    .hero-desc {
      color: var(--text-secondary);
      font-size: 0.96rem;
      max-width: 650px;
    }

    .calc-shell {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      overflow: hidden;
    }

    .calc-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      flex-wrap: wrap;
      padding: 0.85rem 1rem;
      background: var(--bg-subtle);
      border-bottom: 1px solid var(--border);
    }

    .mode-tabs {
      display: flex;
      gap: 0.4rem;
      flex-wrap: wrap;
    }

    .mode-tab {
      background: transparent;
      color: var(--text-secondary);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 0.5rem 0.85rem;
      font-family: var(--sans);
      font-size: 0.85rem;
      font-weight: 600;
      cursor: pointer;
      transition: background 0.15s, color 0.15s, border-color 0.15s;
    }

    .mode-tab:hover {
      background: var(--surface-hover);
      color: #fff;
      border-color: var(--border-hover);
    }

    .mode-tab[aria-selected="true"] {
      background: #f4f4f5;
      color: #08080a;
      border-color: #f4f4f5;
    }

    .mode-tab:focus-visible,
    .preset-btn:focus-visible,
    .share-btn:focus-visible,
    .window-btn:focus-visible,
    .btn:focus-visible,
    textarea:focus-visible {
      outline: 2px solid var(--accent-light);
      outline-offset: 2px;
    }

    .share-btn {
      display: inline-flex;
      align-items: center;
      gap: 0.4rem;
      background: var(--surface);
      color: var(--text);
      border: 1px solid var(--border-hover);
      border-radius: var(--radius);
      padding: 0.48rem 0.8rem;
      font-family: var(--mono);
      font-size: 0.78rem;
      cursor: pointer;
      transition: background 0.15s, border-color 0.15s, color 0.15s;
    }

    .share-btn:hover { background: var(--surface-hover); border-color: #52525b; }

    .share-btn[data-copied="true"] {
      color: #6ee7b7;
      border-color: rgba(16, 185, 129, 0.45);
    }

    .panel { padding: 1.25rem; }

    .panel[hidden] { display: none; }

    .section-label {
      font-family: var(--mono);
      font-size: 0.72rem;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      color: var(--text-muted);
      margin-bottom: 0.5rem;
      font-weight: 600;
    }

    .presets-row {
      display: flex;
      flex-wrap: wrap;
      gap: 0.45rem;
      margin-bottom: 1rem;
    }

    .preset-btn {
      background: var(--bg-subtle);
      color: var(--text-secondary);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 0.42rem 0.75rem;
      font-size: 0.82rem;
      font-family: var(--sans);
      cursor: pointer;
      transition: background 0.15s, color 0.15s, border-color 0.15s;
    }

    .preset-btn:hover {
      background: var(--surface-hover);
      color: #fff;
      border-color: var(--border-hover);
    }

    .preset-btn[aria-pressed="true"] {
      background: rgba(147, 197, 253, 0.12);
      color: #fff;
      border-color: rgba(147, 197, 253, 0.45);
    }

    .input-label {
      display: block;
      font-size: 0.84rem;
      font-weight: 600;
      color: var(--text);
      margin-bottom: 0.4rem;
    }

    .input-hint {
      font-size: 0.8rem;
      color: var(--text-muted);
      margin-bottom: 0.55rem;
    }

    textarea {
      width: 100%;
      background: var(--bg);
      color: var(--text);
      border: 1px solid var(--border-hover);
      border-radius: var(--radius);
      padding: 0.75rem 0.85rem;
      font-family: var(--mono);
      font-size: 0.83rem;
      line-height: 1.55;
      resize: vertical;
      min-height: 92px;
    }

    .controls-grid {
      display: grid;
      grid-template-columns: 1fr auto;
      gap: 1rem;
      align-items: end;
      margin-top: 0.9rem;
      padding: 0.85rem 1rem;
      background: var(--bg-subtle);
      border: 1px solid var(--border);
      border-radius: var(--radius);
    }

    .slider-head {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 0.5rem;
      margin-bottom: 0.35rem;
    }

    .slider-val {
      font-family: var(--mono);
      font-size: 0.86rem;
      color: var(--accent-light);
      font-weight: 600;
    }

    input[type="range"] {
      width: 100%;
      accent-color: #93c5fd;
      cursor: pointer;
    }

    .window-group {
      display: flex;
      gap: 0.35rem;
    }

    .window-btn {
      background: var(--surface);
      color: var(--text-secondary);
      border: 1px solid var(--border-hover);
      border-radius: var(--radius);
      padding: 0.38rem 0.65rem;
      font-family: var(--mono);
      font-size: 0.8rem;
      cursor: pointer;
    }

    .window-btn[aria-pressed="true"] {
      background: #f4f4f5;
      color: #08080a;
      border-color: #f4f4f5;
      font-weight: 600;
    }

    .error-banner {
      margin-top: 1rem;
      padding: 0.85rem 1rem;
      border-radius: var(--radius);
      background: rgba(245, 158, 11, 0.1);
      border: 1px solid rgba(245, 158, 11, 0.35);
      color: #fcd34d;
      font-size: 0.85rem;
    }

    .verdict-card {
      margin-top: 1.15rem;
      padding: 1rem 1.1rem;
      border-radius: var(--radius);
      border: 1px solid var(--border);
      background: var(--bg-subtle);
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.75rem;
    }

    .verdict-card.is-alert {
      border-color: rgba(244, 63, 94, 0.45);
      background: rgba(244, 63, 94, 0.08);
    }

    .verdict-card.is-normal {
      border-color: rgba(16, 185, 129, 0.38);
      background: rgba(16, 185, 129, 0.07);
    }

    .verdict-title {
      font-size: 1.05rem;
      font-weight: 700;
      color: #fff;
      display: flex;
      align-items: center;
      gap: 0.55rem;
      flex-wrap: wrap;
    }

    .verdict-badge {
      font-family: var(--mono);
      font-size: 0.72rem;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      padding: 0.2rem 0.55rem;
      border-radius: 4px;
    }

    .verdict-badge.alert {
      background: rgba(244, 63, 94, 0.2);
      color: #fda4af;
      border: 1px solid rgba(244, 63, 94, 0.45);
    }

    .verdict-badge.normal {
      background: rgba(16, 185, 129, 0.18);
      color: #6ee7b7;
      border: 1px solid rgba(16, 185, 129, 0.4);
    }

    .verdict-sub {
      font-size: 0.85rem;
      color: var(--text-secondary);
      margin-top: 0.25rem;
    }

    .stats-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 0.6rem;
      margin-top: 0.9rem;
    }

    .stat-tile {
      background: var(--bg-subtle);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 0.7rem 0.8rem;
      min-width: 0;
    }

    .stat-label {
      font-family: var(--mono);
      font-size: 0.7rem;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }

    .stat-value {
      font-family: var(--mono);
      font-size: 1.02rem;
      font-weight: 600;
      color: #fff;
      margin-top: 0.2rem;
      word-break: break-word;
    }

    .stat-value.alert { color: #fda4af; }
    .stat-value.normal { color: #6ee7b7; }

    .compare-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 0.75rem;
      margin-top: 1.15rem;
    }

    .compare-card {
      background: var(--bg-subtle);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 0.95rem 1rem;
      min-width: 0;
    }

    .compare-card.is-false-alarm {
      border-color: rgba(245, 158, 11, 0.45);
      background: rgba(245, 158, 11, 0.06);
    }

    .compare-card.is-alert {
      border-color: rgba(244, 63, 94, 0.45);
      background: rgba(244, 63, 94, 0.07);
    }

    .compare-card.is-quiet {
      border-color: rgba(16, 185, 129, 0.4);
      background: rgba(16, 185, 129, 0.06);
    }

    .compare-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 0.5rem;
      flex-wrap: wrap;
      margin-bottom: 0.55rem;
    }

    .compare-head h2 {
      font-size: 0.92rem;
      color: #fff;
      font-weight: 600;
    }

    .compare-metrics {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 0.5rem;
      margin: 0.65rem 0;
      font-family: var(--mono);
      font-size: 0.8rem;
    }

    .compare-metric-label { color: var(--text-muted); font-size: 0.7rem; }
    .compare-metric-val { color: #fff; font-weight: 600; }
    .compare-note { font-size: 0.82rem; color: var(--text-secondary); line-height: 1.5; }

    .chart-box {
      margin-top: 1rem;
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 0.85rem 0.9rem 0.75rem;
    }

    .chart-stage {
      display: flex;
      gap: 0.6rem;
      align-items: stretch;
    }

    .y-axis {
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      font-family: var(--mono);
      font-size: 0.72rem;
      color: var(--text-muted);
      text-align: right;
      min-width: 34px;
      padding: 4px 0 18px;
      flex-shrink: 0;
    }

    .svg-col { flex: 1; min-width: 0; }

    .chart-svg {
      display: block;
      width: 100%;
      height: 164px;
    }

    .x-axis {
      display: flex;
      justify-content: space-between;
      font-family: var(--mono);
      font-size: 0.72rem;
      color: var(--text-muted);
      margin-top: 0.3rem;
    }

    .chart-legend {
      display: flex;
      flex-wrap: wrap;
      gap: 0.9rem;
      margin-top: 0.65rem;
      padding-top: 0.55rem;
      border-top: 1px solid var(--border-subtle);
      font-family: var(--mono);
      font-size: 0.72rem;
      color: var(--text-muted);
    }

    .legend-item { display: inline-flex; align-items: center; gap: 0.38rem; }

    .swatch {
      width: 10px;
      height: 10px;
      border-radius: 2px;
      display: inline-block;
    }

    .swatch-band {
      background: rgba(147, 197, 253, 0.22);
      border: 1px solid rgba(147, 197, 253, 0.55);
    }

    .swatch-anomaly { background: var(--red); }
    .swatch-ok { background: var(--green); }
    .swatch-thresh { background: var(--amber); height: 2px; width: 12px; }

    .breakdown-box {
      margin-top: 1rem;
      background: var(--bg-subtle);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 0.95rem 1.05rem;
    }

    .breakdown-box h2 {
      font-size: 0.92rem;
      color: #fff;
      margin-bottom: 0.5rem;
      font-weight: 600;
    }

    .breakdown-list {
      list-style: none;
      display: flex;
      flex-direction: column;
      gap: 0.42rem;
      font-size: 0.84rem;
      color: var(--text-secondary);
    }

    .breakdown-list code {
      background: var(--surface);
      border: 1px solid var(--border);
      padding: 0.08rem 0.35rem;
      border-radius: 3px;
      color: #e4e4e7;
      font-size: 0.8rem;
    }

    .inline-cta {
      margin-top: 1rem;
      padding: 0.95rem 1.05rem;
      border-radius: var(--radius);
      background: #121218;
      border: 1px solid var(--border-hover);
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.85rem;
    }

    .inline-cta p {
      font-size: 0.86rem;
      color: var(--text-secondary);
      margin: 0;
    }

    .inline-cta strong { color: #fff; }

    .cta-actions {
      display: flex;
      gap: 0.55rem;
      flex-wrap: wrap;
    }

    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 0.55rem 1rem;
      border-radius: var(--radius);
      font-size: 0.86rem;
      font-weight: 600;
      text-decoration: none;
      cursor: pointer;
    }

    .btn:hover { text-decoration: none; }
    .btn-primary { background: #f4f4f5; color: #08080a; }
    .btn-primary:hover { background: #fff; color: #08080a; }

    .btn-secondary {
      background: var(--surface);
      color: var(--text);
      border: 1px solid var(--border-hover);
    }

    .btn-secondary:hover { background: var(--surface-hover); color: #fff; }

    .bottom-cta {
      margin-top: 2.25rem;
      background: var(--bg-subtle);
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      padding: 1.75rem 1.5rem;
      text-align: center;
    }

    .bottom-cta h2 {
      font-size: 1.2rem;
      color: #fff;
      margin-bottom: 0.5rem;
      letter-spacing: -0.02em;
    }

    .bottom-cta p {
      color: var(--text-secondary);
      font-size: 0.9rem;
      max-width: 520px;
      margin: 0 auto 1.2rem;
    }

    .bottom-cta .cta-actions { justify-content: center; }

    .footer {
      border-top: 1px solid var(--border-subtle);
      margin-top: 3rem;
      padding-top: 1.75rem;
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 0.82rem;
      font-family: var(--mono);
      color: var(--text-muted);
      flex-wrap: wrap;
      gap: 1rem;
    }

    .footer-links { display: flex; gap: 1.2rem; flex-wrap: wrap; }
    .footer a { color: var(--text-secondary); }
    .footer a:hover { color: #fff; }

    @media (max-width: 680px) {
      .nav-container { padding: 0 1rem; gap: 0.5rem; }
      .nav-links { gap: 0.65rem; font-size: 0.78rem; white-space: nowrap; }
      .nav-cta { padding: 0 0.65rem; font-size: 0.78rem; }
      .container { padding: 2rem 1rem 3.5rem; }
      .calc-toolbar { padding: 0.75rem; }
      .mode-tabs { width: 100%; display: grid; grid-template-columns: 1fr; }
      .mode-tab,
      .preset-btn,
      .share-btn,
      .window-btn,
      .btn {
        min-height: 44px;
      }
      .share-btn { width: 100%; justify-content: center; }
      .panel { padding: 1rem 0.85rem; }
      .controls-grid { grid-template-columns: 1fr; }
      .stats-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .compare-grid { grid-template-columns: 1fr; }
      .inline-cta, .cta-actions { width: 100%; }
      .inline-cta .btn, .bottom-cta .btn { width: 100%; }
    }
`;

const clientScript = () =>
  `<script>
  (() => {
    const COUNT_PRESETS = ${JSON.stringify(countPresets)};
    const CONVERSION_PRESETS = ${JSON.stringify(conversionPresets)};

    const STATS_DECAY = ${statsDecay};
    const MIN_DATA_POINTS = ${minDataPoints};
    const MIN_COLD_START = ${minColdStartCount};
    const Z_THRESH = ${zScoreThreshold};
    const PCT_THRESH = ${percentageThreshold};
    const MIN_ABS_DIFF = ${minAbsoluteDiff};
    const MIN_DROP_MEAN = ${minPercentageDropMean};
    const MIN_DROP_Z = ${minPercentageDropZScore};
    const MIN_SPIKE_MEAN = ${minPercentageSpikeMean};
    const MIN_SPIKE_Z = ${minPercentageSpikeZScore};
    const LN_POISSON_THRESH = Math.log(${poissonPThreshold});
    const CONV_Z_THRESH = ${conversionDropZThreshold};
    const NAIVE_Z_THRESH = ${naiveZThreshold};
    const MIN_ABS_DROP = ${minAbsDrop};
    const MIN_REL_DROP = ${minRelDrop};
    const SUSTAINED_MARGIN = ${sustainedDayDropMargin};
    const MIN_DAY_USERS = ${minDayUsers};
    const MAX_PHI = ${maxOverdispersionPhi};

    const LANCZOS = [
      676.5203681218851,
      -1259.1392167224028,
      771.32342877765313,
      -176.61502916214059,
      12.507343278686905,
      -0.13857109526572012,
      9.9843695780195716e-6,
      1.5056327351493116e-7,
    ];

    const lnGamma = (x) => {
      if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lnGamma(1 - x);
      const z = x - 1;
      const a = LANCZOS.reduce((sum, c, idx) => sum + c / (z + idx + 1), 0.99999999999980993);
      const t = z + 7.5;
      return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
    };

    const lnPoissonPmf = (k, lambda) =>
      lambda <= 0 ? (k === 0 ? 0 : -Infinity) : k * Math.log(lambda) - lambda - lnGamma(k + 1);

    const logSumExp = (a, b) => {
      if (a === -Infinity) return b;
      if (b === -Infinity) return a;
      const m = Math.max(a, b);
      return m + Math.log(Math.exp(a - m) + Math.exp(b - m));
    };

    const lnPoissonRange = (lambda, from, length) =>
      Array.from({ length }).reduce((s, _, i) => logSumExp(s, lnPoissonPmf(from + i, lambda)), -Infinity);

    const lnPoissonTwoSidedP = (count, lambda) =>
      lambda <= 0
        ? (count === 0 ? 0 : -Infinity)
        : Math.min(
            0,
            Math.LN2 + (
              count >= lambda
                ? lnPoissonRange(lambda, Math.max(0, count), Math.ceil(10 * Math.sqrt(lambda)) + 10)
                : count < 0
                ? -Infinity
                : lnPoissonRange(lambda, 0, count + 1)
            ),
          );

    const erfcApprox = (x) => {
      const ax = Math.abs(x);
      const t = 1 / (1 + 0.3275911 * ax);
      const poly =
        (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) *
        Math.exp(-ax * ax);
      return x >= 0 ? poly : 2 - poly;
    };

    const normalTwoSidedP = (z) => (Number.isFinite(z) ? erfcApprox(Math.abs(z) / Math.SQRT2) : 0);

    const updateWelford = (state, value) => {
      const n = state.n * STATS_DECAY + 1;
      const delta = value - state.mean;
      const mean = state.mean + delta / n;
      const delta2 = value - mean;
      const m2 = state.m2 * STATS_DECAY + delta * delta2;
      return { mean, m2, n };
    };

    const welfordSd = ({ m2, n }) => (n < 2 ? 0 : Math.sqrt(Math.max(0, m2 / (n - 1))));

    const parseCounts = (raw) =>
      raw
        .trim()
        .split(/[\\s,;]+/)
        .filter((t) => t.length > 0)
        .map((t) => Number(t))
        .filter((n) => Number.isFinite(n) && n >= 0)
        .map((n) => Math.round(n));

    const evaluateCounts = (values) => {
      const { points } = values.reduce(
        (acc, value, index) => {
          const s = acc.state;
          const sd = welfordSd(s);
          const overdispersed = sd > Math.max(1, Math.sqrt(Math.max(0, s.mean)));
          const zScore = s.n < 2
            ? 0
            : sd > 0
            ? (value - s.mean) / sd
            : value === s.mean
            ? 0
            : value > s.mean
            ? Infinity
            : -Infinity;
          const lnP = s.n === 0 ? 0 : lnPoissonTwoSidedP(value, s.mean);
          const poissonP = Math.exp(lnP);
          const dir = value >= s.mean ? "spike" : "drop";
          const smallPos = value > 0 && value < 2;
          const passesPoissonDiff = s.mean > 0 && s.mean < 1
            ? value >= 5
            : s.mean >= 1
            ? Math.abs(value - s.mean) >= 10
            : true;
          const dropZ = sd > 0 ? (s.mean - value) / sd : Infinity;
          const decision = s.n < MIN_DATA_POINTS
            ? (s.n > 0 && s.mean === 0 && value >= MIN_COLD_START
                ? { verdict: "spike", rule: "coldStart" }
                : { verdict: "normal", rule: "warmup" })
            : !smallPos && overdispersed && !(s.mean > 0 && s.mean < 1 && value < 5) && Math.abs(zScore) > Z_THRESH
            ? { verdict: dir, rule: "totalCount (3 sigma)" }
            : !smallPos && !overdispersed && passesPoissonDiff && lnP < LN_POISSON_THRESH
            ? { verdict: dir, rule: "totalCount (Poisson)" }
            : s.mean >= MIN_SPIKE_MEAN && zScore >= MIN_SPIKE_Z && (value - s.mean) / s.mean > PCT_THRESH && value - s.mean >= MIN_ABS_DIFF
            ? { verdict: "spike", rule: "percentageSpike" }
            : s.mean >= MIN_DROP_MEAN && dropZ >= MIN_DROP_Z && (s.mean - value) / s.mean > PCT_THRESH / 2 && s.mean - value >= MIN_ABS_DIFF
            ? { verdict: "drop", rule: "percentageDrop" }
            : { verdict: "normal", rule: "normal" };
          return {
            state: updateWelford(s, value),
            points: [
              ...acc.points,
              {
                index,
                value,
                baselineN: s.n,
                baselineMean: s.mean,
                baselineStdDev: sd,
                overdispersed,
                zScore,
                poissonP,
                verdict: decision.verdict,
                rule: decision.rule,
              },
            ],
          };
        },
        { state: { mean: 0, m2: 0, n: 0 }, points: [] },
      );
      const latest = points[points.length - 1];
      return {
        values,
        points,
        flaggedIndices: points.filter((p) => p.verdict !== "normal").map((p) => p.index),
        latest: latest.value,
        baselineN: latest.baselineN,
        baselineMean: latest.baselineMean,
        baselineStdDev: latest.baselineStdDev,
        overdispersed: latest.overdispersed,
        zScore: latest.zScore,
        poissonP: latest.poissonP,
        verdict: latest.verdict,
        rule: latest.rule,
      };
    };

    const parseConversion = (raw) =>
      raw.split(/\\r?\\n/).reduce((acc, line) => {
        const trimmed = line.trim();
        if (!trimmed) return acc;
        const parts = (trimmed.includes(",") || trimmed.includes("\\t")
          ? trimmed.split(/[,\\t]+/)
          : trimmed.split(/\\s+/))
          .map((p) => p.trim())
          .filter(Boolean);
        if (parts.length < 2) return acc;
        const firstNum = Number(parts[0]);
        const hasLabel = parts.length >= 3 && !Number.isFinite(firstNum);
        const exposures = Number(hasLabel ? parts[1] : parts[0]);
        const conversions = Number(hasLabel ? parts[2] : parts[1]);
        if (!Number.isFinite(exposures) || !Number.isFinite(conversions) || exposures <= 0 || conversions < 0) {
          return acc;
        }
        const exp = Math.round(exposures);
        const conv = Math.min(exp, Math.max(0, Math.round(conversions)));
        return [...acc, { label: hasLabel ? parts[0] : "Day " + (acc.length + 1), exposures: exp, conversions: conv }];
      }, []);

    const evaluateConversion = (rows, repeatMultiplier, windowDays) => {
      const recentDays = Math.min(Math.max(1, Math.round(windowDays)), rows.length - 1);
      const baseRows = rows.slice(0, rows.length - recentDays);
      const recRows = rows.slice(rows.length - recentDays);
      const n0 = baseRows.reduce((a, r) => a + r.exposures, 0);
      const c0 = baseRows.reduce((a, r) => a + r.conversions, 0);
      const n1 = recRows.reduce((a, r) => a + r.exposures, 0);
      const c1 = recRows.reduce((a, r) => a + r.conversions, 0);
      const p0 = c0 / n0;
      const p1 = c1 / n1;
      const absDrop = p0 - p1;
      const relDrop = p0 > 0 ? absDrop / p0 : 0;
      const pPool = (c0 + c1) / (n0 + n1);
      const vBinom = pPool * (1 - pPool) * (1 / n0 + 1 / n1);
      const naiveSe = vBinom > 0 ? Math.sqrt(vBinom) : 0;
      const naiveZ = naiveSe > 0 ? (p1 - p0) / naiveSe : 0;
      const naiveP = normalTwoSidedP(naiveZ);
      const naiveAlert = naiveZ <= -NAIVE_Z_THRESH;
      const eligible = baseRows.filter((r) => r.exposures >= MIN_DAY_USERS);
      const dispRows = eligible.length >= 2 ? eligible : baseRows;
      const phi = dispRows.length >= 2 && p0 > 0 && p0 < 1
        ? Math.max(1, dispRows.reduce((a, r) => a + (r.exposures * ((r.conversions / r.exposures) - p0) ** 2) / (p0 * (1 - p0)), 0) / (dispRows.length - 1))
        : 1;
      const clampedRepeat = Math.max(1, repeatMultiplier);
      const deffBaseline = Math.min(baseRows.length, clampedRepeat);
      const deffRecent = Math.min(recRows.length, clampedRepeat);
      const vTwoWay = pPool * (1 - pPool) * ((phi + deffBaseline - 1) / n0 + (phi + deffRecent - 1) / n1);
      const adjustedSe = vTwoWay > 0 ? Math.sqrt(vTwoWay) : 0;
      const adjustedZ = adjustedSe > 0 ? (p1 - p0) / adjustedSe : 0;
      const adjustedP = normalTwoSidedP(adjustedZ);
      const activeRec = recRows.filter((r) => r.exposures >= MIN_DAY_USERS);
      const targetRec = activeRec.length > 0 ? activeRec : recRows;
      const sustainedDailyDrop = targetRec.length >= Math.min(2, recRows.length) &&
        targetRec.every((r) => r.conversions / r.exposures < p0 - SUSTAINED_MARGIN);
      const adjustedAlert = adjustedZ <= -CONV_Z_THRESH && absDrop >= MIN_ABS_DROP && relDrop >= MIN_REL_DROP && sustainedDailyDrop && phi <= MAX_PHI;
      return {
        rows, baselineDays: baseRows.length, recentDays: recRows.length,
        n0, c0, p0, n1, c1, p1, absDrop, relDrop, phi, deffBaseline, deffRecent,
        repeatMultiplier: clampedRepeat, naiveSe, naiveZ, naiveP, naiveAlert,
        adjustedSe, adjustedZ, adjustedP, sustainedDailyDrop, adjustedAlert,
      };
    };

    const fmtP = (p) => (p < 1e-12 ? "< 1e-12" : p < 1e-3 ? p.toExponential(1) : p.toFixed(4));
    const fmtZ = (z) => (!Number.isFinite(z) ? (z > 0 ? "+inf" : "-inf") : (z >= 0 ? "+" : "") + z.toFixed(2));
    const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] || c));

    const state = {
      mode: "counts",
      countPreset: COUNT_PRESETS[0].id,
      convPreset: CONVERSION_PRESETS[0].id,
      repeatMultiplier: CONVERSION_PRESETS[0].repeatMultiplier,
      recentWindowDays: CONVERSION_PRESETS[0].recentWindowDays,
    };

    const els = {
      tabCounts: document.getElementById("tab-counts"),
      tabConv: document.getElementById("tab-conversion"),
      panelCounts: document.getElementById("panel-counts"),
      panelConv: document.getElementById("panel-conversion"),
      countInput: document.getElementById("count-input"),
      countError: document.getElementById("count-error"),
      countOutput: document.getElementById("count-output"),
      countVerdict: document.getElementById("count-verdict"),
      countStats: document.getElementById("count-stats"),
      countSvg: document.getElementById("count-svg"),
      countYAxis: document.getElementById("count-y-axis"),
      countXAxis: document.getElementById("count-x-axis"),
      countBreakdown: document.getElementById("count-breakdown"),
      convInput: document.getElementById("conv-input"),
      convRepeat: document.getElementById("conv-repeat"),
      convRepeatVal: document.getElementById("conv-repeat-val"),
      convError: document.getElementById("conv-error"),
      convOutput: document.getElementById("conv-output"),
      convCompare: document.getElementById("conv-compare"),
      convSvg: document.getElementById("conv-svg"),
      convYAxis: document.getElementById("conv-y-axis"),
      convXAxis: document.getElementById("conv-x-axis"),
      convBreakdown: document.getElementById("conv-breakdown"),
      shareBtn: document.getElementById("share-link-btn"),
    };

    const renderBarChart = ({ svg, yAxisEl, xAxisEl, values, labels, yMax, yUnit, bandLow, bandHigh, meanLine, threshLine, flaggedSet, okRecentStart, ariaLabel }) => {
      const W = Math.max(280, Math.round(svg.clientWidth || 640));
      const H = 164;
      const padL = 4;
      const padR = 4;
      const padT = 10;
      const padB = 6;
      const chartW = W - padL - padR;
      const chartH = H - padT - padB;
      const n = values.length;
      const slotW = chartW / Math.max(1, n);
      const barW = Math.max(5, Math.min(26, slotW * 0.66));
      const yFor = (v) => padT + chartH - (Math.max(0, Math.min(yMax, v)) / Math.max(1e-6, yMax)) * chartH;
      const midVal = Math.round(yMax / 2);

      yAxisEl.innerHTML = [Math.round(yMax), midVal, 0].map((v) => "<span>" + v + yUnit + "</span>").join("");
      const firstLbl = labels[0] || "";
      const midLbl = labels[Math.floor((n - 1) / 2)] || "";
      const lastLbl = labels[n - 1] || "";
      xAxisEl.innerHTML = "<span>" + esc(firstLbl) + "</span><span>" + esc(midLbl) + "</span><span>" + esc(lastLbl) + "</span>";

      const gridLines = [0, midVal, yMax].map((tick) => {
        const y = yFor(tick).toFixed(1);
        return '<line x1="' + padL + '" y1="' + y + '" x2="' + (W - padR) + '" y2="' + y + '" stroke="#17171f" stroke-width="1" />';
      }).join("");

      const bandTop = yFor(bandHigh);
      const bandBottom = yFor(Math.max(0, bandLow));
      const bandH = Math.max(3, bandBottom - bandTop);

      const bars = values.map((val, i) => {
        const cx = padL + i * slotW + slotW / 2;
        const x = cx - barW / 2;
        const y = yFor(val);
        const h = Math.max(3, padT + chartH - y);
        const isFlagged = flaggedSet.has(i);
        const isOkRecent = !isFlagged && i >= okRecentStart;
        const fill = isFlagged ? "#f43f5e" : isOkRecent ? "#10b981" : "#2e313d";
        const dot = isFlagged
          ? '<circle cx="' + cx.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="6" fill="rgba(244,63,94,0.22)" /><circle cx="' + cx.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="2.8" fill="#fda4af" />'
          : isOkRecent
          ? '<circle cx="' + cx.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="2.6" fill="#6ee7b7" />'
          : "";
        return '<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + h.toFixed(1) + '" rx="2.5" fill="' + fill + '"><title>' + esc(labels[i] + ": " + val.toFixed(yUnit === "%" ? 1 : 0) + yUnit) + "</title></rect>" + dot;
      }).join("");

      const threshMarkup = threshLine !== null
        ? '<line x1="' + padL + '" y1="' + yFor(threshLine).toFixed(1) + '" x2="' + (W - padR) + '" y2="' + yFor(threshLine).toFixed(1) + '" stroke="#f59e0b" stroke-width="1.3" stroke-dasharray="4 4" />'
        : "";

      svg.setAttribute("viewBox", "0 0 " + W + " " + H);
      svg.setAttribute("aria-label", ariaLabel);
      svg.innerHTML =
        gridLines +
        '<rect x="' + padL + '" y="' + bandTop.toFixed(1) + '" width="' + chartW + '" height="' + bandH.toFixed(1) + '" fill="rgba(147,197,253,0.09)" />' +
        '<line x1="' + padL + '" y1="' + yFor(meanLine).toFixed(1) + '" x2="' + (W - padR) + '" y2="' + yFor(meanLine).toFixed(1) + '" stroke="rgba(147,197,253,0.48)" stroke-width="1.15" />' +
        bars +
        threshMarkup;
    };

    const runTimers = { timer: 0 };
    const trackRun = (mode, verdict, points) => {
      clearTimeout(runTimers.timer);
      runTimers.timer = setTimeout(() => {
        window.posthog?.capture("calculator_run", { mode, verdict, points });
      }, 450);
    };

    const renderCounts = (shouldTrack) => {
      const values = parseCounts(els.countInput.value);
      if (values.length < 2) {
        els.countError.hidden = false;
        els.countOutput.hidden = true;
        return;
      }
      els.countError.hidden = true;
      els.countOutput.hidden = false;
      const r = evaluateCounts(values);
      const isAlert = r.verdict !== "normal";
      const verdictTitle = r.verdict === "spike"
        ? "Spike detected"
        : r.verdict === "drop"
        ? "Drop detected"
        : r.flaggedIndices.length > 0
        ? "Latest hour normal (" + r.flaggedIndices.length + " earlier anomaly flagged)"
        : "Normal traffic";
      const badgeLabel = r.verdict === "spike" ? "Spike" : r.verdict === "drop" ? "Drop" : "Normal";
      const subText = r.rule === "warmup"
        ? "Warm-up phase: fewer than 3 baseline hours collected (minDataPoints = 3)."
        : r.rule === "coldStart"
        ? "Cold-start burst triggered: zero prior baseline and count >= 5."
        : isAlert
        ? "Triggered " + r.rule + " on latest bucket (" + r.latest + " vs " + r.baselineMean.toFixed(1) + " expected)."
        : "Latest bucket (" + r.latest + ") sits inside Anomalisa's " + (r.overdispersed ? "3 sigma Welford" : "Poisson + Welford") + " envelope.";

      els.countVerdict.className = "verdict-card " + (isAlert ? "is-alert" : "is-normal");
      els.countVerdict.innerHTML =
        '<div><div class="verdict-title"><span>' + esc(verdictTitle) + '</span><span class="verdict-badge ' + (isAlert ? "alert" : "normal") + '">' + esc(badgeLabel) + '</span></div>' +
        '<div class="verdict-sub">' + esc(subText) + "</div></div>" +
        '<div class="mono" style="font-size:0.8rem;color:var(--text-muted);">Rule: ' + esc(r.rule) + "</div>";

      els.countStats.innerHTML = [
        ["Baseline mean", r.baselineMean.toFixed(2), ""],
        ["Welford std dev", r.baselineStdDev.toFixed(2), ""],
        ["Poisson tail p", fmtP(r.poissonP), r.poissonP < 1e-3 && !r.overdispersed ? "alert" : ""],
        ["Z-score", fmtZ(r.zScore), isAlert ? "alert" : "normal"],
      ].map(([label, val, cls]) =>
        '<div class="stat-tile"><div class="stat-label">' + esc(label) + '</div><div class="stat-value ' + cls + '">' + esc(val) + "</div></div>"
      ).join("");

      const threshVal = r.overdispersed
        ? (r.latest < r.baselineMean ? Math.max(0, r.baselineMean - 3 * r.baselineStdDev) : r.baselineMean + 3 * r.baselineStdDev)
        : (r.latest < r.baselineMean ? Math.max(0, r.baselineMean - 3 * Math.sqrt(Math.max(1, r.baselineMean))) : r.baselineMean + 3 * Math.sqrt(Math.max(1, r.baselineMean)));
      const yMax = Math.max(10, Math.ceil(Math.max(...r.values, threshVal, r.baselineMean + r.baselineStdDev) * 1.15));
      const labels = r.values.map((_, i) => (i === r.values.length - 1 ? "now" : "-" + (r.values.length - 1 - i) + "h"));
      renderBarChart({
        svg: els.countSvg,
        yAxisEl: els.countYAxis,
        xAxisEl: els.countXAxis,
        values: r.values,
        labels,
        yMax,
        yUnit: "",
        bandLow: Math.max(0, r.baselineMean - r.baselineStdDev),
        bandHigh: r.baselineMean + r.baselineStdDev,
        meanLine: r.baselineMean,
        threshLine: r.baselineN >= MIN_DATA_POINTS ? threshVal : null,
        flaggedSet: new Set(r.flaggedIndices),
        okRecentStart: isAlert ? r.values.length : r.values.length - 1,
        ariaLabel: "Event count chart showing " + r.values.length + " hourly points with verdict " + r.verdict,
      });

      const pctDiff = r.baselineMean > 0 ? ((r.latest - r.baselineMean) / r.baselineMean) * 100 : 0;
      const sqrtMean = Math.sqrt(Math.max(0, r.baselineMean));
      els.countBreakdown.innerHTML = [
        "Decaying Welford baseline (<code>decay = 0.98</code>) across " + r.baselineN.toFixed(1) + " effective prior hours: <code>mean = " + r.baselineMean.toFixed(2) + "</code>, <code>stdDev = " + r.baselineStdDev.toFixed(2) + "</code>.",
        "Dispersion check: <code>stdDev (" + r.baselineStdDev.toFixed(2) + ") " + (r.overdispersed ? ">" : "<=") + " max(1, sqrt(mean)) (" + Math.max(1, sqrtMean).toFixed(2) + ")</code>, so Anomalisa uses the <code>" + (r.overdispersed ? "overdispersed 3 sigma Welford test" : "two-sided Poisson tail test (p < 1e-3)") + "</code>.",
        "Latest count <code>" + r.latest + "</code> is <code>" + (pctDiff >= 0 ? "+" : "") + pctDiff.toFixed(1) + "%</code> from baseline (<code>z = " + fmtZ(r.zScore) + "</code>, two-sided Poisson <code>p = " + fmtP(r.poissonP) + "</code>).",
        "Flagged hours in series: " + (r.flaggedIndices.length > 0 ? "<code>" + r.flaggedIndices.map((idx) => labels[idx] + " (" + r.values[idx] + ")").join(", ") + "</code>" : "<code>none</code>") + ".",
      ].map((item) => "<li>" + item + "</li>").join("");

      if (shouldTrack) trackRun("counts", r.verdict, r.values.length);
    };

    const renderConversion = (shouldTrack) => {
      const rows = parseConversion(els.convInput.value);
      if (rows.length < 3) {
        els.convError.hidden = false;
        els.convOutput.hidden = true;
        return;
      }
      els.convError.hidden = true;
      els.convOutput.hidden = false;
      const r = evaluateConversion(rows, state.repeatMultiplier, state.recentWindowDays);
      const falseAlarmPrevented = r.naiveAlert && !r.adjustedAlert;

      const naiveClass = falseAlarmPrevented ? "is-false-alarm" : r.naiveAlert ? "is-alert" : "is-quiet";
      const naiveBadge = falseAlarmPrevented
        ? '<span class="verdict-badge alert">Fires false alarm</span>'
        : r.naiveAlert
        ? '<span class="verdict-badge alert">Alert</span>'
        : '<span class="verdict-badge normal">No alert</span>';
      const adjClass = r.adjustedAlert ? "is-alert" : "is-quiet";
      const adjBadge = r.adjustedAlert
        ? '<span class="verdict-badge alert">Alert triggered</span>'
        : '<span class="verdict-badge normal">Quiet (no alert)</span>';

      els.convCompare.innerHTML =
        '<div class="compare-card ' + naiveClass + '">' +
          '<div class="compare-head"><h2>Naive binomial z-test</h2>' + naiveBadge + "</div>" +
          '<div class="compare-metrics">' +
            '<div><div class="compare-metric-label">Naive z-score</div><div class="compare-metric-val">' + fmtZ(r.naiveZ) + "</div></div>" +
            '<div><div class="compare-metric-label">Two-sided p</div><div class="compare-metric-val">' + fmtP(r.naiveP) + "</div></div>" +
            '<div><div class="compare-metric-label">Assumed SE</div><div class="compare-metric-val">' + (r.naiveSe * 100).toFixed(2) + "pp</div></div>" +
            '<div><div class="compare-metric-label">Assumes</div><div class="compare-metric-val">phi=1, deff=1</div></div>' +
          "</div>" +
          '<p class="compare-note">' + (falseAlarmPrevented
            ? "Treats every daily row as independent fresh users. Underestimates variance and triggers a false alarm on sticky repeat traffic."
            : r.naiveAlert
            ? "Flags a statistically significant drop under independent binomial assumptions (z <= -1.96)."
            : "Does not detect a significant drop under standard binomial assumptions.") + "</p>" +
        "</div>" +
        '<div class="compare-card ' + adjClass + '">' +
          '<div class="compare-head"><h2>Anomalisa dispersion-adjusted</h2>' + adjBadge + "</div>" +
          '<div class="compare-metrics">' +
            '<div><div class="compare-metric-label">Adjusted z-score</div><div class="compare-metric-val">' + fmtZ(r.adjustedZ) + "</div></div>" +
            '<div><div class="compare-metric-label">Two-sided p</div><div class="compare-metric-val">' + fmtP(r.adjustedP) + "</div></div>" +
            '<div><div class="compare-metric-label">Day dispersion phi</div><div class="compare-metric-val">' + r.phi.toFixed(2) + "x</div></div>" +
            '<div><div class="compare-metric-label">User design effect</div><div class="compare-metric-val">' + r.deffBaseline.toFixed(1) + "x / " + r.deffRecent.toFixed(1) + "x</div></div>" +
          "</div>" +
          '<p class="compare-note">' + (r.adjustedAlert
            ? "Confirmed real drop: adjusted z <= -3.0, drop >= 8pp and >= 10% relative, and sustained across recent days."
            : falseAlarmPrevented
            ? "Inflates variance by day-to-day overdispersion (phi) and repeat-user clustering (deff), preventing a noisy false alarm."
            : "Stays quiet because the adjusted z-score, drop size, or sustained daily drop gates are not breached.") + "</p>" +
        "</div>";

      const rates = r.rows.map((row) => (row.conversions / row.exposures) * 100);
      const yMax = Math.min(100, Math.max(25, Math.ceil(Math.max(...rates, r.p0 * 100) * 1.18)));
      const recentStart = r.rows.length - r.recentDays;
      const flaggedSet = new Set(r.adjustedAlert ? r.rows.slice(recentStart).map((_, idx) => recentStart + idx) : []);
      renderBarChart({
        svg: els.convSvg,
        yAxisEl: els.convYAxis,
        xAxisEl: els.convXAxis,
        values: rates,
        labels: r.rows.map((row) => row.label),
        yMax,
        yUnit: "%",
        bandLow: Math.max(0, (r.p0 - r.adjustedSe) * 100),
        bandHigh: Math.min(100, (r.p0 + r.adjustedSe) * 100),
        meanLine: r.p0 * 100,
        threshLine: Math.max(0, (r.p0 - MIN_ABS_DROP) * 100),
        flaggedSet,
        okRecentStart: recentStart,
        ariaLabel: "Daily conversion rate chart comparing " + r.baselineDays + " baseline days to " + r.recentDays + " recent days",
      });

      els.convBreakdown.innerHTML = [
        "Baseline (" + r.baselineDays + "d): <code>" + r.c0 + "/" + r.n0 + " = " + (r.p0 * 100).toFixed(1) + "%</code>. Recent (" + r.recentDays + "d): <code>" + r.c1 + "/" + r.n1 + " = " + (r.p1 * 100).toFixed(1) + "%</code>.",
        "Rate change: <code>" + (r.absDrop >= 0 ? "-" : "+") + Math.abs(r.absDrop * 100).toFixed(1) + "pp</code> (<code>" + (r.relDrop >= 0 ? "-" : "+") + Math.abs(r.relDrop * 100).toFixed(1) + "%</code> relative). Anomalisa requires <code>>= 8pp</code> and <code>>= 10%</code> relative drop.",
        "Two-way variance combines day-to-day Pearson overdispersion (<code>phi = " + r.phi.toFixed(2) + "</code>) with repeat-user clustering (<code>deff0 = " + r.deffBaseline.toFixed(2) + "</code>, <code>deff1 = " + r.deffRecent.toFixed(2) + "</code>), widening standard error from <code>" + (r.naiveSe * 100).toFixed(2) + "pp</code> to <code>" + (r.adjustedSe * 100).toFixed(2) + "pp</code>.",
        "Sustained daily check (every active recent day below <code>" + ((r.p0 - SUSTAINED_MARGIN) * 100).toFixed(1) + "%</code>): <code>" + (r.sustainedDailyDrop ? "passed" : "not met") + "</code>. Adjusted verdict: <code>" + (r.adjustedAlert ? "ALERT (z <= -3.0)" : "QUIET") + "</code>.",
      ].map((item) => "<li>" + item + "</li>").join("");

      if (shouldTrack) trackRun("conversion", r.adjustedAlert ? "alert" : falseAlarmPrevented ? "false_alarm_prevented" : "quiet", r.rows.length);
    };

    const syncAppCtaLinks = () => {
      const href = "/app?from=calculator&mode=" + state.mode;
      document.querySelectorAll("[data-calc-app-cta]").forEach((link) => {
        link.setAttribute("href", href);
      });
    };

    const setMode = (mode, track) => {
      state.mode = mode === "conversion" ? "conversion" : "counts";
      const isCounts = state.mode === "counts";
      els.tabCounts.setAttribute("aria-selected", String(isCounts));
      els.tabConv.setAttribute("aria-selected", String(!isCounts));
      els.panelCounts.hidden = !isCounts;
      els.panelConv.hidden = isCounts;
      syncAppCtaLinks();
      if (isCounts) renderCounts(false);
      else renderConversion(false);
      if (track) window.posthog?.capture("calculator_mode_switched", { mode: state.mode });
    };

    const buildShareUrl = () => {
      const params = new URLSearchParams();
      params.set("mode", state.mode);
      if (state.mode === "counts") {
        params.set("data", els.countInput.value.trim());
      } else {
        params.set("data", els.convInput.value.trim());
        params.set("repeat", String(state.repeatMultiplier));
        params.set("window", String(state.recentWindowDays));
      }
      const url = new URL(window.location.href);
      url.search = params.toString();
      url.hash = "";
      return url.toString();
    };

    const updateWindowButtons = () => {
      document.querySelectorAll(".window-btn").forEach((btn) => {
        btn.setAttribute("aria-pressed", String(Number(btn.dataset.window) === state.recentWindowDays));
      });
    };

    const updatePresetButtons = (selector, activeId) => {
      document.querySelectorAll(selector).forEach((btn) => {
        btn.setAttribute("aria-pressed", String(btn.dataset.preset === activeId));
      });
    };

    els.tabCounts.addEventListener("click", () => setMode("counts", true));
    els.tabConv.addEventListener("click", () => setMode("conversion", true));

    document.querySelectorAll("[data-count-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const preset = COUNT_PRESETS.find((p) => p.id === btn.dataset.preset);
        if (!preset) return;
        state.countPreset = preset.id;
        els.countInput.value = preset.data;
        updatePresetButtons("[data-count-preset]", preset.id);
        renderCounts(true);
        window.posthog?.capture("calculator_preset_loaded", { mode: "counts", preset: preset.id });
      });
    });

    document.querySelectorAll("[data-conv-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const preset = CONVERSION_PRESETS.find((p) => p.id === btn.dataset.preset);
        if (!preset) return;
        state.convPreset = preset.id;
        state.repeatMultiplier = preset.repeatMultiplier;
        state.recentWindowDays = preset.recentWindowDays;
        els.convInput.value = preset.data;
        els.convRepeat.value = String(preset.repeatMultiplier);
        els.convRepeatVal.textContent = preset.repeatMultiplier.toFixed(1) + "x";
        updateWindowButtons();
        updatePresetButtons("[data-conv-preset]", preset.id);
        renderConversion(true);
        window.posthog?.capture("calculator_preset_loaded", { mode: "conversion", preset: preset.id });
      });
    });

    els.countInput.addEventListener("input", () => {
      updatePresetButtons("[data-count-preset]", "");
      renderCounts(true);
    });

    els.convInput.addEventListener("input", () => {
      updatePresetButtons("[data-conv-preset]", "");
      renderConversion(true);
    });

    els.convRepeat.addEventListener("input", () => {
      state.repeatMultiplier = Number(els.convRepeat.value);
      els.convRepeatVal.textContent = state.repeatMultiplier.toFixed(1) + "x";
      renderConversion(true);
    });

    document.querySelectorAll(".window-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.recentWindowDays = Number(btn.dataset.window);
        updateWindowButtons();
        renderConversion(true);
      });
    });

    els.shareBtn.addEventListener("click", async () => {
      const shareUrl = buildShareUrl();
      try {
        window.history.replaceState(null, "", shareUrl);
      } catch {
        // Ignore history restrictions in sandboxed frames.
      }
      try {
        await navigator.clipboard.writeText(shareUrl);
      } catch {
        // Fallback already reflected in address bar.
      }
      els.shareBtn.textContent = "Link copied!";
      els.shareBtn.dataset.copied = "true";
      window.posthog?.capture("calculator_share_copied", { mode: state.mode });
      clearTimeout(Number(els.shareBtn.dataset.timer || 0));
      els.shareBtn.dataset.timer = String(setTimeout(() => {
        els.shareBtn.textContent = "Copy shareable link";
        delete els.shareBtn.dataset.copied;
      }, 1800));
    });

    document.querySelectorAll("[data-calc-cta]").forEach((link) => {
      link.addEventListener("click", () => {
        window.posthog?.capture("calculator_cta_clicked", {
          target: link.dataset.calcCta || "",
          href: link.getAttribute("href") || "",
          mode: state.mode,
        });
      });
    });

    document.querySelectorAll("[data-calc-app-cta]").forEach((link) => {
      link.addEventListener("click", () => {
        link.setAttribute("href", "/app?from=calculator&mode=" + state.mode);
        window.posthog?.capture("cta_clicked", {
          page: "calculator",
          mode: state.mode,
          target: "/app",
        });
      });
    });

    const rawQuery = window.location.search || (window.location.hash.startsWith("#?") ? window.location.hash.slice(1) : "");
    const params = new URLSearchParams(rawQuery);
    const initialMode = params.get("mode") === "conversion" ? "conversion" : "counts";
    const initialData = params.get("data");
    if (initialMode === "counts" && initialData) {
      els.countInput.value = initialData;
      updatePresetButtons("[data-count-preset]", "");
    } else if (initialMode === "conversion") {
      if (initialData) {
        els.convInput.value = initialData;
        updatePresetButtons("[data-conv-preset]", "");
      }
      const rep = Number(params.get("repeat"));
      if (Number.isFinite(rep) && rep >= 1 && rep <= 6) {
        state.repeatMultiplier = rep;
        els.convRepeat.value = String(rep);
        els.convRepeatVal.textContent = rep.toFixed(1) + "x";
      }
      const win = Number(params.get("window"));
      if (win === 2 || win === 3 || win === 4) {
        state.recentWindowDays = win;
        updateWindowButtons();
      }
    }

    setMode(initialMode, false);

    window.addEventListener("resize", () => {
      if (state.mode === "counts") renderCounts(false);
      else renderConversion(false);
    });
  })();
  </script>`;

const renderJsonLd = () => {
  const webApp = {
    "@context": schemaContext,
    "@type": "WebApplication",
    name: "Anomalisa Anomaly & Conversion-Drop Calculator",
    url: calculatorUrl,
    applicationCategory: "DeveloperApplication",
    operatingSystem: "Any (Web Browser)",
    description:
      "Free client-side calculator for Welford + Poisson event anomaly detection and repeat-user dispersion-adjusted conversion-drop significance.",
    offers: {
      "@type": "Offer",
      price: "0",
      priceCurrency: "USD",
    },
  };
  const breadcrumb = {
    "@context": schemaContext,
    "@type": "BreadcrumbList",
    itemListElement: [
      {
        "@type": "ListItem",
        position: 1,
        name: "Home",
        item: `${siteOrigin}/`,
      },
      {
        "@type": "ListItem",
        position: 2,
        name: "Calculator",
        item: calculatorUrl,
      },
    ],
  };
  return [webApp, breadcrumb]
    .map((block) =>
      `<script type="application/ld+json">${JSON.stringify(block)}</script>`
    )
    .join("\n  ");
};

const renderCountPresetButtons = () =>
  countPresets
    .map(
      (preset, idx) =>
        `<button type="button" class="preset-btn" data-count-preset="true" data-preset="${
          escapeHtml(preset.id)
        }" aria-pressed="${idx === 0 ? "true" : "false"}">${
          escapeHtml(preset.label)
        }</button>`,
    )
    .join("\n          ");

const renderConversionPresetButtons = () =>
  conversionPresets
    .map(
      (preset, idx) =>
        `<button type="button" class="preset-btn" data-conv-preset="true" data-preset="${
          escapeHtml(preset.id)
        }" aria-pressed="${idx === 0 ? "true" : "false"}">${
          escapeHtml(preset.label)
        }</button>`,
    )
    .join("\n          ");

export const renderCalculatorPage = (): string => {
  const title = "Anomaly & Conversion-Drop Calculator | anomalisa";
  const description =
    "Paste hourly event counts or daily conversion CSV rows to test Welford + Poisson anomaly detection and repeat-user dispersion-adjusted conversion drops directly in your browser.";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}" />
  <link rel="canonical" href="${calculatorUrl}" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="anomalisa" />
  <meta property="og:title" content="${escapeHtml(title)}" />
  <meta property="og:description" content="${escapeHtml(description)}" />
  <meta property="og:url" content="${calculatorUrl}" />
  <meta property="og:image" content="${ogImageUrl}" />
  <meta property="og:image:type" content="image/png" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content="${ogImageAlt}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtml(title)}" />
  <meta name="twitter:description" content="${escapeHtml(description)}" />
  <meta name="twitter:image" content="${ogImageUrl}" />
  <meta name="twitter:image:alt" content="${ogImageAlt}" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link
    href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&display=swap"
    rel="stylesheet"
  />
  ${renderJsonLd()}
  ${posthogScript}
  <style>${calculatorStyles}</style>
</head>
<body>
  <header class="nav-wrap">
    <div class="nav-container">
      <a href="/" class="brand">
        <div class="brand-dot"></div>
        <span>anomalisa</span>
      </a>
      <nav class="nav-links" aria-label="Primary navigation">
        <a href="/calculator" class="nav-link" aria-current="page">Calculator</a>
        <a href="/guides" class="nav-link">Guides</a>
        <a href="/docs" class="nav-link">Docs</a>
        <a href="/app?from=calculator&mode=counts" class="nav-cta" data-calc-app-cta="true">Open App</a>
      </nav>
    </div>
  </header>

  <main class="container">
    <section class="hero">
      <div class="privacy-pill">
        <span class="privacy-dot"></span>
        <span>Zero login. 100% client-side. Your data never leaves your browser.</span>
      </div>
      <h1>Anomaly &amp; conversion-drop calculator</h1>
      <p class="hero-desc">
        Paste your own hourly event counts or daily conversion CSV to run the exact Welford + Poisson and repeat-user dispersion math Anomalisa uses in production.
      </p>
    </section>

    <section class="calc-shell" aria-label="Interactive anomaly calculator">
      <div class="calc-toolbar">
        <div class="mode-tabs" role="tablist" aria-label="Calculator mode">
          <button
            type="button"
            id="tab-counts"
            class="mode-tab"
            role="tab"
            aria-selected="true"
            aria-controls="panel-counts"
          >Event Count Spike / Drop</button>
          <button
            type="button"
            id="tab-conversion"
            class="mode-tab"
            role="tab"
            aria-selected="false"
            aria-controls="panel-conversion"
          >Conversion-Drop Significance</button>
        </div>
        <button type="button" id="share-link-btn" class="share-btn">
          Copy shareable link
        </button>
      </div>

      <div id="panel-counts" class="panel" role="tabpanel" aria-labelledby="tab-counts">
        <div class="section-label">Presets</div>
        <div class="presets-row">
          ${renderCountPresetButtons()}
        </div>

        <label class="input-label" for="count-input">Hourly event counts (oldest to latest)</label>
        <p class="input-hint">
          Paste comma-, space-, or newline-separated non-negative integers. The last number is evaluated against the decaying Welford baseline of prior hours.
        </p>
        <textarea id="count-input" rows="3" spellcheck="false">${
    escapeHtml(countPresets[0].data)
  }</textarea>

        <div id="count-error" class="error-banner" hidden>
          Paste at least 2 non-negative numbers to compute a baseline and anomaly check.
        </div>

        <div id="count-output">
          <div id="count-verdict" class="verdict-card" aria-live="polite"></div>
          <div id="count-stats" class="stats-grid"></div>

          <div class="chart-box">
            <div class="chart-stage">
              <div id="count-y-axis" class="y-axis" aria-hidden="true"></div>
              <div class="svg-col">
                <svg id="count-svg" class="chart-svg" viewBox="0 0 640 164" role="img"></svg>
                <div id="count-x-axis" class="x-axis" aria-hidden="true"></div>
              </div>
            </div>
            <div class="chart-legend">
              <span class="legend-item"><span class="swatch swatch-band"></span><span>Baseline band (mean +/- 1 std dev)</span></span>
              <span class="legend-item"><span class="swatch swatch-thresh"></span><span>Alert threshold</span></span>
              <span class="legend-item"><span class="swatch swatch-anomaly"></span><span>Anomalous hour</span></span>
              <span class="legend-item"><span class="swatch swatch-ok"></span><span>Normal latest hour</span></span>
            </div>
          </div>

          <div class="breakdown-box">
            <h2>Math breakdown (Welford + Poisson)</h2>
            <ul id="count-breakdown" class="breakdown-list"></ul>
          </div>

          <div class="inline-cta">
            <p><strong>Automate this check on your live event stream</strong>, free for 100,000 events/month.</p>
            <div class="cta-actions">
              <a href="/app?from=calculator&mode=counts" class="btn btn-primary" data-calc-cta="inline-app" data-calc-app-cta="true">Open dashboard</a>
              <a href="/docs" class="btn btn-secondary" data-calc-cta="inline-docs">Read docs</a>
            </div>
          </div>
        </div>
      </div>

      <div id="panel-conversion" class="panel" role="tabpanel" aria-labelledby="tab-conversion" hidden>
        <div class="section-label">Presets</div>
        <div class="presets-row">
          ${renderConversionPresetButtons()}
        </div>

        <label class="input-label" for="conv-input">Daily funnel CSV (exposures,conversions)</label>
        <p class="input-hint">
          One day per line, oldest first. Optional label column supported (for example <code>2026-12-01,120,60</code>).
        </p>
        <textarea id="conv-input" rows="6" spellcheck="false">${
    escapeHtml(conversionPresets[0].data)
  }</textarea>

        <div class="controls-grid">
          <div>
            <div class="slider-head">
              <label class="input-label" for="conv-repeat" style="margin-bottom:0;">Repeat-user multiplier (avg active days per user)</label>
              <span id="conv-repeat-val" class="slider-val">${
    conversionPresets[0].repeatMultiplier.toFixed(1)
  }x</span>
            </div>
            <input id="conv-repeat" type="range" min="1.0" max="6.0" step="0.1" value="${
    conversionPresets[0].repeatMultiplier
  }" />
            <p class="input-hint" style="margin:0.35rem 0 0;">
              1.0x means every day has fresh unique users. Higher values model sticky repeat users whose daily behavior is correlated.
            </p>
          </div>
          <div>
            <div class="section-label">Recent window</div>
            <div class="window-group" role="group" aria-label="Recent window size">
              <button type="button" class="window-btn" data-window="2" aria-pressed="false">2d</button>
              <button type="button" class="window-btn" data-window="3" aria-pressed="true">3d</button>
              <button type="button" class="window-btn" data-window="4" aria-pressed="false">4d</button>
            </div>
          </div>
        </div>

        <div id="conv-error" class="error-banner" hidden>
          Paste at least 3 daily rows of <code>exposures,conversions</code> to compare baseline against a recent window.
        </div>

        <div id="conv-output">
          <div id="conv-compare" class="compare-grid" aria-live="polite"></div>

          <div class="chart-box">
            <div class="chart-stage">
              <div id="conv-y-axis" class="y-axis" aria-hidden="true"></div>
              <div class="svg-col">
                <svg id="conv-svg" class="chart-svg" viewBox="0 0 640 164" role="img"></svg>
                <div id="conv-x-axis" class="x-axis" aria-hidden="true"></div>
              </div>
            </div>
            <div class="chart-legend">
              <span class="legend-item"><span class="swatch swatch-band"></span><span>Baseline rate +/- adjusted SE</span></span>
              <span class="legend-item"><span class="swatch swatch-thresh"></span><span>-8pp drop floor</span></span>
              <span class="legend-item"><span class="swatch swatch-anomaly"></span><span>Flagged recent window</span></span>
              <span class="legend-item"><span class="swatch swatch-ok"></span><span>Recent window (quiet)</span></span>
            </div>
          </div>

          <div class="breakdown-box">
            <h2>Math breakdown (two-way overdispersion)</h2>
            <ul id="conv-breakdown" class="breakdown-list"></ul>
          </div>

          <div class="inline-cta">
            <p><strong>Automate this check on your live event stream</strong>, free for 100,000 events/month.</p>
            <div class="cta-actions">
              <a href="/app?from=calculator&mode=counts" class="btn btn-primary" data-calc-cta="inline-app" data-calc-app-cta="true">Open dashboard</a>
              <a href="/docs" class="btn btn-secondary" data-calc-cta="inline-docs">Read docs</a>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section class="bottom-cta">
      <h2>Automate this check on your live event stream, free for 100,000 events/month</h2>
      <p>
        Send events with one function call. Anomalisa learns baselines automatically, filters sticky-user noise, and emails you when something actually breaks.
      </p>
      <div class="cta-actions">
        <a href="/app?from=calculator&mode=counts" class="btn btn-primary" data-calc-cta="bottom-app" data-calc-app-cta="true">Create free project</a>
        <a href="/docs" class="btn btn-secondary" data-calc-cta="bottom-docs">Read API docs</a>
      </div>
    </section>

    <footer class="footer">
      <span>anomalisa</span>
      <div class="footer-links">
        <a href="/">Home</a>
        <a href="/calculator">Calculator</a>
        <a href="/guides">Guides</a>
        <a href="/docs">Docs</a>
        <a href="/app?from=calculator&mode=counts" data-calc-app-cta="true">Dashboard</a>
        <a href="/privacy">Privacy</a>
        <a href="/terms">Terms</a>
      </div>
    </footer>
  </main>

  ${clientScript()}
</body>
</html>`;
};
