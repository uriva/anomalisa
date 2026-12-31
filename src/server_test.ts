import { assertEquals, assertFalse, assertStringIncludes } from "@std/assert";
import { pipe } from "gamla";
import {
  type AnalyticsProperties,
  injectCaptureServerEvent,
} from "./analytics.ts";
import { injectProjectLookup, injectVerifyUserToken } from "./db.ts";
import { injectEmailFetch } from "./email.ts";
import { httpHandler } from "./server.ts";
import { injectTursoFetch } from "./turso.ts";

const requestMethod = (method: string) => (path: string) =>
  httpHandler(new Request(`https://anomalisa.uriv.me${path}`, { method }));

const head = requestMethod("HEAD");
const get = requestMethod("GET");

const applyEnvEntry = ([key, value]: [string, string | undefined]) =>
  value === undefined ? Deno.env.delete(key) : Deno.env.set(key, value);

const withEnv =
  (overrides: Record<string, string | undefined>) =>
  async (fn: () => Promise<void>) => {
    const previous = Object.keys(overrides).map(
      (key): [string, string | undefined] => [key, Deno.env.get(key)],
    );
    Object.entries(overrides).forEach(applyEnvEntry);
    try {
      await fn();
    } finally {
      previous.forEach(applyEnvEntry);
    }
  };

Deno.test("HEAD / returns 200 with empty body and text/html content-type", async () => {
  const res = await head("/");
  assertEquals(res.status, 200);
  assertStringIncludes(res.headers.get("content-type") ?? "", "text/html");
  assertEquals(await res.text(), "");
});

Deno.test("HEAD /docs returns 200 with empty body and text/html content-type", async () => {
  const res = await head("/docs");
  assertEquals(res.status, 200);
  assertStringIncludes(res.headers.get("content-type") ?? "", "text/html");
  assertEquals(await res.text(), "");
});

Deno.test("HEAD /robots.txt returns 200 with empty body and text/plain content-type", async () => {
  const res = await head("/robots.txt");
  assertEquals(res.status, 200);
  assertStringIncludes(res.headers.get("content-type") ?? "", "text/plain");
  assertEquals(await res.text(), "");
});

Deno.test("GET /llms.txt returns 200 plain text markdown describing Anomalisa", async () => {
  const res = await get("/llms.txt");
  assertEquals(res.status, 200);
  assertEquals(res.headers.get("content-type"), "text/plain; charset=utf-8");
  const body = await res.text();
  assertFalse(body.toLowerCase().includes("<!doctype html"));
  assertStringIncludes(body, "# Anomalisa");
  assertStringIncludes(body, "npm i anomalisa");
  assertStringIncludes(body, "sendEvent");
  assertStringIncludes(body, "sendEvents");
  assertStringIncludes(body, "createEventBatcher");
  assertStringIncludes(body, "getAnomalies");
  assertStringIncludes(body, "getEventCounts");
  assertStringIncludes(body, "authToken");
  assertStringIncludes(body, "Authorization: Bearer");
  assertStringIncludes(body, "verifyWebhookSignature");
  assertStringIncludes(body, "captureClientErrors");
  Array.from(
    body.matchAll(/\b(getAnomalies|getEventCounts)\s*\(\s*\{[^}]*\}/g),
    (match) => match[0],
  ).forEach((call) => assertStringIncludes(call, "authToken"));
  assertStringIncludes(body, "https://anomalisa.uriv.me/docs");
});

Deno.test("HEAD /llms.txt returns 200 with empty body and text/plain content-type", async () => {
  const res = await head("/llms.txt");
  assertEquals(res.status, 200);
  assertEquals(res.headers.get("content-type"), "text/plain; charset=utf-8");
  assertEquals(await res.text(), "");
});

Deno.test("GET unknown paths return 404 Not Found HTML linking home", async () => {
  const paths = ["/this-page-does-not-exist", "/api/unknown", "/toString"];
  const responses = await Promise.all(paths.map(get));
  await Promise.all(
    responses.map(async (res) => {
      assertEquals(res.status, 404);
      assertStringIncludes(res.headers.get("content-type") ?? "", "text/html");
      const html = await res.text();
      assertStringIncludes(html, "404");
      assertStringIncludes(html, 'href="/"');
    }),
  );
});

