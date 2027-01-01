import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import { verifyWebhookSignature } from "../mod.ts";
import type { Anomaly } from "./anomaly.ts";
import {
  detectWebhookFormat,
  isSafeWebhookUrl,
  sendWebhook,
  signWebhookPayload,
  validateWebhookUrl,
  webhookTimeoutMs,
} from "./webhook.ts";

const sampleAnomaly: Anomaly = {
  projectId: "proj-test",
  eventName: "purchase",
  bucket: "2026-02-23T14",
  expected: 42,
  actual: 4,
  zScore: -3.8,
  detectedAt: "2026-02-23T15:00:01.000Z",
  metric: "percentageDrop",
};

const withStubbedFetch = async (
  handler: (
    input: string | URL | Request,
    init?: RequestInit,
  ) => Promise<Response>,
  fn: () => Promise<void>,
): Promise<void> => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
};

Deno.test("sendWebhook attaches signature header matching verifyWebhookSignature and timeout signal", async () => {
  const calls: {
    url: string;
    headers: Headers;
    body: string;
    signal: AbortSignal | null | undefined;
  }[] = [];
  const secret = "whsec_test_secret";
  const timestampSeconds = 1700000000;

  await withStubbedFetch(
    (input, init) => {
      calls.push({
        url: String(input),
        headers: new Headers(init?.headers),
        body: String(init?.body ?? ""),
        signal: init?.signal,
      });
      return Promise.resolve(new Response("ok", { status: 200 }));
    },
    async () => {
      await sendWebhook("https://hooks.example.com/anomalisa", sampleAnomaly, {
        secret,
        timestampSeconds,
      });
    },
  );

  assertEquals(calls.length, 1);
  assertEquals(calls[0].url, "https://hooks.example.com/anomalisa");
  assertEquals(calls[0].headers.get("content-type"), "application/json");
  assert(calls[0].signal instanceof AbortSignal);
  assertEquals(calls[0].signal.aborted, false);

  const signature = calls[0].headers.get("x-anomalisa-signature") ?? "";
  assertEquals(
    signature,
    await signWebhookPayload(
      JSON.stringify(sampleAnomaly),
      secret,
      timestampSeconds,
    ),
  );
  assertEquals(
    await verifyWebhookSignature({
      payload: calls[0].body,
      signature,
      secret,
    }),
    true,
  );
});

Deno.test("sendWebhook attaches timeout signal on unsigned requests without signature header", async () => {
  const calls: { headers: Headers; signal: AbortSignal | null | undefined }[] =
    [];

  await withStubbedFetch(
    (_input, init) => {
      calls.push({
        headers: new Headers(init?.headers),
        signal: init?.signal,
      });
      return Promise.resolve(new Response("ok", { status: 200 }));
    },
    async () => {
      await sendWebhook("https://hooks.example.com/unsigned", sampleAnomaly);
    },
  );

  assertEquals(calls.length, 1);
  assertEquals(calls[0].headers.get("x-anomalisa-signature"), null);
  assertEquals(calls[0].headers.get("content-type"), "application/json");
  assert(calls[0].signal instanceof AbortSignal);
  assertEquals(calls[0].signal.aborted, false);
});

Deno.test("sendWebhook retries on 5xx, fails after max retries, and stops on 4xx", async () => {
  const retryState = { attempts: 0 };
  await withStubbedFetch(
    () => {
      retryState.attempts += 1;
      return Promise.resolve(
        new Response("err", { status: retryState.attempts < 2 ? 502 : 200 }),
      );
    },
    async () => {
      const res = await sendWebhook(
        "https://hooks.example.com/retry",
        sampleAnomaly,
        {
          secret: "whsec_retry",
          retries: 2,
          retryDelayMs: 1,
        },
      );
      assertEquals(res.status, 200);
    },
  );
  assertEquals(retryState.attempts, 2);

  const exhaustState = { attempts: 0 };
  await withStubbedFetch(
    () => {
      exhaustState.attempts += 1;
      return Promise.resolve(new Response("down", { status: 500 }));
    },
    async () => {
      await assertRejects(
        () =>
          sendWebhook("https://hooks.example.com/down", sampleAnomaly, {
            secret: "whsec_down",
            retries: 1,
            retryDelayMs: 1,
          }),
        Error,
        "Webhook HTTP 500",
      );
    },
  );
  assertEquals(exhaustState.attempts, 2);

  const clientErrState = { attempts: 0 };
  await withStubbedFetch(
    () => {
      clientErrState.attempts += 1;
      return Promise.resolve(new Response("bad", { status: 400 }));
    },
    async () => {
      await assertRejects(
        () =>
          sendWebhook("https://hooks.example.com/bad", sampleAnomaly, {
            secret: "whsec_bad",
            retries: 2,
            retryDelayMs: 1,
          }),
        Error,
        "Webhook HTTP 400",
      );
    },
  );
  assertEquals(clientErrState.attempts, 1);
});

