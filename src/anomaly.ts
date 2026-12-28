import { empty } from "gamla";
import { resolveEffectivePlan } from "./billing.ts";
import { lookupProjectById, type ProjectWithOwner } from "./db.ts";
import {
  buildRetentionBatch,
  type ProjectRetention,
  retentionCutoffsForPlan,
} from "./retention.ts";
import { getTurso } from "./turso.ts";
import type { Anomaly, Metric } from "./types.ts";

export { recordAdminNotificationOnce } from "./turso.ts";
export type { Anomaly, Metric };

export type Stats = {
  mean: number;
  m2: number;
  n: number;
  lastBucket: string;
};

const getHourBucket = (): string => new Date().toISOString().slice(0, 13);

export const updateStats = (
  stats: Stats,
  value: number,
  decay = 1.0,
): Stats => {
  const n = stats.n * decay + 1;
  const delta = value - stats.mean;
  const mean = stats.mean + delta / n;
  const delta2 = value - mean;
  const m2 = stats.m2 * decay + delta * delta2;
  return { mean, m2, n, lastBucket: stats.lastBucket };
};

export const stdDev = ({ m2, n }: Stats): number =>
  n < 2 ? 0 : Math.sqrt(m2 / (n - 1));

const round2 = (x: number) => Math.round(x * 100) / 100;
export const maxFiniteZScore = 999;
const finiteScore = (x: number) =>
  Number.isFinite(x) ? round2(x) : maxFiniteZScore;

const minDataPoints = 3;
const minColdStartCount = 5;
const zScoreThreshold = 3;
const userSpikeZScoreThreshold = 3.5;
const percentageThreshold = 1.0;
const minAbsoluteDiff = 3;
const minPercentageDropMean = 30;
const minPercentageDropZScore = 1.05;
const minPercentageSpikeMean = 10;
const minPercentageSpikeZScore = 2.5;
const poissonPThreshold = 1e-3;
const lnPoissonPThreshold = Math.log(poissonPThreshold);
const cooldownTtlMs = 48 * 60 * 60 * 1000;
const statsDecay = 0.98;
const settledZeroThreshold = 1e-6;
const settledZeroMinN = 49.9;
const dormantEmptyBucketMean = 0.05;

export const isSettledZeroStats = ({ mean, m2, n }: Stats): boolean =>
  n >= settledZeroMinN &&
  Math.abs(mean) < settledZeroThreshold &&
  Math.abs(m2) < settledZeroThreshold;

export const emptyStats = (lastBucket: string): Stats => ({
  mean: 0,
  m2: 0,
  n: 0,
  lastBucket,
});

const bucketToMs = (bucket: string): number =>
  new Date(bucket + ":00:00Z").getTime();

const msToBucket = (ms: number): string =>
  new Date(ms).toISOString().slice(0, 13);

const msPerHour = 60 * 60 * 1000;

export const hoursBetween = (a: string, b: string): number =>
  Math.max(0, Math.round((bucketToMs(b) - bucketToMs(a)) / msPerHour));

export const updateStatsWithZeros = (
  stats: Stats,
  count: number,
  decay = 1.0,
): Stats =>
  decay < 1 && isSettledZeroStats(stats)
    ? stats
    : Array.from({ length: count }).reduce<Stats>(
      (s) => updateStats(s, 0, decay),
      stats,
    );

export const detectAnomaly = (
  stats: Stats,
  count: number,
  projectId: string,
  eventName: string,
  metric: Metric,
  bucket: string,
  userId?: string,
): Anomaly | null => {
  if (stats.n < minDataPoints) return null;
  if (count > 0 && count < 2) return null;
  if (metric === "userSpike" && count < 3) return null;
  if (
    (metric === "totalCount" || metric === "userSpike") && stats.mean > 0 &&
    stats.mean < 1 && count < 5
  ) return null;
  const sd = stdDev(stats);
  const z = sd > 0
    ? Math.abs(count - stats.mean) / sd
    : count !== stats.mean
    ? Infinity
    : 0;
  return z >
      (metric === "userSpike" ? userSpikeZScoreThreshold : zScoreThreshold)
    ? {
      projectId,
      eventName,
      bucket,
      expected: round2(stats.mean),
      actual: count,
      zScore: finiteScore(z),
      detectedAt: new Date().toISOString(),
      metric,
      ...(userId ? { userId } : {}),
    }
    : null;
};

const lnGamma = (x: number): number => {
  const g = 7;
  const c = [
    0.99999999999980993,
    676.5203681218851,
    -1259.1392167224028,
    771.32342877765313,
    -176.61502916214059,
    12.507343278686905,
    -0.13857109526572012,
    9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  if (x < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * x)) - lnGamma(1 - x);
  }
  const z = x - 1;
  let a = c[0];
  for (let i = 1; i < g + 2; i++) a += c[i] / (z + i);
  const t = z + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t +
    Math.log(a);
};

const lnPoissonPmf = (k: number, lambda: number): number => {
  if (lambda === 0) return k === 0 ? 0 : -Infinity;
  return k * Math.log(lambda) - lambda - lnGamma(k + 1);
};

const logSumExp = (a: number, b: number): number => {
  if (a === -Infinity) return b;
  if (b === -Infinity) return a;
  const m = Math.max(a, b);
  return m + Math.log(Math.exp(a - m) + Math.exp(b - m));
};

const lnPoissonRangeMass = (
  lambda: number,
  from: number,
  length: number,
): number =>
  Array.from({ length }).reduce<number>(
    (logSum, _, i) => logSumExp(logSum, lnPoissonPmf(from + i, lambda)),
    -Infinity,
  );

const upperTailTerms = (lambda: number): number =>
  Math.ceil(10 * Math.sqrt(lambda)) + 10;

