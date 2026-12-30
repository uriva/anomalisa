import { assertEquals, assertStringIncludes } from "@std/assert";
import { pipe } from "gamla";
import {
  type AnalyticsProperties,
  injectCaptureServerEvent,
} from "./analytics.ts";
import { injectProjectLookup, injectVerifyUserToken } from "./db.ts";
import { injectEmailFetch, sendTestAnomalyAlert } from "./email.ts";
import { httpHandler } from "./server.ts";
import { handleTestAnomalyRequest } from "./testAnomaly.ts";

type CapturedAnalytics = {
  distinctId: string;
  event: string;
  properties: AnalyticsProperties;
};

const makeAnalyticsRecorder = (events: CapturedAnalytics[]) =>
(
  distinctId: string,
  event: string,
  properties?: AnalyticsProperties,
): Promise<void> => {
  events.push({ distinctId, event, properties: properties ?? {} });
  return Promise.resolve();
};

type CapturedEmail = {
  url: string;
  auth: string;
  to: string[];
  subject: string;
  html: string;
  text: string;
};

const makeEmailRecorder =
  (captured: CapturedEmail[]) =>
  (url: string, init?: RequestInit): Promise<Response> => {
    const parsed = JSON.parse(init?.body ? String(init.body) : "{}");
    captured.push({
      url,
      auth: new Headers(init?.headers).get("authorization") ?? "",
      to: parsed.to ?? [],
      subject: parsed.subject ?? "",
      html: parsed.html ?? "",
      text: parsed.text ?? "",
    });
    return Promise.resolve(new Response("OK", { status: 200 }));
  };

const failingEmailFetch = (): Promise<Response> =>
  Promise.resolve(new Response("Unauthorized", { status: 401 }));

const sampleProject = {
  id: "proj-1",
  name: "Demo App",
  token: "tok-valid-123",
  owner: { id: "user-1", email: "owner@example.com" },
};

const ownerBearer = "owner-bearer-token";
const otherBearer = "other-bearer-token";

const stubProjectLookup = (token: string) =>
  Promise.resolve(token === sampleProject.token ? sampleProject : null);

const stubVerifyUser = (token: string) =>
  Promise.resolve(
    token === ownerBearer
      ? sampleProject.owner
      : token === otherBearer
      ? { id: "user-2", email: "other@example.com" }
      : null,
  );