Deno.test("sendWebhook aborts hung endpoint after 5s timeout and clears timer", async () => {
  const originalSetTimeoutDesc = Object.getOwnPropertyDescriptor(
    globalThis,
    "setTimeout",
  );
  const originalClearTimeoutDesc = Object.getOwnPropertyDescriptor(
    globalThis,
    "clearTimeout",
  );
  const observed: { delays: number[]; cleared: number; aborted: boolean } = {
    delays: [],
    cleared: 0,
    aborted: false,
  };

  Object.defineProperty(globalThis, "setTimeout", {
    configurable: true,
    value: (fn: () => void, ms?: number) => {
      observed.delays.push(ms ?? 0);
      fn();
      return 42;
    },
  });
  Object.defineProperty(globalThis, "clearTimeout", {
    configurable: true,
    value: () => {
      observed.cleared += 1;
    },
  });

  try {
    await withStubbedFetch(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          observed.aborted = Boolean(init?.signal?.aborted);
          reject(init?.signal?.reason ?? new Error("aborted"));
        }),
      async () => {
        await assertRejects(() =>
          sendWebhook("https://hooks.example.com/hung", sampleAnomaly, {
            secret: "whsec_hung",
            retries: 0,
          })
        );
      },
    );
  } finally {
    if (originalSetTimeoutDesc) {
      Object.defineProperty(globalThis, "setTimeout", originalSetTimeoutDesc);
    }
    if (originalClearTimeoutDesc) {
      Object.defineProperty(
        globalThis,
        "clearTimeout",
        originalClearTimeoutDesc,
      );
    }
  }

  assertEquals(webhookTimeoutMs, 5_000);
  assertEquals(observed.delays, [5_000]);
  assertEquals(observed.aborted, true);
  assertEquals(observed.cleared, 1);
});

Deno.test("isSafeWebhookUrl and validateWebhookUrl enforce valid public https:// URLs and allow empty string to clear", () => {
  assertEquals(
    isSafeWebhookUrl("https://hooks.slack.com/services/T000/B000/XXXX"),
    true,
  );
  assertEquals(
    isSafeWebhookUrl("https://discord.com/api/webhooks/123456/token"),
    true,
  );
  assertEquals(
    isSafeWebhookUrl("https://hooks.example.com/anomalisa"),
    true,
  );

  assertEquals(isSafeWebhookUrl("http://hooks.example.com/anomalisa"), false);
  assertEquals(
    isSafeWebhookUrl("http://hooks.slack.com/services/T/B/X"),
    false,
  );
  assertEquals(isSafeWebhookUrl("https://localhost/hook"), false);
  assertEquals(isSafeWebhookUrl("https://127.0.0.1/hook"), false);
  assertEquals(isSafeWebhookUrl("https://10.0.0.1/hook"), false);
  assertEquals(isSafeWebhookUrl("https://192.168.1.5/hook"), false);
  assertEquals(isSafeWebhookUrl("https://[::1]/hook"), false);
  assertEquals(
    isSafeWebhookUrl("https://user:pass@hooks.example.com/a"),
    false,
  );
  assertEquals(isSafeWebhookUrl("not-a-url"), false);
  assertEquals(isSafeWebhookUrl(""), false);

  assertEquals(validateWebhookUrl(""), { valid: true, url: "", format: null });
  assertEquals(validateWebhookUrl("   "), {
    valid: true,
    url: "",
    format: null,
  });
  assertEquals(
    validateWebhookUrl(" https://hooks.slack.com/services/T000/B000/XXXX "),
    {
      valid: true,
      url: "https://hooks.slack.com/services/T000/B000/XXXX",
      format: "slack",
    },
  );
  assertEquals(
    validateWebhookUrl("http://hooks.example.com/hook").valid,
    false,
  );
});