const lnPoissonUpperTail = (k: number, lambda: number): number =>
  lnPoissonRangeMass(lambda, Math.max(0, k), upperTailTerms(lambda));

const lnPoissonLowerTail = (k: number, lambda: number): number =>
  k < 0 ? -Infinity : lnPoissonRangeMass(lambda, 0, k + 1);

const lnPoissonTwoSidedP = (count: number, lambda: number): number =>
  lambda <= 0 ? count === 0 ? 0 : -Infinity : Math.min(
    0,
    Math.LN2 +
      (count >= lambda
        ? lnPoissonUpperTail(count, lambda)
        : lnPoissonLowerTail(count, lambda)),
  );

export const detectPoissonAnomaly = (
  stats: Stats,
  count: number,
  projectId: string,
  eventName: string,
  bucket: string,
): Anomaly | null => {
  if (stats.n < minDataPoints) {
    return stats.mean === 0 && count >= minColdStartCount
      ? {
        projectId,
        eventName,
        bucket,
        expected: 0,
        actual: count,
        zScore: maxFiniteZScore,
        detectedAt: new Date().toISOString(),
        metric: "totalCount",
      }
      : null;
  }
  if (count > 0 && count < 2) return null;
  if (stdDev(stats) > Math.max(1, Math.sqrt(stats.mean))) {
    return detectAnomaly(
      stats,
      count,
      projectId,
      eventName,
      "totalCount",
      bucket,
    );
  }
  if (stats.mean > 0 && stats.mean < 1) {
    if (count < 5) return null;
  } else if (stats.mean >= 1) {
    if (Math.abs(count - stats.mean) < 10) return null;
  }
  const lambda = stats.mean;
  const lnP = lnPoissonTwoSidedP(count, lambda);
  if (!(lnP < lnPoissonPThreshold)) return null;
  const score = -lnP / Math.LN10;
  return {
    projectId,
    eventName,
    bucket,
    expected: round2(lambda),
    actual: count,
    zScore: finiteScore(score),
    detectedAt: new Date().toISOString(),
    metric: "totalCount",
  };
};

export const detectPercentageSpike = (
  stats: Stats,
  count: number,
  projectId: string,
  eventName: string,
  bucket: string,
): Anomaly | null => {
  if (stats.n < minDataPoints) return null;
  if (stats.mean < minPercentageSpikeMean) return null;
  const sd = stdDev(stats);
  const z = sd > 0 ? (count - stats.mean) / sd : Infinity;
  if (z < minPercentageSpikeZScore) return null;
  const pctChange = stats.mean > 0
    ? (count - stats.mean) / stats.mean
    : count > 0
    ? Infinity
    : 0;
  return pctChange > percentageThreshold &&
      count - stats.mean >= minAbsoluteDiff
    ? {
      projectId,
      eventName,
      bucket,
      expected: round2(stats.mean),
      actual: count,
      zScore: finiteScore(pctChange),
      detectedAt: new Date().toISOString(),
      metric: "percentageSpike",
    }
    : null;
};

export type BucketCount = { bucket: string; count: number };

type RollingWindowSpec = {
  windowHours: number;
  minWindowMean: number;
  minDropFraction: number;
  minAbsDiff: number;
};

const rollingDropSpecs: RollingWindowSpec[] = [
  { windowHours: 2, minWindowMean: 16, minDropFraction: 0.9, minAbsDiff: 14 },
  { windowHours: 6, minWindowMean: 25, minDropFraction: 0.75, minAbsDiff: 20 },
  { windowHours: 24, minWindowMean: 50, minDropFraction: 0.7, minAbsDiff: 30 },
];
const minRollingPriorDays = 3;
const maxRollingPriorDays = 6;
const rollingDropZScoreThreshold = 2.5;
const minRollingDropHourlyMean = 0.8;
const errorEventKeywords = ["error", "fail", "rejection", "exception"];

const isErrorEventName = (eventName: string): boolean => {
  const lower = eventName.toLowerCase();
  return errorEventKeywords.some((kw) => lower.includes(kw));
};

const sumWindowCounts = (
  countByBucket: Map<string, number>,
  endMs: number,
  windowHours: number,
): number =>
  Array.from({ length: windowHours }).reduce<number>(
    (acc, _, offset) =>
      acc + (countByBucket.get(msToBucket(endMs - offset * msPerHour)) ?? 0),
    0,
  );

const collectPriorWindowSums = (
  countByBucket: Map<string, number>,
  endMs: number,
  firstMs: number,
  windowHours: number,
): number[] =>
  Array.from({ length: maxRollingPriorDays }, (_, idx) => idx + 1)
    .map((day) => endMs - day * 24 * msPerHour)
    .filter((priorEndMs) =>
      priorEndMs - (windowHours - 1) * msPerHour >= firstMs
    )
    .map((priorEndMs) =>
      sumWindowCounts(countByBucket, priorEndMs, windowHours)
    );

const sampleMean = (xs: number[]): number =>
  xs.reduce((a, b) => a + b, 0) / xs.length;

const sampleStdDev = (xs: number[], mean: number): number =>
  xs.length < 2 ? 0 : Math.sqrt(
    xs.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (xs.length - 1),
  );

