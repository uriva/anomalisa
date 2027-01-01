import { assertEquals, assertRejects } from "@std/assert";
import {
  captureClientErrors,
  createClient,
  createEventBatcher,
  errorEventNames,
  getAnomalies,
  getEventCounts,
  isBotUserAgent,
  isIgnorable,
  messageOf,
  sendEvent,
  sendEvents,
  verifyWebhookSignature,
} from "./mod.ts";

Deno.test("captureClientErrors — filters out opaque cross-origin Script error and resource load errors", async () => {
  let reportedCount = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input: any) => {
    const url = typeof input === "string" ? input : input?.url ?? String(input);
    if (url.includes("sendEvent") || url.includes("anomalisa")) {
      reportedCount++;
    }
    return new Response(JSON.stringify({ result: {} }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  const listeners: Record<string, ((event: any) => void)[]> = {};
  const origAddEventListener = globalThis.addEventListener;
  (globalThis as any).addEventListener = (
    type: string,
    cb: (event: any) => void,
  ) => {
    listeners[type] = listeners[type] || [];
    listeners[type].push(cb);
  };

  try {
    captureClientErrors({ token: "test-token" });

    const errorListener = listeners["error"]?.[0];
    assertEquals(typeof errorListener, "function");

    // 1. Cross-origin "Script error." without error object
    let scriptPrevented = false;
    let scriptStopped = false;
    const scriptErrorEvent = new ErrorEvent("error", {
      message: "Script error.",
      error: null,
    });
    scriptErrorEvent.preventDefault = () => {
      scriptPrevented = true;
    };
    scriptErrorEvent.stopImmediatePropagation = () => {
      scriptStopped = true;
    };
    errorListener(scriptErrorEvent);
    await new Promise((r) => setTimeout(r, 20));
    assertEquals(reportedCount, 0, "Script error. should be ignored");
    assertEquals(scriptPrevented, true, "Script error. should preventDefault");
    assertEquals(
      scriptStopped,
      true,
      "Script error. should stopImmediatePropagation",
    );

    // 2. Resource load error (e.g. <img> or <script> 404)
    let resourceStopped = false;
    const resourceErrorEvent = new Event("error");
    Object.defineProperty(resourceErrorEvent, "target", {
      value: { tagName: "IMG" },
    });
    resourceErrorEvent.stopImmediatePropagation = () => {
      resourceStopped = true;
    };
    errorListener(resourceErrorEvent);
    await new Promise((r) => setTimeout(r, 20));
    assertEquals(reportedCount, 0, "Resource load error should be ignored");
    assertEquals(
      resourceStopped,
      false,
      "Resource load error should not stopImmediatePropagation",
    );

    // 3. Real runtime error
    let realStopped = false;
    const realErrorEvent = new ErrorEvent("error", {
      message: "Uncaught TypeError: cannot read property of null",
      error: new TypeError("cannot read property of null"),
    });
    realErrorEvent.stopImmediatePropagation = () => {
      realStopped = true;
    };
    errorListener(realErrorEvent);
    await new Promise((r) => setTimeout(r, 20));
    assertEquals(reportedCount, 1, "Real error should be captured");
    assertEquals(
      realStopped,
      false,
      "Real error should not stopImmediatePropagation",
    );
  } finally {
    globalThis.addEventListener = origAddEventListener;
    globalThis.fetch = origFetch;
  }
});

Deno.test("captureClientErrors — unhandledrejection ignores browser extensions, DOM events, null, and ResizeObserver", async () => {
  let reportedCount = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input: any) => {
    const url = typeof input === "string" ? input : input?.url ?? String(input);
    if (url.includes("sendEvent") || url.includes("anomalisa")) {
      reportedCount++;
    }
    return new Response(JSON.stringify({ result: {} }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  const listeners: Record<string, ((event: any) => void)[]> = {};
  const origAddEventListener = globalThis.addEventListener;
  (globalThis as any).addEventListener = (
    type: string,
    cb: (event: any) => void,
  ) => {
    listeners[type] = listeners[type] || [];
    listeners[type].push(cb);
  };

  try {
    captureClientErrors({ token: "test-token" });

    const rejectionListener = listeners["unhandledrejection"]?.[0];
    assertEquals(typeof rejectionListener, "function");

    const fireRejection = async (reason: unknown) => {
      let prevented = false;
      let stopped = false;
      rejectionListener({
        reason,
        preventDefault: () => {
          prevented = true;
        },
        stopImmediatePropagation: () => {
          stopped = true;
        },
      });
      await new Promise((r) => setTimeout(r, 20));
      return { prevented, stopped };
    };

    // 1. Chrome extension stack trace
    const chromeExtErr = new TypeError(
      "Cannot read properties of undefined (reading 'M_ID')",
    );
    chromeExtErr.stack =
      "TypeError: Cannot read properties of undefined (reading 'M_ID')\n    at Z (chrome-extension://eppiocemhmnlbhjplcgkofciiegomcon/executors/200.js:1:761)";
    const extRes = await fireRejection(chromeExtErr);
    assertEquals(
      reportedCount,
      0,
      "Chrome extension rejection should be ignored",
    );
    assertEquals(extRes.prevented, true);
    assertEquals(extRes.stopped, true);

    // 2. Moz extension error
    const mozExtErr = new Error("moz failure");
    mozExtErr.stack =
      "Error: moz failure\n    at moz-extension://1234/content.js:1:1";
    await fireRejection(mozExtErr);
    assertEquals(reportedCount, 0, "Moz extension rejection should be ignored");

    // 3. Extension host object
    await fireRejection(
      "Object Not Found Matching Id:1, MethodName:update, ParamCount:4",
    );
    assertEquals(
      reportedCount,
      0,
      "Extension host object rejection should be ignored",
    );

    // 4. ResizeObserver error
    await fireRejection(
      new Error(
        "ResizeObserver loop completed with undelivered notifications.",
      ),
    );
    assertEquals(
      reportedCount,
      0,
      "ResizeObserver rejection should be ignored",
    );

    // 5. Null rejection
    await fireRejection(null);
    assertEquals(reportedCount, 0, "null rejection should be ignored");

    // 6. Undefined rejection
    await fireRejection(undefined);
    assertEquals(reportedCount, 0, "undefined rejection should be ignored");

    // 7. Raw DOM event rejection (e.g. IndexedDB error event)
    await fireRejection(new Event("error"));
    assertEquals(reportedCount, 0, "Event rejection should be ignored");

    // 8. Browser translation UTF-16 URIError rejection
    const translationErr = new URIError(
      "String contained an illegal UTF-16 sequence.",
    );
    translationErr.stack =
      "?@https://aliceandbot.com/chat:843:22039\ntranslate@https://aliceandbot.com/chat:843:40210";
    await fireRejection(translationErr);
    assertEquals(
      reportedCount,
      0,
      "Browser translation URIError should be ignored",
    );

    // 9. Lit-html DOM mutation null error (e.g. setting 'data' or nextSibling)
    await fireRejection(
      new TypeError("Cannot set properties of null (setting 'data')"),
    );
    assertEquals(
      reportedCount,
      0,
      "Lit-html setting 'data' on null should be ignored",
    );
    await fireRejection(
      new TypeError("Cannot read properties of null (reading 'nextSibling')"),
    );
    assertEquals(
      reportedCount,
      0,
      "Lit-html reading 'nextSibling' on null should be ignored",
    );

    // 10. Media / network abort errors
    await fireRejection(
      new Error("The play() request was interrupted by a call to pause()."),
    );
    await fireRejection(new TypeError("Failed to fetch"));
    await fireRejection(new TypeError("Load failed"));
    assertEquals(
      reportedCount,
      0,
      "Media and network abort rejections should be ignored",
    );

    // 11. Web3 / extension disconnect error
    await fireRejection(
      new Error("The provider is disconnected from all chains."),
    );
    assertEquals(
      reportedCount,
      0,
      "Web3 provider disconnect rejection should be ignored",
    );

    // 12. Real application rejection
    await fireRejection(new Error("real app crash"));
    assertEquals(
      reportedCount,
      1,
      "Real application rejection should be captured",
    );
  } finally {
    globalThis.addEventListener = origAddEventListener;
    globalThis.fetch = origFetch;
  }
});

Deno.test("captureClientErrors — error listener ignores browser extensions and ResizeObserver", async () => {
  let reportedCount = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input: any) => {
    const url = typeof input === "string" ? input : input?.url ?? String(input);
    if (url.includes("sendEvent") || url.includes("anomalisa")) {
      reportedCount++;
    }
    return new Response(JSON.stringify({ result: {} }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  const listeners: Record<string, ((event: any) => void)[]> = {};
  const origAddEventListener = globalThis.addEventListener;
  (globalThis as any).addEventListener = (
    type: string,
    cb: (event: any) => void,
  ) => {
    listeners[type] = listeners[type] || [];
    listeners[type].push(cb);
  };

  try {
    captureClientErrors({ token: "test-token" });

    const errorListener = listeners["error"]?.[0];
    assertEquals(typeof errorListener, "function");

    const fireError = async (event: Event) => {
      errorListener(event);
      await new Promise((r) => setTimeout(r, 20));
    };

    // 1. Chrome extension ErrorEvent filename
    await fireError(
      new ErrorEvent("error", {
        message: "Uncaught TypeError: bad",
        filename:
          "chrome-extension://eppiocemhmnlbhjplcgkofciiegomcon/executors/200.js",
      }),
    );
    assertEquals(
      reportedCount,
      0,
      "Chrome extension ErrorEvent should be ignored",
    );

    // 2. ResizeObserver ErrorEvent
    await fireError(
      new ErrorEvent("error", {
        message:
          "ResizeObserver loop completed with undelivered notifications.",
      }),
    );
    assertEquals(
      reportedCount,
      0,
      "ResizeObserver ErrorEvent should be ignored",
    );

    // 3. Truncated WebSocket frame JSON.parse SyntaxError in @instantdb/core conn.onmessage
    const wsJsonErr = new SyntaxError("JSON Parse error: Unterminated string");
    wsJsonErr.stack =
      "parse@[native code]\n@https://find-scene.com/assets/prerender-DnBpGIPG.js:46:89159";
    await fireError(
      new ErrorEvent("error", {
        message: "SyntaxError: JSON Parse error: Unterminated string",
        filename: "https://find-scene.com/assets/prerender-DnBpGIPG.js",
        error: wsJsonErr,
      }),
    );
    assertEquals(
      reportedCount,
      0,
      "Truncated WebSocket JSON parse ErrorEvent should be ignored",
    );

    // 4. Inline WKWebView user-script ErrorEvent (document URL with no .js script extension)
    const wkUserScriptErr = new TypeError(
      "undefined is not an object (evaluating 's[e]')",
    );
    wkUserScriptErr.stack =
      "insertBefore@[native code]\nglobal code@https://find-scene.com/app:1:4515\nOr@https://find-scene.com/app:1:1498";
    await fireError(
      new ErrorEvent("error", {
        message: "TypeError: undefined is not an object (evaluating 's[e]')",
        filename: "https://find-scene.com/app",
        error: wkUserScriptErr,
      }),
    );
    assertEquals(
      reportedCount,
      0,
      "Inline WKWebView user-script ErrorEvent without script extension should be ignored",
    );

    // 5. Real runtime error
    await fireError(
      new ErrorEvent("error", {
        message: "Uncaught ReferenceError: foo is not defined",
        filename: "https://example.com/app.js",
        error: new ReferenceError("foo is not defined"),
      }),
    );
    assertEquals(
      reportedCount,
      1,
      "Real runtime ErrorEvent should be captured",
    );
  } finally {
    globalThis.addEventListener = origAddEventListener;
    globalThis.fetch = origFetch;
  }
});

Deno.test("messageOf extracts detailed error messages from various structures", () => {
  assertEquals(messageOf(new Error("Network failed")), "Network failed");
  assertEquals(messageOf(new Error("")), "Error");
  assertEquals(messageOf("Direct error string"), "Direct error string");
  assertEquals(messageOf({ error: "API key invalid" }), "API key invalid");
  assertEquals(
    messageOf({ error: new Error("Nested error") }),
    "Nested error",
  );
  assertEquals(messageOf({ reason: "Session expired" }), "Session expired");
  assertEquals(
    messageOf({ status: 500, statusText: "Internal Server Error" }),
    "500: Internal Server Error",
  );
  assertEquals(messageOf({ status: 404 }), "404");
  assertEquals(
    messageOf({ details: "Quota limit exceeded" }),
    "Quota limit exceeded",
  );
  assertEquals(
    messageOf({ body: { message: "Record not found: app-user-magic-code" } }),
    "Record not found: app-user-magic-code",
  );
  assertEquals(messageOf(null), "null");
  assertEquals(messageOf(undefined), "undefined");
  assertEquals(messageOf(404), "404");
  assertEquals(messageOf(false), "false");
  assertEquals(messageOf({ customField: 123 }), '{"customField":123}');
  assertEquals(messageOf({}), "{}");

  const circular: Record<string, unknown> = { name: "Circular" };
  circular.self = circular;
  assertEquals(messageOf(circular).includes("Circular"), true);
});

Deno.test("isIgnorable identifies browser-level, storage, WebView, and expected auth noise", () => {
  assertEquals(
    isIgnorable(
      new Error(
        "ResizeObserver loop completed with undelivered notifications.",
      ),
    ),
    true,
  );
  assertEquals(isIgnorable("Script error."), true);
  assertEquals(isIgnorable(null), true);
  assertEquals(isIgnorable(undefined), true);
  assertEquals(isIgnorable("Not found"), true);
  assertEquals(
    isIgnorable("AbortError: signal is aborted without reason"),
    true,
  );
  assertEquals(isIgnorable("Unknown rejection"), true);
  assertEquals(isIgnorable("unknown rejection"), true);
  assertEquals(isIgnorable("error"), true);
  assertEquals(isIgnorable("ERROR"), true);
  assertEquals(isIgnorable({}), true);
  assertEquals(isIgnorable("{}"), true);
  assertEquals(isIgnorable("[object Object]"), true);
  assertEquals(isIgnorable("unhandledrejection"), true);
  assertEquals(isIgnorable("Unknown error"), true);
  assertEquals(
    isIgnorable("Error invoking postMessage: Java object is gone"),
    true,
  );
  assertEquals(isIgnorable("Object Not Found Matching Id: 1"), true);
  assertEquals(
    isIgnorable(
      new Error(
        "Failed to read the 'localStorage' property from 'Window': Access is denied for this document.",
      ),
    ),
    true,
  );
  assertEquals(
    isIgnorable(
      new TypeError("Cannot read properties of null (reading 'getItem')"),
    ),
    true,
  );
  assertEquals(
    isIgnorable(
      "UnknownError: Attempt to get records from database without an in-progress transaction",
    ),
    true,
  );
  assertEquals(isIgnorable(new TypeError("Failed to fetch")), true);
  assertEquals(isIgnorable("Load failed"), true);
  assertEquals(
    isIgnorable("NetworkError when attempting to fetch resource"),
    true,
  );
  assertEquals(isIgnorable(new Error("Failed to connect to MetaMask")), true);
  assertEquals(
    isIgnorable(
      new TypeError("Cannot read properties of undefined (reading 'M_ID')"),
    ),
    true,
  );
  assertEquals(isIgnorable("Cannot redefine property: web3"), true);
  assertEquals(
    isIgnorable("The provider is disconnected from all chains."),
    true,
  );
  assertEquals(isIgnorable("xbrowser is not defined"), true);
  assertEquals(
    isIgnorable(
      "Error invoking postMessage: Java exception was raised during method invocation",
    ),
    true,
  );
  assertEquals(
    isIgnorable(
      "The transaction was aborted, so the request cannot be fulfilled.",
    ),
    true,
  );
  assertEquals(isIgnorable("Transaction timed out due to inactivity."), true);
  assertEquals(
    isIgnorable(new Error("Operation timed out: handle-receive")),
    true,
  );
  assertEquals(isIgnorable(new Error("Query timed out")), true);
  assertEquals(
    isIgnorable(
      new Error("Cannot read properties of undefined (reading 'buffer')"),
    ),
    true,
  );
  assertEquals(
    isIgnorable(new Error("Record not found: app-user-magic-code")),
    true,
  );
  assertEquals(
    isIgnorable(
      "Failed to execute 'createObjectStore' on 'IDBDatabase': The database is not running a version change trans",
    ),
    true,
  );
  assertEquals(isIgnorable(new Error("Rejected")), true);
  const swErr = new Error("Custom SW error");
  swErr.stack =
    "Error: Custom SW error\n    at ServiceWorkerContainer.register (<anonymous>:453:195)";
  assertEquals(isIgnorable(swErr), true);
  assertEquals(
    isIgnorable("Script https://topicmatch.xyz/service-worker.js load failed"),
    true,
  );
  assertEquals(
    isIgnorable(
      new TypeError(
        "Failed to construct 'WebSocket': Please use the 'new' operator, this DOM object constructor cannot be called as a function.",
      ),
    ),
    true,
  );
  assertEquals(
    isIgnorable(new SyntaxError("JSON Parse error: Unterminated string")),
    true,
  );
  assertEquals(
    isIgnorable(new SyntaxError("Unexpected end of JSON input")),
    true,
  );
  assertEquals(
    isIgnorable(
      new TypeError(
        "undefined is not an object (evaluating 'i.objectStoreNames')",
      ),
    ),
    true,
  );
  assertEquals(
    isIgnorable(new ReferenceError("Can't find variable: indexedDB")),
    true,
  );
  assertEquals(
    isIgnorable(
      new TypeError(
        "undefined is not an object (evaluating 'window._META.IABInnerFrame')",
      ),
    ),
    true,
  );
  assertEquals(isIgnorable(new Error("QuotaExceededError")), true);
  assertEquals(isIgnorable({ isTrusted: true, type: "error" }), true);
  assertEquals(isIgnorable({ error: "API failure" }), false);
  assertEquals(
    isIgnorable(new Error("Cannot read properties of null (reading 'map')")),
    false,
  );
});

Deno.test("isBotUserAgent identifies search and ad crawlers and isIgnorable ignores errors from crawler user-agents", () => {
  assertEquals(
    isBotUserAgent("AdsBot-Google (+http://www.google.com/adsbot.html)"),
    true,
  );
  assertEquals(
    isBotUserAgent(
      "Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.8010.52 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    ),
    true,
  );
  assertEquals(
    isBotUserAgent(
      "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36 (compatible; Google-Read-Aloud; +https://support.google.com/webmasters/answer/1061943)",
    ),
    true,
  );
  assertEquals(
    isBotUserAgent(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6.1 Mobile/15E148 Safari/604.1",
    ),
    false,
  );
  assertEquals(isBotUserAgent("Deno/2.7.9"), false);
});

Deno.test("errorEventNames returns base + detail for actionable errors and empty array for noise", () => {
  assertEquals(
    errorEventNames("client_render_error")(
      new Error("Object.hasOwn is not a function"),
    ),
    [
      "client_render_error",
      "client_render_error: Object.hasOwn is not a function",
    ],
  );
  assertEquals(errorEventNames("client_render_error")(null), []);
  assertEquals(
    errorEventNames("client_render_error")(new TypeError("Failed to fetch")),
    [],
  );
  const events = errorEventNames("client_render_error")(
    new Error("x".repeat(200)),
  );
  assertEquals(events[1].length, 120);
  assertEquals(events[1].startsWith("client_render_error: "), true);
});

const signHeader = async (
  body: string,
  secret: string,
  timestampSeconds: number,
): Promise<string> => {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(`${timestampSeconds}.${body}`),
  );
  const hex = Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `t=${timestampSeconds},v1=${hex}`;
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

Deno.test("SDK methods use default baseUrl, forward optional authToken, and strip trailing slash", async () => {
  const calls: {
    url: string;
    auth: string | null;
    body: {
      endpoint: string;
      payload: {
        token: string;
        eventName?: string;
        userId?: string;
        count?: number;
        events?: { eventName: string; userId?: string; count?: number }[];
      };
    };
  }[] = [];

  await withStubbedFetch(
    (input, init) => {
      calls.push({
        url: String(input),
        auth: new Headers(init?.headers).get("authorization"),
        body: JSON.parse(String(init?.body ?? "{}")),
      });
      return Promise.resolve(
        new Response(JSON.stringify({ anomalies: [], events: {} }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    },
    async () => {
      await sendEvent({ token: "tok", eventName: "signup" });
      await sendEvent({
        token: "tok",
        userId: "u1",
        eventName: "purchase",
        baseUrl: "https://selfhosted.example.com///",
      });
      await getAnomalies({
        token: "tok",
        baseUrl: "https://selfhosted.example.com/",
        authToken: "owner-session-token",
      });
      await getEventCounts({
        token: "tok",
        baseUrl: "https://selfhosted.example.com/",
      });
    },
  );

  assertEquals(calls.length, 4);
  assertEquals(calls[0].url, "https://anomalisa.uriv.me");
  assertEquals(calls[0].auth, null);
  assertEquals(calls[0].body, {
    endpoint: "sendEvent",
    payload: { token: "tok", eventName: "signup" },
  });
  assertEquals(calls[1].url, "https://selfhosted.example.com");
  assertEquals(calls[1].auth, null);
  assertEquals(calls[1].body, {
    endpoint: "sendEvent",
    payload: { token: "tok", userId: "u1", eventName: "purchase" },
  });
  assertEquals(calls[2].url, "https://selfhosted.example.com");
  assertEquals(calls[2].auth, "Bearer owner-session-token");
  assertEquals(calls[2].body, {
    endpoint: "getAnomalies",
    payload: { token: "tok" },
  });
  assertEquals(calls[3].url, "https://selfhosted.example.com");
  assertEquals(calls[3].auth, null);
  assertEquals(calls[3].body, {
    endpoint: "getEventCounts",
    payload: { token: "tok" },
  });
});

Deno.test("sendEvent fails immediately on HTTP 4xx without retrying", async () => {
  const state = { attempts: 0 };
  await withStubbedFetch(
    () => {
      state.attempts += 1;
      return Promise.resolve(new Response("invalid token", { status: 401 }));
    },
    async () => {
      await assertRejects(
        () => sendEvent({ token: "bad", eventName: "signup" }),
        Error,
        "HTTP 401: invalid token",
      );
    },
  );
  assertEquals(state.attempts, 1);
});

Deno.test("verifyWebhookSignature validates X-Anomalisa-Signature headers", async () => {
  const payload = JSON.stringify({
    projectId: "proj-1",
    eventName: "signup",
    bucket: "2026-02-23T14",
    expected: 10,
    actual: 45,
    zScore: 5.2,
    detectedAt: "2026-02-23T15:00:00.000Z",
    metric: "totalCount",
  });
  const secret = "whsec_unit_test_secret";
  const signature = await signHeader(payload, secret, 1700000000);

  assertEquals(
    await verifyWebhookSignature({ payload, signature, secret }),
    true,
  );
  assertEquals(
    await verifyWebhookSignature({
      payload: payload + " ",
      signature,
      secret,
    }),
    false,
  );
  assertEquals(
    await verifyWebhookSignature({
      payload,
      signature,
      secret: "whsec_wrong",
    }),
    false,
  );
  assertEquals(
    await verifyWebhookSignature({
      payload,
      signature: "t=1700000000,v1=deadbeef",
      secret,
    }),
    false,
  );
  assertEquals(
    await verifyWebhookSignature({
      payload,
      signature: "invalid-header",
      secret,
    }),
    false,
  );
  assertEquals(
    await verifyWebhookSignature({
      payload,
      signature: "t=notanumber,v1=deadbeef",
      secret,
    }),
    false,
  );
  assertEquals(
    await verifyWebhookSignature({ payload, signature, secret: "" }),
    false,
  );
});

const tick = () => new Promise((r) => setTimeout(r, 0));

Deno.test("captureClientErrors queues concurrent errors, forwards baseUrl, caps queue, and swallows failures", async () => {
  const sent: { url: string; eventName: string; userId?: string }[] = [];
  const resolvers: (() => void)[] = [];
  const originalAddEventListenerDesc = Object.getOwnPropertyDescriptor(
    globalThis,
    "addEventListener",
  );
  Object.defineProperty(globalThis, "addEventListener", {
    configurable: true,
    value: () => {},
  });

  const settleAll = async (remaining = 30): Promise<void> => {
    await tick();
    const next = resolvers.shift();
    if (!next) {
      return remaining > 0 ? settleAll(remaining - 1) : undefined;
    }
    next();
    return settleAll(remaining);
  };

  try {
    await withStubbedFetch(
      (input, init) => {
        const parsed = JSON.parse(String(init?.body ?? "{}"));
        sent.push({
          url: String(input),
          eventName: parsed.payload.eventName,
          userId: parsed.payload.userId,
        });
        return new Promise<Response>((resolve) => {
          resolvers.push(() => {
            resolve(
              parsed.payload.eventName === "err-1"
                ? new Response("rejected", { status: 400 })
                : new Response("{}", { status: 200 }),
            );
          });
        });
      },
      async () => {
        const capture = captureClientErrors({
          token: "tok",
          userId: "u42",
          baseUrl: "https://selfhosted.example.com/",
        });
        Array.from({ length: 15 }, (_, i) => `err-${i + 1}`).forEach(capture);

        assertEquals(sent.length, 1);
        assertEquals(sent[0], {
          url: "https://selfhosted.example.com",
          eventName: "err-1",
          userId: "u42",
        });

        await settleAll();
      },
    );
  } finally {
    if (originalAddEventListenerDesc) {
      Object.defineProperty(
        globalThis,
        "addEventListener",
        originalAddEventListenerDesc,
      );
    }
  }

  assertEquals(sent.length, 11);
  assertEquals(
    sent.map((s) => s.eventName),
    Array.from({ length: 11 }, (_, i) => `err-${i + 1}`),
  );
});

Deno.test("sendEvents sends batched events and createEventBatcher coalesces duplicates", async () => {
  const calls: { url: string; body: Record<string, unknown> }[] = [];

  await withStubbedFetch(
    (input, init) => {
      calls.push({
        url: String(input),
        body: JSON.parse(String(init?.body ?? "{}")),
      });
      return Promise.resolve(
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    },
    async () => {
      await sendEvents({
        token: "tok",
        baseUrl: "https://selfhosted.example.com/",
        events: [{ eventName: "signup", userId: "u1", count: 3 }],
      });

      const batcher = createEventBatcher({
        token: "tok",
        baseUrl: "https://selfhosted.example.com/",
        flushIntervalMs: 60_000,
        maxBatchSize: 10,
      });
      batcher.record("msg", "u1");
      batcher.record("msg", "u1", 4);
      batcher.record("msg", "u2");
      batcher.record("ping");
      batcher.record("ping", undefined, 2);
      await batcher.stop();
    },
  );

  assertEquals(calls.length, 2);
  assertEquals(calls[0], {
    url: "https://selfhosted.example.com",
    body: {
      endpoint: "sendEvents",
      payload: {
        token: "tok",
        events: [{ eventName: "signup", userId: "u1", count: 3 }],
      },
    },
  });
  assertEquals(calls[1], {
    url: "https://selfhosted.example.com",
    body: {
      endpoint: "sendEvents",
      payload: {
        token: "tok",
        events: [
          { eventName: "msg", userId: "u1", count: 5 },
          { eventName: "msg", userId: "u2", count: 1 },
          { eventName: "ping", count: 3 },
        ],
      },
    },
  });
});

type AssertTrue<T extends true> = T;
type IsExact<A, B> = (<T>() => T extends A ? 1 : 2) extends
  (<T>() => T extends B ? 1 : 2) ? true : false;

Deno.test("createClient preserves EventName union types and delegates all methods", async () => {
  type AppEvent = "signup" | "checkout_completed" | "api_5xx";

  const typedClient = createClient<AppEvent>({
    token: "proj-tok",
    url: "https://selfhosted.example.com///",
  });
  const defaultClient = createClient({ token: "default-tok" });

  type _SendEventNameExact = AssertTrue<
    IsExact<Parameters<typeof typedClient.sendEvent>[0]["eventName"], AppEvent>
  >;
  type _SendEventsNameExact = AssertTrue<
    IsExact<
      Parameters<typeof typedClient.sendEvents>[0]["events"][number][
        "eventName"
      ],
      AppEvent
    >
  >;
  type _BatcherRecordNameExact = AssertTrue<
    IsExact<
      Parameters<ReturnType<typeof typedClient.createEventBatcher>["record"]>[
        0
      ],
      AppEvent
    >
  >;
  type _DefaultEventNameExact = AssertTrue<
    IsExact<Parameters<typeof defaultClient.sendEvent>[0]["eventName"], string>
  >;
  const typeProofs: [
    _SendEventNameExact,
    _SendEventsNameExact,
    _BatcherRecordNameExact,
    _DefaultEventNameExact,
  ] = [true, true, true, true];
  assertEquals(typeProofs, [true, true, true, true]);

  const calls: {
    url: string;
    auth: string | null;
    body: {
      endpoint: string;
      payload: {
        token: string;
        eventName?: string;
        userId?: string;
        count?: number;
        events?: { eventName: string; userId?: string; count?: number }[];
      };
    };
  }[] = [];

  await withStubbedFetch(
    (input, init) => {
      calls.push({
        url: String(input),
        auth: new Headers(init?.headers).get("authorization"),
        body: JSON.parse(String(init?.body ?? "{}")),
      });
      return Promise.resolve(
        new Response(JSON.stringify({ anomalies: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    },
    async () => {
      await typedClient.sendEvent({
        eventName: "checkout_completed",
        userId: "user-42",
        count: 2,
      });
      await typedClient.sendEvents({
        events: [
          { eventName: "signup", userId: "user-42" },
          { eventName: "api_5xx", count: 3 },
        ],
      });
      const batcher = typedClient.createEventBatcher({
        flushIntervalMs: 60_000,
        maxBatchSize: 10,
      });
      batcher.record("signup", "user-7");
      batcher.record("signup", "user-7", 2);
      await batcher.stop();
      const { anomalies } = await typedClient.getAnomalies({
        authToken: "session-abc",
      });
      assertEquals(anomalies, []);
      await defaultClient.sendEvent({ eventName: "any_custom_event" });
    },
  );

  assertEquals(calls, [
    {
      url: "https://selfhosted.example.com",
      auth: null,
      body: {
        endpoint: "sendEvent",
        payload: {
          token: "proj-tok",
          eventName: "checkout_completed",
          userId: "user-42",
          count: 2,
        },
      },
    },
    {
      url: "https://selfhosted.example.com",
      auth: null,
      body: {
        endpoint: "sendEvents",
        payload: {
          token: "proj-tok",
          events: [
            { eventName: "signup", userId: "user-42" },
            { eventName: "api_5xx", count: 3 },
          ],
        },
      },
    },
    {
      url: "https://selfhosted.example.com",
      auth: null,
      body: {
        endpoint: "sendEvents",
        payload: {
          token: "proj-tok",
          events: [{ eventName: "signup", userId: "user-7", count: 3 }],
        },
      },
    },
    {
      url: "https://selfhosted.example.com",
      auth: "Bearer session-abc",
      body: {
        endpoint: "getAnomalies",
        payload: { token: "proj-tok" },
      },
    },
    {
      url: "https://anomalisa.uriv.me",
      auth: null,
      body: {
        endpoint: "sendEvent",
        payload: { token: "default-tok", eventName: "any_custom_event" },
      },
    },
  ]);
});
