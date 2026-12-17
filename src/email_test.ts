import { assertEquals, assertStringIncludes } from "@std/assert";
import type { Anomaly } from "./anomaly.ts";
import {
  anomaliesHtml,
  anomaliesText,
  batchSubject,
  formatBucket,
  injectEmailFetch,
  sendAdminNotification,
  sendAnomalyAlerts,
} from "./email.ts";
import { getTurso } from "./turso.ts";

const mockFetch = (
  _input: string,
  _init?: RequestInit,
): Promise<Response> => Promise.resolve(new Response("OK", { status: 200 }));

const withMockFetch = <T>(fn: () => Promise<T>): Promise<T> =>
  injectEmailFetch(mockFetch)(fn)();

const clearEmailCounts = async () => {
  await getTurso().execute("DELETE FROM email_rate_limits;");
};

const singleAnomaly: Anomaly = {
  projectId: "proj1",
  eventName: "login",
  bucket: "2026-04-06T23",
  expected: 10,
  actual: 30,
  zScore: 3.5,
  metric: "totalCount",
  detectedAt: "2026-04-06T23:30:00Z",
};

const twoAnomalies: Anomaly[] = [
  singleAnomaly,
  {
    projectId: "proj1",
    eventName: "signup",
    bucket: "2026-04-07T09",
    expected: 5,
    actual: 20,
    zScore: 4.1,
    metric: "percentageSpike",
    detectedAt: "2026-04-07T09:15:00Z",
    userId: "user123",
  },
];

const longUserAnomaly: Anomaly = {
  projectId: "proj1",
  eventName: "click",
  bucket: "2026-04-07T09",
  expected: 5,
  actual: 20,
  zScore: 4.1,
  metric: "userSpike",
  detectedAt: "2026-04-07T09:15:00Z",
  userId: "this_is_a_very_long_user_id_that_should_be_truncated",
};

const dropAnomaly: Anomaly = {
  projectId: "proj1",
  eventName: "Chat Message",
  bucket: "2026-04-17T09",
  expected: 66,
  actual: 0,
  zScore: 1,
  metric: "percentageDrop",
  detectedAt: "2026-04-17T10:05:00Z",
};

Deno.test("batchSubject uses specific subject for single anomaly", () => {
  assertEquals(
    batchSubject("myapp", [singleAnomaly]),
    "[myapp] Total Count: login",
  );
});

Deno.test("batchSubject labels percentageDrop as Percentage Drop", () => {
  assertEquals(
    batchSubject("myapp", [dropAnomaly]),
    "[myapp] Percentage Drop: Chat Message",
  );
});

Deno.test("anomaliesHtml renders percentageDrop section", () => {
  const html = anomaliesHtml("myapp", [dropAnomaly]);
  assertEquals(html.includes("Percentage Drop"), true);
  assertEquals(html.includes("(1)"), true);
});

Deno.test("anomaliesHtml uses maxUserCounts for userSpike anomalies", () => {
  const totalCounts = {
    click: [
      { bucket: "2026-04-07T08", count: 10 },
      { bucket: "2026-04-07T09", count: 10 },
    ],
  };
  const maxUserCounts = {
    click: [
      { bucket: "2026-04-07T08", count: 1 },
      { bucket: "2026-04-07T09", count: 99 },
    ],
  };
  const html = anomaliesHtml(
    "myapp",
    [longUserAnomaly],
    totalCounts,
    maxUserCounts,
  );
  assertEquals(html.includes("▁"), true);
  assertEquals(html.includes("█"), true);
});

Deno.test("batchSubject shows count for multiple anomalies", () => {
  assertEquals(
    batchSubject("myapp", twoAnomalies),
    "[myapp] 2 anomalies detected",
  );
});

Deno.test("batchSubject truncates long user id", () => {
  assertEquals(
    batchSubject("myapp", [longUserAnomaly]),
    "[myapp] User Spike: click (this_is_a_very_long_...)",
  );
});

Deno.test("anomaliesHtml says 'Anomaly Detected' without count for single anomaly", () => {
  const html = anomaliesHtml("myapp", [singleAnomaly]);
  assertEquals(html.includes("1 Anomaly"), false);
  assertEquals(html.includes("Anomaly Detected"), true);
});

Deno.test("anomaliesHtml shows count for multiple anomalies", () => {
  const html = anomaliesHtml("myapp", twoAnomalies);
  assertEquals(html.includes("2 Anomalies Detected"), true);
});