const evaluateRollingWindow = (
  countByBucket: Map<string, number>,
  firstMs: number,
  endMs: number,
  projectId: string,
  eventName: string,
  bucket: string,
) =>
({
  windowHours,
  minWindowMean,
  minDropFraction,
  minAbsDiff,
}: RollingWindowSpec): Anomaly | null => {
  const priors = collectPriorWindowSums(
    countByBucket,
    endMs,
    firstMs,
    windowHours,
  );
  if (priors.length < minRollingPriorDays) return null;
  const mean = sampleMean(priors);
  if (mean < minWindowMean) return null;
  const actual = sumWindowCounts(countByBucket, endMs, windowHours);
  const sd = sampleStdDev(priors, mean);
  const z = sd > 0 ? (mean - actual) / sd : actual < mean ? Infinity : 0;
  const dropFraction = (mean - actual) / mean;
  return dropFraction >= minDropFraction &&
      mean - actual >= minAbsDiff &&
      z >= rollingDropZScoreThreshold
    ? {
      projectId,
      eventName,
      bucket,
      expected: round2(mean / windowHours),
      actual: round2(actual / windowHours),
      zScore: round2(dropFraction),
      detectedAt: new Date().toISOString(),
      metric: "percentageDrop",
    }
    : null;
};

export const detectRollingDrop = (
  history: BucketCount[],
  projectId: string,
  eventName: string,
  bucket: string,
): Anomaly | null => {
  if (empty(history) || isErrorEventName(eventName)) return null;
  const countByBucket = new Map(history.map((h) => [h.bucket, h.count]));
  const firstMs = Math.min(...history.map((h) => bucketToMs(h.bucket)));
  const endMs = bucketToMs(bucket);
  const evaluator = evaluateRollingWindow(
    countByBucket,
    firstMs,
    endMs,
    projectId,
    eventName,
    bucket,
  );
  return rollingDropSpecs.map(evaluator).find((a) => a !== null) ?? null;
};

export const detectPercentageDrop = (
  stats: Stats,
  count: number,
  projectId: string,
  eventName: string,
  bucket: string,
): Anomaly | null => {
  if (stats.n < minDataPoints) return null;
  if (stats.mean < minPercentageDropMean) return null;
  const sd = stdDev(stats);
  const z = sd > 0 ? (stats.mean - count) / sd : Infinity;
  if (z < minPercentageDropZScore) return null;
  const pctChange = (stats.mean - count) / stats.mean;
  return pctChange > percentageThreshold / 2 &&
      stats.mean - count >= minAbsoluteDiff
    ? {
      projectId,
      eventName,
      bucket,
      expected: round2(stats.mean),
      actual: count,
      zScore: round2(pctChange),
      detectedAt: new Date().toISOString(),
      metric: "percentageDrop",
    }
    : null;
};

const detectSkippedHour = (
  stats: Stats,
  projectId: string,
  eventName: string,
): Anomaly[] =>
  [
    detectPoissonAnomaly(stats, 0, projectId, eventName, stats.lastBucket),
    detectPercentageDrop(stats, 0, projectId, eventName, stats.lastBucket),
  ].filter((a): a is Anomaly => a !== null);

const skippedHourStep = (
  projectId: string,
  eventName: string,
  decay = 1.0,
) =>
(
  { stats, anomalies }: { stats: Stats; anomalies: Anomaly[] },
): { stats: Stats; anomalies: Anomaly[] } => ({
  stats: updateStats(stats, 0, decay),
  anomalies: [...anomalies, ...detectSkippedHour(stats, projectId, eventName)],
});

export const detectSkippedHourAnomalies = (
  stats: Stats,
  skippedHours: number,
  projectId: string,
  eventName: string,
  decay = 1.0,
): Anomaly[] =>
  decay < 1 && isSettledZeroStats(stats)
    ? []
    : Array.from({ length: skippedHours }).reduce<
      { stats: Stats; anomalies: Anomaly[] }
    >(
      skippedHourStep(projectId, eventName, decay),
      { stats, anomalies: [] },
    ).anomalies;

const isGloballyElevated = (
  globalStats: Stats,
  count: number,
  projectId: string,
  eventName: string,
  bucket: string,
): boolean =>
  globalStats.n < minDataPoints ||
  (count > globalStats.mean &&
    (detectPoissonAnomaly(globalStats, count, projectId, eventName, bucket) !==
        null ||
      detectAnomaly(
          globalStats,
          count,
          projectId,
          eventName,
          "totalCount",
          bucket,
        ) !== null));

export const detectLiveBucketSpikes = (
  stats: Stats,
  hourStats: Stats,
  currentCount: number,
  projectId: string,
  eventName: string,
  bucket: string,
): Anomaly[] => {
  const hourHasData = hourStats.n >= minDataPoints;
  const targetStats = hourHasData ? hourStats : stats;
  if (
    currentCount <= targetStats.mean ||
    (hourHasData &&
      !isGloballyElevated(stats, currentCount, projectId, eventName, bucket))
  ) {
    return [];
  }
  return [
    detectPoissonAnomaly(
      targetStats,
      currentCount,
      projectId,
      eventName,
      bucket,
    ),
    detectPercentageSpike(
      targetStats,
      currentCount,
      projectId,
      eventName,
      bucket,
    ),
  ].filter((a): a is Anomaly => a !== null && anomalyDirection(a) === "high");
};

const isGloballyDepressed = (
  globalStats: Stats,
  count: number,
  projectId: string,
  eventName: string,
  bucket: string,
): boolean =>
  globalStats.n < minDataPoints ||
  count === 0 ||
  count <= globalStats.mean * 0.2 ||
  detectAnomaly(
      globalStats,
      count,
      projectId,
      eventName,
      "totalCount",
      bucket,
    ) !== null;