Deno.test("HEAD unknown path returns 404 with empty body", async () => {
  const res = await head("/this-page-does-not-exist");
  assertEquals(res.status, 404);
  assertEquals(await res.text(), "");
});

Deno.test("GET known public routes return 200", async () => {
  const paths = [
    "/",
    "/docs",
    "/privacy",
    "/terms",
    "/robots.txt",
    "/sitemap.xml",
    "/llms.txt",
    "/og.png",
    "/icon.png",
    "/favicon.ico",
  ];
  const responses = await Promise.all(paths.map(get));
  await Promise.all(
    responses.map(async (res) => {
      assertEquals(res.status, 200);
      await res.body?.cancel();
    }),
  );
});

Deno.test("PUT / returns 405 Method Not Allowed", async () => {
  const res = await requestMethod("PUT")("/");
  assertEquals(res.status, 405);
  assertEquals(await res.text(), "");
});

Deno.test("web/app.html does not hardcode production InstantDB appId or endpoint", async () => {
  const html = await Deno.readTextFile(
    new URL("../web/app.html", import.meta.url),
  );
  assertFalse(html.includes("6c54827f-212d-4e48-9e87-b57626726004"));
  assertFalse(html.includes("api.instantdb.uriv.me"));
});

Deno.test("GET /app injects INSTANTDB_APP_ID and omits apiURI/websocketURI when unset", () =>
  withEnv({
    INSTANTDB_APP_ID: "self-hosted-app-id",
    INSTANTDB_API_URI: undefined,
    INSTANTDB_WEBSOCKET_URI: undefined,
  })(async () => {
    const res = await get("/app");
    assertEquals(res.status, 200);
    const html = await res.text();
    assertStringIncludes(html, '{"appId":"self-hosted-app-id"}');
    assertFalse(html.includes("api.instantdb.uriv.me"));
    assertFalse(html.includes("6c54827f-212d-4e48-9e87-b57626726004"));
  }));

Deno.test("GET /app injects apiURI and derived websocketURI when INSTANTDB_API_URI is set", () =>
  withEnv({
    INSTANTDB_APP_ID: "prod-app-id",
    INSTANTDB_API_URI: "https://api.instantdb.uriv.me/",
    INSTANTDB_WEBSOCKET_URI: undefined,
  })(async () => {
    const res = await get("/app");
    assertEquals(res.status, 200);
    const html = await res.text();
    assertStringIncludes(html, '"appId":"prod-app-id"');
    assertStringIncludes(html, '"apiURI":"https://api.instantdb.uriv.me"');
    assertStringIncludes(
      html,
      '"websocketURI":"wss://api.instantdb.uriv.me/runtime/session"',
    );
  }));

Deno.test("GET /app honors explicit INSTANTDB_WEBSOCKET_URI override", () =>
  withEnv({
    INSTANTDB_APP_ID: "custom-app-id",
    INSTANTDB_API_URI: "https://api.example.com",
    INSTANTDB_WEBSOCKET_URI: "wss://ws.example.com/custom",
  })(async () => {
    const res = await get("/app");
    assertEquals(res.status, 200);
    const html = await res.text();
    assertStringIncludes(html, '"appId":"custom-app-id"');
    assertStringIncludes(html, '"apiURI":"https://api.example.com"');
    assertStringIncludes(html, '"websocketURI":"wss://ws.example.com/custom"');
  }));

Deno.test("GET /config reflects InstantDB env vars with optional custom URIs", () =>
  withEnv({
    INSTANTDB_APP_ID: "cfg-app-id",
    INSTANTDB_API_URI: "https://api.instantdb.uriv.me",
    INSTANTDB_WEBSOCKET_URI: undefined,
  })(async () => {
    const res = await get("/config");
    assertEquals(res.status, 200);
    const json = await res.json();
    assertEquals(json.instantdbAppId, "cfg-app-id");
    assertEquals(json.instantdbApiUri, "https://api.instantdb.uriv.me");
    assertEquals(
      json.instantdbWebsocketUri,
      "wss://api.instantdb.uriv.me/runtime/session",
    );
  }));

