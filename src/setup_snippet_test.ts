import { assertEquals, assertFalse, assertStringIncludes } from "@std/assert";
import { pipe } from "gamla";
import {
  type AnalyticsProperties,
  injectCaptureServerEvent,
} from "./analytics.ts";
import { injectProjectLookup, injectVerifyUserToken } from "./db.ts";
import {
  injectEmailFetch,
  sendSetupSnippetEmail,
  setupSnippetEmailHtml,
  setupSnippetEmailText,
} from "./email.ts";
import { httpHandler } from "./server.ts";
import {
  buildSetupSnippetEmailHtml,
  buildSetupSnippetEmailText,
  handleSetupSnippetRequest,
  injectConsumeSetupSnippetQuota,
  maxSetupSnippetEmailsPerHour,
  normalizeQuickstartStack,
} from "./setupSnippet.ts";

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
  Promise.resolve(new Response("Upstream error", { status: 502 }));

const makeInMemoryQuota = (limit: number) => {
  const counts = new Map<string, number>();
  return (userId: string, _nowMs: number): Promise<boolean> => {
    const next = (counts.get(userId) ?? 0) + 1;
    counts.set(userId, next);
    return Promise.resolve(next <= limit);
  };
};

const sampleProject = {
  id: "proj-snippet-1",
  name: "Launchpad",
  token: "tok-snippet-abc-123",
  owner: { id: "user-snippet-1", email: "dev@example.test" },
};

const ownerBearer = "owner-session-token";
const otherBearer = "other-session-token";

const stubProjectLookup = (token: string) =>
  Promise.resolve(token === sampleProject.token ? sampleProject : null);

const stubVerifyUser = (token: string) =>
  Promise.resolve(
    token === ownerBearer
      ? sampleProject.owner
      : token === otherBearer
      ? { id: "user-snippet-2", email: "other@example.test" }
      : null,
  );

const makePostRequest = (body: string, bearer?: string) =>
  new Request("https://anomalisa.uriv.me/api/send-setup-snippet", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
    },
    body,
  });

Deno.test("setupSnippetEmailText and Html include project name, token, npm install, sendEvent, curl, and /app + /docs links", () => {
  const text = setupSnippetEmailText("Launchpad", "tok-snippet-abc-123");
  assertStringIncludes(text, "Launchpad");
  assertStringIncludes(text, "tok-snippet-abc-123");
  assertStringIncludes(text, "npm install anomalisa");
  assertStringIncludes(text, "sendEvent");
  assertStringIncludes(text, "curl -X POST https://anomalisa.uriv.me/");
  assertStringIncludes(text, "https://anomalisa.uriv.me/app");
  assertStringIncludes(text, "https://anomalisa.uriv.me/docs");

  const html = setupSnippetEmailHtml("<Launchpad>", "tok-snippet-abc-123");
  assertStringIncludes(html, "&lt;Launchpad&gt;");
  assertStringIncludes(html, "tok-snippet-abc-123");
  assertStringIncludes(html, "npm install anomalisa");
  assertStringIncludes(html, "sendEvent");
  assertStringIncludes(html, "curl -X POST https://anomalisa.uriv.me/");
  assertStringIncludes(html, "https://anomalisa.uriv.me/app");
  assertStringIncludes(html, "https://anomalisa.uriv.me/docs");
});

Deno.test("sendSetupSnippetEmail delivers formatted setup snippet to recipient", async () => {
  const captured: CapturedEmail[] = [];
  await injectEmailFetch(makeEmailRecorder(captured))(() =>
    sendSetupSnippetEmail(
      "dev@example.test",
      "Launchpad",
      "tok-snippet-abc-123",
    )
  )();
  assertEquals(captured.length, 1);
  assertEquals(captured[0].to, ["dev@example.test"]);
  assertStringIncludes(captured[0].subject, "Launchpad");
  assertStringIncludes(captured[0].text, "tok-snippet-abc-123");
  assertStringIncludes(captured[0].html, "tok-snippet-abc-123");
});