export const detectBucketAnomalies = (
  stats: Stats,
  hourStats: Stats,
  prevTotalCount: number,
  skippedHours: number,
  projectId: string,
  eventName: string,
  decay = 1.0,
): Anomaly[] => {
  const statsWithZeros = updateStatsWithZeros(stats, skippedHours, decay);
  const hourHasData = hourStats.n >= minDataPoints;
  const bucket = stats.lastBucket;
  const allowSpike = !hourHasData ||
    isGloballyElevated(
      statsWithZeros,
      prevTotalCount,
      projectId,
      eventName,
      bucket,
    );
  const allowDrop = !hourHasData ||
    isGloballyDepressed(
      statsWithZeros,
      prevTotalCount,
      projectId,
      eventName,
      bucket,
    );
  return [
    ...detectSkippedHourAnomalies(
      stats,
      skippedHours,
      projectId,
      eventName,
      decay,
    ),
    allowSpike
      ? detectPoissonAnomaly(
        hourHasData ? hourStats : statsWithZeros,
        prevTotalCount,
        projectId,
        eventName,
        bucket,
      )
      : null,
    allowSpike
      ? (hourHasData
        ? detectPercentageSpike(
          hourStats,
          prevTotalCount,
          projectId,
          eventName,
          bucket,
        )
        : detectPercentageSpike(
          statsWithZeros,
          prevTotalCount,
          projectId,
          eventName,
          bucket,
        ))
      : null,
    allowDrop
      ? detectPercentageDrop(
        hourHasData ? hourStats : statsWithZeros,
        prevTotalCount,
        projectId,
        eventName,
        bucket,
      )
      : null,
  ].filter((a): a is Anomaly => a !== null);
};

export type Direction = "high" | "low";

export const anomalyDirection = (a: Anomaly): Direction =>
  a.actual > a.expected ? "high" : "low";

export type CooldownEntry = { direction: Direction; actual: number };

const escalationFactor = 2;

export const shouldSuppress = (
  lastEntry: CooldownEntry | null,
  anomaly: Anomaly,
): boolean => {
  if (!lastEntry) return false;
  const direction = anomalyDirection(anomaly);
  if (lastEntry.direction !== direction) return false;
  const isEscalation = direction === "high"
    ? anomaly.actual > lastEntry.actual * escalationFactor
    : anomaly.actual < lastEntry.actual / escalationFactor;
  return !isEscalation;
};

const storeAnomaly = async (anomaly: Anomaly): Promise<boolean> => {
  const result = await getTurso().execute({
    sql:
      `INSERT INTO anomalies (project_id, event_name, bucket, metric, user_id, expected, actual, z_score, detected_at, trend, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (project_id, event_name, bucket, metric, user_id) DO NOTHING;`,
    args: [
      anomaly.projectId,
      anomaly.eventName,
      anomaly.bucket,
      anomaly.metric,
      anomaly.userId ?? "_",
      anomaly.expected,
      anomaly.actual,
      anomaly.zScore,
      anomaly.detectedAt,
      anomaly.trend ?? null,
      Date.now(),
    ],
  });
  return result.rowsAffected > 0;
};

export const checkAndSetCooldown = async (
  anomaly: Anomaly,
): Promise<boolean> => {
  const direction = anomalyDirection(anomaly);
  const now = Date.now();
  const res = await getTurso().execute({
    sql: `SELECT actual, expires_at FROM cooldowns
          WHERE project_id = ? AND event_name = ? AND metric = ? AND direction = ? AND user_id = ?;`,
    args: [
      anomaly.projectId,
      anomaly.eventName,
      anomaly.metric,
      direction,
      anomaly.userId ?? "_",
    ],
  });
  const row = res.rows[0];
  const lastEntry: CooldownEntry | null = row && Number(row.expires_at) > now
    ? { direction, actual: Number(row.actual) }
    : null;
  if (shouldSuppress(lastEntry, anomaly)) return false;
  await getTurso().execute({
    sql:
      `INSERT INTO cooldowns (project_id, event_name, metric, direction, user_id, actual, expires_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (project_id, event_name, metric, direction, user_id)
          DO UPDATE SET actual = excluded.actual, expires_at = excluded.expires_at;`,
    args: [
      anomaly.projectId,
      anomaly.eventName,
      anomaly.metric,
      direction,
      anomaly.userId ?? "_",
      anomaly.actual,
      now + cooldownTtlMs,
    ],
  });
  return true;
};

const mapAnomalyRow = (row: Record<string, unknown>): Anomaly => ({
  projectId: String(row.project_id),
  eventName: String(row.event_name),
  bucket: String(row.bucket),
  metric: row.metric as Metric,
  expected: Number(row.expected),
  actual: Number(row.actual),
  zScore: Number(row.z_score),
  detectedAt: String(row.detected_at),
  ...(row.user_id && row.user_id !== "_"
    ? { userId: String(row.user_id) }
    : {}),
  ...(row.trend ? { trend: String(row.trend) } : {}),
});

const getEventAnomalies = async (
  projectId: string,
  eventName: string,
): Promise<Anomaly[]> => {
  const res = await getTurso().execute({
    sql:
      `SELECT project_id, event_name, bucket, metric, user_id, expected, actual, z_score, detected_at, trend
          FROM anomalies
          WHERE project_id = ? AND event_name = ?;`,
    args: [projectId, eventName],
  });
  return res.rows.map((row) => mapAnomalyRow(row as Record<string, unknown>));
};

export const getTrendIndication = async (
  projectId: string,
  eventName: string,
  currentDirection: "high" | "low",
): Promise<string | null> => {
  const eventAnomalies = await getEventAnomalies(projectId, eventName);
  const now = Date.now();
  const oneDayAgo = now - 24 * 60 * 60 * 1000;

  const recentSameEventAndDirection = eventAnomalies.filter((a) => {
    const direction = anomalyDirection(a);
    if (direction !== currentDirection) return false;
    const detectedMs = new Date(a.detectedAt).getTime();
    return detectedMs >= oneDayAgo && detectedMs < now;
  });

  if (recentSameEventAndDirection.length >= 1) {
    const count = recentSameEventAndDirection.length + 1;
    return currentDirection === "high"
      ? `📈 Recurring growth trend (${count} alerts in the last 24h)`
      : `📉 Recurring decrease trend (${count} alerts in the last 24h)`;
  }
  return null;
};

