import { assertAlmostEquals, assertEquals } from "@std/assert";
import {
  type Anomaly,
  anomalyDirection,
  checkAndSetCooldown,
  checkProjectEmptyBuckets,
  detectAnomaly,
  detectBucketAnomalies,
  detectLiveBucketSpikes,
  detectPercentageDrop,
  detectPercentageSpike,
  detectPoissonAnomaly,
  detectRollingDrop,
  detectSkippedHourAnomalies,
  drainOutgoingAlerts,
  emptyStats,
  enqueueOutgoingAlerts,
  getMaxUserCounts,
  getTrendIndication,
  hoursBetween,
  recordAdminNotificationOnce,
  recordEvent,
  recordEvents,
  shouldSuppress,
  stdDev,
  updateStats,
  updateStatsWithZeros,
} from "./anomaly.ts";
import { getTurso } from "./turso.ts";

const buildStats = (values: number[], lastBucket: string) =>
  values.reduce(
    (stats, value) => updateStats(stats, value),
    emptyStats(lastBucket),
  );

Deno.test("updateStats — single value gives correct mean", () => {
  const stats = updateStats(emptyStats("2026-01-01T00"), 10);
  assertEquals(stats.n, 1);
  assertEquals(stats.mean, 10);
  assertEquals(stats.m2, 0);
});

Deno.test("updateStats — multiple values give correct mean", () => {
  const stats = buildStats([10, 20, 30], "2026-01-01T00");
  assertEquals(stats.n, 3);
  assertAlmostEquals(stats.mean, 20, 0.001);
});

Deno.test("updateStats — preserves lastBucket from input", () => {
  const stats = updateStats(emptyStats("2026-01-01T05"), 42);
  assertEquals(stats.lastBucket, "2026-01-01T05");
});

Deno.test("stdDev — returns 0 for fewer than 2 data points", () => {
  assertEquals(stdDev(emptyStats("x")), 0);
  assertEquals(stdDev(updateStats(emptyStats("x"), 10)), 0);
});

Deno.test("stdDev — correct for known values", () => {
  const stats = buildStats([2, 4, 4, 4, 5, 5, 7, 9], "x");
  assertAlmostEquals(stdDev(stats), 2.1381, 0.001);
});

Deno.test("stdDev — zero for identical values", () => {
  const stats = buildStats([5, 5, 5, 5], "x");
  assertAlmostEquals(stdDev(stats), 0, 0.001);
});

Deno.test("detectAnomaly — returns null when n < 3 (cold start)", () => {
  const stats = buildStats([10, 20], "2026-01-01T02");
  assertEquals(
    detectAnomaly(
      stats,
      100,
      "proj1",
      "signup",
      "totalCount",
      stats.lastBucket,
    ),
    null,
  );
});

Deno.test("detectAnomaly — returns null for normal value", () => {
  const stats = buildStats([10, 12, 11, 10, 13], "2026-01-01T04");
  assertEquals(
    detectAnomaly(stats, 11, "proj1", "signup", "totalCount", stats.lastBucket),
    null,
  );
});

Deno.test("detectAnomaly — detects totalCount anomaly for extreme value", () => {
  const stats = buildStats([10, 12, 11, 10, 13], "2026-01-01T04");
  const result = detectAnomaly(
    stats,
    100,
    "proj1",
    "signup",
    "totalCount",
    stats.lastBucket,
  );
  assertEquals(result !== null, true);
  const anomaly = result as Anomaly;
  assertEquals(anomaly.projectId, "proj1");
  assertEquals(anomaly.eventName, "signup");
  assertEquals(anomaly.actual, 100);
  assertEquals(anomaly.zScore > 2, true);
  assertEquals(anomaly.metric, "totalCount");
  assertEquals(anomaly.userId, undefined);
});

Deno.test("detectAnomaly — detects userSpike with userId", () => {
  const stats = buildStats([5, 6, 5, 4, 5], "2026-01-01T04");
  const result = detectAnomaly(
    stats,
    50,
    "proj1",
    "pageview",
    "userSpike",
    stats.lastBucket,
    "user-abc",
  );
  assertEquals(result !== null, true);
  const anomaly = result as Anomaly;
  assertEquals(anomaly.metric, "userSpike");
  assertEquals(anomaly.userId, "user-abc");
});

Deno.test("detectAnomaly — ignores single-event user spike", () => {
  const stats = buildStats(
    [0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0],
    "2026-05-17T15",
  );
  assertEquals(
    detectAnomaly(
      stats,
      1,
      "p",
      "e",
      "userSpike",
      stats.lastBucket,
      "u",
    ),
    null,
  );
});

Deno.test("detectAnomaly — ignores single-event total count spike", () => {
  const stats = buildStats(
    [0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0],
    "2026-05-20T07",
  );
  assertEquals(
    detectAnomaly(
      stats,
      1,
      "p",
      "e",
      "totalCount",
      stats.lastBucket,
    ),
    null,
  );
});

Deno.test("detectAnomaly — ignores double-event user spike", () => {
  const stats = buildStats(
    [0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0],
    "2026-05-20T16",
  );
  assertEquals(
    detectAnomaly(
      stats,
      2,
      "p",
      "e",
      "userSpike",
      stats.lastBucket,
      "u",
    ),
    null,
  );
});

Deno.test("detectAnomaly — ignores small uptick on sparse event", () => {
  const stats = buildStats([0, 0, 1, 0, 0, 0, 1, 0, 0, 0], "2026-04-20T16");
  assertEquals(
    detectAnomaly(
      stats,
      4,
      "p",
      "e",
      "totalCount",
      stats.lastBucket,
    ),
    null,
  );
});

Deno.test("detectAnomaly — triggers on larger uptick even for sparse event", () => {
  const stats = buildStats([0, 0, 1, 0, 0, 0, 1, 0, 0, 0], "2026-04-20T16");
  const result = detectAnomaly(
    stats,
    5,
    "p",
    "e",
    "totalCount",
    stats.lastBucket,
  );
  assertEquals(result !== null, true);
});

Deno.test("detectAnomaly — detects anomaly for zero when mean is high", () => {
  const stats = buildStats([100, 102, 98, 101, 99], "2026-01-01T04");
  const result = detectAnomaly(
    stats,
    0,
    "proj1",
    "pageview",
    "totalCount",
    stats.lastBucket,
  );
  assertEquals(result !== null, true);
});

Deno.test("detectAnomaly — returns null when stdDev is 0 and value equals mean", () => {
  const stats = buildStats([10, 10, 10, 10], "2026-01-01T04");
  assertEquals(
    detectAnomaly(stats, 10, "proj1", "click", "totalCount", stats.lastBucket),
    null,
  );
});

Deno.test("detectAnomaly — borderline z-score just above threshold triggers", () => {
  const stats = buildStats([10, 20, 30], "2026-01-01T03");
  const sd = stdDev(stats);
  const mean = stats.mean;
  const barelyOver = Math.ceil(mean + 3.1 * sd);
  const result = detectAnomaly(
    stats,
    barelyOver,
    "proj1",
    "test",
    "totalCount",
    stats.lastBucket,
  );
  assertEquals(result !== null, true);
});

Deno.test("detectAnomaly — borderline z-score just below threshold does not trigger", () => {
  const stats = buildStats([10, 20, 30], "2026-01-01T03");
  const sd = stdDev(stats);
  const mean = stats.mean;
  const barelyUnder = Math.floor(mean + 2.9 * sd);
  assertEquals(
    detectAnomaly(
      stats,
      barelyUnder,
      "proj1",
      "test",
      "totalCount",
      stats.lastBucket,
    ),
    null,
  );
});

Deno.test("detectAnomaly — userSpike omits userId when not provided", () => {
  const stats = buildStats([5, 6, 5, 4, 5], "2026-01-01T04");
  const result = detectAnomaly(
    stats,
    50,
    "proj1",
    "event",
    "userSpike",
    stats.lastBucket,
  );
  assertEquals(result !== null, true);
  assertEquals((result as Anomaly).userId, undefined);
});

Deno.test("detectAnomaly — userSpike ignores low-volume user spikes (expected ~0.11 or ~0.15, actual 3)", () => {
  const statsMessage = buildStats(
    [0, 0, 1, 0, 0, 0, 0, 0, 0],
    "2026-07-05T13",
  );
  assertEquals(
    detectAnomaly(
      statsMessage,
      3,
      "p",
      "Message",
      "userSpike",
      statsMessage.lastBucket,
      "user-abc",
    ),
    null,
  );

  const statsEmail = buildStats(
    [0, 0, 1, 0, 0, 0, 0],
    "2026-07-05T13",
  );
  assertEquals(
    detectAnomaly(
      statsEmail,
      3,
      "p",
      "Email Sent",
      "userSpike",
      statsEmail.lastBucket,
      "user-abc",
    ),
    null,
  );
});

Deno.test("detectAnomaly — 0 to non-zero is significant and triggers even below 5", () => {
  const stats = buildStats([0, 0, 0, 0, 0], "2026-01-01T04");

  // For totalCount, 3 events from 0 mean triggers
  const resultTotal = detectAnomaly(
    stats,
    3,
    "proj1",
    "Bot Created",
    "totalCount",
    stats.lastBucket,
  );
  assertEquals(resultTotal !== null, true);
  assertEquals((resultTotal as Anomaly).actual, 3);

  // For userSpike, 3 events from 0 mean triggers
  const resultUser = detectAnomaly(
    stats,
    3,
    "proj1",
    "Bot Created",
    "userSpike",
    stats.lastBucket,
    "user-abc",
  );
  assertEquals(resultUser !== null, true);
  assertEquals((resultUser as Anomaly).actual, 3);
});