const guideSlugs = [
  "cloudflare-workers",
  "nextjs",
  "hono",
  "conversion-drop-alerts",
  "stripe-webhook-payment-drop-alerts",
  "nodejs-express-fastify",
  "cron-background-job-monitoring",
  "slack-discord-pagerduty-webhook-alerts",
  "silent-conversion-drop-alerts",
  "lightweight-anomaly-detection-without-prometheus",
  "welford-poisson-anomaly-detection-typescript",
  "api-abuse-retry-loop-detection",
  "vercel-serverless-event-monitoring",
  "error-tracking-vs-business-event-anomaly-alerts",
];

const assertSequentialHeadings = (html: string, path: string) => {
  const levels = Array.from(html.matchAll(/<h([1-6])\b/g), (m) => Number(m[1]));
  assertEquals(levels[0], 1, `Expected h1 first on ${path}`);
  levels.slice(1).forEach((level, index) => {
    const prev = levels[index];
    assertEquals(
      level <= prev + 1,
      true,
      `Heading level skipped from h${prev} to h${level} on ${path}`,
    );
  });
};

Deno.test("GET and HEAD /guides render the guide index", async () => {
  const res = await get("/guides");
  assertEquals(res.status, 200);
  assertStringIncludes(res.headers.get("content-type") ?? "", "text/html");
  const html = await res.text();
  assertEquals(html.match(/[—–]/g), null);
  assertStringIncludes(
    html,
    '<link rel="canonical" href="https://anomalisa.uriv.me/guides"',
  );
  assertStringIncludes(html, '<meta name="description"');
  assertStringIncludes(html, 'property="og:title"');
  assertStringIncludes(html, 'property="og:description"');
  assertStringIncludes(
    html,
    'property="og:url" content="https://anomalisa.uriv.me/guides"',
  );
  assertStringIncludes(html, 'href="/"');
  assertStringIncludes(html, 'href="/docs"');
  assertStringIncludes(html, 'href="/app?from=guides&amp;cta=nav"');
  guideSlugs.forEach((slug) =>
    assertStringIncludes(html, `href="/guides/${slug}"`)
  );
  assertSequentialHeadings(html, "/guides");

  const headRes = await head("/guides");
  assertEquals(headRes.status, 200);
  assertStringIncludes(headRes.headers.get("content-type") ?? "", "text/html");
  assertEquals(await headRes.text(), "");
});

Deno.test("GET and HEAD /guides/:slug serve complete SEO-ready TechArticle guides", async () => {
  await Promise.all(
    guideSlugs.map(async (slug) => {
      const path = `/guides/${slug}`;
      const url = `https://anomalisa.uriv.me${path}`;
      const res = await get(path);
      assertEquals(res.status, 200);
      assertStringIncludes(res.headers.get("content-type") ?? "", "text/html");
      const html = await res.text();

      assertEquals(html.match(/[—–]/g), null, `Found dash in ${path}`);
      assertStringIncludes(html, "<title>");
      assertStringIncludes(html, '<meta name="description"');
      assertStringIncludes(html, `<link rel="canonical" href="${url}"`);
      assertStringIncludes(html, 'property="og:type" content="article"');
      assertStringIncludes(html, 'property="og:title"');
      assertStringIncludes(html, 'property="og:description"');
      assertStringIncludes(html, `property="og:url" content="${url}"`);

      const ldMatch = html.match(
        /<script type="application\/ld\+json">([\s\S]*?)<\/script>/,
      );
      assertEquals(Boolean(ldMatch), true, `Missing JSON-LD on ${path}`);
      const ld = JSON.parse(ldMatch?.[1] ?? "{}");
      assertEquals(ld["@context"], "https://schema.org");
      assertEquals(ld["@type"], "TechArticle");
      assertEquals(ld.url, url);
      assertEquals(
        typeof ld.headline === "string" && ld.headline.length > 0,
        true,
      );
      assertEquals(
        typeof ld.description === "string" && ld.description.length > 0,
        true,
      );

      assertSequentialHeadings(html, path);

      const preTags = Array.from(html.matchAll(/<pre\b[^>]*>/g), (m) => m[0]);
      assertEquals(
        preTags.length > 0,
        true,
        `Expected <pre> code blocks on ${path}`,
      );
      preTags.forEach((tag) => assertStringIncludes(tag, 'tabindex="0"'));

      assertStringIncludes(html, 'href="/"');
      assertStringIncludes(html, 'href="/docs"');
      assertStringIncludes(
        html,
        `href="/app?from=guide&amp;slug=${slug}&amp;cta=nav"`,
      );
      assertStringIncludes(html, 'href="/guides"');
      guideSlugs
        .filter((other) => other !== slug)
        .forEach((other) =>
          assertStringIncludes(html, `href="/guides/${other}"`)
        );

      const headRes = await head(path);
      assertEquals(headRes.status, 200);
      assertStringIncludes(
        headRes.headers.get("content-type") ?? "",
        "text/html",
      );
      assertEquals(await headRes.text(), "");
    }),
  );
});

