import { assertEquals } from "@std/assert";
import { pipe } from "gamla";
import { injectAnalyticsFetch } from "./analytics.ts";
import { injectProjectLookup, injectVerifyUserToken } from "./db.ts";
import { injectEmailFetch } from "./email.ts";
import { httpHandler } from "./server.ts";
import { getTurso, initTursoSchema } from "./turso.ts";

await initTursoSchema();

const testProjectId = "test_analytics_project_001";
const testUserId = "test_analytics_user_001";
const testEmail = "analytics-test@example.com";
const testToken = "tok-analytics-test-001";

const sampleProject = {
  id: testProjectId,
  name: "Analytics Test App",
  token: testToken,
  owner: { id: testUserId, email: testEmail },
};

const stubProjectLookup = (token: string) =>
  Promise.resolve(token === testToken ? sampleProject : null);

const noopFetch = (): Promise<Response> =>
  Promise.resolve(new Response("OK", { status: 200 }));

const makeAnalyticsRecorder =
  (captured: string[]) =>
  (_url: string, init?: RequestInit): Promise<Response> => {
    const parsed = JSON.parse(init?.body ? String(init.body) : "{}");
    captured.push(String(parsed.event ?? ""));
    return Promise.resolve(new Response("OK", { status: 200 }));
  };

const postSendEvent = (eventName: string) =>
  httpHandler(
    new Request("https://anomalisa.uriv.me/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        endpoint: "sendEvent",
        payload: { token: testToken, eventName },
      }),
    }),
  );

const cleanupAnalyticsTestData = () =>
  getTurso().batch(
    [
      {
        sql: "DELETE FROM counts WHERE project_id = ?;",
        args: [testProjectId],
      },
      { sql: "DELETE FROM stats WHERE project_id = ?;", args: [testProjectId] },
      {
        sql: "DELETE FROM anomalies WHERE project_id = ?;",
        args: [testProjectId],
      },
      {
        sql: "DELETE FROM outgoing_alerts WHERE project_id = ?;",
        args: [testProjectId],
      },
      {
        sql: "DELETE FROM monthly_usage WHERE user_id = ?;",
        args: [testUserId],
      },
      {
        sql: "DELETE FROM admin_notifications WHERE key IN (?, ?);",
        args: [`first_event:${testProjectId}`, `signup:${testEmail}`],
      },
    ],
    "write",
  );

Deno.test("sendEvent does not capture per-event PostHog send_event", async () => {
  await cleanupAnalyticsTestData();
  const captured: string[] = [];
  try {
    await injectProjectLookup(stubProjectLookup)(() =>
      injectEmailFetch(noopFetch)(() =>
        injectAnalyticsFetch(makeAnalyticsRecorder(captured))(async () => {
          const first = await postSendEvent("ping");
          assertEquals(first.status, 200);
          assertEquals(
            captured.toSorted(),
            ["first_event_received", "user_signup"],
          );

          captured.length = 0;
          const second = await postSendEvent("ping");
          assertEquals(second.status, 200);
          assertEquals(captured, []);
        })()
      )()
    )();
  } finally {
    await cleanupAnalyticsTestData();
  }
});

Deno.test("public ingest token works for sendEvent/sendEvents while getAnomalies, getEventCounts, and /notify-signup require verified owner auth", async () => {
  await cleanupAnalyticsTestData();
  const capturedEmails: { subject: string }[] = [];
  const postRpc = (
    endpoint: string,
    payload: Record<string, unknown>,
    bearer?: string,
  ) =>
    httpHandler(
      new Request("https://anomalisa.uriv.me/", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
        },
        body: JSON.stringify({ endpoint, payload }),
      }),
    );

  try {
    await pipe(
      injectProjectLookup(stubProjectLookup),
      injectVerifyUserToken((token) =>
        Promise.resolve(
          token === "owner-token"
            ? sampleProject.owner
            : token === "other-token"
            ? { id: "other_user_id", email: "other@example.com" }
            : null,
        )
      ),
      injectEmailFetch((_url, init) => {
        const parsed = JSON.parse(init?.body ? String(init.body) : "{}");
        capturedEmails.push({ subject: String(parsed.subject ?? "") });
        return Promise.resolve(new Response("OK", { status: 200 }));
      }),
      injectAnalyticsFetch(noopFetch),
    )(async () => {
      const ingestSingle = await postRpc("sendEvent", {
        token: testToken,
        eventName: "browser_error",
      });
      assertEquals(ingestSingle.status, 200);

      const ingestBatch = await postRpc("sendEvents", {
        token: testToken,
        events: [{ eventName: "browser_error", count: 2 }],
      });
      assertEquals(ingestBatch.status, 200);

      const unauthCounts = await postRpc("getEventCounts", {
        token: testToken,
      });
      assertEquals(unauthCounts.status, 401);
      assertEquals(await unauthCounts.json(), { error: "Unauthorized" });

      const otherCounts = await postRpc(
        "getEventCounts",
        { token: testToken },
        "other-token",
      );
      assertEquals(otherCounts.status, 403);
      assertEquals(await otherCounts.json(), { error: "Forbidden" });

      const ownerCounts = await postRpc(
        "getEventCounts",
        { token: testToken },
        "owner-token",
      );
      assertEquals(ownerCounts.status, 200);
      const countsBody = await ownerCounts.json();
      assertEquals(countsBody.events.browser_error?.[0]?.count, 3);

      const unauthAnomalies = await postRpc("getAnomalies", {
        token: testToken,
      });
      assertEquals(unauthAnomalies.status, 401);

      const otherAnomalies = await postRpc(
        "getAnomalies",
        { token: testToken },
        "other-token",
      );
      assertEquals(otherAnomalies.status, 403);

      const ownerAnomalies = await postRpc(
        "getAnomalies",
        { token: testToken },
        "owner-token",
      );
      assertEquals(ownerAnomalies.status, 200);
      assertEquals(
        Array.isArray((await ownerAnomalies.json()).anomalies),
        true,
      );

      const emailsBeforeSignup = capturedEmails.length;
      const unauthSignup = await httpHandler(
        new Request("https://anomalisa.uriv.me/notify-signup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "spoofed@evil.com" }),
        }),
      );
      assertEquals(unauthSignup.status, 401);
      assertEquals(capturedEmails.length, emailsBeforeSignup);

      const authedSignup = await httpHandler(
        new Request("https://anomalisa.uriv.me/notify-signup", {
          method: "POST",
          headers: {
            Authorization: "Bearer owner-token",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ email: "spoofed@evil.com" }),
        }),
      );
      assertEquals(authedSignup.status, 200);
      assertEquals(await authedSignup.json(), { ok: true });
      assertEquals(
        capturedEmails.some((e) => e.subject.includes("spoofed@evil.com")),
        false,
      );
    })();
  } finally {
    await cleanupAnalyticsTestData();
  }
});
