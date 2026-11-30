import { assert, assertEquals } from "@std/assert";
import { injectAnalyticsFetch } from "./analytics.ts";
import { injectProjectLookup } from "./db.ts";
import { injectEmailFetch } from "./email.ts";
import { httpHandler } from "./server.ts";
import { injectTursoFetch, injectTursoTimeoutMs } from "./turso.ts";

const testProject = {
  id: "proj-deadlock-repro",
  name: "Deadlock Repro",
  token: "tok-deadlock-repro",
  owner: { id: "owner-deadlock-repro", email: "uri.valevski@gmail.com" },
};

const stubProjectLookup = (token: string) =>
  Promise.resolve(token === testProject.token ? testProject : null);

const noopFetch = (): Promise<Response> =>
  Promise.resolve(new Response("OK", { status: 200 }));

const okHranaPipelineResponse = () =>
  new Response(
    JSON.stringify({
      baton: null,
      base_url: null,
      results: [
        {
          type: "ok",
          response: {
            type: "execute",
            result: {
              cols: [{ name: "count", decltype: "INTEGER" }],
              rows: [[{ type: "integer", value: "1" }]],
              affected_row_count: 0,
              last_insert_rowid: null,
              replication_index: null,
              rows_read: 1,
              rows_written: 1,
              query_duration_ms: 1,
            },
          },
        },
        { type: "ok", response: { type: "close" } },
      ],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );

const sendEventRequest = (eventName: string) =>
  new Request("https://anomalisa.uriv.me/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      endpoint: "sendEvent",
      payload: { token: testProject.token, eventName },
    }),
  });

Deno.test(
  "20 disconnected requests stalling Turso do not deadlock subsequent sendEvent requests on the same isolate",
  { sanitizeOps: false, sanitizeResources: false },
  async () => {
    const stalledFetch = () => new Promise<Response>(() => {});
    const healthyFetch = () => Promise.resolve(okHranaPipelineResponse());

    const runWith = (
      tursoFetcher: (
        input: RequestInfo | URL,
        init?: RequestInit,
      ) => Promise<Response>,
      eventName: string,
    ) =>
      injectProjectLookup(stubProjectLookup)(() =>
        injectEmailFetch(noopFetch)(() =>
          injectAnalyticsFetch(noopFetch)(() =>
            injectTursoFetch(tursoFetcher)(() =>
              httpHandler(sendEventRequest(eventName))
            )()
          )()
        )()
      )();

    Array.from({ length: 20 }).forEach(() => {
      runWith(stalledFetch, "stalled_event").catch(() => {});
    });

    await new Promise((resolve) => setTimeout(resolve, 25));

    const deadline = Promise.withResolvers<Response>();
    const timer = setTimeout(
      () =>
        deadline.reject(
          new Error(
            "Subsequent sendEvent deadlocked behind stalled Turso singleton",
          ),
        ),
      400,
    );

    const response = await Promise.race([
      runWith(healthyFetch, "healthy_event"),
      deadline.promise,
    ]).finally(() => clearTimeout(timer));

    assertEquals(response.status, 200);
  },
);

Deno.test(
  "stalled Turso fetch aborts its AbortSignal on timeout instead of hanging indefinitely",
  async () => {
    const state = { aborted: false };
    const abortableHangingFetch = (
      _input: RequestInfo | URL,
      init?: RequestInit,
    ) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        const onAbort = () => {
          state.aborted = true;
          reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
        };
        if (signal?.aborted) {
          onAbort();
          return;
        }
        signal?.addEventListener("abort", onAbort, { once: true });
      });

    const response = await injectProjectLookup(stubProjectLookup)(() =>
      injectEmailFetch(noopFetch)(() =>
        injectAnalyticsFetch(noopFetch)(() =>
          injectTursoTimeoutMs(() => 40)(() =>
            injectTursoFetch(abortableHangingFetch)(() =>
              httpHandler(sendEventRequest("timeout_event"))
            )()
          )()
        )()
      )()
    )();

    assert(
      state.aborted,
      "Expected timed-out Turso fetch signal to be aborted",
    );
    assertEquals(response.status, 500);
  },
);
