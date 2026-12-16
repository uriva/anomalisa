import {
  assertAlmostEquals,
  assertEquals,
  assertStringIncludes,
} from "@std/assert";
import type { Anomaly } from "./types.ts";
import {
  buildDailyPairRollup,
  checkProjectConversionDrops,
  type DailyEventRow,
  type DailyPairRow,
  detectConversionDrops,
} from "./conversionDrop.ts";
import { getTurso, initTursoSchema } from "./turso.ts";

await initTursoSchema();

const utcDay = (offsetDays: number): string =>
  new Date(Date.UTC(2026, 11, 15 + offsetDays, 0, 0, 0))
    .toISOString()
    .slice(0, 10);

const appendSeries = (
  eventRows: DailyEventRow[],
  pairRows: DailyPairRow[],
  startOffset: number,
  days: Array<{
    na: number;
    nb: number;
    cab: number;
    nc?: number;
    cac?: number;
    cbc?: number;
  }>,
  eventA = "Chat Message",
  eventB = "Performed Search",
  eventC = "Got Video Result",
) => {
  const pushPair = (
    day: string,
    left: string,
    right: string,
    count: number,
  ) => {
    const [eventAKey, eventBKey] = left < right ? [left, right] : [right, left];
    pairRows.push({
      day,
      eventA: eventAKey,
      eventB: eventBKey,
      userCount: count,
    });
  };
  days.forEach(({ na, nb, cab, nc, cac, cbc }, i) => {
    const day = utcDay(startOffset + i);
    eventRows.push({ day, eventName: eventA, userCount: na });
    eventRows.push({ day, eventName: eventB, userCount: nb });
    pushPair(day, eventA, eventB, cab);
    if (nc !== undefined && cac !== undefined && cbc !== undefined) {
      eventRows.push({ day, eventName: eventC, userCount: nc });
      pushPair(day, eventA, eventC, cac);
      pushPair(day, eventB, eventC, cbc);
    }
  });
};

const cleanupTestProject = async (projectId: string) => {
  await getTurso().batch(
    [
      {
        sql: "DELETE FROM user_counts WHERE project_id = ?;",
        args: [projectId],
      },
      {
        sql: "DELETE FROM daily_event_users WHERE project_id = ?;",
        args: [projectId],
      },
      {
        sql: "DELETE FROM daily_pair_users WHERE project_id = ?;",
        args: [projectId],
      },
      { sql: "DELETE FROM anomalies WHERE project_id = ?;", args: [projectId] },
      { sql: "DELETE FROM cooldowns WHERE project_id = ?;", args: [projectId] },
    ],
    "write",
  );
};

Deno.test("buildDailyPairRollup — counts unique users per event and canonical unordered pairs while excluding errors and anonymous users", () => {
  const rollup = buildDailyPairRollup([
    { eventName: "Chat Message", userId: "u1" },
    { eventName: "Chat Message", userId: "u1" },
    { eventName: "Performed Search", userId: "u1" },
    { eventName: "error_timeout", userId: "u1" },
    { eventName: "quota_exceeded", userId: "u1" },
    { eventName: "Chat Message", userId: "u2" },
    { eventName: "Chat Message", userId: "anonymous" },
    { eventName: "Chat Message", userId: "" },
  ]);

  assertEquals(rollup.eventUsers, [
    { eventName: "Chat Message", userCount: 2 },
    { eventName: "Performed Search", userCount: 1 },
    { eventName: "error_timeout", userCount: 1 },
    { eventName: "quota_exceeded", userCount: 1 },
  ]);
  assertEquals(rollup.pairUsers, [
    { eventA: "Chat Message", eventB: "Performed Search", userCount: 1 },
  ]);
});

Deno.test("buildDailyPairRollup — filters single-user singleton events when one user triggers > 50 distinct non-error events", () => {
  const noisyUserRows = Array.from({ length: 55 }, (_, i) => ({
    eventName: `custom_${String(i).padStart(2, "0")}`,
    userId: "power_user",
  }));
  const sharedUserRows = [
    { eventName: "custom_00", userId: "other_user" },
    { eventName: "custom_01", userId: "other_user" },
  ];
  const rollup = buildDailyPairRollup([...noisyUserRows, ...sharedUserRows]);

  assertEquals(rollup.eventUsers.length, 55);
  assertEquals(rollup.pairUsers, [
    { eventA: "custom_00", eventB: "custom_01", userCount: 2 },
  ]);
});