Deno.test("POST /api/send-setup-snippet returns 401 for unauthenticated requests and 403 for non-owned projects", async () => {
  const captured: CapturedEmail[] = [];
  await pipe(
    injectVerifyUserToken(stubVerifyUser),
    injectProjectLookup(stubProjectLookup),
    injectConsumeSetupSnippetQuota(
      makeInMemoryQuota(maxSetupSnippetEmailsPerHour),
    ),
    injectEmailFetch(makeEmailRecorder(captured)),
  )(async () => {
    const validBody = JSON.stringify({ token: sampleProject.token });

    const unauth = await httpHandler(makePostRequest(validBody));
    assertEquals(unauth.status, 401);
    assertFalse((await unauth.text()).includes(sampleProject.owner.email));

    const nonOwner = await httpHandler(
      makePostRequest(validBody, otherBearer),
    );
    assertEquals(nonOwner.status, 403);
    assertFalse((await nonOwner.text()).includes(sampleProject.owner.email));

    const unknownProject = await httpHandler(
      makePostRequest(JSON.stringify({ token: "tok-unknown" }), ownerBearer),
    );
    assertEquals(unknownProject.status, 403);

    const invalidBody = await httpHandler(
      makePostRequest("{bad", ownerBearer),
    );
    assertEquals(invalidBody.status, 400);
  })();
  assertEquals(captured.length, 0);
});

Deno.test("POST /api/send-setup-snippet ignores recipient overrides and sends ONLY to verified session user email", async () => {
  const captured: CapturedEmail[] = [];
  const analytics: CapturedAnalytics[] = [];
  const body = JSON.stringify({
    token: sampleProject.token,
    to: "attacker@evil.test",
    email: "spoofed@evil.test",
    recipient: "relay@evil.test",
  });

  const res = await pipe(
    injectCaptureServerEvent(makeAnalyticsRecorder(analytics)),
    injectVerifyUserToken(stubVerifyUser),
    injectProjectLookup(stubProjectLookup),
    injectConsumeSetupSnippetQuota(
      makeInMemoryQuota(maxSetupSnippetEmailsPerHour),
    ),
    injectEmailFetch(makeEmailRecorder(captured)),
  )(() => httpHandler(makePostRequest(body, ownerBearer)))();

  assertEquals(res.status, 200);
  assertEquals(await res.json(), {
    ok: true,
    sentTo: "dev@example.test",
  });
  assertEquals(captured.length, 1);
  assertEquals(captured[0].to, ["dev@example.test"]);
  assertFalse(captured[0].text.includes("attacker@evil.test"));
  assertFalse(captured[0].html.includes("attacker@evil.test"));
  assertStringIncludes(captured[0].text, sampleProject.token);
  assertStringIncludes(captured[0].text, "sendEvent");
  assertEquals(analytics, [{
    distinctId: "dev@example.test",
    event: "setup_snippet_emailed",
    properties: {
      projectId: sampleProject.id,
      projectName: sampleProject.name,
      stack: "ts",
    },
  }]);
});

Deno.test("normalizeQuickstartStack validates known stacks and falls back to ts", () => {
  assertEquals(normalizeQuickstartStack("ts"), "ts");
  assertEquals(normalizeQuickstartStack("nextjs"), "nextjs");
  assertEquals(normalizeQuickstartStack("edge"), "edge");
  assertEquals(normalizeQuickstartStack("batching"), "batching");
  assertEquals(normalizeQuickstartStack("curl"), "curl");
  assertEquals(normalizeQuickstartStack("  NEXTJS "), "nextjs");
  assertEquals(normalizeQuickstartStack("python"), "ts");
  assertEquals(normalizeQuickstartStack(""), "ts");
  assertEquals(normalizeQuickstartStack(undefined), "ts");
});

Deno.test("buildSetupSnippetEmailText and Html render stack-specific snippets for ts, nextjs, edge, batching, and curl", () => {
  const nextjsText = buildSetupSnippetEmailText(
    "Launchpad",
    "tok-123",
    "nextjs",
  );
  assertStringIncludes(nextjsText, "Next.js");
  assertStringIncludes(nextjsText, "next/server");
  assertStringIncludes(nextjsText, "after(");
  assertStringIncludes(nextjsText, "tok-123");
  const nextjsHtml = buildSetupSnippetEmailHtml(
    "<Launchpad>",
    "tok-123",
    "nextjs",
  );
  assertStringIncludes(nextjsHtml, "&lt;Launchpad&gt;");
  assertStringIncludes(nextjsHtml, "Next.js");
  assertStringIncludes(nextjsHtml, "next/server");

  const edgeText = buildSetupSnippetEmailText("Launchpad", "tok-123", "edge");
  assertStringIncludes(edgeText, "Cloudflare / Hono");
  assertStringIncludes(edgeText, "waitUntil");
  assertStringIncludes(edgeText, "hono");

  const batchingText = buildSetupSnippetEmailText(
    "Launchpad",
    "tok-123",
    "batching",
  );
  assertStringIncludes(batchingText, "Batching");
  assertStringIncludes(batchingText, "createEventBatcher");
  assertStringIncludes(batchingText, "sendEvents");

  const curlText = buildSetupSnippetEmailText("Launchpad", "tok-123", "curl");
  assertStringIncludes(curlText, "cURL");
  assertStringIncludes(curlText, "curl -X POST https://anomalisa.uriv.me/");
  assertEquals(curlText.split("curl -X POST").length - 1, 1);
  const curlHtml = buildSetupSnippetEmailHtml("Launchpad", "tok-123", "curl");
  assertEquals(curlHtml.split("curl -X POST").length - 1, 1);
});