Deno.test("anomaliesHtml truncates long user id", () => {
  const html = anomaliesHtml("myapp", [longUserAnomaly]);
  assertEquals(html.includes("this_is_a_very_long_user_id"), false);
  assertEquals(html.includes("this_is_a_very_long_..."), true);
});

Deno.test("sparkHtml uses font-size:11px inline to prevent mobile overflow", () => {
  const totalCounts = {
    click: [
      { bucket: "2026-04-07T08", count: 10 },
      { bucket: "2026-04-07T09", count: 10 },
    ],
  };
  const maxUserCounts = {
    click: [
      { bucket: "2026-04-07T08", count: 1 },
      { bucket: "2026-04-07T09", count: 99 },
    ],
  };
  const html = anomaliesHtml(
    "myapp",
    [longUserAnomaly],
    totalCounts,
    maxUserCounts,
  );
  assertEquals(
    html.includes('style="font-family:monospace;font-size:11px;'),
    true,
  );
});

Deno.test("formatBucket renders human-readable date", () => {
  assertEquals(formatBucket("2026-04-06T23"), "Mon Apr 6, 11pm–12am UTC");
});

Deno.test("formatBucket renders midnight as 12am", () => {
  assertEquals(formatBucket("2026-04-07T00"), "Tue Apr 7, 12am–1am UTC");
});

Deno.test("formatBucket renders hour as range e.g. 12am–1am", () => {
  assertEquals(formatBucket("2026-04-20T00"), "Mon Apr 20, 12am–1am UTC");
});

Deno.test("formatBucket renders noon as 12pm", () => {
  assertEquals(formatBucket("2026-04-07T12"), "Tue Apr 7, 12pm–1pm UTC");
});

Deno.test("formatBucket renders morning hour", () => {
  assertEquals(formatBucket("2026-04-07T09"), "Tue Apr 7, 9am–10am UTC");
});

Deno.test("anomaliesHtml uses formatted bucket not raw ISO", () => {
  const html = anomaliesHtml("myapp", [singleAnomaly]);
  assertEquals(html.includes("2026-04-06T23"), false);
  assertEquals(html.includes("Mon Apr 6, 11pm–12am UTC"), true);
});

Deno.test("anomaliesText uses formatted bucket not raw ISO", () => {
  const text = anomaliesText([singleAnomaly]);
  assertEquals(text.includes("2026-04-06T23"), false);
  assertEquals(text.includes("Mon Apr 6, 11pm–12am UTC"), true);
});

Deno.test("anomaliesText truncates long user id", () => {
  const text = anomaliesText([longUserAnomaly]);
  assertEquals(text.includes("this_is_a_very_long_user_id"), false);
  assertEquals(text.includes("this_is_a_very_long_..."), true);
});

Deno.test({
  name: "sendAnomalyAlerts — rate limits per project+event",
  sanitizeResources: false,
  fn: async () => {
    await clearEmailCounts();

    const anomaly = (
      eventName: string,
      projectName: string,
      day: string,
    ): Anomaly => ({
      projectId: "p1",
      eventName,
      bucket: `${day}T00`,
      expected: 1,
      actual: 5,
      zScore: 3,
      metric: "totalCount",
      detectedAt: `${day}T00:00:00Z`,
    });

    await withMockFetch(async () => {
      // allows up to 5 for same project+event
      const errA = anomaly("error", "proj", "2026-01-01");
      for (let i = 0; i < 5; i++) {
        await sendAnomalyAlerts("a@b.com", "proj", [errA]);
      }

      // blocks 6th for same project+event
      let blocked = false;
      const errB = anomaly("error", "proj", "2026-01-02");
      for (let i = 0; i < 6; i++) {
        const result = await sendAnomalyAlerts("a2@b.com", "proj", [errB]);
        if (result === undefined && i === 5) blocked = true;
      }
      assertEquals(blocked, true);

      // different event type has its own quota
      let sixthAllowed = false;
      const errC = anomaly("error", "proj", "2026-01-03");
      const signupC = anomaly("signup", "proj", "2026-01-03");
      for (let i = 0; i < 5; i++) {
        await sendAnomalyAlerts("a3@b.com", "proj", [errC]);
      }
      sixthAllowed =
        (await sendAnomalyAlerts("a3@b.com", "proj", [signupC])) !== undefined;
      assertEquals(sixthAllowed, true);

      // different project has its own quota
      let sixthAllowedProj = false;
      const errD = anomaly("error", "projA", "2026-01-04");
      for (let i = 0; i < 5; i++) {
        await sendAnomalyAlerts("a4@b.com", "projA", [errD]);
      }
      sixthAllowedProj =
        (await sendAnomalyAlerts("a4@b.com", "projB", [errD])) !== undefined;
      assertEquals(sixthAllowedProj, true);
    });

    await clearEmailCounts();
  },
});