const attachTrendToAnomaly = async (anomaly: Anomaly): Promise<Anomaly> => {
  if (anomaly.trend) return anomaly;
  const direction = anomalyDirection(anomaly);
  const trend = await getTrendIndication(
    anomaly.projectId,
    anomaly.eventName,
    direction,
  );
  return trend ? { ...anomaly, trend } : anomaly;
};

export const storeAndFilter = async (
  anomalies: Anomaly[],
): Promise<Anomaly[]> => {
  const anomaliesWithTrends = await Promise.all(
    anomalies.map(attachTrendToAnomaly),
  );
  const stored = await Promise.all(anomaliesWithTrends.map(storeAnomaly));
  const newAnomalies = anomaliesWithTrends.filter((_, i) => stored[i]);
  const unsuppressed = await Promise.all(
    newAnomalies.map(checkAndSetCooldown),
  );
  return newAnomalies.filter((_, i) => unsuppressed[i]);
};

const readStatsRow = async (
  projectId: string,
  eventName: string,
  type: string,
) => {
  const res = await getTurso().execute({
    sql: `SELECT mean, m2, n, last_bucket FROM stats
          WHERE project_id = ? AND event_name = ? AND type = ?;`,
    args: [projectId, eventName, type],
  });
  return res.rows[0] ?? null;
};

const getStats = async (
  projectId: string,
  eventName: string,
  type: string,
  bucket: string,
): Promise<Stats> => {
  const row = await readStatsRow(projectId, eventName, type);
  return row
    ? {
      mean: Number(row.mean),
      m2: Number(row.m2),
      n: Number(row.n),
      lastBucket: String(row.last_bucket || bucket),
    }
    : emptyStats(bucket);
};

const saveStats = (
  projectId: string,
  eventName: string,
  type: string,
  stats: Stats,
) =>
  getTurso().execute({
    sql:
      `INSERT INTO stats (project_id, event_name, type, mean, m2, n, last_bucket)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (project_id, event_name, type)
          DO UPDATE SET mean = excluded.mean, m2 = excluded.m2, n = excluded.n, last_bucket = excluded.last_bucket;`,
    args: [
      projectId,
      eventName,
      type,
      stats.mean,
      stats.m2,
      stats.n,
      stats.lastBucket,
    ],
  });

const saveStatsIfChanged = (
  projectId: string,
  eventName: string,
  type: string,
  prev: Stats,
  value: number,
  next: Stats,
) =>
  value === 0 && isSettledZeroStats(prev)
    ? Promise.resolve()
    : saveStats(projectId, eventName, type, next);

const getCount = async (
  projectId: string,
  eventName: string,
  bucket: string,
): Promise<number> => {
  const res = await getTurso().execute({
    sql:
      `SELECT count FROM counts WHERE project_id = ? AND event_name = ? AND bucket = ?;`,
    args: [projectId, eventName, bucket],
  });
  return res.rows[0] ? Number(res.rows[0].count) : 0;
};

const getMaxUserCount = async (
  projectId: string,
  eventName: string,
  bucket: string,
): Promise<number> => {
  const res = await getTurso().execute({
    sql:
      `SELECT COALESCE(MAX(count), 0) AS count FROM user_counts WHERE project_id = ? AND event_name = ? AND bucket = ?;`,
    args: [projectId, eventName, bucket],
  });
  return res.rows[0] ? Number(res.rows[0].count) : 0;
};

const getEventHistoryUpTo = async (
  projectId: string,
  eventName: string,
  maxBucket: string,
): Promise<BucketCount[]> => {
  const res = await getTurso().execute({
    sql:
      `SELECT bucket, count FROM counts WHERE project_id = ? AND event_name = ? AND bucket <= ? ORDER BY bucket ASC;`,
    args: [projectId, eventName, maxBucket],
  });
  return res.rows.map((row) => ({
    bucket: String(row.bucket),
    count: Number(row.count),
  }));
};

const checkRollingDropForTransition = async (
  stats: Stats,
  existingAnomalies: Anomaly[],
  projectId: string,
  eventName: string,
  nextBucket: string,
): Promise<Anomaly[]> => {
  if (
    stats.mean < minRollingDropHourlyMean ||
    isErrorEventName(eventName) ||
    existingAnomalies.some((a) => a.metric === "percentageDrop")
  ) {
    return [];
  }
  const closedBucket = msToBucket(bucketToMs(nextBucket) - msPerHour);
  const history = await getEventHistoryUpTo(projectId, eventName, closedBucket);
  const rolling = detectRollingDrop(
    history,
    projectId,
    eventName,
    closedBucket,
  );
  return rolling ? [rolling] : [];
};