const makePostRequest = (path: string, body: string, bearer?: string) =>
  new Request(`https://anomalisa.uriv.me${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
    },
    body,
  });

const postJson = (path: string, body: string, bearer?: string) =>
  httpHandler(makePostRequest(path, body, bearer));

Deno.test("sendTestAnomalyAlert sends sample alert email without touching Turso", async () => {
  const captured: CapturedEmail[] = [];
  await injectEmailFetch(makeEmailRecorder(captured))(async () => {
    await sendTestAnomalyAlert("dev@example.com", "Demo App", "proj-1");
  })();
  assertEquals(captured.length, 1);
  assertEquals(captured[0].to, ["dev@example.com"]);
  assertStringIncludes(captured[0].subject, "[Test]");
  assertStringIncludes(captured[0].subject, "[Demo App]");
  assertStringIncludes(captured[0].subject, "checkout_error");
  assertStringIncludes(captured[0].html, "Demo App");
  assertStringIncludes(captured[0].html, "checkout_error");
  assertStringIncludes(captured[0].html, "sparkline");
  assertStringIncludes(captured[0].html, "Sample test alert");
  assertStringIncludes(captured[0].text, "checkout_error");
  assertStringIncludes(captured[0].text, "expected 12, got 48");
});

Deno.test("handleTestAnomalyRequest rejects unauthenticated, invalid JSON, missing token, and non-owner callers", async () => {
  const captured: CapturedEmail[] = [];
  await pipe(
    injectVerifyUserToken(stubVerifyUser),
    injectProjectLookup(stubProjectLookup),
    injectEmailFetch(makeEmailRecorder(captured)),
  )(async () => {
    const validBody = JSON.stringify({ token: sampleProject.token });
    const unauth = await handleTestAnomalyRequest(
      makePostRequest("/api/test-anomaly", validBody),
      validBody,
    );
    assertEquals(unauth, { status: 401, body: { error: "Unauthorized" } });

    const nonOwner = await handleTestAnomalyRequest(
      makePostRequest("/api/test-anomaly", validBody, otherBearer),
      validBody,
    );
    assertEquals(nonOwner, { status: 403, body: { error: "Forbidden" } });

    const invalidJson = await handleTestAnomalyRequest(
      makePostRequest("/api/test-anomaly", "{bad", ownerBearer),
      "{bad",
    );
    assertEquals(invalidJson, {
      status: 400,
      body: { error: "Invalid request" },
    });

    const emptyTokenBody = JSON.stringify({ token: "" });
    const emptyToken = await handleTestAnomalyRequest(
      makePostRequest("/api/test-anomaly", emptyTokenBody, ownerBearer),
      emptyTokenBody,
    );
    assertEquals(emptyToken, {
      status: 400,
      body: { error: "Invalid request" },
    });

    const wrongTokenBody = JSON.stringify({ token: "wrong-token" });
    const unknownToken = await handleTestAnomalyRequest(
      makePostRequest("/api/test-anomaly", wrongTokenBody, ownerBearer),
      wrongTokenBody,
    );
    assertEquals(unknownToken, { status: 403, body: { error: "Forbidden" } });
  })();
  assertEquals(captured.length, 0);
});

Deno.test("handleTestAnomalyRequest sends email to verified project owner", async () => {
  const captured: CapturedEmail[] = [];
  const analytics: CapturedAnalytics[] = [];
  const body = JSON.stringify({ token: sampleProject.token });
  const res = await pipe(
    injectCaptureServerEvent(makeAnalyticsRecorder(analytics)),
    injectVerifyUserToken(stubVerifyUser),
    injectProjectLookup(stubProjectLookup),
    injectEmailFetch(makeEmailRecorder(captured)),
  )(() =>
    handleTestAnomalyRequest(
      makePostRequest("/api/test-anomaly", body, ownerBearer),
      body,
    )
  )();
  assertEquals(res, {
    status: 200,
    body: { ok: true, sentTo: "owner@example.com" },
  });
  assertEquals(captured.length, 1);
  assertEquals(captured[0].to, ["owner@example.com"]);
  assertEquals(analytics, [{
    distinctId: "owner@example.com",
    event: "test_anomaly_sent",
    properties: { projectId: "proj-1", projectName: "Demo App" },
  }]);
});

Deno.test("handleTestAnomalyRequest returns 500 when email send fails", async () => {
  const analytics: CapturedAnalytics[] = [];
  const body = JSON.stringify({ token: sampleProject.token });
  const res = await pipe(
    injectCaptureServerEvent(makeAnalyticsRecorder(analytics)),
    injectVerifyUserToken(stubVerifyUser),
    injectProjectLookup(stubProjectLookup),
    injectEmailFetch(failingEmailFetch),
  )(() =>
    handleTestAnomalyRequest(
      makePostRequest("/api/test-anomaly", body, ownerBearer),
      body,
    )
  )();
  assertEquals(res.status, 500);
  assertStringIncludes(String(res.body.error), "Email send failed");
  assertEquals(analytics, []);
});

Deno.test("POST /api/test-anomaly and POST / sendTestAnomaly reject public token alone and non-owners without leaking owner.email", async () => {
  const captured: CapturedEmail[] = [];
  const analytics: CapturedAnalytics[] = [];
  await pipe(
    injectCaptureServerEvent(makeAnalyticsRecorder(analytics)),
    injectVerifyUserToken(stubVerifyUser),
    injectProjectLookup(stubProjectLookup),
    injectEmailFetch(makeEmailRecorder(captured)),
  )(async () => {
    const restBody = JSON.stringify({ token: sampleProject.token });
    const rpcBody = JSON.stringify({
      endpoint: "sendTestAnomaly",
      payload: { token: sampleProject.token },
    });

    const unauthRest = await postJson("/api/test-anomaly", restBody);
    assertEquals(unauthRest.status, 401);
    const unauthRestText = await unauthRest.text();
    assertEquals(unauthRestText.includes("owner@example.com"), false);

    const otherRest = await postJson(
      "/api/test-anomaly",
      restBody,
      otherBearer,
    );
    assertEquals(otherRest.status, 403);
    const otherRestText = await otherRest.text();
    assertEquals(otherRestText.includes("owner@example.com"), false);

    const unauthRpc = await postJson("/", rpcBody);
    assertEquals(unauthRpc.status, 401);
    const unauthRpcText = await unauthRpc.text();
    assertEquals(unauthRpcText.includes("owner@example.com"), false);

    const otherRpc = await postJson("/", rpcBody, otherBearer);
    assertEquals(otherRpc.status, 403);
    const otherRpcText = await otherRpc.text();
    assertEquals(otherRpcText.includes("owner@example.com"), false);

    const wrongTokenRest = await postJson(
      "/api/test-anomaly",
      JSON.stringify({ token: "nope" }),
      ownerBearer,
    );
    assertEquals(wrongTokenRest.status, 403);
    assertEquals(await wrongTokenRest.json(), { error: "Forbidden" });

    assertEquals(captured.length, 0);
    assertEquals(analytics, []);

    const ownerRest = await postJson(
      "/api/test-anomaly",
      restBody,
      ownerBearer,
    );
    assertEquals(ownerRest.status, 200);
    assertEquals(await ownerRest.json(), {
      ok: true,
      sentTo: "owner@example.com",
    });

    const ownerRpc = await postJson("/", rpcBody, ownerBearer);
    assertEquals(ownerRpc.status, 200);
    assertEquals(await ownerRpc.json(), {
      ok: true,
      sentTo: "owner@example.com",
    });
    assertEquals(captured.length, 2);
    assertEquals(captured[0].to, ["owner@example.com"]);
    assertEquals(captured[1].to, ["owner@example.com"]);
  })();
});

Deno.test("web/app.html includes Send Test Anomaly button wired to /api/test-anomaly with authHeaders and avoids client double-count", async () => {
  const html = await Deno.readTextFile(
    new URL("../web/app.html", import.meta.url),
  );
  assertStringIncludes(html, "Send Test Anomaly");
  assertStringIncludes(html, "/api/test-anomaly");
  const start = html.indexOf('fetch("/api/test-anomaly"');
  assertStringIncludes(
    html.slice(start, start + 140),
    "headers: authHeaders()",
  );
  assertEquals(
    html.includes('"test_anomaly_sent"'),
    false,
    "test_anomaly_sent must only be captured server-side to avoid PostHog double-counting",
  );
});