Deno.test("detectPoissonAnomaly — 0 to non-zero is significant and triggers even below 5", () => {
  const stats = buildStats([0, 0, 0, 0, 0], "2026-05-27T21");
  const result = detectPoissonAnomaly(
    stats,
    3,
    "proj1",
    "submit_exists",
    stats.lastBucket,
  );
  assertEquals(result !== null, true);
  assertEquals((result as Anomaly).actual, 3);
});

// ---------------------------------------------------------------------------
// detectPoissonAnomaly — count-aware tail-probability detector
//
// Motivation: low-rate events (mean < 1/hr) currently rely on z-scores with
// ad-hoc absolute-count floors. For count data, a Poisson tail probability is
// the right model and removes the magic numbers.
//
// Contract (proposed):
//   detectPoissonAnomaly(stats, count, projectId, eventName, bucket)
//     - returns null when stats.n < minDataPoints (cold start)
//     - returns null when the two-sided Poisson tail probability of `count`
//       under rate=stats.mean is above pThreshold (default ~1e-3)
//     - otherwise returns an Anomaly with metric "totalCount" and
//       zScore = -log10(p) (so larger = more anomalous, comparable to old z)
// ---------------------------------------------------------------------------

Deno.test("detectPoissonAnomaly — returns null on cold start (n < 3) for small count (< 5)", () => {
  const stats = buildStats([1, 0], "2026-05-27T21");
  assertEquals(
    detectPoissonAnomaly(stats, 2, "proj1", "submit_exists", stats.lastBucket),
    null,
  );
});

Deno.test("detectPoissonAnomaly — detects anomaly on cold start (n < 3) for rare event burst (count >= 5)", () => {
  const stats = emptyStats("2026-08-20T06");
  const result = detectPoissonAnomaly(
    stats,
    8,
    "prompt2bot-proj",
    "Gemini Error",
    stats.lastBucket,
  );
  assertEquals(result !== null, true);
  const anomaly = result as Anomaly;
  assertEquals(anomaly.projectId, "prompt2bot-proj");
  assertEquals(anomaly.eventName, "Gemini Error");
  assertEquals(anomaly.actual, 8);
  assertEquals(anomaly.expected, 0);
  assertEquals(anomaly.metric, "totalCount");
});

Deno.test("detectPoissonAnomaly — cold start only fires from zero baseline, never when mean > 0 (Web Magic Link Generated expected 5 actual 5)", () => {
  const afterFirstBurst = buildStats([5], "2026-12-09T21");
  assertEquals(
    detectPoissonAnomaly(
      afterFirstBurst,
      5,
      "agent-fomo",
      "Web Magic Link Generated",
      "2026-12-09T21",
    ),
    null,
  );

  const afterHigherFirst = buildStats([10], "2026-12-09T21");
  assertEquals(
    detectPoissonAnomaly(
      afterHigherFirst,
      6,
      "agent-fomo",
      "Web Magic Link Generated",
      "2026-12-09T21",
    ),
    null,
  );

  const afterSmallFirst = buildStats([3], "2026-12-04T20");
  assertEquals(
    detectPoissonAnomaly(
      afterSmallFirst,
      5,
      "proj1",
      "MCP Tool Call",
      "2026-12-04T20",
    ),
    null,
  );

  const zeroPriorHours = buildStats([0, 0], "2026-12-09T21");
  const fromZeros = detectPoissonAnomaly(
    zeroPriorHours,
    5,
    "agent-fomo",
    "Web Magic Link Generated",
    "2026-12-09T21",
  );
  assertEquals(fromZeros !== null, true);
  assertEquals(fromZeros?.expected, 0);
  assertEquals(fromZeros?.actual, 5);
  assertEquals(fromZeros?.zScore, 999);
});

Deno.test("detectBucketAnomalies — does not emit bogus Drop (999) when second hour equals first hour count (Web Magic Link Generated)", () => {
  const afterFirstHour = updateStats(emptyStats("2026-12-09T20"), 5, 0.98);
  const stats = { ...afterFirstHour, lastBucket: "2026-12-09T21" };
  const anomalies = detectBucketAnomalies(
    stats,
    emptyStats("2026-12-09T21"),
    5,
    0,
    "agent-fomo",
    "Web Magic Link Generated",
    0.98,
  );
  assertEquals(anomalies, []);
});

Deno.test("detectLiveBucketSpikes — does not fire cold-start burst when mean > 0 (MCP Tool Call expected 3 actual 5)", () => {
  const stats = buildStats([3], "2026-12-04T20");
  assertEquals(
    detectLiveBucketSpikes(
      stats,
      emptyStats("2026-12-04T20"),
      5,
      "proj1",
      "MCP Tool Call",
      "2026-12-04T20",
    ),
    [],
  );
});

Deno.test("detectPoissonAnomaly — returns null for normal value at low mean", () => {
  // mean ~0.7, observing 1 should not fire (p high under Poisson(0.7))
  const stats = buildStats([1, 0, 1, 2, 0, 1, 0, 2, 1, 0], "2026-05-27T21");
  assertEquals(
    detectPoissonAnomaly(stats, 1, "proj1", "submit_exists", stats.lastBucket),
    null,
  );
});

Deno.test("detectPoissonAnomaly — flags the real alert case (mean ~0.7, count 6)", () => {
  // Reproduces "API submit already exists" alert: expected 0.7, actual 6.
  // Under Poisson(0.7), P(X >= 6) ~= 6e-5 — well below pThreshold.
  const stats = buildStats(
    [1, 0, 1, 2, 0, 1, 0, 2, 1, 0],
    "2026-05-27T21",
  );
  const result = detectPoissonAnomaly(
    stats,
    6,
    "proj1",
    "submit_exists",
    stats.lastBucket,
  );
  assertEquals(result !== null, true);
  const anomaly = result as Anomaly;
  assertEquals(anomaly.actual, 6);
  assertEquals(anomaly.expected, 0.8);
  assertEquals(anomaly.metric, "totalCount");
  // -log10(p) for p ~ 6e-5 is ~4.2; require it's clearly above noise
  assertEquals(anomaly.zScore > 3, true);
});

Deno.test("detectPoissonAnomaly — flags the supergreen API Error alert (mean ~0.54, count 6)", () => {
  // Real alert: mean 0.54, count 6. Under Poisson(0.54), P(X>=6) ~= 2.2e-5,
  // two-sided p ~= 4.4e-5, -log10(p) ~= 4.36 — clearly anomalous.
  // The sparkline shows a single big spike on an otherwise quiet event,
  // which is exactly the kind of case Poisson should catch.
  const stats = buildStats(
    [0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 1, 1, 0, 0, 0, 0, 0, 0],
    "2026-05-28T00",
  );
  const result = detectPoissonAnomaly(
    stats,
    6,
    "supergreen",
    "api_error",
    stats.lastBucket,
  );
  assertEquals(result !== null, true);
  const anomaly = result as Anomaly;
  assertEquals(anomaly.actual, 6);
  assertEquals(anomaly.zScore > 3, true);
});

Deno.test("detectPoissonAnomaly — borderline case (mean ~1.0, count 5) is suppressed", () => {
  // Reproduces "Scraped URL" alert: expected ~0.97, actual 5.
  // Under Poisson(1.0), two-sided p ~= 0.007 — above pThreshold (1e-3),
  // so we deliberately do NOT fire. This is the whole point of switching
  // to Poisson: the old z-score detector fired here, but at this baseline
  // count=5 just isn't strong enough evidence to alert on.
  const stats = buildStats(
    [1, 1, 0, 2, 1, 1, 0, 2, 1, 1],
    "2026-05-27T21",
  );
  assertEquals(
    detectPoissonAnomaly(stats, 5, "proj1", "scraped_url", stats.lastBucket),
    null,
  );
});

Deno.test("detectPoissonAnomaly — fires on stronger version of the borderline case (count 11)", () => {
  // Same baseline (mean ~1.0) but count 11: P(X>=11 | 1.0) is below threshold, fires.
  const stats = buildStats(
    [1, 1, 0, 2, 1, 1, 0, 2, 1, 1],
    "2026-05-27T21",
  );
  const result = detectPoissonAnomaly(
    stats,
    11,
    "proj1",
    "scraped_url",
    stats.lastBucket,
  );
  assertEquals(result !== null, true);
  assertEquals((result as Anomaly).actual, 11);
});

Deno.test("detectPoissonAnomaly — small absolute spike at tiny baseline does NOT fire", () => {
  // mean ~0.1, count 2: under Poisson(0.1), P(X >= 2) ~= 0.005 — close to threshold,
  // but the test pins the design intent: very rare events with tiny absolute counts
  // should require strong evidence. With pThreshold = 1e-3 this is suppressed.
  const stats = buildStats(
    [0, 0, 0, 1, 0, 0, 0, 0, 0, 0],
    "2026-05-27T21",
  );
  assertEquals(
    detectPoissonAnomaly(stats, 2, "proj1", "rare", stats.lastBucket),
    null,
  );
});

Deno.test("detectPoissonAnomaly — find-scene Extract Frame: lambda=0.03, count=2 does NOT fire", () => {
  // Real alert: expected 0.03, actual 2. Under Poisson(0.03), P(X>=2) ~= 4.4e-4,
  // two-sided ~= 8.8e-4 — below the 1e-3 p-threshold and would fire on math alone.
  // But two events in an hour on a near-zero baseline isn't actionable. The
  // low-baseline absolute floor (count >= 5 when mean < 1) should suppress this,
  // matching the existing guard in detectAnomaly.
  const stats = buildStats(
    [...Array.from({ length: 30 }, () => 0), 1],
    "2026-05-28T10",
  );
  assertEquals(
    detectPoissonAnomaly(
      stats,
      2,
      "find-scene",
      "Extract Frame",
      stats.lastBucket,
    ),
    null,
  );
});