Deno.test("sendAdminNotification sends email to uri.valevski@gmail.com", async () => {
  const captured: { to?: string[]; subject?: string } = {};
  const originalKey = Deno.env.get("AGENTMAIL_API_KEY");
  Deno.env.set("AGENTMAIL_API_KEY", "test-key");

  try {
    await injectEmailFetch((_input: string, init?: RequestInit) => {
      Object.assign(
        captured,
        JSON.parse(init?.body ? String(init.body) : "{}"),
      );
      return Promise.resolve(new Response("OK", { status: 200 }));
    })(() =>
      sendAdminNotification({
        subject: "Test Notification",
        html: "<p>Hello</p>",
        text: "Hello",
      })
    )();
    assertEquals(captured.to, ["uri.valevski@gmail.com"]);
    assertEquals(captured.subject, "Test Notification");
  } finally {
    if (originalKey) Deno.env.set("AGENTMAIL_API_KEY", originalKey);
    else Deno.env.delete("AGENTMAIL_API_KEY");
  }
});

Deno.test("sendAnomalyAlerts sends email via AgentMail", async () => {
  const state = { url: "", auth: "" };
  const capturedBody: {
    to?: string[];
    subject?: string;
    html?: string;
    text?: string;
  } = {};
  const originalKey = Deno.env.get("AGENTMAIL_API_KEY");
  Deno.env.set("AGENTMAIL_API_KEY", "test-key");

  try {
    await injectEmailFetch((input: string, init?: RequestInit) => {
      state.url = input;
      state.auth = new Headers(init?.headers).get("authorization") ?? "";
      Object.assign(
        capturedBody,
        JSON.parse(init?.body ? String(init.body) : "{}"),
      );
      return Promise.resolve(new Response("OK", { status: 200 }));
    })(() =>
      sendAnomalyAlerts("user@example.com", "myproject", [singleAnomaly])
    )();
    assertEquals(
      state.url,
      "https://api.theagentmail.net/v1/accounts/12dece4a-771d-4bbf-b374-8bc2d8870c7b/messages",
    );
    assertEquals(state.auth, "Bearer test-key");
    assertEquals(capturedBody.to, ["user@example.com"]);
    assertEquals(capturedBody.subject, "[myproject] Total Count: login");
    assertStringIncludes(capturedBody.html ?? "", "Good alert");
    assertStringIncludes(capturedBody.html ?? "", "Bad alert");
    assertStringIncludes(capturedBody.html ?? "", "/feedback?token=");
    assertStringIncludes(capturedBody.html ?? "", "Create GitHub issue");
    assertStringIncludes(capturedBody.html ?? "", "/investigate?token=");
    assertStringIncludes(capturedBody.text ?? "", "/feedback?token=");
    assertStringIncludes(capturedBody.text ?? "", "/investigate?token=");
  } finally {
    if (originalKey) Deno.env.set("AGENTMAIL_API_KEY", originalKey);
    else Deno.env.delete("AGENTMAIL_API_KEY");
  }
});

Deno.test("anomaliesHtml renders feedback buttons when tokens provided", () => {
  const tokens = { "login|2026-04-06T23": "tok-abc" };
  const html = anomaliesHtml(
    "myapp",
    [singleAnomaly],
    undefined,
    undefined,
    tokens,
  );
  assertStringIncludes(html, "Was this alert helpful?");
  assertStringIncludes(html, "Good alert");
  assertStringIncludes(html, "Bad alert");
  assertStringIncludes(html, "/feedback?token=tok-abc&vote=good");
  assertStringIncludes(html, "/feedback?token=tok-abc&vote=bad");
});

Deno.test("anomaliesHtml renders create-github-issue link when tokens provided", () => {
  const tokens = { "login|2026-04-06T23": "tok-abc" };
  const html = anomaliesHtml(
    "myapp",
    [singleAnomaly],
    undefined,
    undefined,
    tokens,
  );
  assertStringIncludes(html, "Track on GitHub");
  assertStringIncludes(html, "Create GitHub issue");
  assertStringIncludes(html, "/investigate?token=tok-abc");
  assertEquals(html.includes("Copy text for agent"), false);
});