const handleBucketTransitionWithStats = async (
  stats: Stats,
  projectId: string,
  eventName: string,
  bucket: string,
  knownPrevTotalCount?: number,
): Promise<{ anomalies: Anomaly[]; stats: Stats }> => {
  const prevTotalCount = knownPrevTotalCount ??
    await getCount(projectId, eventName, stats.lastBucket);

  const skippedHours = Math.max(0, hoursBetween(stats.lastBucket, bucket) - 1);
  const statsWithZeros = updateStatsWithZeros(stats, skippedHours, statsDecay);
  const updatedStats = updateStats(statsWithZeros, prevTotalCount, statsDecay);

  const prevHourOfDay = parseInt(stats.lastBucket.slice(-2), 10);
  const hourStats = await getStats(
    projectId,
    eventName,
    `byHour:${prevHourOfDay}`,
    stats.lastBucket,
  );

  const bucketAnomalies = detectBucketAnomalies(
    stats,
    hourStats,
    prevTotalCount,
    skippedHours,
    projectId,
    eventName,
    statsDecay,
  );
  const rollingAnomalies = await checkRollingDropForTransition(
    stats,
    bucketAnomalies,
    projectId,
    eventName,
    bucket,
  );
  const anomalies = [...bucketAnomalies, ...rollingAnomalies];

  const prevMaxUserCount = await getMaxUserCount(
    projectId,
    eventName,
    stats.lastBucket,
  );

  const perUserStats = await getStats(
    projectId,
    eventName,
    "perUser",
    bucket,
  );
  const perUserSkippedZeros = updateStatsWithZeros(
    perUserStats,
    skippedHours,
    statsDecay,
  );
  const nextStats = { ...updatedStats, lastBucket: bucket };

  const [notifiable] = await Promise.all([
    storeAndFilter(anomalies),
    saveStats(projectId, eventName, "total", nextStats),
    saveStatsIfChanged(
      projectId,
      eventName,
      "perUser",
      perUserStats,
      prevMaxUserCount,
      {
        ...updateStats(perUserSkippedZeros, prevMaxUserCount, statsDecay),
        lastBucket: bucket,
      },
    ),
    saveStatsIfChanged(
      projectId,
      eventName,
      `byHour:${prevHourOfDay}`,
      hourStats,
      prevTotalCount,
      updateStats(hourStats, prevTotalCount, statsDecay),
    ),
  ]);

  notifiable.forEach((a) =>
    console.warn("ANOMALY DETECTED:", JSON.stringify(a))
  );

  return { anomalies: notifiable, stats: nextStats };
};

const handleBucketTransition = (
  stats: Stats,
  projectId: string,
  eventName: string,
  bucket: string,
  knownPrevTotalCount?: number,
): Promise<Anomaly[]> =>
  handleBucketTransitionWithStats(
    stats,
    projectId,
    eventName,
    bucket,
    knownPrevTotalCount,
  ).then(({ anomalies }) => anomalies);

const shouldCheckLiveBucketSpikes = (
  stats: Stats,
  currentCount: number,
): boolean =>
  currentCount >= 2 &&
  (stats.n < minDataPoints
    ? stats.mean === 0 && currentCount >= minColdStartCount
    : currentCount > stats.mean);

const initTotalStats = async (
  projectId: string,
  eventName: string,
  bucket: string,
): Promise<Stats> => {
  const initial = emptyStats(bucket);
  await getTurso().execute({
    sql:
      `INSERT INTO stats (project_id, event_name, type, mean, m2, n, last_bucket)
          VALUES (?, ?, 'total', ?, ?, ?, ?)
          ON CONFLICT (project_id, event_name, type) DO NOTHING;`,
    args: [
      projectId,
      eventName,
      initial.mean,
      initial.m2,
      initial.n,
      initial.lastBucket,
    ],
  });
  return initial;
};

export type EventIncrement = {
  eventName: string;
  userId?: string;
  count?: number;
};

type CoalescedEventTotal = { eventName: string; delta: number };
type CoalescedUserTotal = { eventName: string; userId: string; delta: number };

const addDelta = (map: Map<string, number>, key: string, delta: number) =>
  map.set(key, (map.get(key) ?? 0) + delta);

const coalesceEvents = (
  events: EventIncrement[],
): {
  eventTotals: CoalescedEventTotal[];
  userTotals: CoalescedUserTotal[];
} => {
  const countsByEvent = new Map<string, number>();
  const countsByUser = new Map<string, CoalescedUserTotal>();
  events.forEach(({ eventName, userId, count }) => {
    const delta = count ?? 1;
    addDelta(countsByEvent, eventName, delta);
    if (userId) {
      const key = `${eventName}\0${userId}`;
      const existing = countsByUser.get(key);
      countsByUser.set(key, {
        eventName,
        userId,
        delta: (existing?.delta ?? 0) + delta,
      });
    }
  });
  return {
    eventTotals: [...countsByEvent.entries()].map(([eventName, delta]) => ({
      eventName,
      delta,
    })),
    userTotals: [...countsByUser.values()],
  };
};

const recordEventsBatch = (
  projectId: string,
  bucket: string,
  hourKey: string,
  eventTotals: CoalescedEventTotal[],
  userTotals: CoalescedUserTotal[],
) => {
  const now = Date.now();
  const placeholders = eventTotals.map(() => "?").join(", ");
  return getTurso().batch(
    [
      ...eventTotals.map(({ eventName, delta }) => ({
        sql:
          `INSERT INTO counts (project_id, event_name, bucket, count, created_at)
              VALUES (?, ?, ?, ?, ?)
              ON CONFLICT (project_id, event_name, bucket)
              DO UPDATE SET count = count + excluded.count
              RETURNING count;`,
        args: [projectId, eventName, bucket, delta, now],
      })),
      {
        sql: `SELECT event_name, type, mean, m2, n, last_bucket FROM stats
              WHERE project_id = ? AND event_name IN (${placeholders}) AND type IN ('total', 'perUser', ?);`,
        args: [
          projectId,
          ...eventTotals.map(({ eventName }) => eventName),
          hourKey,
        ],
      },
      ...userTotals.map(({ eventName, userId, delta }) => ({
        sql:
          `INSERT INTO user_counts (project_id, event_name, bucket, user_id, count, created_at)
              VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT (project_id, event_name, bucket, user_id)
              DO UPDATE SET count = count + excluded.count
              RETURNING count;`,
        args: [projectId, eventName, bucket, userId, delta, now],
      })),
    ],
    "write",
  );
};

