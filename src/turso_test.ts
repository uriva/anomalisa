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

const hranaStepResult = (
  sql: string,
  bucket: string,
): Record<string, unknown> => {
  if (sql.includes("FROM stats")) {
    return {
      cols: [
        { name: "type", decltype: "TEXT" },
        { name: "mean", decltype: "REAL" },
        { name: "m2", decltype: "REAL" },
        { name: "n", decltype: "REAL" },
        { name: "last_bucket", decltype: "TEXT" },
      ],
      rows: [
        [
          { type: "text", value: "total" },
          { type: "float", value: 100 },
          { type: "float", value: 50 },
          { type: "float", value: 20 },
          { type: "text", value: bucket },
        ],
        [
          { type: "text", value: "perUser" },
          { type: "float", value: 10 },
          { type: "float", value: 4 },
          { type: "float", value: 20 },
          { type: "text", value: bucket },
        ],
        [
          { type: "text", value: `byHour:${parseInt(bucket.slice(-2), 10)}` },
          { type: "float", value: 100 },
          { type: "float", value: 50 },
          { type: "float", value: 20 },
          { type: "text", value: bucket },
        ],
      ],
      affected_row_count: 0,
      last_insert_rowid: null,
    };
  }
  if (sql.includes("RETURNING count")) {
    return {
      cols: [{ name: "count", decltype: "INTEGER" }],
      rows: [[{ type: "integer", value: "1" }]],
      affected_row_count: 1,
      last_insert_rowid: null,
    };
  }
  return {
    cols: [],
    rows: [],
    affected_row_count: 0,
    last_insert_rowid: null,
  };
};

type HranaPipelineRequest = {
  type?: string;
  stmt?: { sql?: string; sql_id?: number };
  batch?: { steps?: Array<{ stmt?: { sql?: string; sql_id?: number } }> };
  sql_id?: number;
  sql?: string;
};

const respondToHranaPipeline = async (
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  bucket: string,
): Promise<Response> => {
  const bodyText = input instanceof Request
    ? await input.clone().text()
    : String(init?.body ?? "");
  const parsed = JSON.parse(bodyText || "{}") as {
    requests?: HranaPipelineRequest[];
  };
  const sqlById = new Map<number, string>();
  const results = (parsed.requests ?? []).map((req) => {
    if (req.type === "store_sql") {
      if (typeof req.sql_id === "number" && typeof req.sql === "string") {
        sqlById.set(req.sql_id, req.sql);
      }
      return { type: "ok", response: { type: "store_sql" } };
    }
    if (req.type === "close") {
      return { type: "ok", response: { type: "close" } };
    }
    if (req.type === "batch") {
      const steps = req.batch?.steps ?? [];
      return {
        type: "ok",
        response: {
          type: "batch",
          result: {
            step_results: steps.map((step) => {
              const sql = step.stmt?.sql ??
                (typeof step.stmt?.sql_id === "number"
                  ? (sqlById.get(step.stmt.sql_id) ?? "")
                  : "");
              return hranaStepResult(sql, bucket);
            }),
            step_errors: steps.map(() => null),
          },
        },
      };
    }
    const sql = req.stmt?.sql ??
      (typeof req.stmt?.sql_id === "number"
        ? (sqlById.get(req.stmt.sql_id) ?? "")
        : "");
    return {
      type: "ok",
      response: {
        type: "execute",
        result: hranaStepResult(sql, bucket),
      },
    };
  });
  return new Response(
    JSON.stringify({ baton: null, base_url: null, results }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
};

const sendEventRequest = (eventName: string, userId?: string) =>
  new Request("https://anomalisa.uriv.me/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      endpoint: "sendEvent",
      payload: {
        token: testProject.token,
        eventName,
        ...(userId ? { userId } : {}),
      },
    }),
  });

Deno.test(
  "20 disconnected requests stalling Turso do not deadlock subsequent sendEvent requests on the same isolate",
  { sanitizeOps: false, sanitizeResources: false },
  async () => {
    const bucket = new Date().toISOString().slice(0, 13);
    const stalledFetch = () => new Promise<Response>(() => {});
    const healthyFetch = (input: RequestInfo | URL, init?: RequestInit) =>
      respondToHranaPipeline(input, init, bucket);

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

Deno.test(
  "steady-state sendEvent with userId completes in 1 Turso HTTP round-trip",
  async () => {
    const bucket = new Date().toISOString().slice(0, 13);
    const state = { calls: 0 };
    const countingFetch = (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      state.calls += 1;
      return respondToHranaPipeline(input, init, bucket);
    };

    const runSend = () =>
      injectProjectLookup(stubProjectLookup)(() =>
        injectEmailFetch(noopFetch)(() =>
          injectAnalyticsFetch(noopFetch)(() =>
            injectTursoFetch(countingFetch)(() =>
              httpHandler(sendEventRequest("steady_event", "user-123"))
            )()
          )()
        )()
      )();

    const warm = await runSend();
    assertEquals(warm.status, 200);

    state.calls = 0;
    const steady = await runSend();
    assertEquals(steady.status, 200);
    assertEquals(
      state.calls,
      1,
      `Expected steady-state sendEvent with userId to make 1 Turso HTTP round-trip, got ${state.calls}`,
    );
  },
);
