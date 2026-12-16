import { empty, nonempty } from "gamla";
import { storeAndFilter } from "./anomaly.ts";
import { conversionSchemaStatements, getTurso } from "./turso.ts";
import type { Anomaly } from "./types.ts";

export type DailyEventRow = {
  day: string;
  eventName: string;
  userCount: number;
};

export type DailyPairRow = {
  day: string;
  eventA: string;
  eventB: string;
  userCount: number;
};

export type DailyPairRollup = {
  eventUsers: Array<{ eventName: string; userCount: number }>;
  pairUsers: Array<{ eventA: string; eventB: string; userCount: number }>;
};

type CandidateWindow = {
  eventA: string;
  eventB: string;
  windowDays: number;
  n0: number;
  c0: number;
  p0: number;
  n1: number;
  c1: number;
  p1: number;
  z: number;
  downstream: string[];
};

const msPerDay = 24 * 60 * 60 * 1000;
const conversionWindows = [2, 3, 4];
const maxBaselineDays = 14;
const minBaselineDays = 5;
const minDispersionDays = 4;
const minDayUsers = 10;
const minRecentActiveDays = 2;
const minBaselineUsers = 100;
const minRecentUsers = 80;
const maxTargetToSourceRatio = 1.15;
const minBaselineRate = 0.25;
const minAbsDrop = 0.08;
const minRelDrop = 0.1;
const maxOverdispersionPhi = 20;
const conversionDropZThreshold = 3.0;
const sustainedDayDropMargin = 0.02;
const transitiveMinBaselineUsers = 50;
const transitiveMinRecentUsers = 20;
const transitiveMinBaselineRate = 0.8;
const transitiveMaxDrop = 0.05;
const maxEventsPerUserForFullPairing = 50;
const rollupBatchChunkSize = 100;

const conversionExcludedKeywords = [
  "error",
  "fail",
  "rejection",
  "exception",
  "timeout",
  "quota",
  "blocked",
  "rate_limit",
  "exceeded",
  "dropped",
  "missing",
  "unavailable",
];

const round2 = (x: number): number => Math.round(x * 100) / 100;

const msToDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

const dayToMs = (day: string): number => new Date(`${day}T00:00:00Z`).getTime();

const shiftDay = (day: string, offsetDays: number): string =>
  msToDay(dayToMs(day) + offsetDays * msPerDay);

const dayRange =
  (startOffset: number, count: number) => (targetDay: string): string[] =>
    Array.from(
      { length: count },
      (_, i) => shiftDay(targetDay, startOffset + i),
    );

export const isConversionExcludedEvent = (eventName: string): boolean => {
  const lower = eventName.toLowerCase();
  return conversionExcludedKeywords.some((kw) => lower.includes(kw));
};

const addSetEntry = <K, V>(map: Map<K, Set<V>>, key: K, value: V) => {
  const existing = map.get(key);
  if (existing) existing.add(value);
  else map.set(key, new Set([value]));
};

const incrementCount = (map: Map<string, number>, key: string) => {
  map.set(key, (map.get(key) ?? 0) + 1);
};

export const buildDailyPairRollup = (
  rows: Array<{ eventName: string; userId: string }>,
): DailyPairRollup => {
  const usersByEvent = new Map<string, Set<string>>();
  const nonErrorEventsByUser = new Map<string, Set<string>>();

  rows
    .filter(({ userId }) => userId !== "" && userId !== "anonymous")
    .forEach(({ eventName, userId }) => {
      addSetEntry(usersByEvent, eventName, userId);
      if (!isConversionExcludedEvent(eventName)) {
        addSetEntry(nonErrorEventsByUser, userId, eventName);
      }
    });

  const eventUsers = [...usersByEvent.entries()]
    .map(([eventName, users]) => ({ eventName, userCount: users.size }))
    .sort((a, b) =>
      a.eventName < b.eventName ? -1 : a.eventName > b.eventName ? 1 : 0
    );

  const pairCounts = new Map<string, number>();
  nonErrorEventsByUser.forEach((eventsSet) => {
    const eligible = eventsSet.size > maxEventsPerUserForFullPairing
      ? [...eventsSet].filter((e) => (usersByEvent.get(e)?.size ?? 0) >= 2)
      : [...eventsSet];
    const sorted = eligible.sort();
    sorted.forEach((eventA, i) => {
      sorted.slice(i + 1).forEach((eventB) => {
        incrementCount(pairCounts, `${eventA}\0${eventB}`);
      });
    });
  });

  const pairUsers = [...pairCounts.entries()]
    .map(([key, userCount]) => {
      const splitIdx = key.indexOf("\0");
      return {
        eventA: key.slice(0, splitIdx),
        eventB: key.slice(splitIdx + 1),
        userCount,
      };
    })
    .sort((a, b) =>
      a.eventA < b.eventA
        ? -1
        : a.eventA > b.eventA
        ? 1
        : a.eventB < b.eventB
        ? -1
        : a.eventB > b.eventB
        ? 1
        : 0
    );

  return { eventUsers, pairUsers };
};