Deno.test("POST /api/send-setup-snippet emails matching stack snippet and records stack in PostHog", async () => {
  const captured: CapturedEmail[] = [];
  const analytics: CapturedAnalytics[] = [];

  await pipe(
    injectCaptureServerEvent(makeAnalyticsRecorder(analytics)),
    injectVerifyUserToken(stubVerifyUser),
    injectProjectLookup(stubProjectLookup),
    injectConsumeSetupSnippetQuota(
      makeInMemoryQuota(maxSetupSnippetEmailsPerHour),
    ),
    injectEmailFetch(makeEmailRecorder(captured)),
  )(async () => {
    const nextRes = await httpHandler(
      makePostRequest(
        JSON.stringify({ token: sampleProject.token, stack: "nextjs" }),
        ownerBearer,
      ),
    );
    assertEquals(nextRes.status, 200);
    await nextRes.body?.cancel();

    const invalidStackRes = await httpHandler(
      makePostRequest(
        JSON.stringify({ token: sampleProject.token, stack: "ruby" }),
        ownerBearer,
      ),
    );
    assertEquals(invalidStackRes.status, 200);
    await invalidStackRes.body?.cancel();
  })();

  assertEquals(captured.length, 2);
  assertStringIncludes(captured[0].text, "next/server");
  assertStringIncludes(captured[0].html, "next/server");
  assertStringIncludes(captured[1].text, "TypeScript / JavaScript");
  assertStringIncludes(captured[1].html, "TypeScript / JavaScript");
  assertEquals(analytics, [
    {
      distinctId: "dev@example.test",
      event: "setup_snippet_emailed",
      properties: {
        projectId: sampleProject.id,
        projectName: sampleProject.name,
        stack: "nextjs",
      },
    },
    {
      distinctId: "dev@example.test",
      event: "setup_snippet_emailed",
      properties: {
        projectId: sampleProject.id,
        projectName: sampleProject.name,
        stack: "ts",
      },
    },
  ]);
});

Deno.test("POST /api/send-setup-snippet enforces rate limit and returns 429 after max emails per hour", async () => {
  const captured: CapturedEmail[] = [];
  const body = JSON.stringify({ token: sampleProject.token });

  await pipe(
    injectCaptureServerEvent(() => Promise.resolve()),
    injectVerifyUserToken(stubVerifyUser),
    injectProjectLookup(stubProjectLookup),
    injectConsumeSetupSnippetQuota(
      makeInMemoryQuota(maxSetupSnippetEmailsPerHour),
    ),
    injectEmailFetch(makeEmailRecorder(captured)),
  )(async () => {
    const allowedResponses = await Promise.all(
      Array.from({ length: maxSetupSnippetEmailsPerHour }).map(() =>
        httpHandler(makePostRequest(body, ownerBearer))
      ),
    );
    allowedResponses.forEach((r) => assertEquals(r.status, 200));
    await Promise.all(allowedResponses.map((r) => r.body?.cancel()));

    const blocked = await httpHandler(makePostRequest(body, ownerBearer));
    assertEquals(blocked.status, 429);
    const blockedJson = await blocked.json();
    assertStringIncludes(
      String(blockedJson.error).toLowerCase(),
      "too many",
    );
  })();
  assertEquals(captured.length, maxSetupSnippetEmailsPerHour);
});

Deno.test("handleSetupSnippetRequest returns 500 when email delivery fails", async () => {
  const analytics: CapturedAnalytics[] = [];
  const body = JSON.stringify({ token: sampleProject.token });

  const res = await pipe(
    injectCaptureServerEvent(makeAnalyticsRecorder(analytics)),
    injectVerifyUserToken(stubVerifyUser),
    injectProjectLookup(stubProjectLookup),
    injectConsumeSetupSnippetQuota(
      makeInMemoryQuota(maxSetupSnippetEmailsPerHour),
    ),
    injectEmailFetch(failingEmailFetch),
  )(() =>
    handleSetupSnippetRequest(makePostRequest(body, ownerBearer), body)
  )();

  assertEquals(res.status, 500);
  assertStringIncludes(String(res.body.error), "Email send failed");
  assertEquals(analytics, []);
});
