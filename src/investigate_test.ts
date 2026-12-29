import { assertEquals, assertStringIncludes } from "@std/assert";
import { pipe } from "gamla";
import type { Anomaly } from "./anomaly.ts";
import { injectProjectLookup, injectVerifyUserToken } from "./db.ts";
import type { AlertFeedbackRecord } from "./feedback.ts";
import { createAlertFeedbackTokens } from "./feedback.ts";
import {
  getProjectGithubConfig,
  handleProjectGithubRequest,
  normalizeGithubRepo,
} from "./github.ts";
import {
  buildAgentPrompt,
  buildIssueTitle,
  handleInvestigate,
  handleInvestigatePost,
  parseAnomalies,
  renderNotFoundHtml,
  renderTokenFormHtml,
} from "./investigate.ts";
import { httpHandler } from "./server.ts";
import { getTurso, initTursoSchema } from "./turso.ts";

await initTursoSchema();

const testProjectId = "test_investigate_proj";

const sampleAnomaly: Anomaly = {
  projectId: testProjectId,
  eventName: "payment_failed",
  bucket: "2026-06-01T12",
  expected: 2.5,
  actual: 15,
  zScore: 4.8,
  metric: "totalCount",
  detectedAt: "2026-06-01T12:30:00Z",
  trend: "rising",
};

const secondAnomaly: Anomaly = {
  ...sampleAnomaly,
  eventName: "checkout_timeout",
  bucket: "2026-06-01T13",
};

const sampleCounts = {
  payment_failed: [
    { bucket: "2026-06-01T10", count: 2 },
    { bucket: "2026-06-01T11", count: 3 },
    { bucket: "2026-06-01T12", count: 15 },
  ],
  checkout_timeout: [
    { bucket: "2026-06-01T12", count: 1 },
    { bucket: "2026-06-01T13", count: 12 },
  ],
};

const sampleRecord: AlertFeedbackRecord = {
  token: "tok-123",
  projectId: testProjectId,
  eventName: "payment_failed",
  bucket: "2026-06-01T12",
  metric: "totalCount",
  userId: "_",
  expected: 2.5,
  actual: 15,
  zScore: 4.8,
  anomaliesJson: JSON.stringify([sampleAnomaly]),
  historyJson: JSON.stringify({
    counts: [2, 3, 15],
    buckets: sampleCounts.payment_failed,
  }),
  statsJson: JSON.stringify([
    { type: "totalCount", mean: 3, m2: 12, n: 20, lastBucket: "2026-06-01T12" },
  ]),
  rating: null,
  feedbackAt: null,
  createdAt: Date.now(),
};

const cleanupTestData = async () => {
  const res = await getTurso().execute({
    sql: "SELECT token FROM alert_feedback WHERE project_id = ?;",
    args: [testProjectId],
  });
  await Promise.all(
    res.rows.map((row) =>
      getTurso().execute({
        sql: "DELETE FROM alert_github_issues WHERE token = ?;",
        args: [String(row.token)],
      })
    ),
  );
  await getTurso().batch(
    [
      {
        sql: "DELETE FROM alert_feedback WHERE project_id = ?;",
        args: [testProjectId],
      },
      {
        sql: "DELETE FROM project_github WHERE project_id = ?;",
        args: [testProjectId],
      },
    ],
    "write",
  );
};

type CapturedFetch = {
  url: string;
  method: string;
  auth: string;
  body: string;
};

const requestUrl = (input: string | URL | Request): string =>
  input instanceof URL
    ? input.toString()
    : input instanceof Request
    ? input.url
    : input;

const withGithubMock = async <T>(
  responder: (req: CapturedFetch) => Response,
  fn: (calls: CapturedFetch[]) => Promise<T>,
): Promise<T> => {
  const original = globalThis.fetch;
  const calls: CapturedFetch[] = [];
  const mock: typeof fetch = (input, init) => {
    const url = requestUrl(input);
    if (!url.startsWith("https://api.github.com/")) {
      return original(input, init);
    }
    const captured: CapturedFetch = {
      url,
      method: init?.method ?? "GET",
      auth: new Headers(init?.headers).get("authorization") ?? "",
      body: init?.body ? String(init.body) : "",
    };
    calls.push(captured);
    return Promise.resolve(responder(captured));
  };
  globalThis.fetch = mock;
  try {
    return await fn(calls);
  } finally {
    globalThis.fetch = original;
  }
};