const canonicalPairKey = (a: string, b: string): string =>
  a < b ? `${a}\0${b}` : `${b}\0${a}`;

const buildDayEventLookup = (
  eventRows: DailyEventRow[],
): Map<string, Map<string, number>> => {
  const byDay = new Map<string, Map<string, number>>();
  eventRows.forEach(({ day, eventName, userCount }) => {
    const dayMap = byDay.get(day);
    if (dayMap) dayMap.set(eventName, userCount);
    else byDay.set(day, new Map([[eventName, userCount]]));
  });
  return byDay;
};

const buildDayPairLookup = (
  pairRows: DailyPairRow[],
): Map<string, Map<string, number>> => {
  const byDay = new Map<string, Map<string, number>>();
  pairRows.forEach(({ day, eventA, eventB, userCount }) => {
    const key = canonicalPairKey(eventA, eventB);
    const dayMap = byDay.get(day);
    if (dayMap) dayMap.set(key, userCount);
    else byDay.set(day, new Map([[key, userCount]]));
  });
  return byDay;
};

const eventCountOn =
  (byDay: Map<string, Map<string, number>>) =>
  (day: string, eventName: string): number =>
    byDay.get(day)?.get(eventName) ?? 0;

const pairCountOn = (
  eventLookup: Map<string, Map<string, number>>,
  pairLookup: Map<string, Map<string, number>>,
) =>
(day: string, eventA: string, eventB: string): number => {
  const raw = pairLookup.get(day)?.get(canonicalPairKey(eventA, eventB)) ?? 0;
  return Math.min(raw, eventCountOn(eventLookup)(day, eventA));
};

const sumEventAcrossDays = (
  getCount: (day: string, eventName: string) => number,
  days: string[],
  eventName: string,
): number => days.reduce((acc, day) => acc + getCount(day, eventName), 0);

const sumPairAcrossDays = (
  getPair: (day: string, a: string, b: string) => number,
  days: string[],
  eventA: string,
  eventB: string,
): number => days.reduce((acc, day) => acc + getPair(day, eventA, eventB), 0);

const pearsonPhi = (
  days: string[],
  eventA: string,
  eventB: string,
  p0: number,
  getCount: (day: string, eventName: string) => number,
  getPair: (day: string, a: string, b: string) => number,
): number | null => {
  const dispDays = days.filter((d) => getCount(d, eventA) >= minDayUsers);
  if (dispDays.length < minDispersionDays) return null;
  if (p0 >= 1) return 1;
  const denom = p0 * (1 - p0);
  const chi2 = dispDays.reduce((acc, d) => {
    const nd = getCount(d, eventA);
    const rate = getPair(d, eventA, eventB) / nd;
    return acc + (nd * (rate - p0) ** 2) / denom;
  }, 0);
  return Math.max(1, chi2 / (dispDays.length - 1));
};

const hasSustainedDailyDrop = (
  recentDays: string[],
  eventA: string,
  eventB: string,
  p0: number,
  getCount: (day: string, eventName: string) => number,
  getPair: (day: string, a: string, b: string) => number,
): boolean => {
  const active = recentDays.filter((d) => getCount(d, eventA) >= minDayUsers);
  return (
    active.length >= minRecentActiveDays &&
    active.every(
      (d) =>
        getPair(d, eventA, eventB) / getCount(d, eventA) <
          p0 - sustainedDayDropMargin,
    )
  );
};

