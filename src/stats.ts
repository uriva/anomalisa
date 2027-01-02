export const statsDecay = 0.98;
export const minDataPoints = 3;
export const minColdStartCount = 5;
export const zScoreThreshold = 3;
export const userSpikeZScoreThreshold = 3.5;
export const minUserSpikeCount = 3;
export const minLowMeanUserSpikeCount = 5;
export const percentageThreshold = 1.0;
export const minAbsoluteDiff = 3;
export const minPercentageDropMean = 30;
export const minPercentageDropZScore = 1.05;
export const minPercentageSpikeMean = 10;
export const minPercentageSpikeZScore = 2.5;
export const poissonPThreshold = 1e-3;
const lnPoissonPThreshold = Math.log(poissonPThreshold);

export const conversionDropZThreshold = 3.0;
export const naiveZThreshold = 1.96;
export const minAbsDrop = 0.08;
export const minRelDrop = 0.1;
export const sustainedDayDropMargin = 0.02;
export const minDayUsers = 10;
export const maxOverdispersionPhi = 20;

export type CountVerdict = "normal" | "spike" | "drop";

export type CountRule =
  | "warmup"
  | "coldStart"
  | "totalCount (Poisson)"
  | "totalCount (3 sigma)"
  | "percentageSpike"
  | "percentageDrop"
  | "normal";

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

export type UserSpikeRule =
  | "warmup"
  | "userSpike (3.5 sigma)"
  | "normal";

export type UserSpikePointEvaluation = {
  index: number;
  value: number;
  baselineN: number;
  baselineMean: number;
  baselineStdDev: number;
  zScore: number;
  verdict: CountVerdict;
  rule: UserSpikeRule;
};

export type UserSpikeAnalysis = {
  values: number[];
  points: UserSpikePointEvaluation[];
  flaggedIndices: number[];
  latest: number;
  baselineN: number;
  baselineMean: number;
  baselineStdDev: number;
  zScore: number;
  verdict: CountVerdict;
  rule: UserSpikeRule;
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
  if (values.length === 0) {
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

const evaluateUserSpikeDecision = (
  stats: WelfordState,
  value: number,
  zScore: number,
): { verdict: CountVerdict; rule: UserSpikeRule } =>
  stats.n < minDataPoints
    ? { verdict: "normal", rule: "warmup" }
    : value < minUserSpikeCount ||
        (stats.mean > 0 && stats.mean < 1 && value < minLowMeanUserSpikeCount)
    ? { verdict: "normal", rule: "normal" }
    : Math.abs(zScore) > userSpikeZScoreThreshold
    ? { verdict: directionOf(value, stats.mean), rule: "userSpike (3.5 sigma)" }
    : { verdict: "normal", rule: "normal" };

const evaluateUserSpikeStep = (
  acc: { state: WelfordState; points: UserSpikePointEvaluation[] },
  value: number,
  index: number,
): { state: WelfordState; points: UserSpikePointEvaluation[] } => {
  const stats = acc.state;
  const sd = welfordStdDev(stats);
  const zScore = stats.n < 2
    ? 0
    : sd > 0
    ? (value - stats.mean) / sd
    : value === stats.mean
    ? 0
    : value > stats.mean
    ? Infinity
    : -Infinity;
  const { verdict, rule } = evaluateUserSpikeDecision(stats, value, zScore);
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
        zScore,
        verdict,
        rule,
      },
    ],
  };
};

export const analyzeUserSpikes = (values: number[]): UserSpikeAnalysis => {
  if (values.length === 0) {
    return {
      values: [],
      points: [],
      flaggedIndices: [],
      latest: 0,
      baselineN: 0,
      baselineMean: 0,
      baselineStdDev: 0,
      zScore: 0,
      verdict: "normal",
      rule: "warmup",
    };
  }
  const { points } = values.reduce(evaluateUserSpikeStep, {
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
    zScore: latestPoint.zScore,
    verdict: latestPoint.verdict,
    rule: latestPoint.rule,
  };
};

export const parseConversionLine = (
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
