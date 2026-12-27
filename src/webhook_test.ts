import { assert, assertEquals, assertRejects } from "@std/assert";
import { verifyWebhookSignature } from "../mod.ts";
import type { Anomaly } from "./anomaly.ts";
import { sendWebhook, signWebhookPayload, webhookTimeoutMs } from "./webhook.ts";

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
  handler: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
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
  const calls: { url: string; headers: Headers; body: string; signal: AbortSignal | null | undefined }[] = [];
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
    await signWebhookPayload(JSON.stringify(sampleAnomaly), secret, timestampSeconds),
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
  const calls: { headers: Headers; signal: AbortSignal | null | undefined }[] = [];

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
      const res = await sendWebhook("https://hooks.example.com/retry", sampleAnomaly, {
        secret: "whsec_retry",
        retries: 2,
        retryDelayMs: 1,
      });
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