const evaluateWindow = (
  targetDay: string,
  getCount: (day: string, eventName: string) => number,
  getPair: (day: string, a: string, b: string) => number,
) =>
(eventA: string, eventB: string) =>
(windowDays: number): CandidateWindow | null => {
  const recentDays = dayRange(-(windowDays - 1), windowDays)(targetDay);
  const baselineDays = dayRange(
    -(windowDays - 1 + maxBaselineDays),
    maxBaselineDays,
  )(targetDay);

  const baselineActiveDays = baselineDays.filter(
    (d) => getCount(d, eventA) > 0,
  );
  if (baselineActiveDays.length < minBaselineDays) return null;

  const n0 = sumEventAcrossDays(getCount, baselineDays, eventA);
  const n1 = sumEventAcrossDays(getCount, recentDays, eventA);
  const nb0 = sumEventAcrossDays(getCount, baselineDays, eventB);
  if (
    n0 < minBaselineUsers ||
    n1 < minRecentUsers ||
    nb0 > n0 * maxTargetToSourceRatio
  ) {
    return null;
  }

  const c0 = sumPairAcrossDays(getPair, baselineDays, eventA, eventB);
  const p0 = c0 / n0;
  if (p0 < minBaselineRate) return null;

  const c1 = sumPairAcrossDays(getPair, recentDays, eventA, eventB);
  const p1 = c1 / n1;
  const absDrop = p0 - p1;
  if (absDrop < minAbsDrop || absDrop / p0 < minRelDrop) return null;

  const phi = pearsonPhi(
    baselineDays,
    eventA,
    eventB,
    p0,
    getCount,
    getPair,
  );
  if (phi === null || phi > maxOverdispersionPhi) return null;

  const pPool = (c0 + c1) / (n0 + n1);
  const vBinom = pPool * (1 - pPool) * (1 / n0 + 1 / n1);
  if (vBinom <= 0) return null;

  const z = (p1 - p0) / Math.sqrt(phi * vBinom);
  if (z > -conversionDropZThreshold) return null;

  if (
    !hasSustainedDailyDrop(recentDays, eventA, eventB, p0, getCount, getPair)
  ) {
    return null;
  }

  return {
    eventA,
    eventB,
    windowDays,
    n0,
    c0,
    p0,
    n1,
    c1,
    p1,
    z,
    downstream: [],
  };
};

const evaluateOrderedPair = (
  targetDay: string,
  getCount: (day: string, eventName: string) => number,
  getPair: (day: string, a: string, b: string) => number,
) =>
([eventA, eventB]: [string, string]): CandidateWindow | null =>
  conversionWindows
    .map(evaluateWindow(targetDay, getCount, getPair)(eventA, eventB))
    .find((candidate): candidate is CandidateWindow => candidate !== null) ??
    null;

const uniqueOrderedPairs = (
  pairRows: DailyPairRow[],
): Array<[string, string]> => {
  const seen = new Set<string>();
  const pairs: Array<[string, string]> = [];
  pairRows.forEach(({ eventA, eventB }) => {
    if (
      isConversionExcludedEvent(eventA) || isConversionExcludedEvent(eventB)
    ) {
      return;
    }
    const forward = `${eventA}\0${eventB}`;
    if (!seen.has(forward)) {
      seen.add(forward);
      pairs.push([eventA, eventB]);
    }
    const reverse = `${eventB}\0${eventA}`;
    if (!seen.has(reverse)) {
      seen.add(reverse);
      pairs.push([eventB, eventA]);
    }
  });
  return pairs;
};

const compareSourceRank = (a: CandidateWindow, b: CandidateWindow): number =>
  b.p0 - a.p0 || b.n0 - a.n0 || a.eventA.localeCompare(b.eventA);

const deduplicateByTarget = (
  candidates: CandidateWindow[],
): CandidateWindow[] => {
  const bestByTarget = new Map<string, CandidateWindow>();
  candidates.forEach((candidate) => {
    const existing = bestByTarget.get(candidate.eventB);
    if (!existing || compareSourceRank(candidate, existing) < 0) {
      bestByTarget.set(candidate.eventB, candidate);
    }
  });
  return [...bestByTarget.values()];
};

const healthyExplainingLinkRate = (
  targetDay: string,
  getCount: (day: string, eventName: string) => number,
  getPair: (day: string, a: string, b: string) => number,
) =>
(intermediate: CandidateWindow, downstream: CandidateWindow): number | null => {
  if (intermediate.eventB === downstream.eventB) return null;
  const recentDays = dayRange(
    -(downstream.windowDays - 1),
    downstream.windowDays,
  )(targetDay);
  const baselineDays = dayRange(
    -(downstream.windowDays - 1 + maxBaselineDays),
    maxBaselineDays,
  )(targetDay);
  const nB0 = sumEventAcrossDays(getCount, baselineDays, intermediate.eventB);
  const nB1 = sumEventAcrossDays(getCount, recentDays, intermediate.eventB);
  if (nB0 < transitiveMinBaselineUsers || nB1 < transitiveMinRecentUsers) {
    return null;
  }
  const pBC0 = sumPairAcrossDays(
    getPair,
    baselineDays,
    intermediate.eventB,
    downstream.eventB,
  ) / nB0;
  const pBC1 = sumPairAcrossDays(
    getPair,
    recentDays,
    intermediate.eventB,
    downstream.eventB,
  ) / nB1;
  return pBC0 >= transitiveMinBaselineRate && pBC0 - pBC1 < transitiveMaxDrop
    ? pBC0
    : null;
};