Deno.test("detectPoissonAnomaly — agent-fomo API submit success: lambda=3.61, count=13 is suppressed", () => {
  // Real alert: expected 3.61, actual 13.
  // Although statistically significant, the absolute difference (13 - 3.61 = 9.39)
  // is less than 10, so it should be suppressed as a low-volume nuisance alert.
  const stats = buildStats([3.61, 3.61, 3.61, 3.61], "2026-06-03T11");
  assertEquals(
    detectPoissonAnomaly(
      stats,
      13,
      "agent-fomo",
      "API submit success",
      stats.lastBucket,
    ),
    null,
  );
});

Deno.test("detectPoissonAnomaly — agent-fomo API submit success: lambda=3.61, count=14 triggers", () => {
  // Same baseline but actual count 14: absolute difference (14 - 3.61 = 10.39)
  // is >= 10, and it is highly statistically significant, so it should trigger.
  const stats = buildStats([3.61, 3.61, 3.61, 3.61], "2026-06-03T11");
  const result = detectPoissonAnomaly(
    stats,
    14,
    "agent-fomo",
    "API submit success",
    stats.lastBucket,
  );
  assertEquals(result !== null, true);
  assertEquals((result as Anomaly).actual, 14);
});

Deno.test("detectPoissonAnomaly — detects drop to zero from high mean", () => {
  // mean ~50, observed 0: P(X = 0) = e^-50 ~ 2e-22 — clearly anomalous on the low side.
  const stats = buildStats([50, 48, 52, 49, 51, 50, 47, 53], "2026-05-27T21");
  const result = detectPoissonAnomaly(
    stats,
    0,
    "proj1",
    "signup",
    stats.lastBucket,
  );
  assertEquals(result !== null, true);
  assertEquals((result as Anomaly).actual, 0);
});

Deno.test("detectPoissonAnomaly — does not fire on normal traffic at high mean", () => {
  // mean ~50, observed 55: well within Poisson noise.
  const stats = buildStats([50, 48, 52, 49, 51, 50, 47, 53], "2026-05-27T21");
  assertEquals(
    detectPoissonAnomaly(stats, 55, "proj1", "signup", stats.lastBucket),
    null,
  );
});

Deno.test("detectPoissonAnomaly — suppresses high-volume overdispersed event (Model Latency: expected 135.86, actual 195)", () => {
  // Stats matching Model Latency production stats
  const stats = buildStats(
    [135.86 - 67.73, 135.86 + 67.73, 135.86], // Mean is 135.86, stdDev is ~67.73
    "2026-07-18T21",
  );
  assertEquals(
    detectPoissonAnomaly(
      stats,
      195,
      "uriva/anomalisa",
      "Model Latency",
      stats.lastBucket,
    ),
    null,
  );
});

Deno.test("detectPoissonAnomaly — zScore field encodes -log10(p), larger = more anomalous", () => {
  const lowMean = buildStats([1, 0, 1, 2, 0, 1, 0, 2, 1, 0], "2026-05-27T21");
  const extreme = detectPoissonAnomaly(
    lowMean,
    10,
    "p",
    "e",
    lowMean.lastBucket,
  );
  const milder = detectPoissonAnomaly(lowMean, 6, "p", "e", lowMean.lastBucket);
  assertEquals(extreme !== null, true);
  assertEquals(milder !== null, true);
  assertEquals(
    (extreme as Anomaly).zScore > (milder as Anomaly).zScore,
    true,
  );
});

Deno.test("detectPoissonAnomaly — extreme uptick keeps zScore finite (not null)", () => {
  // Production regression: "Missing Google Ads Parameters" climbed to 269 over a
  // baseline of ~84. The two-sided Poisson tail underflowed to 0 in linear space,
  // so -log10(p) became Infinity, which JSON.stringify serializes as null — the
  // stored anomaly and the alert email showed "(null)".
  const stats = buildStats([83.83, 83.83, 83.83, 83.83], "2026-06-07T18");
  const result = detectPoissonAnomaly(
    stats,
    269,
    "prod",
    "Missing Google Ads Parameters",
    stats.lastBucket,
  );
  assertEquals(result !== null, true);
  const anomaly = result as Anomaly;
  assertEquals(Number.isFinite(anomaly.zScore), true);
  assertEquals(JSON.parse(JSON.stringify(anomaly)).zScore, anomaly.zScore);
});

Deno.test("detectPoissonAnomaly — score stays finite and ordered for extreme upticks", () => {
  const stats = buildStats([72.79, 72.79, 72.79, 72.79], "2026-06-07T19");
  const milder = detectPoissonAnomaly(stats, 139, "p", "e", stats.lastBucket);
  const extreme = detectPoissonAnomaly(stats, 296, "p", "e", stats.lastBucket);
  assertEquals(milder !== null, true);
  assertEquals(extreme !== null, true);
  assertEquals(Number.isFinite((extreme as Anomaly).zScore), true);
  assertEquals(
    (extreme as Anomaly).zScore > (milder as Anomaly).zScore,
    true,
  );
});

Deno.test("Welford's — incremental matches batch calculation", () => {
  const values = [3, 7, 11, 5, 9, 2, 14, 6];
  const stats = buildStats(values, "x");

  const batchMean = values.reduce((a, b) => a + b, 0) / values.length;
  const batchVariance =
    values.reduce((sum, v) => sum + (v - batchMean) ** 2, 0) /
    (values.length - 1);
  const batchStdDev = Math.sqrt(batchVariance);

  assertAlmostEquals(stats.mean, batchMean, 0.0001);
  assertAlmostEquals(stdDev(stats), batchStdDev, 0.0001);
});

Deno.test("detectPercentageSpike — returns null when n < 3", () => {
  const stats = buildStats([5, 10], "2026-01-01T02");
  assertEquals(
    detectPercentageSpike(stats, 20, "proj1", "error", stats.lastBucket),
    null,
  );
});

Deno.test("detectPercentageSpike — returns null when mean is 0", () => {
  const stats = buildStats([0, 0, 0, 0], "2026-01-01T04");
  const result = detectPercentageSpike(
    stats,
    5,
    "proj1",
    "error",
    stats.lastBucket,
  );
  assertEquals(result, null);
});

Deno.test("detectPercentageSpike — returns null when mean is 0 and n < 3", () => {
  const stats = buildStats([0, 0], "2026-01-01T04");
  assertEquals(
    detectPercentageSpike(stats, 5, "proj1", "error", stats.lastBucket),
    null,
  );
});

Deno.test("detectPercentageSpike — returns null for normal value", () => {
  const stats = buildStats([10, 12, 11, 10, 13], "2026-01-01T04");
  assertEquals(
    detectPercentageSpike(stats, 15, "proj1", "error", stats.lastBucket),
    null,
  );
});

Deno.test("detectPercentageSpike — detects doubling", () => {
  const stats = buildStats([30, 40, 30, 50, 30], "2026-01-01T04");
  const result = detectPercentageSpike(
    stats,
    80,
    "proj1",
    "error",
    stats.lastBucket,
  );
  assertEquals(result !== null, true);
  const anomaly = result as Anomaly;
  assertEquals(anomaly.metric, "percentageSpike");
  assertEquals(anomaly.actual, 80);
  assertEquals(anomaly.zScore > 1, true);
});

Deno.test("detectPercentageSpike — returns null when absolute diff below threshold", () => {
  const stats = buildStats([1, 1, 1, 1], "2026-01-01T04");
  assertEquals(
    detectPercentageSpike(stats, 3, "proj1", "error", stats.lastBucket),
    null,
  );
});

Deno.test("detectPercentageSpike — suppresses doubling on noisy data when z-score is low", () => {
  const stats = buildStats([10, 30, 70, 20, 130, 50, 40, 80], "2026-01-01T04");
  const doubled = Math.ceil(stats.mean * 2.1);
  assertEquals(
    detectAnomaly(
      stats,
      doubled,
      "proj1",
      "error",
      "totalCount",
      stats.lastBucket,
    ),
    null,
  );
  assertEquals(
    detectPercentageSpike(stats, doubled, "proj1", "error", stats.lastBucket),
    null,
  );
});

Deno.test("detectPercentageDrop — returns null when n < 3", () => {
  const stats = buildStats([10, 10], "2026-01-01T02");
  assertEquals(
    detectPercentageDrop(stats, 0, "p", "e", stats.lastBucket),
    null,
  );
});

Deno.test("detectPercentageDrop — returns null for normal value", () => {
  const stats = buildStats([10, 12, 11, 10, 13], "2026-01-01T04");
  assertEquals(
    detectPercentageDrop(
      stats,
      9,
      "p",
      "e",
      stats.lastBucket,
    ),
    null,
  );
});

Deno.test("detectPercentageDrop — ignores low-volume drops", () => {
  const stats = buildStats([12, 12, 12, 12], "2026-01-01T04");
  assertEquals(
    detectPercentageDrop(
      stats,
      4,
      "p",
      "e",
      stats.lastBucket,
    ),
    null,
  );
});

Deno.test("detectPercentageDrop — detects halving", () => {
  const stats = buildStats([100, 110, 90, 105, 95], "2026-01-01T04");
  const result = detectPercentageDrop(
    stats,
    30,
    "p",
    "e",
    stats.lastBucket,
  );
  assertEquals(result !== null, true);
  assertEquals((result as Anomaly).metric, "percentageDrop");
  assertEquals((result as Anomaly).actual, 30);
});

Deno.test("detectPercentageDrop — detects drop to zero with high mean", () => {
  const stats = buildStats([66, 70, 60, 80, 55], "2026-04-17T09");
  const result = detectPercentageDrop(
    stats,
    0,
    "p",
    "Chat Message",
    stats.lastBucket,
  );
  assertEquals(result !== null, true);
  assertEquals((result as Anomaly).actual, 0);
});