Deno.test("GET and HEAD unknown guide slugs return 404 and trailing slash resolves", async () => {
  const res = await get("/guides/does-not-exist");
  assertEquals(res.status, 404);
  assertStringIncludes(await res.text(), "404");

  const headRes = await head("/guides/does-not-exist");
  assertEquals(headRes.status, 404);
  assertEquals(await headRes.text(), "");

  const trailing = await get("/guides/cloudflare-workers/");
  assertEquals(trailing.status, 200);
  await trailing.body?.cancel();
});

Deno.test("sitemap.xml and llms.txt include /guides and all guide URLs", async () => {
  const [sitemapRes, llmsRes] = await Promise.all([
    get("/sitemap.xml"),
    get("/llms.txt"),
  ]);
  const sitemap = await sitemapRes.text();
  const llms = await llmsRes.text();
  assertStringIncludes(
    sitemap,
    "<loc>https://anomalisa.uriv.me/calculator</loc>",
  );
  assertStringIncludes(sitemap, "<loc>https://anomalisa.uriv.me/guides</loc>");
  assertStringIncludes(sitemap, "<lastmod>2026-12-31</lastmod>");
  const urlBlocks = Array.from(
    sitemap.matchAll(/<url>([\s\S]*?)<\/url>/g),
    (match) => match[1],
  );
  assertEquals(urlBlocks.length, 18);
  assertEquals(urlBlocks.length, 4 + guideSlugs.length);
  urlBlocks.forEach((block) =>
    assertStringIncludes(block, "<lastmod>2026-12-31</lastmod>")
  );
  assertStringIncludes(llms, "https://anomalisa.uriv.me/calculator");
  assertStringIncludes(llms, "https://anomalisa.uriv.me/guides");
  guideSlugs.forEach((slug) => {
    const url = `https://anomalisa.uriv.me/guides/${slug}`;
    assertStringIncludes(sitemap, `<loc>${url}</loc>`);
    assertStringIncludes(llms, url);
  });
});

Deno.test("GET and HEAD /favicon.ico return 200 with image content-type", async () => {
  const res = await get("/favicon.ico");
  assertEquals(res.status, 200);
  assertStringIncludes(res.headers.get("content-type") ?? "", "image/");
  const bytes = new Uint8Array(await res.arrayBuffer());
  assertEquals(bytes.length > 0, true);

  const headRes = await head("/favicon.ico");
  assertEquals(headRes.status, 200);
  assertStringIncludes(headRes.headers.get("content-type") ?? "", "image/");
  assertEquals(await headRes.text(), "");
});

Deno.test("static routes succeed when TURSO_DATABASE_URL is unset", () =>
  withEnv({
    TURSO_DATABASE_URL: undefined,
    TURSO_AUTH_TOKEN: undefined,
  })(async () => {
    const paths = [
      "/",
      "/docs",
      "/guides",
      "/guides/conversion-drop-alerts",
      "/sitemap.xml",
      "/robots.txt",
      "/llms.txt",
      "/og.png",
      "/icon.png",
      "/favicon.ico",
      "/privacy",
      "/terms",
    ];
    const responses = await Promise.all(paths.map(get));
    await Promise.all(
      responses.map(async (res, index) => {
        assertEquals(res.status, 200, `Expected 200 for ${paths[index]}`);
        await res.body?.cancel();
      }),
    );
  }));