Deno.test("detectConversionDrops — catches 4d conversion drop amidst growing source volume and prunes healthy downstream event", () => {
  const eventRows: DailyEventRow[] = [];
  const pairRows: DailyPairRow[] = [];
  appendSeries(
    eventRows,
    pairRows,
    -17,
    [
      ...Array.from({ length: 14 }, () => ({
        na: 85,
        nb: 70,
        cab: 68,
        nc: 66,
        cac: 65,
        cbc: 64,
      })),
      ...Array.from({ length: 4 }, () => ({
        na: 105,
        nb: 76,
        cab: 75,
        nc: 70,
        cac: 68,
        cbc: 68,
      })),
    ],
  );

  const anomalies = detectConversionDrops({
    projectId: "proj_fs",
    targetDay: utcDay(0),
    eventRows,
    pairRows,
    nowMs: Date.UTC(2026, 11, 16, 3, 0, 0),
  });

  assertEquals(anomalies.length, 1);
  const [anomaly] = anomalies;
  assertEquals(anomaly.projectId, "proj_fs");
  assertEquals(anomaly.eventName, "Chat Message → Performed Search");
  assertEquals(anomaly.bucket, `${utcDay(0)}T23`);
  assertEquals(anomaly.metric, "conversionDrop");
  assertAlmostEquals(anomaly.expected, 80, 0.01);
  assertAlmostEquals(anomaly.actual, 71.43, 0.05);
  assertEquals(anomaly.zScore >= 3, true);
  assertStringIncludes(anomaly.trend ?? "", "4d conversion drop");
  assertStringIncludes(
    anomaly.trend ?? "",
    "300/420 users vs 952/1190 baseline",
  );
  assertStringIncludes(
    anomaly.trend ?? "",
    "downstream also affected: Got Video Result",
  );
});

Deno.test("detectConversionDrops — prefers shortest matching window (2d before 3d/4d)", () => {
  const eventRows: DailyEventRow[] = [];
  const pairRows: DailyPairRow[] = [];
  appendSeries(
    eventRows,
    pairRows,
    -17,
    [
      ...Array.from({ length: 16 }, () => ({ na: 80, nb: 80, cab: 79 })),
      ...Array.from({ length: 2 }, () => ({ na: 80, nb: 25, cab: 24 })),
    ],
    "Got Video Result",
    "Semantic Indexing Started",
  );

  const anomalies = detectConversionDrops({
    projectId: "proj_short",
    targetDay: utcDay(0),
    eventRows,
    pairRows,
    nowMs: Date.UTC(2026, 11, 16, 3, 0, 0),
  });

  assertEquals(anomalies.length, 1);
  assertStringIncludes(anomalies[0].trend ?? "", "2d conversion drop");
});

Deno.test("detectConversionDrops — suppresses naturally volatile pair via Pearson phi overdispersion", () => {
  const eventRows: DailyEventRow[] = [];
  const pairRows: DailyPairRow[] = [];
  appendSeries(eventRows, pairRows, -17, [
    ...Array.from({ length: 14 }, (_, i) => ({
      na: 80,
      nb: i % 2 === 0 ? 76 : 36,
      cab: i % 2 === 0 ? 76 : 36,
    })),
    ...Array.from({ length: 4 }, () => ({ na: 80, nb: 42, cab: 42 })),
  ]);

  const anomalies = detectConversionDrops({
    projectId: "proj_volatile",
    targetDay: utcDay(0),
    eventRows,
    pairRows,
    nowMs: Date.UTC(2026, 11, 16, 3, 0, 0),
  });

  assertEquals(anomalies, []);
});