Deno.test("detectWebhookFormat detects Slack, Discord, and generic JSON webhook URLs", () => {
  assertEquals(
    detectWebhookFormat("https://hooks.slack.com/services/T000/B000/XXXX"),
    "slack",
  );
  assertEquals(
    detectWebhookFormat("https://hooks.gov-slack.com/services/T000/B000/XXXX"),
    "slack",
  );
  assertEquals(
    detectWebhookFormat("https://discord.com/api/webhooks/123456/token"),
    "discord",
  );
  assertEquals(
    detectWebhookFormat("https://discordapp.com/api/webhooks/123456/token"),
    "discord",
  );
  assertEquals(
    detectWebhookFormat("https://canary.discord.com/api/webhooks/123456/token"),
    "discord",
  );
  assertEquals(
    detectWebhookFormat("https://ptb.discord.com/api/webhooks/123456/token"),
    "discord",
  );
  assertEquals(
    detectWebhookFormat("https://hooks.example.com/anomalisa"),
    "json",
  );
  assertEquals(
    detectWebhookFormat("https://hooks.slack.com.evil.com/services/T/B/X"),
    "json",
  );
  assertEquals(
    detectWebhookFormat("https://discord.com/api/v10/channels/123"),
    "json",
  );
  assertEquals(
    detectWebhookFormat("http://hooks.slack.com/services/T000/B000/XXXX"),
    "json",
  );
});

Deno.test("sendWebhook formats Slack { text } and Discord { content } payloads cleanly without signature header", async () => {
  const calls: { url: string; headers: Headers; body: string }[] = [];

  await withStubbedFetch(
    (input, init) => {
      calls.push({
        url: String(input),
        headers: new Headers(init?.headers),
        body: String(init?.body ?? ""),
      });
      const status = String(input).includes("discord.com") ? 204 : 200;
      return Promise.resolve(
        new Response(status === 204 ? null : "ok", { status }),
      );
    },
    async () => {
      await sendWebhook(
        "https://hooks.slack.com/services/T000/B000/XXXX",
        sampleAnomaly,
        {
          projectName: "Payments API",
          secret: "whsec_should_not_leak",
        },
      );
      await sendWebhook(
        "https://canary.discord.com/api/webhooks/999/tok",
        {
          ...sampleAnomaly,
          metric: "userSpike",
          expected: 5,
          actual: 55,
          zScore: 6.2,
          userId: "user-42",
        },
        {
          projectName: "Payments API",
          secret: "whsec_should_not_leak",
        },
      );
    },
  );

  assertEquals(calls.length, 2);

  const slackJson = JSON.parse(calls[0].body);
  assertEquals(Object.keys(slackJson), ["text"]);
  assertStringIncludes(slackJson.text, "Payments API");
  assertStringIncludes(slackJson.text, "purchase");
  assertStringIncludes(slackJson.text, "drop");
  assertStringIncludes(slackJson.text, "4");
  assertStringIncludes(slackJson.text, "42");
  assertStringIncludes(slackJson.text, sampleAnomaly.detectedAt);
  assertStringIncludes(slackJson.text, "https://anomalisa.uriv.me/app");
  assertEquals(calls[0].headers.get("x-anomalisa-signature"), null);

  const discordJson = JSON.parse(calls[1].body);
  assertEquals(Object.keys(discordJson), ["content"]);
  assertStringIncludes(discordJson.content, "Payments API");
  assertStringIncludes(discordJson.content, "purchase");
  assertStringIncludes(discordJson.content, "spike");
  assertStringIncludes(discordJson.content, "55");
  assertStringIncludes(discordJson.content, "5");
  assertStringIncludes(discordJson.content, "user-42");
  assertStringIncludes(discordJson.content, "https://anomalisa.uriv.me/app");
  assertEquals(calls[1].headers.get("x-anomalisa-signature"), null);
});

Deno.test("sendWebhook rejects http:// URLs as unsafe", async () => {
  await assertRejects(
    () => sendWebhook("http://hooks.example.com/anomalisa", sampleAnomaly),
    Error,
    "Blocked unsafe webhook URL",
  );
});