Deno.test("detectPercentageDrop — returns null when absolute diff below threshold", () => {
  const stats = buildStats([5, 5, 5, 5], "2026-01-01T04");
  assertEquals(
    detectPercentageDrop(
      stats,
      3,
      "p",
      "e",
      stats.lastBucket,
    ),
    null,
  );
});

Deno.test("detectPercentageDrop — returns null when mean is 0", () => {
  const stats = buildStats([0, 0, 0, 0], "2026-01-01T04");
  assertEquals(
    detectPercentageDrop(
      stats,
      0,
      "p",
      "e",
      stats.lastBucket,
    ),
    null,
  );
});

Deno.test("detectBucketAnomalies — does not fire percentageDrop for quiet hour consistent with per-hour-of-day history", () => {
  // Global stats mix busy daytime hours with quiet midnight hours,
  // but per-hour stats for midnight show a low mean (~1.5).
  // Getting 1 event at midnight should not trigger a percentageDrop.
  const globalStats = buildStats(
    [2, 1, 1, 2, 1, 2, 1, ...Array.from({ length: 17 }, () => 100)],
    "2026-04-20T00",
  );
  const midnightHourStats = buildStats([2, 1, 1, 2, 1, 2], "2026-04-19T00");
  const result = detectBucketAnomalies(
    globalStats,
    midnightHourStats,
    1,
    0,
    "p",
    "Chat Message",
  );
  assertEquals(
    result.some((a: Anomaly) => a.metric === "percentageDrop"),
    false,
  );
});

Deno.test("detectBucketAnomalies — detects totalCount anomaly on cold-start burst of rare event (e.g. Gemini Error)", () => {
  const globalStats = emptyStats("2026-08-20T05");
  const hourStats = emptyStats("2026-08-20T05");
  const result = detectBucketAnomalies(
    globalStats,
    hourStats,
    8,
    0,
    "prompt2bot-proj",
    "Gemini Error",
  );
  assertEquals(
    result.some(
      (a: Anomaly) => a.metric === "totalCount" && a.actual === 8,
    ),
    true,
  );
});

Deno.test("detectBucketAnomalies — ignores normal count at naturally busy hour", () => {
  // Global stats: sparse event, mean ~1.0 across all hours
  const globalStats = buildStats(
    [0, 1, 0, 2, 0, 1, 0, 3, 0, 1, 0, 2],
    "2026-05-20T15",
  );
  // Hour-of-day stats for 3pm: this hour is naturally busy, mean ~5
  const hourStats = buildStats([4, 5, 6, 5, 7, 5], "2026-05-19T15");
  const result = detectBucketAnomalies(
    globalStats,
    hourStats,
    6,
    0,
    "p",
    "Proactive Chat Requested",
  );
  assertEquals(
    result.some((a: Anomaly) => a.metric === "totalCount"),
    false,
  );
  assertEquals(
    result.some((a: Anomaly) => a.metric === "percentageSpike"),
    false,
  );
});

Deno.test("detectBucketAnomalies — dates anomalies to the bucket being closed, not the hourStats initialization bucket", () => {
  const globalStats = buildStats([10, 10, 10], "2026-05-26T00");
  const hourStats = buildStats([10, 10, 10], "2026-04-21T00");
  const result = detectBucketAnomalies(
    globalStats,
    hourStats,
    100,
    0,
    "p",
    "Error Occurred",
  );
  assertEquals(result.length > 0, true);
  for (const anomaly of result) {
    assertEquals(anomaly.bucket, "2026-05-26T00");
  }
});

Deno.test("detectPercentageDrop — catches halving that z-score misses in noisy data", () => {
  const stats = buildStats(
    [30, 80, 120, 40, 200, 60, 90, 150],
    "2026-01-01T04",
  );
  const halved = Math.floor(stats.mean / 3);
  const zRes = detectAnomaly(
    stats,
    halved,
    "p",
    "e",
    "totalCount",
    stats.lastBucket,
  );
  const pctRes = detectPercentageDrop(
    stats,
    halved,
    "p",
    "e",
    stats.lastBucket,
  );
  assertEquals(zRes, null);
  assertEquals(pctRes !== null, true);
});

Deno.test("detectSkippedHourAnomalies — empty when no skipped hours", () => {
  assertEquals(
    detectSkippedHourAnomalies(
      buildStats([10, 10, 10], "2026-01-01T03"),
      0,
      "p",
      "e",
    ),
    [],
  );
});

Deno.test("detectSkippedHourAnomalies — detects drop for find-scene scenario", () => {
  const stats = buildStats(
    [
      42,
      46,
      197,
      103,
      75,
      57,
      83,
      88,
      34,
      86,
      146,
      208,
      147,
      216,
      63,
      127,
      235,
      201,
      171,
      25,
      235,
      225,
      60,
      51,
    ],
    "2026-04-17T08",
  );
  const result = detectSkippedHourAnomalies(stats, 10, "p", "Chat Message");
  assertEquals(result.length > 0, true);
  assertEquals(result.every((a: Anomaly) => a.actual === 0), true);
});

Deno.test("detectSkippedHourAnomalies — no anomaly when mean is already zero", () => {
  assertEquals(
    detectSkippedHourAnomalies(
      buildStats([0, 0, 0, 0], "2026-01-01T03"),
      3,
      "p",
      "e",
    ),
    [],
  );
});

Deno.test("hoursBetween — consecutive hours", () => {
  assertEquals(hoursBetween("2026-01-01T05", "2026-01-01T06"), 1);
});

Deno.test("hoursBetween — same bucket", () => {
  assertEquals(hoursBetween("2026-01-01T05", "2026-01-01T05"), 0);
});

Deno.test("hoursBetween — multi-day gap", () => {
  assertEquals(hoursBetween("2026-02-26T00", "2026-03-03T15"), 135);
});

Deno.test("updateStatsWithZeros — adds correct number of zero data points", () => {
  const stats = emptyStats("x");
  const result = updateStatsWithZeros(stats, 5);
  assertEquals(result.n, 5);
  assertEquals(result.mean, 0);
});

Deno.test("updateStatsWithZeros — zero count is no-op", () => {
  const stats = buildStats([10, 20], "x");
  const result = updateStatsWithZeros(stats, 0);
  assertEquals(result.n, stats.n);
  assertEquals(result.mean, stats.mean);
});

Deno.test("updateStatsWithZeros — shifts mean toward zero", () => {
  const stats = buildStats([10, 10, 10], "x");
  const result = updateStatsWithZeros(stats, 7);
  assertEquals(result.n, 10);
  assertAlmostEquals(result.mean, 3, 0.001);
});

Deno.test("detectAnomaly — detects anomaly when stdDev is 0 and value differs from mean", () => {
  const stats = buildStats([0, 0, 0, 0, 0], "2026-01-01T04");
  const result = detectAnomaly(
    stats,
    5,
    "proj1",
    "Bot Created",
    "totalCount",
    stats.lastBucket,
  );
  assertEquals(result !== null, true);
  assertEquals((result as Anomaly).actual, 5);
});

Deno.test("detectPercentageSpike — returns null when mean is 0 and value below absolute threshold", () => {
  const stats = buildStats([0, 0, 0, 0, 0], "2026-01-01T04");
  assertEquals(
    detectPercentageSpike(stats, 1, "proj1", "Bot Created", stats.lastBucket),
    null,
  );
});

Deno.test("rare event with long gap — z-score detects spike after zeros fill in", () => {
  const stats = updateStatsWithZeros(
    updateStats(emptyStats("2026-02-26T00"), 1),
    133,
  );
  const anomaly = detectAnomaly(
    stats,
    20,
    "proj1",
    "credits",
    "totalCount",
    stats.lastBucket,
  );
  assertEquals(anomaly !== null, true);
  assertEquals((anomaly as Anomaly).zScore > 2, true);
});

Deno.test("rare event with long gap — percentage spike ignores when mean is below threshold", () => {
  const stats = updateStatsWithZeros(
    updateStats(emptyStats("2026-02-26T00"), 1),
    133,
  );
  const anomaly = detectPercentageSpike(
    stats,
    20,
    "proj1",
    "credits",
    stats.lastBucket,
  );
  assertEquals(anomaly, null);
});

Deno.test("level shift — detectAnomaly fires multiple consecutive hours during transition (reproduces alert spam)", () => {
  const normalValues = [
    8,
    12,
    9,
    11,
    10,
    13,
    7,
    11,
    10,
    9,
    8,
    12,
    10,
    11,
    9,
    10,
    13,
    8,
    11,
    10,
    12,
    9,
    10,
    11,
  ];
  const newRate = 50;

  let stats = emptyStats("2026-01-01T00");
  for (const v of normalValues) {
    stats = updateStats(stats, v);
  }

  const consecutiveAlerts: boolean[] = [];
  for (let hour = 0; hour < 10; hour++) {
    const anomaly = detectAnomaly(
      stats,
      newRate,
      "proj1",
      "orders",
      "totalCount",
      stats.lastBucket,
    );
    consecutiveAlerts.push(anomaly !== null);
    stats = updateStats(stats, newRate);
  }

  const alertCount = consecutiveAlerts.filter((x) => x).length;
  assertEquals(
    alertCount >= 3,
    true,
    `Expected at least 3 consecutive alerts during level shift, got ${alertCount}`,
  );
});

Deno.test("anomalyDirection — high when actual > expected", () => {
  assertEquals(
    anomalyDirection({
      actual: 50,
      expected: 10,
    } as Anomaly),
    "high",
  );
});

Deno.test("anomalyDirection — low when actual < expected", () => {
  assertEquals(
    anomalyDirection({
      actual: 0,
      expected: 100,
    } as Anomaly),
    "low",
  );
});