const upstreamVolumeFor = (
  targetDay: string,
  getCount: (day: string, eventName: string) => number,
) =>
(candidate: CandidateWindow): number =>
  sumEventAcrossDays(
    getCount,
    dayRange(
      -(candidate.windowDays - 1 + maxBaselineDays),
      maxBaselineDays,
    )(targetDay),
    candidate.eventB,
  );

const compareUpstreamOrder =
  (volumes: Map<string, number>) =>
  (a: CandidateWindow, b: CandidateWindow): number =>
    (volumes.get(b.eventB) ?? 0) - (volumes.get(a.eventB) ?? 0) ||
    b.p0 - a.p0 ||
    (a.eventB < b.eventB ? -1 : a.eventB > b.eventB ? 1 : 0);

const pruneTransitiveForSource = (
  targetDay: string,
  getCount: (day: string, eventName: string) => number,
  getPair: (day: string, a: string, b: string) => number,
) =>
(group: CandidateWindow[]): CandidateWindow[] => {
  const volumes = new Map(
    group.map((c) => [c.eventB, upstreamVolumeFor(targetDay, getCount)(c)]),
  );
  const ordered = [...group].sort(compareUpstreamOrder(volumes));
  const scoreLink = healthyExplainingLinkRate(targetDay, getCount, getPair);
  const rootByTarget = new Map<string, string>();
  const downstreamByRoot = new Map<string, string[]>();

  ordered.forEach((candidate, idx) => {
    const bestExplainer = ordered
      .slice(0, idx)
      .map((other) => ({ other, pBC0: scoreLink(other, candidate) }))
      .filter((entry): entry is { other: CandidateWindow; pBC0: number } =>
        entry.pBC0 !== null
      )
      .sort((a, b) =>
        b.pBC0 - a.pBC0 || compareUpstreamOrder(volumes)(a.other, b.other)
      )[0];
    if (bestExplainer) {
      const root = rootByTarget.get(bestExplainer.other.eventB) ??
        bestExplainer.other.eventB;
      rootByTarget.set(candidate.eventB, root);
      downstreamByRoot.set(root, [
        ...(downstreamByRoot.get(root) ?? []),
        candidate.eventB,
      ]);
    }
  });

  return ordered
    .filter(({ eventB }) => !rootByTarget.has(eventB))
    .map((candidate) => ({
      ...candidate,
      downstream: (downstreamByRoot.get(candidate.eventB) ?? []).sort(),
    }));
};

const pruneTransitiveDrops = (
  targetDay: string,
  getCount: (day: string, eventName: string) => number,
  getPair: (day: string, a: string, b: string) => number,
) =>
(candidates: CandidateWindow[]): CandidateWindow[] => {
  const bySource = new Map<string, CandidateWindow[]>();
  candidates.forEach((c) => {
    const list = bySource.get(c.eventA) ?? [];
    bySource.set(c.eventA, [...list, c]);
  });
  const pruneGroup = pruneTransitiveForSource(targetDay, getCount, getPair);
  return [...bySource.values()].flatMap(pruneGroup);
};

const formatConversionTrend = ({
  windowDays,
  c1,
  n1,
  c0,
  n0,
  downstream,
}: CandidateWindow): string => {
  const base =
    `${windowDays}d conversion drop (${c1}/${n1} users vs ${c0}/${n0} baseline)`;
  return nonempty(downstream)
    ? `${base} · downstream also affected: ${downstream.join(", ")}`
    : base;
};

const toConversionAnomaly =
  (projectId: string, targetDay: string, detectedAt: string) =>
  (candidate: CandidateWindow): Anomaly => ({
    projectId,
    eventName: `${candidate.eventA} → ${candidate.eventB}`,
    bucket: `${targetDay}T23`,
    expected: round2(candidate.p0 * 100),
    actual: round2(candidate.p1 * 100),
    zScore: round2(Math.abs(candidate.z)),
    detectedAt,
    metric: "conversionDrop",
    trend: formatConversionTrend(candidate),
  });