Deno.test("detectConversionDrops — suppresses bimodal post-step baseline when phi > 20", () => {
  const eventRows: DailyEventRow[] = [];
  const pairRows: DailyPairRow[] = [];
  appendSeries(eventRows, pairRows, -17, [
    ...Array.from({ length: 7 }, () => ({ na: 80, nb: 79, cab: 79 })),
    ...Array.from({ length: 7 }, () => ({ na: 80, nb: 24, cab: 24 })),
    ...Array.from({ length: 4 }, () => ({ na: 80, nb: 24, cab: 24 })),
  ]);

  const anomalies = detectConversionDrops({
    projectId: "proj_step",
    targetDay: utcDay(0),
    eventRows,
    pairRows,
    nowMs: Date.UTC(2026, 11, 16, 3, 0, 0),
  });

  assertEquals(anomalies, []);
});

Deno.test("detectConversionDrops — suppresses single-day blip inside 3d/4d window via sustained-drop guard", () => {
  const eventRows: DailyEventRow[] = [];
  const pairRows: DailyPairRow[] = [];
  appendSeries(eventRows, pairRows, -17, [
    ...Array.from({ length: 14 }, () => ({ na: 80, nb: 64, cab: 64 })),
    { na: 80, nb: 64, cab: 64 },
    { na: 80, nb: 64, cab: 64 },
    { na: 80, nb: 64, cab: 64 },
    { na: 160, nb: 80, cab: 80 },
  ]);

  const anomalies = detectConversionDrops({
    projectId: "proj_blip",
    targetDay: utcDay(0),
    eventRows,
    pairRows,
    nowMs: Date.UTC(2026, 11, 16, 3, 0, 0),
  });

  assertEquals(anomalies, []);
});

Deno.test("detectConversionDrops — enforces support, effect size, direction, error-exclusion, and per-target dedup", () => {
  const lowSupportEvents: DailyEventRow[] = [];
  const lowSupportPairs: DailyPairRow[] = [];
  appendSeries(lowSupportEvents, lowSupportPairs, -17, [
    ...Array.from({ length: 14 }, () => ({ na: 6, nb: 5, cab: 5 })),
    ...Array.from({ length: 4 }, () => ({ na: 6, nb: 1, cab: 1 })),
  ]);
  assertEquals(
    detectConversionDrops({
      projectId: "proj_low",
      targetDay: utcDay(0),
      eventRows: lowSupportEvents,
      pairRows: lowSupportPairs,
      nowMs: Date.UTC(2026, 11, 16, 3, 0, 0),
    }),
    [],
  );

  const errorEvents: DailyEventRow[] = [];
  const errorPairs: DailyPairRow[] = [];
  appendSeries(
    errorEvents,
    errorPairs,
    -17,
    [
      ...Array.from({ length: 14 }, () => ({ na: 80, nb: 72, cab: 72 })),
      ...Array.from({ length: 4 }, () => ({ na: 80, nb: 20, cab: 20 })),
    ],
    "Chat Message",
    "api_error",
  );
  assertEquals(
    detectConversionDrops({
      projectId: "proj_err",
      targetDay: utcDay(0),
      eventRows: errorEvents,
      pairRows: errorPairs,
      nowMs: Date.UTC(2026, 11, 16, 3, 0, 0),
    }),
    [],
  );

  const smallEffectEvents: DailyEventRow[] = [];
  const smallEffectPairs: DailyPairRow[] = [];
  appendSeries(smallEffectEvents, smallEffectPairs, -17, [
    ...Array.from({ length: 14 }, () => ({ na: 120, nb: 96, cab: 96 })),
    ...Array.from({ length: 4 }, () => ({ na: 120, nb: 90, cab: 90 })),
  ]);
  assertEquals(
    detectConversionDrops({
      projectId: "proj_small",
      targetDay: utcDay(0),
      eventRows: smallEffectEvents,
      pairRows: smallEffectPairs,
      nowMs: Date.UTC(2026, 11, 16, 3, 0, 0),
    }),
    [],
  );

  const reverseEvents: DailyEventRow[] = [];
  const reversePairs: DailyPairRow[] = [];
  appendSeries(
    reverseEvents,
    reversePairs,
    -17,
    [
      ...Array.from({ length: 14 }, () => ({ na: 50, nb: 90, cab: 45 })),
      ...Array.from({ length: 4 }, () => ({ na: 50, nb: 90, cab: 15 })),
    ],
    "Checkout Completed",
    "Page View",
  );
  const reverseResults = detectConversionDrops({
    projectId: "proj_rev",
    targetDay: utcDay(0),
    eventRows: reverseEvents,
    pairRows: reversePairs,
    nowMs: Date.UTC(2026, 11, 16, 3, 0, 0),
  });
  assertEquals(reverseResults.map(({ eventName }) => eventName), [
    "Page View → Checkout Completed",
  ]);

  const dedupEvents: DailyEventRow[] = [];
  const dedupPairs: DailyPairRow[] = [];
  Array.from({ length: 18 }, (_, i) => {
    const day = utcDay(-17 + i);
    const isDrop = i >= 14;
    dedupEvents.push(
      { day, eventName: "Tight Upstream", userCount: 80 },
      { day, eventName: "Loose Upstream", userCount: 95 },
      { day, eventName: "Target Event", userCount: isDrop ? 30 : 72 },
    );
    dedupPairs.push(
      {
        day,
        eventA: "Target Event",
        eventB: "Tight Upstream",
        userCount: isDrop ? 28 : 68,
      },
      {
        day,
        eventA: "Loose Upstream",
        eventB: "Target Event",
        userCount: isDrop ? 28 : 57,
      },
    );
  });
  const dedupResults = detectConversionDrops({
    projectId: "proj_dedup",
    targetDay: utcDay(0),
    eventRows: dedupEvents,
    pairRows: dedupPairs,
    nowMs: Date.UTC(2026, 11, 16, 3, 0, 0),
  });
  assertEquals(dedupResults.map(({ eventName }) => eventName), [
    "Tight Upstream → Target Event",
  ]);
});