Deno.test("normalizeGithubRepo accepts owner/repo and GitHub URLs and rejects invalid values", () => {
  assertEquals(normalizeGithubRepo("acme/payments"), "acme/payments");
  assertEquals(
    normalizeGithubRepo("  https://github.com/acme/payments.service/  "),
    "acme/payments.service",
  );
  assertEquals(
    normalizeGithubRepo("https://github.com/acme/payments.git"),
    "acme/payments",
  );
  assertEquals(normalizeGithubRepo("not-a-repo"), "");
  assertEquals(
    normalizeGithubRepo("https://github.com/acme/payments/issues"),
    "",
  );
});

Deno.test("buildIssueTitle and buildAgentPrompt render clean GitHub Markdown with collapsible history and stats", () => {
  assertEquals(
    buildIssueTitle(sampleRecord),
    "[Anomalisa] Spike in payment_failed: 15 vs 2.5 expected (Mon Jun 1, 12pm–1pm UTC)",
  );
  const body = buildAgentPrompt(sampleRecord, "payments");
  assertEquals(body.includes("Investigate this Anomalisa anomaly"), false);
  assertEquals(body.includes("User: (none)"), false);
  assertEquals(body.includes('[{"type":'), false);
  assertStringIncludes(
    body,
    "**Spike** in `payment_failed` during **Mon Jun 1, 12pm–1pm UTC** — **15** vs **2.5** expected (**6×**, z-score `4.8`).",
  );
  assertStringIncludes(body, "> rising");
  assertStringIncludes(body, "### Signals");
  assertStringIncludes(
    body,
    "| Signal | Direction | Actual | Expected | Change | Z-score |",
  );
  assertStringIncludes(
    body,
    "| Total Count | ▲ Spike | **15** | 2.5 | 6× | `4.8` |",
  );
  assertStringIncludes(body, "### Recent Activity (30h)");
  assertStringIncludes(body, "<details>\n<summary>Recent non-zero buckets (3");
  assertStringIncludes(body, "| `2026-06-01T12` ← anomaly | **15** |");
  assertStringIncludes(body, "<details>\n<summary>Baseline stats (1 series)");
  assertStringIncludes(
    body,
    "| `totalCount` | 3 | 0.79 | 20 | `2026-06-01T12` |",
  );
  assertStringIncludes(body, "### Investigation");
  assertStringIncludes(
    body,
    "- [ ] Find where `payment_failed` is emitted and check recent deploys or config changes on that path.",
  );
  assertStringIncludes(
    body,
    "<sub>Opened by [Anomalisa](https://anomalisa.uriv.me) · Project: **payments** (`test_investigate_proj`) · Bucket `2026-06-01T12` · Detected `2026-06-01T12:30:00Z`</sub>",
  );
});