Deno.test({
  name:
    "enqueueOutgoingAlerts and drainOutgoingAlerts — groups by project and deletes on drain",
  sanitizeResources: false,
  fn: async () => {
    await getTurso().execute("DELETE FROM outgoing_alerts;");

    const anomaly = (
      projectId: string,
      eventName: string,
      bucket: string,
    ): Anomaly => ({
      projectId,
      eventName,
      bucket,
      expected: 10,
      actual: 2,
      zScore: 3,
      detectedAt: new Date().toISOString(),
      metric: "totalCount" as const,
    });

    await enqueueOutgoingAlerts("p1", [anomaly("p1", "e1", "b1")]);
    await enqueueOutgoingAlerts("p1", [anomaly("p1", "e2", "b2")]);
    await enqueueOutgoingAlerts("p2", [anomaly("p2", "e3", "b3")]);

    const first = await drainOutgoingAlerts();
    assertEquals(Object.keys(first).sort(), ["p1", "p2"]);
    assertEquals(first["p1"].length, 2);
    assertEquals(first["p2"].length, 1);

    // second drain should be empty
    const second = await drainOutgoingAlerts();
    assertEquals(Object.keys(second).length, 0);
  },
});

Deno.test("detectPercentageDrop — suppresses false positive drop when count is within noise (WhatsApp real numbers: expected 84.01, actual 42)", () => {
  const stats = {
    mean: 84.01,
    m2: 76879.2,
    n: 47.63,
    lastBucket: "2026-08-12T21",
  };
  assertEquals(
    detectPercentageDrop(
      stats,
      42,
      "supergreen",
      "WhatsApp Message Received",
      stats.lastBucket,
    ),
    null,
  );
});

Deno.test("detectPercentageSpike — suppresses low-volume percentage spikes (find-scene examples)", () => {
  // 1. Email Sent: expected 3.41, actual 8
  const emailStats = buildStats([3.41, 3.41, 3.41, 3.41], "2026-05-27T09");
  assertEquals(
    detectPercentageSpike(emailStats, 8, "p", "Email Sent", "2026-05-27T09"),
    null,
  );

  // 2. Error Occurred: expected 1.03, actual 6
  const errorStats = buildStats([1.03, 1.03, 1.03, 1.03], "2026-05-27T09");
  assertEquals(
    detectPercentageSpike(
      errorStats,
      6,
      "p",
      "Error Occurred",
      "2026-05-27T09",
    ),
    null,
  );

  // 3. Got Video Result: expected 3.76, actual 8
  const videoStats = buildStats([3.76, 3.76, 3.76, 3.76], "2026-05-27T09");
  assertEquals(
    detectPercentageSpike(
      videoStats,
      8,
      "p",
      "Got Video Result",
      "2026-05-27T09",
    ),
    null,
  );

  // 4. Performed Search: expected 8.41, actual 24
  const searchStats = buildStats([8.41, 8.41, 8.41, 8.41], "2026-05-27T09");
  assertEquals(
    detectPercentageSpike(
      searchStats,
      24,
      "p",
      "Performed Search",
      "2026-05-27T09",
    ),
    null,
  );
});

Deno.test("detectPercentageSpike — suppresses noisy high-volume spike (prompt2bot Prompt Constructed)", () => {
  const stats = buildStats(
    [69, 19, 55, 44, 77, 159, 133, 150, 30, 20, 130, 140, 50, 90, 110, 60],
    "2026-05-27T09",
  );
  assertEquals(
    detectPercentageSpike(
      stats,
      197,
      "p",
      "Prompt Constructed",
      "2026-05-27T10",
    ),
    null,
  );
});

Deno.test("gradual consistent rise — triggers percentageSpike alert spam in current infinite-memory implementation", () => {
  const normalValues = Array.from({ length: 50 }, () => 10);
  let stats = buildStats(normalValues, "2026-05-20T00");

  const alerts: boolean[] = [];
  for (let val = 11; val <= 100; val++) {
    const anomaly = detectPercentageSpike(
      stats,
      val,
      "proj1",
      "Bot Reply",
      "2026-05-20T01",
    );
    alerts.push(anomaly !== null);
    stats = updateStats(stats, val);
  }

  const alertCount = alerts.filter(Boolean).length;
  assertEquals(
    alertCount > 0,
    true,
    `Expected infinite memory to spam alerts during a completely gradual rise, but got ${alertCount} alerts.`,
  );
});

Deno.test("gradual consistent rise — does not trigger percentageSpike alerts when using decaying stats", () => {
  const normalValues = Array.from({ length: 50 }, () => 10);
  const decayFactor = 0.98;
  let stats = normalValues.reduce(
    (s, val) => updateStats(s, val, decayFactor),
    emptyStats("2026-05-20T00"),
  );

  const alerts: boolean[] = [];
  for (let val = 10.5; val <= 100; val += 0.5) {
    const anomaly = detectPercentageSpike(
      stats,
      val,
      "proj1",
      "Bot Reply",
      "2026-05-20T01",
    );
    alerts.push(anomaly !== null);
    stats = updateStats(stats, val, decayFactor);
  }

  const alertCount = alerts.filter(Boolean).length;
  assertEquals(
    alertCount,
    0,
    `Expected decaying stats to adapt to the gradual rise and trigger 0 alerts, but got ${alertCount} alerts.`,
  );
});