export const detectConversionDrops = ({
  projectId,
  targetDay,
  eventRows,
  pairRows,
  nowMs,
}: {
  projectId: string;
  targetDay: string;
  eventRows: DailyEventRow[];
  pairRows: DailyPairRow[];
  nowMs?: number;
}): Anomaly[] => {
  if (empty(eventRows) || empty(pairRows)) return [];
  const eventLookup = buildDayEventLookup(eventRows);
  const pairLookup = buildDayPairLookup(pairRows);
  const getCount = eventCountOn(eventLookup);
  const getPair = pairCountOn(eventLookup, pairLookup);
  const candidates = uniqueOrderedPairs(pairRows)
    .map(evaluateOrderedPair(targetDay, getCount, getPair))
    .filter((c): c is CandidateWindow => c !== null);
  if (empty(candidates)) return [];
  const detectedAt = new Date(nowMs ?? Date.now()).toISOString();
  return pruneTransitiveDrops(
    targetDay,
    getCount,
    getPair,
  )(deduplicateByTarget(candidates))
    .sort((a, b) =>
      a.eventA.localeCompare(b.eventA) || a.eventB.localeCompare(b.eventB)
    )
    .map(toConversionAnomaly(projectId, targetDay, detectedAt));
};

const chunkArray = <T>(items: T[], size: number): T[][] =>
  Array.from(
    { length: Math.ceil(items.length / size) },
    (_, i) => items.slice(i * size, (i + 1) * size),
  );

const schemaState: { ready: Promise<void> | null } = { ready: null };

export const ensureConversionSchema = (): Promise<void> => {
  if (!schemaState.ready) {
    schemaState.ready = getTurso()
      .batch(conversionSchemaStatements, "write")
      .then(() => undefined)
      .catch((err) => {
        schemaState.ready = null;
        throw err;
      });
  }
  return schemaState.ready;
};

const eventUpsertStatement = (
  projectId: string,
  day: string,
  createdAt: number,
) =>
(rows: Array<{ eventName: string; userCount: number }>) => ({
  sql:
    `INSERT INTO daily_event_users (project_id, day, event_name, user_count, created_at)
        VALUES ${rows.map(() => "(?, ?, ?, ?, ?)").join(", ")}
        ON CONFLICT (project_id, day, event_name)
        DO UPDATE SET user_count = excluded.user_count, created_at = excluded.created_at;`,
  args: rows.flatMap(({ eventName, userCount }) => [
    projectId,
    day,
    eventName,
    userCount,
    createdAt,
  ]),
});

const pairUpsertStatement = (
  projectId: string,
  day: string,
  createdAt: number,
) =>
(rows: Array<{ eventA: string; eventB: string; userCount: number }>) => ({
  sql:
    `INSERT INTO daily_pair_users (project_id, day, event_a, event_b, user_count, created_at)
        VALUES ${rows.map(() => "(?, ?, ?, ?, ?, ?)").join(", ")}
        ON CONFLICT (project_id, day, event_a, event_b)
        DO UPDATE SET user_count = excluded.user_count, created_at = excluded.created_at;`,
  args: rows.flatMap(({ eventA, eventB, userCount }) => [
    projectId,
    day,
    eventA,
    eventB,
    userCount,
    createdAt,
  ]),
});

const rollupSingleProjectDay = async (
  projectId: string,
  day: string,
  createdAt: number,
): Promise<void> => {
  const res = await getTurso().execute({
    sql: `SELECT DISTINCT event_name, user_id
          FROM user_counts
          WHERE project_id = ? AND bucket >= ? AND bucket <= ?
            AND user_id != '' AND user_id != 'anonymous';`,
    args: [projectId, `${day}T00`, `${day}T23`],
  });
  const rollup = buildDailyPairRollup(
    res.rows.map((row) => ({
      eventName: String(row.event_name),
      userId: String(row.user_id),
    })),
  );
  if (empty(rollup.eventUsers)) return;
  const statements = [
    ...chunkArray(rollup.eventUsers, rollupBatchChunkSize).map(
      eventUpsertStatement(projectId, day, createdAt),
    ),
    ...chunkArray(rollup.pairUsers, rollupBatchChunkSize).map(
      pairUpsertStatement(projectId, day, createdAt),
    ),
  ];
  await getTurso().batch(statements, "write");
};