Deno.test("checkProjectConversionDrops — rolls up user_counts into Turso daily tables, stores anomaly, and applies 48h cooldown", async () => {
  const projectId = `test_conv_drop_proj_${crypto.randomUUID().slice(0, 8)}`;
  await cleanupTestProject(projectId);
  try {
    const statements = Array.from({ length: 19 }, (_, i) => {
      const day = utcDay(-17 + i);
      const bucket = `${day}T12`;
      const isDrop = i >= 14;
      const numA = 80;
      const numB = isDrop ? 32 : 68;
      const now = Date.UTC(2026, 11, 15, 0, 0, 0);
      const userPlaceholders = [
        ...Array.from({ length: numA }, (_, u) => ({
          event: "Chat Message",
          user: `user_${u}`,
        })),
        ...Array.from({ length: numB }, (_, u) => ({
          event: "Performed Search",
          user: `user_${u}`,
        })),
      ];
      return {
        sql:
          `INSERT INTO user_counts (project_id, event_name, bucket, user_id, count, created_at) VALUES ${
            userPlaceholders.map(() => "(?, ?, ?, ?, 1, ?)").join(", ")
          };`,
        args: userPlaceholders.flatMap(({ event, user }) => [
          projectId,
          event,
          bucket,
          user,
          now,
        ]),
      };
    });
    await getTurso().batch(statements, "write");

    const day0 = utcDay(0);
    const firstRun: Anomaly[] = await checkProjectConversionDrops(
      projectId,
      day0,
      Date.UTC(2026, 11, 16, 3, 0, 0),
    );
    assertEquals(firstRun.length, 1);
    assertEquals(firstRun[0].eventName, "Chat Message → Performed Search");
    assertEquals(firstRun[0].metric, "conversionDrop");

    const eventRollupRes = await getTurso().execute({
      sql:
        "SELECT COUNT(*) AS cnt FROM daily_event_users WHERE project_id = ?;",
      args: [projectId],
    });
    assertEquals(Number(eventRollupRes.rows[0].cnt) >= 36, true);

    const pairRollupRes = await getTurso().execute({
      sql: "SELECT COUNT(*) AS cnt FROM daily_pair_users WHERE project_id = ?;",
      args: [projectId],
    });
    assertEquals(Number(pairRollupRes.rows[0].cnt) >= 18, true);

    const secondRun = await checkProjectConversionDrops(
      projectId,
      utcDay(1),
      Date.UTC(2026, 11, 17, 3, 0, 0),
    );
    assertEquals(secondRun, []);
  } finally {
    await cleanupTestProject(projectId);
  }
});