Deno.test("buildIssueTitle and buildAgentPrompt format user spikes, drops, capped z-scores, sorted byHour stats, and special characters", () => {
  const userSpikeAnomaly: Anomaly = {
    projectId: testProjectId,
    eventName: "Mutable Remote Prompt Detected",
    bucket: "2026-12-04T06",
    expected: 0.46,
    actual: 6,
    zScore: 4.09,
    metric: "userSpike",
    userId: "f0a6265b-26ad-40c2-800f-07c8187e2339",
    detectedAt: "2026-12-04T06:58:22.081Z",
    trend: "📈 Recurring growth trend (2 alerts in the last 24h)",
  };
  const userSpikeRecord: AlertFeedbackRecord = {
    ...sampleRecord,
    eventName: userSpikeAnomaly.eventName,
    bucket: userSpikeAnomaly.bucket,
    metric: "userSpike",
    userId: userSpikeAnomaly.userId ?? "_",
    expected: userSpikeAnomaly.expected,
    actual: userSpikeAnomaly.actual,
    zScore: userSpikeAnomaly.zScore,
    anomaliesJson: JSON.stringify([userSpikeAnomaly]),
    historyJson: JSON.stringify({
      counts: [5, 7, 2, 1, 6],
      buckets: [
        { bucket: "2026-12-03T06", count: 5 },
        { bucket: "2026-12-03T07", count: 7 },
        { bucket: "2026-12-03T17", count: 2 },
        { bucket: "2026-12-04T05", count: 1 },
        { bucket: "2026-12-04T06", count: 6 },
      ],
    }),
    statsJson: JSON.stringify([
      {
        type: "byHour:10",
        mean: 0.715231,
        m2: 14.58009,
        n: 9.96343,
        lastBucket: "2026-11-23T10",
      },
      {
        type: "byHour:2",
        mean: 0,
        m2: 0,
        n: 10.76416,
        lastBucket: "2026-11-23T02",
      },
      {
        type: "byHour:6",
        mean: 1.893292,
        m2: 40.886413,
        n: 9.963432,
        lastBucket: "2026-11-23T06",
      },
      {
        type: "total",
        mean: 0.464137,
        m2: 89.748997,
        n: 49.825308,
        lastBucket: "2026-12-04T06",
      },
      {
        type: "perUser",
        mean: 0.463971,
        m2: 89.59721,
        n: 49.832226,
        lastBucket: "2026-12-04T06",
      },
    ]),
  };

  assertEquals(
    buildIssueTitle(userSpikeRecord),
    "[Anomalisa] User spike in Mutable Remote Prompt Detected: 6 vs 0.46 expected (Fri Dec 4, 6am–7am UTC)",
  );
  const userBody = buildAgentPrompt(userSpikeRecord, "prompt2bot");
  assertStringIncludes(
    userBody,
    "| Signal | Direction | Actual | Expected | Change | Z-score | User |",
  );
  assertStringIncludes(
    userBody,
    "| User Spike | ▲ Spike | **6** | 0.46 | 13× | `4.09` | `f0a6265b-26ad-40c2-800f-07c8187e2339` |",
  );
  assertStringIncludes(
    userBody,
    "Inspect activity for user `f0a6265b-26ad-40c2-800f-07c8187e2339` around `2026-12-04T06`",
  );
  assertStringIncludes(userBody, "`byHour:6` baseline: `1.89 ± 2.14`");
  assertStringIncludes(userBody, "| `byHour:6` ← anomaly hour | 1.89 | 2.14 |");
  assertStringIncludes(userBody, "Detected `2026-12-04T06:58:22Z`");
  assertEquals(
    userBody.indexOf("| `total` |") < userBody.indexOf("| `perUser` |"),
    true,
  );
  assertEquals(
    userBody.indexOf("| `byHour:2` |") < userBody.indexOf("| `byHour:6`"),
    true,
  );
  assertEquals(
    userBody.indexOf("| `byHour:6`") < userBody.indexOf("| `byHour:10` |"),
    true,
  );

  const dropRecord: AlertFeedbackRecord = {
    ...sampleRecord,
    eventName: "search|performed `v2`",
    metric: "percentageDrop",
    expected: 38.5,
    actual: 0,
    zScore: 999,
    anomaliesJson: JSON.stringify([
      {
        ...sampleAnomaly,
        eventName: "search|performed `v2`",
        metric: "percentageDrop",
        expected: 38.5,
        actual: 0,
        zScore: 999,
        trend: undefined,
      },
    ]),
    historyJson: JSON.stringify({ counts: [], buckets: [] }),
    statsJson: null,
  };
  assertEquals(
    buildIssueTitle(dropRecord),
    "[Anomalisa] Drop in search|performed `v2`: 0 vs 38.5 expected (Mon Jun 1, 12pm–1pm UTC)",
  );
  const dropBody = buildAgentPrompt(dropRecord, "search");
  assertStringIncludes(dropBody, "`` search|performed `v2` ``");
  assertStringIncludes(
    dropBody,
    "| Percentage Drop | ▼ Drop | **0** | 38.5 | -100% | `∞` |",
  );
  assertStringIncludes(
    dropBody,
    "Verify the emitter, ingestion pipeline, and upstream dependencies aren't down or silently failing.",
  );
  assertEquals(dropBody.includes("Recent Activity"), false);
  assertEquals(dropBody.includes("Baseline stats"), false);

  const convAnomaly: Anomaly = {
    projectId: testProjectId,
    eventName: "Chat Message → Performed Search",
    bucket: "2026-12-15T23",
    expected: 80.4,
    actual: 70.4,
    zScore: 3.02,
    metric: "conversionDrop",
    detectedAt: "2026-12-16T03:00:00Z",
    trend:
      "4d conversion drop (Dec 12–15 vs Nov 28–Dec 11): 295/419 user-days (73.8/d of 104.8/d, 380 users) vs 962/1196 baseline (68.7/d of 85.4/d, 1032 users) · downstream also affected: Got Video Result",
  };
  assertEquals(parseAnomalies(JSON.stringify([convAnomaly])).length, 1);
  const convRecord: AlertFeedbackRecord = {
    ...sampleRecord,
    eventName: convAnomaly.eventName,
    bucket: convAnomaly.bucket,
    metric: "conversionDrop",
    expected: 80.4,
    actual: 70.4,
    zScore: 3.02,
    anomaliesJson: JSON.stringify([convAnomaly]),
    historyJson: JSON.stringify({ counts: [], buckets: [] }),
    statsJson: null,
  };
  assertEquals(
    buildIssueTitle(convRecord),
    "[Anomalisa] Conversion drop in Chat Message → Performed Search: 70.4% vs 80.4% expected (Dec 12–15 UTC (4d))",
  );
  const convBody = buildAgentPrompt(convRecord, "find-scene");
  assertStringIncludes(convBody, "during **Dec 12–15 UTC (4d)**");
  assertEquals(convBody.includes("11pm–12am UTC"), false);
  assertStringIncludes(convBody, "Bucket `2026-12-15T23`");
  assertStringIncludes(
    convBody,
    "| Conversion Drop | ▼ Drop | **70.4%** | 80.4% | -12% | `3.02` |",
  );
  assertStringIncludes(convBody, "70.4%** vs **80.4%**");
  assertStringIncludes(convBody, "Chat Message");
  assertStringIncludes(convBody, "Performed Search");
});