Deno.test("anomaliesHtml includes mobile-responsive feedback bar styles", () => {
  const tokens = { "login|2026-04-06T23": "tok-abc" };
  const html = anomaliesHtml(
    "myapp",
    [singleAnomaly],
    undefined,
    undefined,
    tokens,
  );
  assertStringIncludes(html, ".feedback-row");
  assertStringIncludes(html, ".feedback-label");
  assertStringIncludes(html, ".feedback-actions");
  assertStringIncludes(html, 'class="feedback-table"');
});

Deno.test("anomaliesText renders feedback links when tokens provided", () => {
  const tokens = { "login|2026-04-06T23": "tok-abc" };
  const text = anomaliesText(
    [singleAnomaly],
    undefined,
    undefined,
    tokens,
  );
  assertStringIncludes(text, "Helpful? Good:");
  assertStringIncludes(text, "/feedback?token=tok-abc&vote=good");
  assertStringIncludes(text, "/feedback?token=tok-abc&vote=bad");
});

Deno.test("anomaliesText renders create-github-issue link when tokens provided", () => {
  const tokens = { "login|2026-04-06T23": "tok-abc" };
  const text = anomaliesText(
    [singleAnomaly],
    undefined,
    undefined,
    tokens,
  );
  assertStringIncludes(text, "Create GitHub issue:");
  assertStringIncludes(text, "/investigate?token=tok-abc");
  assertEquals(text.includes("Copy text for agent"), false);
});

Deno.test("History (30h) sparkline zero-fills contiguous 30h window instead of stitching stale multi-day buckets", () => {
  const emailSendFailedAnomaly: Anomaly = {
    projectId: "proj1",
    eventName: "Email Send Failed",
    bucket: "2026-11-11T16",
    expected: 0.03,
    actual: 5,
    zScore: 9.28,
    metric: "totalCount",
    detectedAt: "2026-11-11T17:03:11Z",
  };
  const counts = {
    "Email Send Failed": [
      { bucket: "2026-11-04T08", count: 1 },
      { bucket: "2026-11-04T09", count: 4 },
      { bucket: "2026-11-04T11", count: 3 },
      { bucket: "2026-11-04T13", count: 3 },
      { bucket: "2026-11-11T16", count: 5 },
      { bucket: "2026-11-11T17", count: 1 },
    ],
  };
  const text = anomaliesText([emailSendFailedAnomaly], counts);
  assertStringIncludes(text, `${"▁".repeat(28)}[█]▂`);
});

Deno.test("History (30h) sparkline renders zero-count percentageDrop bucket at end of 30h window", () => {
  const counts = {
    "Chat Message": [
      { bucket: "2026-04-17T07", count: 60 },
      { bucket: "2026-04-17T08", count: 66 },
    ],
  };
  const text = anomaliesText([dropAnomaly], counts);
  assertStringIncludes(text, `${"▁".repeat(27)}▇█[▁]`);
});

Deno.test("email formatting renders conversionDrop rates as percentages, date window, and tailored footer", () => {
  const convAnomaly: Anomaly = {
    projectId: "proj1",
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
  assertEquals(
    batchSubject("myapp", [convAnomaly]),
    "[myapp] Conversion Drop: Chat Message → Performed Search",
  );
  const html = anomaliesHtml("myapp", [convAnomaly]);
  assertStringIncludes(html, "Conversion Drop");
  assertStringIncludes(html, "Window (UTC)");
  assertStringIncludes(html, "Dec 12–15 UTC (4d)");
  assertEquals(html.includes("Bucket (UTC)"), false);
  assertEquals(html.includes("11pm–12am UTC"), false);
  assertStringIncludes(html, "80.4%");
  assertStringIncludes(html, "70.4%");
  assertStringIncludes(html, "downstream also affected: Got Video Result");
  assertStringIncludes(html, "Conversion Drop</strong>");
  assertEquals(html.includes("is the hourly baseline"), false);
  assertEquals(html.includes("recorded count during this hour"), false);

  const mixedHtml = anomaliesHtml("myapp", [singleAnomaly, convAnomaly]);
  assertStringIncludes(mixedHtml, "is the hourly baseline");
  assertStringIncludes(mixedHtml, "Conversion Drop</strong>");

  const text = anomaliesText([convAnomaly]);
  assertStringIncludes(text, "Dec 12–15 UTC (4d)");
  assertEquals(text.includes("11pm–12am UTC"), false);
  assertStringIncludes(text, "expected 80.4%, got 70.4%");
  assertStringIncludes(text, "Conversion Drop (3.02)");
  assertStringIncludes(text, "4d conversion drop (Dec 12–15 vs Nov 28–Dec 11)");
  assertStringIncludes(text, "downstream also affected: Got Video Result");
});