export const rollupProjectDays = async (
  projectId: string,
  startDay: string,
  endDay: string,
  nowMs?: number,
): Promise<void> => {
  const [rolledRes, availableRes] = await getTurso().batch(
    [
      {
        sql:
          `SELECT DISTINCT day FROM daily_event_users WHERE project_id = ? AND day >= ? AND day <= ?;`,
        args: [projectId, startDay, endDay],
      },
      {
        sql:
          `SELECT DISTINCT substr(bucket, 1, 10) AS day FROM user_counts WHERE project_id = ? AND bucket >= ? AND bucket <= ?;`,
        args: [projectId, `${startDay}T00`, `${endDay}T23`],
      },
    ],
    "read",
  );
  const rolledDays = new Set(rolledRes.rows.map((r) => String(r.day)));
  const missingDays = availableRes.rows
    .map((r) => String(r.day))
    .filter((day) => !rolledDays.has(day))
    .sort();
  if (empty(missingDays)) return;
  const createdAt = nowMs ?? Date.now();
  await missingDays.reduce<Promise<void>>(
    (prev, day) =>
      prev.then(() => rollupSingleProjectDay(projectId, day, createdAt)),
    Promise.resolve(),
  );
};

const loadProjectRollups = async (
  projectId: string,
  startDay: string,
  endDay: string,
): Promise<{ eventRows: DailyEventRow[]; pairRows: DailyPairRow[] }> => {
  const [eventRes, pairRes] = await getTurso().batch(
    [
      {
        sql: `SELECT day, event_name, user_count
              FROM daily_event_users
              WHERE project_id = ? AND day >= ? AND day <= ?;`,
        args: [projectId, startDay, endDay],
      },
      {
        sql: `SELECT day, event_a, event_b, user_count
              FROM daily_pair_users
              WHERE project_id = ? AND day >= ? AND day <= ?;`,
        args: [projectId, startDay, endDay],
      },
    ],
    "read",
  );
  return {
    eventRows: eventRes.rows.map((r) => ({
      day: String(r.day),
      eventName: String(r.event_name),
      userCount: Number(r.user_count),
    })),
    pairRows: pairRes.rows.map((r) => ({
      day: String(r.day),
      eventA: String(r.event_a),
      eventB: String(r.event_b),
      userCount: Number(r.user_count),
    })),
  };
};

export const checkProjectConversionDrops = async (
  projectId: string,
  targetDay?: string,
  nowMs?: number,
): Promise<Anomaly[]> => {
  const effectiveNowMs = nowMs ?? Date.now();
  const effectiveTargetDay = targetDay ?? msToDay(effectiveNowMs - msPerDay);
  const startDay = shiftDay(effectiveTargetDay, -17);
  await ensureConversionSchema();
  await rollupProjectDays(
    projectId,
    startDay,
    effectiveTargetDay,
    effectiveNowMs,
  );
  const { eventRows, pairRows } = await loadProjectRollups(
    projectId,
    startDay,
    effectiveTargetDay,
  );
  const candidates = detectConversionDrops({
    projectId,
    targetDay: effectiveTargetDay,
    eventRows,
    pairRows,
    nowMs: effectiveNowMs,
  });
  return empty(candidates) ? [] : await storeAndFilter(candidates);
};

export const checkAllConversionDrops = async (
  nowMs?: number,
): Promise<Record<string, Anomaly[]>> => {
  const effectiveNowMs = nowMs ?? Date.now();
  const targetDay = msToDay(effectiveNowMs - msPerDay);
  const startDay = shiftDay(targetDay, -17);
  await ensureConversionSchema();
  const res = await getTurso().execute({
    sql:
      `SELECT DISTINCT project_id FROM user_counts WHERE bucket >= ? AND bucket <= ?
          UNION
          SELECT DISTINCT project_id FROM daily_event_users WHERE day >= ? AND day <= ?;`,
    args: [`${startDay}T00`, `${targetDay}T23`, startDay, targetDay],
  });
  const projectIds = res.rows.map((r) => String(r.project_id));
  const anomaliesByProject: Record<string, Anomaly[]> = {};
  await projectIds.reduce<Promise<void>>(
    (prev, projectId) =>
      prev.then(async () => {
        const detected = await checkProjectConversionDrops(
          projectId,
          targetDay,
          effectiveNowMs,
        ).catch((err) => {
          console.error(
            `Failed checking conversion drops for ${projectId}:`,
            err,
          );
          return [];
        });
        if (nonempty(detected)) anomaliesByProject[projectId] = detected;
      }),
    Promise.resolve(),
  );
  return anomaliesByProject;
};