const groupStatsByEvent = (
  rows: ReadonlyArray<Record<string, unknown>>,
  fallbackEventName: string,
  bucket: string,
): Map<string, Map<string, Stats>> => {
  const byEvent = new Map<string, Map<string, Stats>>();
  rows.forEach((row) => {
    const eventName = row.event_name
      ? String(row.event_name)
      : fallbackEventName;
    const statsMap = byEvent.get(eventName) ?? new Map<string, Stats>();
    statsMap.set(String(row.type), {
      mean: Number(row.mean),
      m2: Number(row.m2),
      n: Number(row.n),
      lastBucket: String(row.last_bucket || bucket),
    });
    byEvent.set(eventName, statsMap);
  });
  return byEvent;
};

const evaluateRecordedEvent = async ({
  projectId,
  eventName,
  bucket,
  hourKey,
  currentCount,
  statsByType,
  userEntries,
}: {
  projectId: string;
  eventName: string;
  bucket: string;
  hourKey: string;
  currentCount: number;
  statsByType: Map<string, Stats>;
  userEntries: Array<{ userId: string; userCount: number }>;
}): Promise<Anomaly[]> => {
  const totalStats = statsByType.get("total") ??
    await initTotalStats(projectId, eventName, bucket);

  const transitioned = totalStats.lastBucket !== bucket;
  const { anomalies: bucketAnomalies, stats: activeStats } = transitioned
    ? await handleBucketTransitionWithStats(
      totalStats,
      projectId,
      eventName,
      bucket,
    )
    : { anomalies: [], stats: totalStats };

  const perUserStats = empty(userEntries)
    ? emptyStats(bucket)
    : transitioned
    ? await getStats(projectId, eventName, "perUser", bucket)
    : (statsByType.get("perUser") ?? emptyStats(bucket));
  const userSpikeCandidates = userEntries
    .map(({ userId, userCount }) =>
      detectAnomaly(
        perUserStats,
        userCount,
        projectId,
        eventName,
        "userSpike",
        bucket,
        userId,
      )
    )
    .filter((a): a is Anomaly => a !== null);

  const liveSpikeCandidates = shouldCheckLiveBucketSpikes(
      activeStats,
      currentCount,
    )
    ? detectLiveBucketSpikes(
      activeStats,
      transitioned
        ? await getStats(projectId, eventName, hourKey, bucket)
        : (statsByType.get(hourKey) ?? emptyStats(bucket)),
      currentCount,
      projectId,
      eventName,
      bucket,
    )
    : [];
  const liveCandidates = [...userSpikeCandidates, ...liveSpikeCandidates];
  const newLiveAnomalies = empty(liveCandidates)
    ? []
    : await storeAndFilter(liveCandidates);

  newLiveAnomalies.forEach((a) =>
    console.warn("ANOMALY DETECTED:", JSON.stringify(a))
  );

  return [...newLiveAnomalies, ...bucketAnomalies];
};

export const recordEvents = async (
  projectId: string,
  events: EventIncrement[],
): Promise<Anomaly[]> => {
  const { eventTotals, userTotals } = coalesceEvents(events);
  if (empty(eventTotals)) return [];
  const bucket = getHourBucket();
  const hourKey = `byHour:${parseInt(bucket.slice(-2), 10)}`;
  const batchResults = await recordEventsBatch(
    projectId,
    bucket,
    hourKey,
    eventTotals,
    userTotals,
  );
  const statsIndex = eventTotals.length;
  const statsByEvent = groupStatsByEvent(
    batchResults[statsIndex].rows,
    eventTotals[0].eventName,
    bucket,
  );
  const usersByEvent = new Map<
    string,
    Array<{ userId: string; userCount: number }>
  >();
  userTotals.forEach(({ eventName, userId }, i) => {
    const userCount = Number(
      batchResults[statsIndex + 1 + i].rows[0].count,
    );
    const list = usersByEvent.get(eventName) ?? [];
    list.push({ userId, userCount });
    usersByEvent.set(eventName, list);
  });
  const nested = await Promise.all(
    eventTotals.map(({ eventName }, i) =>
      evaluateRecordedEvent({
        projectId,
        eventName,
        bucket,
        hourKey,
        currentCount: Number(batchResults[i].rows[0].count),
        statsByType: statsByEvent.get(eventName) ?? new Map<string, Stats>(),
        userEntries: usersByEvent.get(eventName) ?? [],
      })
    ),
  );
  return nested.flat();
};

export const recordEvent = (
  projectId: string,
  eventName: string,
  userId?: string,
  count?: number,
): Promise<Anomaly[]> =>
  recordEvents(projectId, [{ eventName, userId, count }]);

export const getEventCounts = async (
  projectId: string,
): Promise<Record<string, Array<{ bucket: string; count: number }>>> => {
  const res = await getTurso().execute({
    sql:
      `SELECT event_name, bucket, count FROM counts WHERE project_id = ? ORDER BY bucket ASC;`,
    args: [projectId],
  });
  const events: Record<string, Array<{ bucket: string; count: number }>> = {};
  res.rows.forEach((row) => {
    const eventName = String(row.event_name);
    const bucket = String(row.bucket);
    const count = Number(row.count);
    (events[eventName] ??= []).push({ bucket, count });
  });
  return events;
};

export const getMaxUserCounts = async (
  projectId: string,
): Promise<Record<string, Array<{ bucket: string; count: number }>>> => {
  const res = await getTurso().execute({
    sql:
      `SELECT event_name, bucket, MAX(count) AS count FROM user_counts WHERE project_id = ? GROUP BY event_name, bucket ORDER BY bucket ASC;`,
    args: [projectId],
  });
  const events: Record<string, Array<{ bucket: string; count: number }>> = {};
  res.rows.forEach((row) => {
    const eventName = String(row.event_name);
    const bucket = String(row.bucket);
    const count = Number(row.count);
    (events[eventName] ??= []).push({ bucket, count });
  });
  return events;
};