Deno.test("renderTokenFormHtml renders token input and escapes untrusted fields", () => {
  const html = renderTokenFormHtml({
    record: { ...sampleRecord, eventName: "<script>alert(1)</script>" },
    projectName: "<b>payments</b>",
    githubRepo: 'acme/"bad"',
    error: "<img src=x onerror=alert(1)>",
    repos: [],
  });
  assertEquals(html.includes("<script>alert(1)</script>"), false);
  assertEquals(html.includes("<img src=x"), false);
  assertStringIncludes(html, 'name="githubToken"');
  assertStringIncludes(html, "Save token &amp; create issue");
  assertStringIncludes(html, "&lt;script&gt;alert(1)&lt;/script&gt;");
  assertStringIncludes(html, "&lt;b&gt;payments&lt;/b&gt;");
  assertStringIncludes(html, "&lt;img src=x onerror=alert(1)&gt;");
});

Deno.test("renderNotFoundHtml and handleInvestigate return 404 when alert token is missing or invalid", async () => {
  assertStringIncludes(renderNotFoundHtml(), "Alert Details Not Found");
  const res = await handleInvestigate(
    new URL("https://example.com/investigate?token=non_existent"),
    () => Promise.resolve("payments"),
  );
  assertEquals(res.kind, "html");
  if (res.kind === "html") {
    assertEquals(res.status, 404);
    assertStringIncludes(res.html, "Alert Details Not Found");
  }
});