Deno.test({
  name:
    "getTrendIndication — detects growth and decrease trends based on 24h past anomalies",
  sanitizeResources: false,
  fn: async () => {
    const turso = getTurso();
    await turso.execute(
      "DELETE FROM anomalies WHERE project_id = 'test-project';",
    );

    const createAnomaly = (
      eventName: string,
      actual: number,
      expected: number,
      hoursAgo: number,
    ): Anomaly => {
      const date = new Date(Date.now() - hoursAgo * 60 * 60 * 1000);
      const bucket = date.toISOString().slice(0, 13);
      return {
        projectId: "test-project",
        eventName,
        bucket,
        expected,
        actual,
        zScore: 3,
        detectedAt: date.toISOString(),
        metric: "totalCount",
      };
    };

    const insertTestAnomaly = (a: Anomaly) =>
      turso.execute({
        sql:
          `INSERT INTO anomalies (project_id, event_name, bucket, metric, user_id, expected, actual, z_score, detected_at, trend, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        args: [
          a.projectId,
          a.eventName,
          a.bucket,
          a.metric,
          a.userId ?? "_",
          a.expected,
          a.actual,
          a.zScore,
          a.detectedAt,
          a.trend ?? null,
          Date.now(),
        ],
      });

    // 1. With no past anomalies, getTrendIndication should return null
    const trend1 = await getTrendIndication("test-project", "my-event", "high");
    assertEquals(trend1, null);

    // 2. Add one high anomaly from 5 hours ago
    const a1 = createAnomaly("my-event", 50, 10, 5);
    await insertTestAnomaly(a1);

    // With 1 past anomaly, we expect count to be 1 past + 1 current = 2 alerts in the last 24h
    const trend2 = await getTrendIndication("test-project", "my-event", "high");
    assertEquals(
      trend2,
      "📈 Recurring growth trend (2 alerts in the last 24h)",
    );

    // 3. Add another high anomaly from 10 hours ago
    const a2 = createAnomaly("my-event", 40, 10, 10);
    await insertTestAnomaly(a2);

    // With 2 past anomalies, we expect count to be 2 past + 1 current = 3 alerts in the last 24h
    const trend3 = await getTrendIndication("test-project", "my-event", "high");
    assertEquals(
      trend3,
      "📈 Recurring growth trend (3 alerts in the last 24h)",
    );

    // 4. Anomaly from 30 hours ago should be ignored (since it's older than 24h)
    const a3 = createAnomaly("my-event", 60, 10, 30);
    await insertTestAnomaly(a3);

    const trend4 = await getTrendIndication("test-project", "my-event", "high");
    assertEquals(
      trend4,
      "📈 Recurring growth trend (3 alerts in the last 24h)",
    );

    // 5. Recent anomaly of a different event in the same project must not count
    const a4 = createAnomaly("other-event", 99, 10, 3);
    await insertTestAnomaly(a4);

    const trend5 = await getTrendIndication("test-project", "my-event", "high");
    assertEquals(
      trend5,
      "📈 Recurring growth trend (3 alerts in the last 24h)",
    );

    // Clean up
    await turso.execute(
      "DELETE FROM anomalies WHERE project_id = 'test-project';",
    );
  },
});

Deno.test("shouldSuppress — returns true for same direction, same magnitude", () => {
  assertEquals(
    shouldSuppress({ direction: "high", actual: 2 }, {
      actual: 3,
      expected: 0.1,
    } as Anomaly),
    true,
  );
});

Deno.test("shouldSuppress — returns false for opposite direction", () => {
  assertEquals(
    shouldSuppress({ direction: "high", actual: 50 }, {
      actual: 0,
      expected: 100,
    } as Anomaly),
    false,
  );
});

Deno.test("shouldSuppress — returns false when no previous entry", () => {
  assertEquals(
    shouldSuppress(null, {
      actual: 50,
      expected: 10,
    } as Anomaly),
    false,
  );
});

Deno.test("shouldSuppress — escalation: same direction but much higher actual is NOT suppressed", () => {
  assertEquals(
    shouldSuppress({ direction: "high", actual: 2 }, {
      actual: 10,
      expected: 0.1,
    } as Anomaly),
    false,
  );
});

Deno.test("shouldSuppress — escalation: doubling still suppressed (boundary)", () => {
  assertEquals(
    shouldSuppress({ direction: "high", actual: 4 }, {
      actual: 8,
      expected: 0.1,
    } as Anomaly),
    true,
  );
});

Deno.test("shouldSuppress — escalation: just over 2x is NOT suppressed", () => {
  assertEquals(
    shouldSuppress({ direction: "high", actual: 4 }, {
      actual: 9,
      expected: 0.1,
    } as Anomaly),
    false,
  );
});

Deno.test("shouldSuppress — escalation: low direction escalation also not suppressed", () => {
  assertEquals(
    shouldSuppress({ direction: "low", actual: 100 }, {
      actual: 10,
      expected: 50,
    } as Anomaly),
    false,
  );
});

Deno.test({
  name:
    "checkAndSetCooldown — sets cooldown and suppresses repeating anomalies in same direction",
  sanitizeResources: false,
  fn: async () => {
    const turso = getTurso();
    await turso.execute(
      "DELETE FROM cooldowns WHERE project_id = 'test-project';",
    );

    const anomaly1: Anomaly = {
      projectId: "test-project",
      eventName: "user-signup",
      bucket: "2026-05-31T15",
      expected: 2,
      actual: 8,
      zScore: 3.5,
      detectedAt: new Date().toISOString(),
      metric: "totalCount",
    };

    // 1. First alert should not be suppressed
    const firstAllowed = await checkAndSetCooldown(anomaly1);
    assertEquals(firstAllowed, true);

    // 2. Second alert in same direction with similar magnitude should be suppressed
    const anomaly2: Anomaly = { ...anomaly1, actual: 9 };
    const secondAllowed = await checkAndSetCooldown(anomaly2);
    assertEquals(secondAllowed, false);

    // 3. Escalated alert in same direction (more than 2x larger) should not be suppressed
    const anomalyEscalated: Anomaly = { ...anomaly1, actual: 18 };
    const escalatedAllowed = await checkAndSetCooldown(anomalyEscalated);
    assertEquals(escalatedAllowed, true);

    // Clean up
    await turso.execute(
      "DELETE FROM cooldowns WHERE project_id = 'test-project';",
    );
  },
});

Deno.test({
  name:
    "checkAndSetCooldown — independent directional cooldowns prevent toggling alert spam",
  sanitizeResources: false,
  fn: async () => {
    const turso = getTurso();
    await turso.execute(
      "DELETE FROM cooldowns WHERE project_id = 'test-project-direction';",
    );

    const dropAnomaly: Anomaly = {
      projectId: "test-project-direction",
      eventName: "user-signup",
      bucket: "2026-05-31T15",
      expected: 40,
      actual: 10,
      zScore: 3.5,
      detectedAt: new Date().toISOString(),
      metric: "totalCount",
    };

    const spikeAnomaly: Anomaly = {
      ...dropAnomaly,
      bucket: "2026-05-31T16",
      actual: 80,
    };

    const secondDropAnomaly: Anomaly = {
      ...dropAnomaly,
      bucket: "2026-05-31T17",
      actual: 12,
    };

    // 1. First drop alert should not be suppressed
    const firstDropAllowed = await checkAndSetCooldown(dropAnomaly);
    assertEquals(firstDropAllowed, true);

    // 2. Toggling to a spike alert should also be allowed (independent direction)
    const spikeAllowed = await checkAndSetCooldown(spikeAnomaly);
    assertEquals(spikeAllowed, true);

    // 3. Bouncing back to a drop alert (similar to first drop) should be suppressed
    const secondDropAllowed = await checkAndSetCooldown(secondDropAnomaly);
    assertEquals(secondDropAllowed, false);

    // Clean up
    await turso.execute(
      "DELETE FROM cooldowns WHERE project_id = 'test-project-direction';",
    );
  },
});

Deno.test("detectBucketAnomalies — flags true positive error burst (find-scene Error Occurred: expected ~0.41, actual 5)", () => {
  const globalStats = {
    mean: 0.41,
    m2: 55.16,
    n: 50,
    lastBucket: "2026-09-23T13",
  };
  const hourStats = emptyStats("2026-09-23T13");
  const result = detectBucketAnomalies(
    globalStats,
    hourStats,
    5,
    0,
    "2a5aeba9-a4a7-4349-80d0-801c9e65abbd",
    "Error Occurred",
  );
  assertEquals(result.some((a) => a.actual === 5), true);
});

Deno.test("detectBucketAnomalies — suppresses overdispersed count when mean < 10 (History Summarized: expected ~9.5, actual 25)", () => {
  const globalStats = {
    mean: 6.49,
    m2: 3089.64,
    n: 50,
    lastBucket: "2026-09-23T16",
  };
  const hourStats = {
    mean: 9.52,
    m2: 3300.0,
    n: 24.84,
    lastBucket: "2026-08-20T16",
  };
  const result = detectBucketAnomalies(
    globalStats,
    hourStats,
    25,
    0,
    "4a16e04c-4ec3-433a-ac47-33ef613b89df",
    "History Summarized",
  );
  assertEquals(result, []);
});

Deno.test("detectAnomaly — userSpike suppresses normal active conversation (expected 15.66, actual 58, z~3.0)", () => {
  const perUserStats = {
    mean: 15.66,
    m2: 9740.03,
    n: 50,
    lastBucket: "2026-09-23T21",
  };
  const result = detectAnomaly(
    perUserStats,
    58,
    "4a16e04c-4ec3-433a-ac47-33ef613b89df",
    "Incoming Message",
    "userSpike",
    perUserStats.lastBucket,
    "905435482879@c.us",
  );
  assertEquals(result, null);
});

Deno.test("detectBucketAnomalies — suppresses off-peak count that is normal under global daytime traffic (Model Latency: hour expected 98.53, actual 314, global mean 190.47, sd 104.22)", () => {
  const globalStats = {
    mean: 190.47,
    m2: 532166.36,
    n: 50,
    lastBucket: "2026-09-23T23",
  };
  const hourStats = {
    mean: 98.53,
    m2: 95000.0,
    n: 25.84,
    lastBucket: "2026-08-20T23",
  };
  const result = detectBucketAnomalies(
    globalStats,
    hourStats,
    314,
    0,
    "4a16e04c-4ec3-433a-ac47-33ef613b89df",
    "Model Latency",
  );
  assertEquals(result, []);
});

Deno.test("detectBucketAnomalies — suppresses morning ramp-up that is normal under global daytime traffic (User Bot Received Chat: hour expected 60.88, actual 136, global mean 73.46, sd 47.97)", () => {
  const globalStats = {
    mean: 73.46,
    m2: 112778.23,
    n: 50,
    lastBucket: "2026-09-25T09",
  };
  const hourStats = {
    mean: 60.88,
    m2: 17000.0,
    n: 26.32,
    lastBucket: "2026-08-20T09",
  };
  const result = detectBucketAnomalies(
    globalStats,
    hourStats,
    136,
    0,
    "4a16e04c-4ec3-433a-ac47-33ef613b89df",
    "User Bot Received Chat",
  );
  assertEquals(result, []);
});

Deno.test("detectBucketAnomalies — suppresses daytime chat surge consistent with global traffic (User Bot Received Chat: hour expected 73.89, actual 177, global mean 52.69, sd 47.57)", () => {
  const globalStats = {
    mean: 52.69,
    m2: 110878.7,
    n: 50,
    lastBucket: "2026-09-27T10",
  };
  const hourStats = {
    mean: 73.89,
    m2: 31682.0,
    n: 26.71,
    lastBucket: "2026-08-20T10",
  };
  const result = detectBucketAnomalies(
    globalStats,
    hourStats,
    177,
    0,
    "4a16e04c-4ec3-433a-ac47-33ef613b89df",
    "User Bot Received Chat",
  );
  assertEquals(result, []);
});

Deno.test("detectBucketAnomalies — suppresses daytime incoming messages consistent with global traffic (Incoming Message: hour expected 73.58, actual 177, global mean 52.16, sd 47.19)", () => {
  const globalStats = {
    mean: 52.16,
    m2: 109129.81,
    n: 50,
    lastBucket: "2026-09-27T10",
  };
  const hourStats = {
    mean: 73.58,
    m2: 32000.0,
    n: 26.71,
    lastBucket: "2026-08-20T10",
  };
  const result = detectBucketAnomalies(
    globalStats,
    hourStats,
    177,
    0,
    "4a16e04c-4ec3-433a-ac47-33ef613b89df",
    "Incoming Message",
  );
  assertEquals(result, []);
});

Deno.test("detectBucketAnomalies — suppresses daytime bot replies consistent with global traffic (Bot Reply: hour expected 52.34, actual 106, global mean 35.02, sd 28.16)", () => {
  const globalStats = {
    mean: 35.02,
    m2: 38869.79,
    n: 50,
    lastBucket: "2026-09-27T10",
  };
  const hourStats = {
    mean: 52.34,
    m2: 11000.0,
    n: 25.84,
    lastBucket: "2026-08-20T10",
  };
  const result = detectBucketAnomalies(
    globalStats,
    hourStats,
    106,
    0,
    "4a16e04c-4ec3-433a-ac47-33ef613b89df",
    "Bot Reply",
  );
  assertEquals(result, []);
});

Deno.test("detectBucketAnomalies — suppresses evening agent run dip within normal noise (Agent Run: hour expected 81.69, actual 34, global mean 70.19, sd 33.80)", () => {
  const globalStats = {
    mean: 70.19,
    m2: 55989.38,
    n: 50,
    lastBucket: "2026-09-25T18",
  };
  const hourStats = {
    mean: 81.69,
    m2: 45000.0,
    n: 24.84,
    lastBucket: "2026-08-20T18",
  };
  const result = detectBucketAnomalies(
    globalStats,
    hourStats,
    34,
    0,
    "4a16e04c-4ec3-433a-ac47-33ef613b89df",
    "Agent Run",
  );
  assertEquals(result, []);
});

Deno.test("detectBucketAnomalies — suppresses evening agent token dip within normal noise (Agent Token Usage: hour expected 80.02, actual 32, global mean 67.41, sd 32.51)", () => {
  const globalStats = {
    mean: 67.41,
    m2: 51784.38,
    n: 50,
    lastBucket: "2026-09-25T18",
  };
  const hourStats = {
    mean: 80.02,
    m2: 43000.0,
    n: 24.84,
    lastBucket: "2026-08-20T18",
  };
  const result = detectBucketAnomalies(
    globalStats,
    hourStats,
    32,
    0,
    "4a16e04c-4ec3-433a-ac47-33ef613b89df",
    "Agent Token Usage",
  );
  assertEquals(result, []);
});

Deno.test("detectBucketAnomalies — flags true positive rare error burst (Error: expected ~0.44, actual 6)", () => {
  const globalStats = {
    mean: 0.15,
    m2: 37.22,
    n: 50,
    lastBucket: "2026-09-26T21",
  };
  const hourStats = {
    mean: 0.44,
    m2: 34.25,
    n: 17.29,
    lastBucket: "2026-08-20T21",
  };
  const result = detectBucketAnomalies(
    globalStats,
    hourStats,
    6,
    0,
    "eda9c6f9-4413-4a85-aa30-c661c2c01759",
    "Error",
  );
  assertEquals(result.some((a) => a.actual === 6), true);
});

Deno.test("detectAnomaly — flags true positive userSpike on error burst (Error: expected ~0.12, actual 5, z~11.2)", () => {
  const perUserStats = {
    mean: 0.12,
    m2: 9.31,
    n: 50,
    lastBucket: "2026-09-26T23",
  };
  const result = detectAnomaly(
    perUserStats,
    5,
    "4a16e04c-4ec3-433a-ac47-33ef613b89df",
    "Error",
    "userSpike",
    "2026-09-26T23",
    "120363411245590545@g.us",
  );
  assertEquals(result !== null && result.actual === 5, true);
});

const buildHourlyHistory = (startIso: string, counts: number[]) => {
  const startMs = new Date(`${startIso}:00:00Z`).getTime();
  return counts
    .map((count, i) => ({
      bucket: new Date(startMs + i * 3600_000).toISOString().slice(0, 13),
      count,
    }))
    .filter(({ count }) => count > 0);
};

Deno.test("detectRollingDrop — flags find-scene 6h same-time-of-day Chat Message blackout (expected ~8.8/hr, actual 0.83/hr)", () => {
  const normalDay = [
    12,
    8,
    10,
    7,
    9,
    11,
    8,
    6,
    9,
    10,
    11,
    9,
    14,
    13,
    12,
    10,
    9,
    11,
    12,
    15,
    11,
    8,
    9,
    10,
  ];
  const dayVariation = [0, 2, -2, 1, -1];
  const priorDays = dayVariation.flatMap((delta) =>
    normalDay.map((c) => Math.max(0, c + delta))
  );
  const outageHours = [14, 12, 7, 1, 16, 12, 20, 11, 5, 0, 0, 0, 0, 0];
  const history = buildHourlyHistory("2026-11-08T13", [
    ...priorDays,
    ...outageHours,
  ]);
  const result = detectRollingDrop(
    history,
    "2a5aeba9-a4a7-4349-80d0-801c9e65abbd",
    "Chat Message",
    "2026-11-14T02",
  );
  assertEquals(result !== null, true);
  assertEquals(result?.metric, "percentageDrop");
  assertEquals(result?.bucket, "2026-11-14T02");
  assertEquals((result?.actual ?? 99) < 2, true);
  assertEquals((result?.expected ?? 0) > 8, true);
});

Deno.test("detectRollingDrop — flags find-scene 24h Performed Search signup-block collapse even with returning-user trickle", () => {
  const d1 = [
    12,
    16,
    8,
    10,
    6,
    14,
    18,
    12,
    10,
    16,
    22,
    18,
    24,
    20,
    16,
    14,
    18,
    22,
    26,
    20,
    14,
    12,
    10,
    8,
  ];
  const d2 = d1.map((x, i) => x + (i % 3 === 0 ? 4 : -2));
  const d3 = d1.map((x, i) => x + (i % 2 === 0 ? -2 : 2));
  const d4 = d1.map((x, i) => x + (i % 4 === 0 ? 6 : 0));
  const depressedDay = [
    0,
    0,
    0,
    0,
    0,
    0,
    6,
    12,
    0,
    0,
    0,
    0,
    2,
    2,
    8,
    2,
    4,
    0,
    0,
    2,
    4,
    2,
    0,
    2,
  ];
  const history = buildHourlyHistory("2026-11-10T15", [
    ...d1,
    ...d2,
    ...d3,
    ...d4,
    ...depressedDay,
  ]);
  const result = detectRollingDrop(
    history,
    "2a5aeba9-a4a7-4349-80d0-801c9e65abbd",
    "Performed Search",
    "2026-11-15T14",
  );
  assertEquals(result !== null, true);
  assertEquals(result?.metric, "percentageDrop");
  assertEquals((result?.expected ?? 0) > 12, true);
  assertEquals((result?.actual ?? 99) < 3, true);
});

Deno.test("detectRollingDrop — suppresses recurring diurnal nighttime lull", () => {
  const regionalDay = [
    0,
    0,
    1,
    0,
    0,
    1,
    8,
    15,
    22,
    25,
    20,
    18,
    24,
    22,
    19,
    21,
    16,
    14,
    10,
    6,
    3,
    1,
    0,
    0,
  ];
  const history = buildHourlyHistory("2026-11-10T00", [
    ...regionalDay,
    ...regionalDay,
    ...regionalDay,
    ...regionalDay,
    0,
    0,
    0,
    1,
    0,
    0,
  ]);
  assertEquals(
    detectRollingDrop(
      history,
      "8c0a6c49-proj",
      "Incoming text",
      "2026-11-14T05",
    ),
    null,
  );
});

Deno.test("detectRollingDrop — ignores drops on error and failure events", () => {
  const highDay = Array.from({ length: 24 }, () => 20);
  const zeroDay = Array.from({ length: 24 }, () => 0);
  const history = buildHourlyHistory("2026-11-10T00", [
    ...highDay,
    ...highDay,
    ...highDay,
    ...highDay,
    ...zeroDay,
  ]);
  assertEquals(
    detectRollingDrop(
      history,
      "8c0a6c49-proj",
      "API submit failure",
      "2026-11-14T23",
    ),
    null,
  );
  assertEquals(
    detectRollingDrop(
      history,
      "2a5aeba9-proj",
      "Error Occurred",
      "2026-11-14T23",
    ),
    null,
  );
});

Deno.test("detectRollingDrop — returns null on cold start with fewer than 3 prior days", () => {
  const normalDay = Array.from({ length: 24 }, () => 15);
  const zeroSixHours = [0, 0, 0, 0, 0, 0];
  const history = buildHourlyHistory("2026-11-12T00", [
    ...normalDay,
    ...normalDay,
    ...zeroSixHours,
  ]);
  assertEquals(
    detectRollingDrop(
      history,
      "2a5aeba9-proj",
      "Performed Search",
      "2026-11-14T05",
    ),
    null,
  );
});

Deno.test("detectPoissonAnomaly — ignores single event when mean is 0", () => {
  const stats = buildStats([0, 0, 0, 0, 0], "2026-11-24T22");
  assertEquals(
    detectPoissonAnomaly(
      stats,
      1,
      "proj1",
      "Outbound Phone Call",
      "2026-11-24T22",
    ),
    null,
  );
});

Deno.test("detectLiveBucketSpikes — flags mid-hour PSTN burst on cold start and established low baseline", () => {
  const cold = emptyStats("2026-11-24T22");
  const coldResult = detectLiveBucketSpikes(
    cold,
    emptyStats("2026-11-24T22"),
    5,
    "prompt2bot",
    "Outbound Phone Call",
    "2026-11-24T22",
  );
  assertEquals(
    coldResult.some((a) => a.metric === "totalCount" && a.actual === 5),
    true,
  );

  const globalStats = {
    mean: 0.45,
    m2: 113.2,
    n: 50,
    lastBucket: "2026-11-24T22",
  };
  const quietHourStats = buildStats([0, 0, 0, 0, 0], "2026-11-24T22");
  const establishedResult = detectLiveBucketSpikes(
    globalStats,
    quietHourStats,
    6,
    "prompt2bot",
    "Outbound Phone Call",
    "2026-11-24T22",
  );
  assertEquals(
    establishedResult.some((a) => a.metric === "totalCount" && a.actual === 6),
    true,
  );
});

Deno.test("detectLiveBucketSpikes — never fires mid-hour when count is below global mean even if above quiet hour mean", () => {
  const globalStats = buildStats(
    [100, 110, 95, 105, 90, 100],
    "2026-11-24T03",
  );
  const quietHourStats = buildStats([1, 2, 1, 2, 1, 2], "2026-11-24T03");
  const result = detectLiveBucketSpikes(
    globalStats,
    quietHourStats,
    8,
    "prompt2bot",
    "Bot Reply",
    "2026-11-24T03",
  );
  assertEquals(result, []);
});

Deno.test({
  name:
    "recordEvent — alerts immediately mid-hour on multi-account PSTN burst without waiting for bucket transition or duplicating",
  sanitizeResources: false,
  fn: async () => {
    const projectId = "test-project-live-pstn-burst";
    const eventName = "Outbound Phone Call";
    const turso = getTurso();
    const cleanup = () =>
      turso.batch([
        { sql: "DELETE FROM counts WHERE project_id = ?;", args: [projectId] },
        {
          sql: "DELETE FROM user_counts WHERE project_id = ?;",
          args: [projectId],
        },
        {
          sql: "DELETE FROM max_user_counts WHERE project_id = ?;",
          args: [projectId],
        },
        { sql: "DELETE FROM stats WHERE project_id = ?;", args: [projectId] },
        {
          sql: "DELETE FROM anomalies WHERE project_id = ?;",
          args: [projectId],
        },
        {
          sql: "DELETE FROM cooldowns WHERE project_id = ?;",
          args: [projectId],
        },
      ], "write");

    await cleanup();
    const perEventCounts: number[] = [];
    for (let i = 1; i <= 7; i++) {
      const detected = await recordEvent(projectId, eventName, `acct-${i}`);
      perEventCounts.push(detected.length);
    }
    await cleanup();

    assertEquals(perEventCounts, [0, 0, 0, 0, 1, 0, 0]);
  },
});

Deno.test("detectRollingDrop — flags 2h total blackout on medium-volume event within 2 hours instead of waiting 5h", () => {
  const buildDay = (h0: number, h1: number, h2: number) => [
    h0,
    h1,
    h2,
    ...Array.from({ length: 21 }, () => 12),
  ];
  const history = buildHourlyHistory("2026-11-19T00", [
    ...buildDay(12, 8, 7),
    ...buildDay(14, 9, 6),
    ...buildDay(16, 10, 6),
    ...buildDay(18, 12, 10),
    ...buildDay(20, 12, 10),
    ...buildDay(22, 12, 4),
    14,
    0,
    0,
  ]);
  const result = detectRollingDrop(
    history,
    "2a5aeba9-a4a7-4349-80d0-801c9e65abbd",
    "Performed Search",
    "2026-11-25T02",
  );
  assertEquals(result !== null, true);
  assertEquals(result?.metric, "percentageDrop");
  assertEquals(result?.bucket, "2026-11-25T02");
  assertEquals(result?.actual, 0);
  assertEquals((result?.expected ?? 0) > 8, true);
});

Deno.test("detectRollingDrop — does not false-alarm on 2h zero window when baseline volume is low or erratic", () => {
  const erraticDay = (h1: number, h2: number) => [
    8,
    h1,
    h2,
    ...Array.from({ length: 21 }, () => 8),
  ];
  const history = buildHourlyHistory("2026-11-19T00", [
    ...erraticDay(10, 10),
    ...erraticDay(2, 2),
    ...erraticDay(12, 8),
    ...erraticDay(0, 3),
    ...erraticDay(9, 7),
    ...erraticDay(4, 2),
    8,
    0,
    0,
  ]);
  assertEquals(
    detectRollingDrop(
      history,
      "8c0a6c49-proj",
      "UserSwipedFromChat",
      "2026-11-25T02",
    ),
    null,
  );
});

Deno.test({
  name: "getMaxUserCounts — computes per-bucket max directly from user_counts without writing max_user_counts",
  sanitizeResources: false,
  fn: async () => {
    const projectId = "test-project-max-user-derived";
    const eventName = "click";
    const turso = getTurso();
    const cleanup = () =>
      turso.batch([
        { sql: "DELETE FROM counts WHERE project_id = ?;", args: [projectId] },
        {
          sql: "DELETE FROM user_counts WHERE project_id = ?;",
          args: [projectId],
        },
        {
          sql: "DELETE FROM max_user_counts WHERE project_id = ?;",
          args: [projectId],
        },
        { sql: "DELETE FROM stats WHERE project_id = ?;", args: [projectId] },
        {
          sql: "DELETE FROM anomalies WHERE project_id = ?;",
          args: [projectId],
        },
        {
          sql: "DELETE FROM cooldowns WHERE project_id = ?;",
          args: [projectId],
        },
      ], "write");

    await cleanup();
    try {
      await recordEvents(projectId, [
        { eventName, userId: "u1", count: 3 },
        { eventName, userId: "u2", count: 5 },
        { eventName, userId: "u1", count: 1 },
      ]);

      const maxByEvent = await getMaxUserCounts(projectId);
      assertEquals(maxByEvent[eventName]?.length, 1);
      assertEquals(maxByEvent[eventName][0].count, 5);

      const legacyRows = await turso.execute({
        sql: "SELECT COUNT(*) AS cnt FROM max_user_counts WHERE project_id = ?;",
        args: [projectId],
      });
      assertEquals(Number(legacyRows.rows[0].cnt), 0);
    } finally {
      await cleanup();
    }
  },
});

Deno.test({
  name:
    "checkProjectEmptyBuckets — skips dormant zero-settled events, wakes them on new counts, and skips settled-zero perUser rewrites",
  sanitizeResources: false,
  fn: async () => {
    const projectId = "test-project-empty-bucket-writes";
    const dormantEvent = "dormant_event";
    const activeEvent = "active_event";
    const oldBucket = "2026-01-01T00";
    const turso = getTurso();
    const cleanup = () =>
      turso.batch([
        { sql: "DELETE FROM counts WHERE project_id = ?;", args: [projectId] },
        { sql: "DELETE FROM stats WHERE project_id = ?;", args: [projectId] },
        {
          sql: "DELETE FROM max_user_counts WHERE project_id = ?;",
          args: [projectId],
        },
        {
          sql: "DELETE FROM anomalies WHERE project_id = ?;",
          args: [projectId],
        },
        {
          sql: "DELETE FROM cooldowns WHERE project_id = ?;",
          args: [projectId],
        },
      ], "write");

    await cleanup();
    try {
      await turso.batch([
        {
          sql:
            "INSERT INTO stats (project_id, event_name, type, mean, m2, n, last_bucket) VALUES (?, ?, 'total', 1e-12, 1e-12, 50, ?);",
          args: [projectId, dormantEvent, oldBucket],
        },
        {
          sql:
            "INSERT INTO stats (project_id, event_name, type, mean, m2, n, last_bucket) VALUES (?, ?, 'total', 5, 10, 10, ?);",
          args: [projectId, activeEvent, oldBucket],
        },
        {
          sql:
            "INSERT INTO stats (project_id, event_name, type, mean, m2, n, last_bucket) VALUES (?, ?, 'perUser', 0, 0, 50, ?);",
          args: [projectId, activeEvent, oldBucket],
        },
      ], "write");

      await checkProjectEmptyBuckets(projectId);

      const dormantAfterSkip = await turso.execute({
        sql:
          "SELECT type, last_bucket FROM stats WHERE project_id = ? AND event_name = ?;",
        args: [projectId, dormantEvent],
      });
      assertEquals(dormantAfterSkip.rows.length, 1);
      assertEquals(String(dormantAfterSkip.rows[0].last_bucket), oldBucket);

      const activePerUserAfter = await turso.execute({
        sql:
          "SELECT last_bucket FROM stats WHERE project_id = ? AND event_name = ? AND type = 'perUser';",
        args: [projectId, activeEvent],
      });
      assertEquals(String(activePerUserAfter.rows[0].last_bucket), oldBucket);

      const activeTotalAfter = await turso.execute({
        sql:
          "SELECT last_bucket FROM stats WHERE project_id = ? AND event_name = ? AND type = 'total';",
        args: [projectId, activeEvent],
      });
      assertEquals(
        String(activeTotalAfter.rows[0].last_bucket) !== oldBucket,
        true,
      );

      await turso.execute({
        sql:
          "INSERT INTO counts (project_id, event_name, bucket, count, created_at) VALUES (?, ?, ?, 10, ?);",
        args: [projectId, dormantEvent, oldBucket, Date.now()],
      });

      await checkProjectEmptyBuckets(projectId);

      const dormantAfterWake = await turso.execute({
        sql:
          "SELECT mean, last_bucket FROM stats WHERE project_id = ? AND event_name = ? AND type = 'total';",
        args: [projectId, dormantEvent],
      });
      assertEquals(
        String(dormantAfterWake.rows[0].last_bucket) !== oldBucket,
        true,
      );
      assertEquals(Number(dormantAfterWake.rows[0].mean) > 0.1, true);
    } finally {
      await cleanup();
    }
  },
});

Deno.test({
  name:
    "recordEvent — does not insert empty perUser or byHour stats rows during read-only spike checks",
  sanitizeResources: false,
  fn: async () => {
    const projectId = "test-project-readonly-stats";
    const eventName = "fresh_click";
    const turso = getTurso();
    const cleanup = () =>
      turso.batch([
        { sql: "DELETE FROM counts WHERE project_id = ?;", args: [projectId] },
        {
          sql: "DELETE FROM user_counts WHERE project_id = ?;",
          args: [projectId],
        },
        {
          sql: "DELETE FROM max_user_counts WHERE project_id = ?;",
          args: [projectId],
        },
        { sql: "DELETE FROM stats WHERE project_id = ?;", args: [projectId] },
        {
          sql: "DELETE FROM anomalies WHERE project_id = ?;",
          args: [projectId],
        },
        {
          sql: "DELETE FROM cooldowns WHERE project_id = ?;",
          args: [projectId],
        },
      ], "write");

    await cleanup();
    try {
      await recordEvent(projectId, eventName, "u1");
      const statsRows = await turso.execute({
        sql:
          "SELECT type FROM stats WHERE project_id = ? AND event_name = ?;",
        args: [projectId, eventName],
      });
      assertEquals(
        statsRows.rows.map((r) => String(r.type)),
        ["total"],
      );
    } finally {
      await cleanup();
    }
  },
});

Deno.test({
  name:
    "recordAdminNotificationOnce — caches confirmed keys in memory to avoid repeat Turso round trips",
  sanitizeResources: false,
  fn: async () => {
    const key = `test_cache_admin_notif_${Date.now()}`;
    const cleanup = () =>
      getTurso().execute({
        sql: "DELETE FROM admin_notifications WHERE key = ?;",
        args: [key],
      });

    await cleanup();
    try {
      assertEquals(await recordAdminNotificationOnce(key), true);
      await cleanup();
      assertEquals(await recordAdminNotificationOnce(key), false);
    } finally {
      await cleanup();
    }
  },
});