export const getAnomalies = async (projectId: string): Promise<Anomaly[]> => {
  const res = await getTurso().execute({
    sql:
      `SELECT project_id, event_name, bucket, metric, user_id, expected, actual, z_score, detected_at, trend
          FROM anomalies
          WHERE project_id = ?
          ORDER BY detected_at DESC;`,
    args: [projectId],
  });
  return res.rows.map((row) => mapAnomalyRow(row as Record<string, unknown>));
};

const pendingEmptyBucketsQuery = (
  currentBucket: string,
  projectIdFilter?: string,
) => ({
  sql: `SELECT s.project_id, s.event_name, s.mean, s.m2, s.n, s.last_bucket,
               COALESCE(c.count, 0) AS prev_count
        FROM stats s
        LEFT JOIN counts c
          ON c.project_id = s.project_id
         AND c.event_name = s.event_name
         AND c.bucket = s.last_bucket
        WHERE s.type = 'total'
          AND s.last_bucket != ?
          AND NOT (
            COALESCE(c.count, 0) = 0
            AND (
              (s.n >= ? AND ABS(s.mean) < ? AND ABS(s.m2) < ?)
              OR s.mean < ?
            )
          )${projectIdFilter ? " AND s.project_id = ?" : ""};`,
  args: [
    currentBucket,
    settledZeroMinN,
    settledZeroThreshold,
    settledZeroThreshold,
    dormantEmptyBucketMean,
    ...(projectIdFilter ? [projectIdFilter] : []),
  ],
});

export const checkProjectEmptyBuckets = async (
  projectIdFilter?: string,
): Promise<Record<string, Anomaly[]>> => {
  const currentBucket = getHourBucket();
  const res = await getTurso().execute(
    pendingEmptyBucketsQuery(currentBucket, projectIdFilter),
  );

  const anomaliesByProject: Record<string, Anomaly[]> = {};
  await res.rows.reduce(async (prev, row) => {
    await prev;
    const projectId = String(row.project_id);
    const anomalies = await handleBucketTransition(
      {
        mean: Number(row.mean),
        m2: Number(row.m2),
        n: Number(row.n),
        lastBucket: String(row.last_bucket),
      },
      projectId,
      String(row.event_name),
      currentBucket,
      Number(row.prev_count),
    );
    if (anomalies.length > 0) {
      (anomaliesByProject[projectId] ??= []).push(...anomalies);
    }
  }, Promise.resolve());
  return anomaliesByProject;
};

export const checkAllEmptyBuckets = (): Promise<Record<string, Anomaly[]>> =>
  checkProjectEmptyBuckets();

export const enqueueOutgoingAlerts = async (
  projectId: string,
  anomalies: Anomaly[],
): Promise<void> => {
  const now = Date.now();
  await getTurso().batch(
    anomalies.map((a, i) => ({
      sql:
        `INSERT INTO outgoing_alerts (id, project_id, payload, created_at) VALUES (?, ?, ?, ?);`,
      args: [`${projectId}-${now}-${i}`, projectId, JSON.stringify(a), now],
    })),
    "write",
  );
};

export const drainOutgoingAlerts = async (): Promise<
  Record<string, Anomaly[]>
> => {
  const res = await getTurso().execute(
    "SELECT id, project_id, payload FROM outgoing_alerts;",
  );
  if (res.rows.length === 0) return {};
  const ids = res.rows.map((r) => String(r.id));
  await getTurso().batch(
    ids.map((id) => ({
      sql: "DELETE FROM outgoing_alerts WHERE id = ?;",
      args: [id],
    })),
    "write",
  );
  const byProject: Record<string, Anomaly[]> = {};
  for (const row of res.rows) {
    const projectId = String(row.project_id);
    try {
      const anomaly = JSON.parse(String(row.payload)) as Anomaly;
      (byProject[projectId] ??= []).push(anomaly);
    } catch {
      // ignore
    }
  }
  return byProject;
};

const expiredProjectIds = async (
  countsCutoffMs: number,
  anomaliesCutoffMs: number,
): Promise<string[]> => {
  const res = await getTurso().execute({
    sql: `SELECT project_id FROM counts WHERE created_at < ?
          UNION
          SELECT project_id FROM user_counts WHERE created_at < ?
          UNION
          SELECT project_id FROM max_user_counts WHERE created_at < ?
          UNION
          SELECT project_id FROM anomalies WHERE created_at < ?;`,
    args: [countsCutoffMs, countsCutoffMs, countsCutoffMs, anomaliesCutoffMs],
  });
  return res.rows.map((row) => String(row.project_id));
};

const resolveOwnerRetention = async (
  projectId: string,
  project: ProjectWithOwner | null,
): Promise<ProjectRetention | null> =>
  project
    ? await resolveEffectivePlan(project.owner.id, project.owner.email)
      .then((plan): ProjectRetention => ({ projectId, plan }))
      .catch(() => null)
    : { projectId, plan: "free" };

const resolveProjectRetention = (
  projectId: string,
): Promise<ProjectRetention | null> =>
  lookupProjectById(projectId)
    .then((project) => resolveOwnerRetention(projectId, project))
    .catch(() => null);

export const cleanExpiredData = async () => {
  const now = Date.now();
  const { countsCutoffMs, anomaliesCutoffMs } = retentionCutoffsForPlan(
    "free",
    now,
  );
  const projectIds = await expiredProjectIds(
    countsCutoffMs,
    anomaliesCutoffMs,
  );
  const resolved = await Promise.all(projectIds.map(resolveProjectRetention));
  await getTurso().batch(
    buildRetentionBatch(now)(resolved.flatMap((entry) => entry ? [entry] : [])),
    "write",
  );
};