Deno.test("missing GitHub token flow prompts for token, saves it for project, creates issue, and reuses it on next alert", async () => {
  await cleanupTestData();
  try {
    const tokens = await createAlertFeedbackTokens(
      [sampleAnomaly, secondAnomaly],
      sampleCounts,
    );
    const token1 = tokens[`${sampleAnomaly.eventName}|${sampleAnomaly.bucket}`];
    const token2 = tokens[`${secondAnomaly.eventName}|${secondAnomaly.bucket}`];

    const getMissing = await handleInvestigate(
      new URL(`https://example.com/investigate?token=${token1}`),
      () => Promise.resolve("payments"),
    );
    assertEquals(getMissing.kind, "html");
    if (getMissing.kind === "html") {
      assertEquals(getMissing.status, 200);
      assertStringIncludes(getMissing.html, "Connect GitHub for payments");
      assertStringIncludes(getMissing.html, 'name="githubToken"');
      assertEquals(getMissing.html.includes("Copy text for agent"), false);
    }

    await withGithubMock(
      ({ url, method }) =>
        method === "GET" && url.includes("/user/repos")
          ? new Response(
            JSON.stringify([{ name: "payments", full_name: "acme/payments" }]),
            { status: 200 },
          )
          : new Response(
            JSON.stringify({
              html_url: "https://github.com/acme/payments/issues/42",
              number: 42,
            }),
            { status: 201 },
          ),
      async (calls) => {
        const postBody = new URLSearchParams({
          token: token1,
          githubToken: "github_pat_secret123",
          githubRepo: "",
        }).toString();
        const created = await handleInvestigatePost(
          postBody,
          () => Promise.resolve("payments"),
        );
        assertEquals(created, {
          kind: "redirect",
          location: "https://github.com/acme/payments/issues/42",
        });
        assertEquals(calls.length, 2);
        assertEquals(calls[0].auth, "Bearer github_pat_secret123");
        assertEquals(
          calls[1].url,
          "https://api.github.com/repos/acme/payments/issues",
        );
        const issuePayload = JSON.parse(calls[1].body);
        assertStringIncludes(
          issuePayload.title,
          "[Anomalisa] Spike in payment_failed",
        );
        assertStringIncludes(issuePayload.body, "Project: **payments**");

        const savedConfig = await getProjectGithubConfig(testProjectId);
        assertEquals(savedConfig, {
          projectId: testProjectId,
          githubToken: "github_pat_secret123",
          githubRepo: "acme/payments",
        });

        const repeatGet = await handleInvestigate(
          new URL(`https://example.com/investigate?token=${token1}`),
          () => Promise.resolve("payments"),
        );
        assertEquals(repeatGet, {
          kind: "redirect",
          location: "https://github.com/acme/payments/issues/42",
        });
        assertEquals(calls.length, 2);
      },
    );

    const getConfigured = await handleInvestigate(
      new URL(`https://example.com/investigate?token=${token2}`),
      () => Promise.resolve("payments"),
    );
    assertEquals(getConfigured.kind, "html");
    if (getConfigured.kind === "html") {
      assertEquals(getConfigured.status, 200);
      assertStringIncludes(getConfigured.html, 'id="auto-create-form"');
      assertStringIncludes(getConfigured.html, "acme/payments");
    }

    await withGithubMock(
      () =>
        new Response(
          JSON.stringify({
            html_url: "https://github.com/acme/payments/issues/43",
            number: 43,
          }),
          { status: 201 },
        ),
      async (calls) => {
        const autoCreated = await handleInvestigatePost(
          new URLSearchParams({ token: token2 }).toString(),
          () => Promise.resolve("payments"),
        );
        assertEquals(autoCreated, {
          kind: "redirect",
          location: "https://github.com/acme/payments/issues/43",
        });
        assertEquals(calls.length, 1);
        assertEquals(calls[0].auth, "Bearer github_pat_secret123");
      },
    );
  } finally {
    await cleanupTestData();
  }
});

Deno.test("handleInvestigatePost prompts for repo selection when token sees multiple non-matching repos and recovers from revoked token", async () => {
  await cleanupTestData();
  try {
    const tokens = await createAlertFeedbackTokens(
      [sampleAnomaly],
      sampleCounts,
    );
    const token = tokens[`${sampleAnomaly.eventName}|${sampleAnomaly.bucket}`];

    await withGithubMock(
      () =>
        new Response(
          JSON.stringify([
            { name: "alpha", full_name: "acme/alpha" },
            { name: "beta", full_name: "acme/beta" },
          ]),
          { status: 200 },
        ),
      async () => {
        const ambiguous = await handleInvestigatePost(
          new URLSearchParams({
            token,
            githubToken: "ghp_multi",
            githubRepo: "",
          }).toString(),
          () => Promise.resolve("unmatched-name"),
        );
        assertEquals(ambiguous.kind, "html");
        if (ambiguous.kind === "html") {
          assertEquals(ambiguous.status, 400);
          assertStringIncludes(ambiguous.html, "Multiple repositories");
          assertStringIncludes(ambiguous.html, '<option value="acme/alpha">');
          assertStringIncludes(ambiguous.html, '<option value="acme/beta">');
        }
      },
    );

    await withGithubMock(
      () =>
        new Response(JSON.stringify({ message: "Bad credentials" }), {
          status: 401,
        }),
      async () => {
        const unauthorized = await handleInvestigatePost(
          new URLSearchParams({
            token,
            githubToken: "ghp_expired",
            githubRepo: "acme/alpha",
          }).toString(),
          () => Promise.resolve("alpha"),
        );
        assertEquals(unauthorized.kind, "html");
        if (unauthorized.kind === "html") {
          assertEquals(unauthorized.status, 400);
          assertStringIncludes(
            unauthorized.html,
            "GitHub token is invalid or expired.",
          );
          assertStringIncludes(unauthorized.html, 'value="acme/alpha"');
        }
      },
    );
  } finally {
    await cleanupTestData();
  }
});

