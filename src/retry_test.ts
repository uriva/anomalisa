import { assertEquals, assertRejects } from "@std/assert";
import { withRetry } from "./retry.ts";

Deno.test("withRetry passes through successful result", async () => {
  const fn = (x: string) => Promise.resolve(x);
  const wrapped = withRetry(2, 1, fn);
  assertEquals(await wrapped("success"), "success");
});

Deno.test("withRetry retries and succeeds", async () => {
  const state = { attempts: 0 };
  const fn = (x: string) => {
    state.attempts += 1;
    return state.attempts < 3
      ? Promise.reject(new Error("fail"))
      : Promise.resolve(x);
  };
  const wrapped = withRetry(2, 1, fn);
  assertEquals(await wrapped("success"), "success");
  assertEquals(state.attempts, 3);
});

Deno.test("withRetry fails after max retries", async () => {
  const state = { attempts: 0 };
  const fn = (x: string) => {
    state.attempts += 1;
    return Promise.reject(new Error("fail " + x));
  };
  const wrapped = withRetry(2, 1, fn);
  await assertRejects(() => wrapped("x"), Error, "fail x");
  assertEquals(state.attempts, 3);
});

Deno.test("withRetry does not retry HTTP 4xx errors", async () => {
  const statuses = [400, 401, 403, 404, 429, 499];
  await Promise.all(
    statuses.map(async (status) => {
      const state = { attempts: 0 };
      const fn = (_x: string) => {
        state.attempts += 1;
        return Promise.reject(new Error(`HTTP ${status}: rejected`));
      };
      await assertRejects(() => withRetry(3, 1, fn)("x"), Error, `HTTP ${status}`);
      assertEquals(state.attempts, 1);
    }),
  );
});

Deno.test("withRetry does not retry Webhook HTTP 4xx errors", async () => {
  const state = { attempts: 0 };
  const fn = (_x: string) => {
    state.attempts += 1;
    return Promise.reject(new Error("Webhook HTTP 404"));
  };
  await assertRejects(() => withRetry(2, 1, fn)("x"), Error, "Webhook HTTP 404");
  assertEquals(state.attempts, 1);
});

Deno.test("withRetry retries HTTP 5xx and network errors", async () => {
  const messages = ["HTTP 500: boom", "HTTP 503: down", "Webhook HTTP 502", "Failed to fetch"];
  await Promise.all(
    messages.map(async (message) => {
      const state = { attempts: 0 };
      const fn = (x: string) => {
        state.attempts += 1;
        return state.attempts < 2
          ? Promise.reject(new Error(message))
          : Promise.resolve(x);
      };
      assertEquals(await withRetry(2, 1, fn)("ok"), "ok");
      assertEquals(state.attempts, 2);
    }),
  );
});