Deno.test("POST / returns 400 on invalid JSON and 500 on runtime Turso errors in getAnomalies/getEventCounts", async () => {
  const invalidRes = await httpHandler(
    new Request("https://anomalisa.uriv.me/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad",
    }),
  );
  assertEquals(invalidRes.status, 400);

  const project = {
    id: "proj-err",
    name: "Err App",
    token: "tok-err",
    owner: { id: "owner-1", email: "owner@example.com" },
  };
  await withEnv({
    TURSO_DATABASE_URL: "https://turso.invalid",
    TURSO_AUTH_TOKEN: "dummy",
  })(() =>
    pipe(
      injectVerifyUserToken((t) =>
        Promise.resolve(t === "owner-bearer" ? project.owner : null)
      ),
      injectProjectLookup((t) =>
        Promise.resolve(t === project.token ? project : null)
      ),
      injectTursoFetch(() => Promise.reject(new Error("Turso unavailable"))),
    )(async () => {
      const makeRpcReq = (endpoint: string) =>
        new Request("https://anomalisa.uriv.me/", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer owner-bearer",
          },
          body: JSON.stringify({ endpoint, payload: { token: project.token } }),
        });

      const anomaliesRes = await httpHandler(makeRpcReq("getAnomalies"));
      assertEquals(anomaliesRes.status, 500);

      const countsRes = await httpHandler(makeRpcReq("getEventCounts"));
      assertEquals(countsRes.status, 500);
    })()
  );
});

type HranaArg = { type?: string; value?: string | number };

type HranaRequest = {
  type?: string;
  stmt?: { sql?: string; sql_id?: number; args?: HranaArg[] };
  batch?: {
    steps?: Array<
      { stmt?: { sql?: string; sql_id?: number; args?: HranaArg[] } }
    >;
  };
  sql_id?: number;
  sql?: string;
};

const extractHranaArgs = (args?: HranaArg[]): Array<string | number> =>
  (args ?? []).map((a) =>
    a.type === "integer" ? Number(a.value) : a.value ?? ""
  );

const makeMockAdminTursoFetch = (
  seenAdminKeys: Set<string>,
) => {
  const stepResult = (sql: string, args: Array<string | number>) => {
    if (sql.includes("INSERT INTO admin_notifications")) {
      const key = String(args[0] ?? "");
      const inserted = !seenAdminKeys.has(key);
      seenAdminKeys.add(key);
      return {
        cols: [],
        rows: [],
        affected_row_count: inserted ? 1 : 0,
        last_insert_rowid: null,
      };
    }
    if (sql.includes("FROM stats")) {
      return {
        cols: [
          { name: "event_name", decltype: "TEXT" },
          { name: "type", decltype: "TEXT" },
          { name: "mean", decltype: "REAL" },
          { name: "m2", decltype: "REAL" },
          { name: "n", decltype: "REAL" },
          { name: "last_bucket", decltype: "TEXT" },
        ],
        rows: [],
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

  return async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const bodyText = input instanceof Request
      ? await input.clone().text()
      : String(init?.body ?? "");
    const parsed: { requests?: HranaRequest[] } = JSON.parse(bodyText || "{}");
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
                return stepResult(sql, extractHranaArgs(step.stmt?.args));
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
          result: stepResult(sql, extractHranaArgs(req.stmt?.args)),
        },
      };
    });
    return new Response(
      JSON.stringify({ baton: null, base_url: null, results }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };
};