Deno.test("handleProjectGithubRequest requires verified owner auth and supports get, set, and delete", async () => {
  await cleanupTestData();
  const sampleProject = {
    id: testProjectId,
    name: "payments",
    token: "proj-secret",
    owner: { id: "owner-user-1", email: "owner@example.com" },
  };
  const githubRequest = (body: string, bearer?: string) =>
    new Request("https://anomalisa.uriv.me/project-github", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
      body,
    });

  try {
    await pipe(
      injectProjectLookup((tok) =>
        Promise.resolve(tok === sampleProject.token ? sampleProject : null)
      ),
      injectVerifyUserToken((tok) =>
        Promise.resolve(
          tok === "owner-bearer"
            ? sampleProject.owner
            : tok === "attacker-bearer"
            ? { id: "attacker-user-2", email: "attacker@example.com" }
            : null,
        )
      ),
    )(async () => {
      const getBody = JSON.stringify({
        token: sampleProject.token,
        action: "get",
      });
      const initial = await handleProjectGithubRequest(
        githubRequest(getBody, "owner-bearer"),
        getBody,
      );
      assertEquals(initial, {
        status: 200,
        body: { configured: false, githubRepo: "" },
      });

      await withGithubMock(
        () =>
          new Response(JSON.stringify({ full_name: "acme/payments" }), {
            status: 200,
          }),
        async () => {
          const setBody = JSON.stringify({
            token: sampleProject.token,
            action: "set",
            githubToken: "github_pat_abc",
            githubRepo: "https://github.com/acme/payments",
          });
          const saved = await handleProjectGithubRequest(
            githubRequest(setBody, "owner-bearer"),
            setBody,
          );
          assertEquals(saved, {
            status: 200,
            body: { ok: true, configured: true, githubRepo: "acme/payments" },
          });
        },
      );

      await withGithubMock(
        () =>
          new Response(
            JSON.stringify([
              { name: "secret-repo", full_name: "acme/secret-repo" },
              { name: "other-private", full_name: "acme/other-private" },
            ]),
            { status: 200 },
          ),
        async (calls) => {
          const enumPayload = JSON.stringify({
            token: sampleProject.token,
            action: "set",
            githubRepo: "",
          });

          const unauthEnum = await httpHandler(githubRequest(enumPayload));
          assertEquals(unauthEnum.status, 401);
          assertEquals(await unauthEnum.json(), { error: "Unauthorized" });

          const unauthGet = await httpHandler(githubRequest(getBody));
          assertEquals(unauthGet.status, 401);

          const unauthDelete = await httpHandler(
            githubRequest(
              JSON.stringify({ token: sampleProject.token, action: "delete" }),
            ),
          );
          assertEquals(unauthDelete.status, 401);

          const attackerEnum = await httpHandler(
            githubRequest(enumPayload, "attacker-bearer"),
          );
          assertEquals(attackerEnum.status, 403);
          assertEquals(await attackerEnum.json(), { error: "Forbidden" });

          const attackerGet = await httpHandler(
            githubRequest(getBody, "attacker-bearer"),
          );
          assertEquals(attackerGet.status, 403);

          const attackerDelete = await httpHandler(
            githubRequest(
              JSON.stringify({ token: sampleProject.token, action: "delete" }),
              "attacker-bearer",
            ),
          );
          assertEquals(attackerDelete.status, 403);

          assertEquals(calls.length, 0);
        },
      );

      const afterSet = await handleProjectGithubRequest(
        githubRequest(getBody, "owner-bearer"),
        getBody,
      );
      assertEquals(afterSet, {
        status: 200,
        body: { configured: true, githubRepo: "acme/payments" },
      });

      const deleteBody = JSON.stringify({
        token: sampleProject.token,
        action: "delete",
      });
      const deleted = await handleProjectGithubRequest(
        githubRequest(deleteBody, "owner-bearer"),
        deleteBody,
      );
      assertEquals(deleted, {
        status: 200,
        body: { ok: true, configured: false, githubRepo: "" },
      });
    })();
  } finally {
    await cleanupTestData();
  }
});