Deno.test("quickstart_test does not burn first_event_received while a subsequent real event fires it", () => {
  const project = {
    id: "proj-first-event-guard-1",
    name: "Synthetic App",
    token: "tok-first-event-guard-1",
    owner: { id: "user-guard-1", email: "synthetic-dev@example.test" },
  };
  const seenAdminKeys = new Set<string>();
  const capturedAnalytics: Array<{
    distinctId: string;
    event: string;
    properties: AnalyticsProperties;
  }> = [];
  const capturedEmailSubjects: string[] = [];

  const postEvent = (
    endpoint: "sendEvent" | "sendEvents",
    payload: Record<string, unknown>,
  ) =>
    httpHandler(
      new Request("https://anomalisa.uriv.me/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint, payload }),
      }),
    );

  return withEnv({
    TURSO_DATABASE_URL: "https://turso.invalid",
    TURSO_AUTH_TOKEN: "dummy",
    AGENTMAIL_API_KEY: "test-key",
  })(() =>
    pipe(
      injectProjectLookup((t) =>
        Promise.resolve(t === project.token ? project : null)
      ),
      injectTursoFetch(makeMockAdminTursoFetch(seenAdminKeys)),
      injectEmailFetch((_url, init) => {
        const parsed = JSON.parse(init?.body ? String(init.body) : "{}");
        capturedEmailSubjects.push(String(parsed.subject ?? ""));
        return Promise.resolve(new Response("OK", { status: 200 }));
      }),
      injectCaptureServerEvent((distinctId, event, properties) => {
        capturedAnalytics.push({
          distinctId,
          event,
          properties: properties ?? {},
        });
        return Promise.resolve();
      }),
    )(async () => {
      const testRes = await postEvent("sendEvent", {
        token: project.token,
        userId: "quickstart-test",
        eventName: "quickstart_test",
      });
      assertEquals(testRes.status, 200);
      assertEquals(seenAdminKeys.has(`first_event:${project.id}`), false);
      assertEquals(
        capturedAnalytics.some((e) => e.event === "first_event_received"),
        false,
      );
      assertEquals(
        capturedEmailSubjects.some((s) => s.includes("First event received")),
        false,
      );
      assertEquals(
        capturedAnalytics.some((e) => e.event === "first_test_event_received"),
        true,
      );

      capturedAnalytics.length = 0;
      capturedEmailSubjects.length = 0;

      const realRes = await postEvent("sendEvent", {
        token: project.token,
        userId: "user-42",
        eventName: "signup",
      });
      assertEquals(realRes.status, 200);
      assertEquals(seenAdminKeys.has(`first_event:${project.id}`), true);
      assertEquals(
        capturedAnalytics.filter((e) => e.event === "first_event_received"),
        [{
          distinctId: project.owner.email,
          event: "first_event_received",
          properties: {
            projectId: project.id,
            projectName: project.name,
            eventName: "signup",
            userId: "user-42",
          },
        }],
      );
      assertEquals(
        capturedEmailSubjects.some((s) => s.includes("First event received")),
        true,
      );

      capturedAnalytics.length = 0;
      const secondRealRes = await postEvent("sendEvent", {
        token: project.token,
        userId: "user-43",
        eventName: "purchase",
      });
      assertEquals(secondRealRes.status, 200);
      assertEquals(
        capturedAnalytics.some((e) => e.event === "first_event_received"),
        false,
      );
    })()
  );
});

Deno.test("sendEvents with mixed quickstart_test and real event fires first_event_received for the real event", () => {
  const project = {
    id: "proj-first-event-guard-2",
    name: "Synthetic Batch App",
    token: "tok-first-event-guard-2",
    owner: { id: "user-guard-2", email: "synthetic-batch@example.test" },
  };
  const seenAdminKeys = new Set<string>();
  const capturedAnalytics: Array<{
    distinctId: string;
    event: string;
    properties: AnalyticsProperties;
  }> = [];

  return withEnv({
    TURSO_DATABASE_URL: "https://turso.invalid",
    TURSO_AUTH_TOKEN: "dummy",
    AGENTMAIL_API_KEY: "test-key",
  })(() =>
    pipe(
      injectProjectLookup((t) =>
        Promise.resolve(t === project.token ? project : null)
      ),
      injectTursoFetch(makeMockAdminTursoFetch(seenAdminKeys)),
      injectEmailFetch(() =>
        Promise.resolve(new Response("OK", { status: 200 }))
      ),
      injectCaptureServerEvent((distinctId, event, properties) => {
        capturedAnalytics.push({
          distinctId,
          event,
          properties: properties ?? {},
        });
        return Promise.resolve();
      }),
    )(async () => {
      const res = await httpHandler(
        new Request("https://anomalisa.uriv.me/", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            endpoint: "sendEvents",
            payload: {
              token: project.token,
              events: [
                { eventName: "quickstart_test", userId: "quickstart-test" },
                { eventName: "checkout_started", userId: "user-9" },
              ],
            },
          }),
        }),
      );
      assertEquals(res.status, 200);
      assertEquals(
        capturedAnalytics.filter((e) => e.event === "first_event_received"),
        [{
          distinctId: project.owner.email,
          event: "first_event_received",
          properties: {
            projectId: project.id,
            projectName: project.name,
            eventName: "checkout_started",
            userId: "user-9",
          },
        }],
      );
    })()
  );
});
