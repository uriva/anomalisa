import type { Anomaly, Metric } from "./src/types.ts";
import { withRetry } from "./src/retry.ts";

const defaultServerUrl = "https://anomalisa.uriv.me";
const clientRequestTimeoutMs = 5_000;
const maxQueuedClientErrors = 10;

const normalizeBaseUrl = (baseUrl?: string): string =>
  (baseUrl?.trim() || defaultServerUrl).replace(/\/+$/, "");

const postJson = async <input, output>(
  url: string,
  params: input,
  authToken?: string,
): Promise<output> => {
  const controller = new AbortController();
  const timer = setTimeout(
    () =>
      controller.abort(
        new DOMException(
          `Anomalisa request timeout after ${clientRequestTimeoutMs}ms`,
          "TimeoutError",
        ),
      ),
    clientRequestTimeoutMs,
  );
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
    },
    body: JSON.stringify(params),
    signal: controller.signal,
  }).finally(() => clearTimeout(timer));
  return response.status === 200 ? response.json() : Promise.reject(
    new Error(`HTTP ${response.status}: ${await response.text()}`),
  );
};

const client =
  (baseUrl?: string, authToken?: string) =>
  <input, output>(params: input): Promise<output> =>
    withRetry(
      2,
      500,
      (p: input) =>
        postJson<input, output>(normalizeBaseUrl(baseUrl), p, authToken),
    )(params);

export type SendEventPayload = {
  token: string;
  userId?: string;
  eventName: string;
  count?: number;
  baseUrl?: string;
};

export type BatchEventItem = {
  eventName: string;
  userId?: string;
  count?: number;
};

export type SendEventsPayload = {
  token: string;
  events: BatchEventItem[];
  baseUrl?: string;
};

export type EventCountBucket = {
  bucket: string;
  count: number;
};

export type EventCounts = Record<string, EventCountBucket[]>;

export type { Anomaly, Metric };

export const sendEvent: (
  payload: SendEventPayload,
) => Promise<Record<string, never>> = ({ baseUrl, ...payload }) =>
  client(baseUrl)({ endpoint: "sendEvent", payload });

export const sendEvents: (
  payload: SendEventsPayload,
) => Promise<Record<string, never>> = ({ baseUrl, ...payload }) =>
  client(baseUrl)({ endpoint: "sendEvents", payload });

export type EventBatcherOptions = {
  token: string;
  baseUrl?: string;
  flushIntervalMs?: number;
  maxBatchSize?: number;
  maxPendingEvents?: number;
  onError?: (error: unknown) => void;
  send?: (payload: SendEventsPayload) => Promise<Record<string, never>>;
};

export type EventBatcher = {
  record: (eventName: string, userId?: string, count?: number) => void;
  flush: () => Promise<void>;
  stop: () => Promise<void>;
};

type TimerHandle = ReturnType<typeof setTimeout>;
type MaybeUnrefTimer = number | { unref?: () => void };

const unrefTimerIfSupported = (timer: MaybeUnrefTimer) => {
  if (typeof timer === "object") {
    timer.unref?.();
    return;
  }
  const deno = Reflect.get(globalThis, "Deno");
  if (typeof deno === "object" && deno !== null) {
    const unrefTimer = Reflect.get(deno, "unrefTimer");
    if (typeof unrefTimer === "function") unrefTimer.call(deno, timer);
  }
};

export const createEventBatcher = ({
  token,
  baseUrl,
  flushIntervalMs = 10_000,
  maxBatchSize = 100,
  maxPendingEvents = 500,
  onError,
  send = sendEvents,
}: EventBatcherOptions): EventBatcher => {
  const state: {
    pending: Map<string, BatchEventItem>;
    pendingCount: number;
    timer: TimerHandle | null;
    inFlight: Promise<void>;
  } = {
    pending: new Map(),
    pendingCount: 0,
    timer: null,
    inFlight: Promise.resolve(),
  };

  const clearScheduledFlush = () => {
    if (state.timer !== null) {
      clearTimeout(state.timer);
      state.timer = null;
    }
  };

  const flush = (): Promise<void> => {
    clearScheduledFlush();
    if (state.pending.size === 0) return state.inFlight;
    const events = [...state.pending.values()];
    state.pending.clear();
    state.pendingCount = 0;
    const next = state.inFlight.then(() =>
      send({ token, events, ...(baseUrl ? { baseUrl } : {}) })
        .then(() => {})
        .catch((err) => {
          onError?.(err);
        })
    );
    state.inFlight = next;
    return next;
  };

  const scheduleFlush = () => {
    if (state.timer !== null || flushIntervalMs <= 0) return;
    const timer = setTimeout(() => {
      state.timer = null;
      flush();
    }, flushIntervalMs);
    state.timer = timer;
    unrefTimerIfSupported(timer);
  };

  const record = (eventName: string, userId?: string, count = 1) => {
    if (!Number.isInteger(count) || count < 1) return;
    const key = userId ? `${eventName}\0${userId}` : eventName;
    const existing = state.pending.get(key);
    state.pending.set(key, {
      eventName,
      ...(userId ? { userId } : {}),
      count: (existing?.count ?? 0) + count,
    });
    state.pendingCount += count;
    if (
      state.pending.size >= maxBatchSize ||
      state.pendingCount >= maxPendingEvents
    ) {
      flush();
      return;
    }
    scheduleFlush();
  };

  const stop = (): Promise<void> => flush();

  return { record, flush, stop };
};

export const getAnomalies: (
  payload: { token: string; baseUrl?: string; authToken?: string },
) => Promise<{ anomalies: Anomaly[] }> = ({ baseUrl, authToken, ...payload }) =>
  client(baseUrl, authToken)({ endpoint: "getAnomalies", payload });

export const getEventCounts: (
  payload: { token: string; baseUrl?: string; authToken?: string },
) => Promise<{ events: EventCounts }> = ({ baseUrl, authToken, ...payload }) =>
  client(baseUrl, authToken)({ endpoint: "getEventCounts", payload });

export type TypedSendEventPayload<EventName extends string = string> = {
  eventName: EventName;
  userId?: string;
  count?: number;
};

export type TypedBatchEventItem<EventName extends string = string> = {
  eventName: EventName;
  userId?: string;
  count?: number;
};

export type TypedSendEventsPayload<EventName extends string = string> = {
  events: TypedBatchEventItem<EventName>[];
};

export type TypedEventBatcher<EventName extends string = string> = {
  record: (eventName: EventName, userId?: string, count?: number) => void;
  flush: () => Promise<void>;
  stop: () => Promise<void>;
};

export type TypedEventBatcherOptions = Omit<
  EventBatcherOptions,
  "token" | "baseUrl"
>;

export type ClientOptions = {
  token: string;
  url?: string;
  baseUrl?: string;
  authToken?: string;
};

export type AnomalisaClient<EventName extends string = string> = {
  sendEvent: (
    payload: TypedSendEventPayload<EventName>,
  ) => Promise<Record<string, never>>;
  sendEvents: (
    payload: TypedSendEventsPayload<EventName>,
  ) => Promise<Record<string, never>>;
  createEventBatcher: (
    options?: TypedEventBatcherOptions,
  ) => TypedEventBatcher<EventName>;
  getAnomalies: (
    options?: { authToken?: string },
  ) => Promise<{ anomalies: Anomaly[] }>;
};

const resolvedBaseUrlField = (
  { url, baseUrl }: ClientOptions,
): { baseUrl?: string } => {
  const resolved = url ?? baseUrl;
  return resolved ? { baseUrl: resolved } : {};
};

export const createClient = <EventName extends string = string>(
  options: ClientOptions,
): AnomalisaClient<EventName> => {
  const baseUrlField = resolvedBaseUrlField(options);
  return {
    sendEvent: (payload) =>
      sendEvent({ token: options.token, ...baseUrlField, ...payload }),
    sendEvents: (payload) =>
      sendEvents({ token: options.token, ...baseUrlField, ...payload }),
    createEventBatcher: (batchOptions) =>
      createEventBatcher({
        token: options.token,
        ...baseUrlField,
        ...batchOptions,
      }),
    getAnomalies: (queryOptions) => {
      const authToken = queryOptions?.authToken ?? options.authToken;
      return getAnomalies({
        token: options.token,
        ...baseUrlField,
        ...(authToken ? { authToken } : {}),
      });
    },
  };
};

const hmacSha256Hex = async (
  secret: string,
  message: string,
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
    encoder.encode(message),
  );
  return Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
};

const constantTimeEqualHex = (a: string, b: string): boolean =>
  a.length === b.length &&
  Array.from(
      { length: a.length },
      (_, i) => a.charCodeAt(i) ^ b.charCodeAt(i),
    ).reduce((diff, xor) => diff | xor, 0) === 0;

const parseSignatureHeader = (sigHeader: string) => {
  const pairs = sigHeader
    .split(",")
    .map((part) => part.trim().split("=", 2))
    .filter((pair) => pair.length === 2);
  const timestampEntry = pairs.find(([k]) => k === "t");
  const timestamp = timestampEntry ? timestampEntry[1] : "";
  const signatures = pairs
    .filter(([k, v]) => k === "v1" && Boolean(v))
    .map(([, v]) => v.toLowerCase());
  return { timestamp, signatures };
};

export const verifyWebhookSignature = async (
  { payload, signature, secret }: {
    payload: string;
    signature: string;
    secret: string;
  },
): Promise<boolean> => {
  if (!secret || !signature) return false;
  const { timestamp, signatures } = parseSignatureHeader(signature);
  if (!/^\d+$/.test(timestamp) || signatures.length === 0) return false;
  const expectedHex = await hmacSha256Hex(secret, `${timestamp}.${payload}`);
  return signatures.filter((sig) => constantTimeEqualHex(sig, expectedHex))
    .length > 0;
};

export const renderErrorEvent = "client_render_error";
export const uncaughtErrorEvent = "client_error";
export const unhandledRejectionEvent = "unhandled_rejection";

type SuppressibleEventLike = {
  reason?: unknown;
  message?: unknown;
  error?: unknown;
  filename?: unknown;
  preventDefault?: unknown;
  stopImmediatePropagation?: unknown;
};

type EventTargetLike = {
  addEventListener: (
    type: string,
    listener: (event: Event) => void,
    options?: boolean | AddEventListenerOptions,
  ) => void;
};

const extensionPrefixes = [
  "chrome-extension://",
  "moz-extension://",
  "safari-extension://",
  "safari-web-extension://",
  "ms-browser-extension://",
  "extension://",
  "webkit-masked-url://",
  "user-script:",
];

const extensionMessages = [
  "Object Not Found Matching Id",
  "The message port closed before a response was received",
  "message channel closed before a response was received",
  "Could not establish connection. Receiving end does not exist",
  "Extension context invalidated",
  "Invalid call to runtime.sendMessage()",
  "No Listener: tabs:",
  "Can't find variable: EmptyRanges",
  'Policy with name "default" already exists',
  "The provider is disconnected from all chains",
  "Failed to connect to MetaMask",
  "MetaMask",
  "Cannot redefine property: web3",
  "xbrowser",
  "reading 'M_ID'",
  "window.webkit.messageHandlers",
  "sendDataToNative",
  "Java object is gone",
  "Java exception was raised",
  "Cannot read properties of undefined (reading 'buffer')",
  "_META.IABInnerFrame",
  "window.ethereum",
  "User rejected the request",
];

const abortMessages = [
  "The play() request was interrupted",
  "play() failed because the user didn't interact",
  "The operation was aborted",
  "Fetch is aborted",
  "The user aborted a request",
  "AbortError",
  "Failed to fetch",
  "Load failed",
  "NetworkError",
  "Network error",
  "signal is aborted",
  "aborted without reason",
  "Operation timed out",
  "transaction timed out",
  "Transaction timed out due to inactivity",
  "Query timed out",
  "The transaction was aborted",
  "Database deleted by request of the user",
  "Connection is closing because of",
  "without an in-progress transaction",
  "createObjectStore",
  "objectStoreNames",
  "Can't find variable: indexedDB",
  "QuotaExceededError",
  "JSON Parse error: Unterminated string",
  "Unterminated string in JSON",
  "Unexpected end of JSON input",
  "JSON.parse: unterminated string",
  "JSON.parse: end of data",
  "Failed to read the 'localStorage' property",
  "reading 'getItem'",
  "reading 'setItem'",
  "reading 'removeItem'",
  "reading 'clear'",
  "Access is denied for this document",
  "SecurityError",
  "Record not found: app-user-magic-code",
  "ServiceWorkerContainer",
  "Failed to register a ServiceWorker",
  "service-worker.js",
  "Please use the 'new' operator, this DOM object constructor cannot be called as a function",
];

const ignoredMessageFragments = [
  "window.webkit.messageHandlers",
  "sendDataToNative",
  "Script error.",
  "ResizeObserver loop",
  "Database deleted by request of the user",
  "Connection is closing because of",
  "IO error",
  "Unknown rejection",
  "Unknown error",
  "Not found",
  "AbortError",
  "The operation was aborted",
  "Fetch is aborted",
  "Java object is gone",
  "Object Not Found Matching Id",
  "Failed to read the 'localStorage' property",
  "reading 'getItem'",
  "reading 'setItem'",
  "reading 'removeItem'",
  "reading 'clear'",
  "localStorage",
  "Access is denied for this document",
  "SecurityError",
  "without an in-progress transaction",
  "Failed to fetch",
  "Load failed",
  "NetworkError",
  "Network error",
  "Failed to connect to MetaMask",
  "MetaMask",
  "web3",
  "The provider is disconnected from all chains",
  "xbrowser",
  "reading 'M_ID'",
  "M_ID",
  "Java exception was raised",
  "The transaction was aborted",
  "Transaction timed out due to inactivity",
  "Operation timed out",
  "transaction timed out",
  "Query timed out",
  "Cannot read properties of undefined (reading 'buffer')",
  "Record not found: app-user-magic-code",
  "createObjectStore",
  "objectStoreNames",
  "Can't find variable: indexedDB",
  "QuotaExceededError",
  "JSON Parse error: Unterminated string",
  "Unterminated string in JSON",
  "Unexpected end of JSON input",
  "JSON.parse: unterminated string",
  "JSON.parse: end of data",
  "_META.IABInnerFrame",
  "window.ethereum",
  "User rejected the request",
  "signal is aborted",
  "aborted without reason",
  "ServiceWorkerContainer",
  "Failed to register a ServiceWorker",
  "service-worker.js",
  "Please use the 'new' operator, this DOM object constructor cannot be called as a function",
];

const translationMessages = [
  "String contained an illegal UTF-16 sequence",
];

const translationKeywords = [
  "translate",
];

const scriptExtensions = [
  ".js",
  ".mjs",
  ".ts",
  ".tsx",
];

const litDomMethods = [
  "nextSibling",
  "insertBefore",
  "removeChild",
  "parentNode",
  "firstChild",
  "setting 'data'",
];

const errorKeys = [
  "message",
  "error",
  "reason",
  "description",
  "detail",
  "details",
  "title",
  "code",
  "type",
  "name",
] as const;

const nonActionableExactMessages = new Set([
  "",
  "null",
  "undefined",
  "error",
  "rejected",
  "{}",
  "[object object]",
  "unhandledrejection",
  "empty error",
  "empty error string",
  "unknown rejection",
  "unknown error",
]);

const botUserAgentFragments = [
  "googlebot",
  "adsbot-google",
  "google-read-aloud",
  "mediapartners-google",
  "apis-google",
  "feedfetcher-google",
  "googleother",
  "bingbot",
  "adidxbot",
  "msnbot",
  "slurp",
  "duckduckbot",
  "baiduspider",
  "yandexbot",
  "sogou",
  "exabot",
  "facebot",
  "facebookexternalhit",
  "ia_archiver",
  "applebot",
  "twitterbot",
  "linkedinbot",
  "slackbot",
  "discordbot",
  "whatsapp",
  "telegrambot",
  "petalbot",
  "bytespider",
  "ahrefsbot",
  "semrushbot",
  "mj12bot",
  "dotbot",
  "headlesschrome",
];

export const isBotUserAgent = (userAgent: string): boolean => {
  const lower = userAgent.toLowerCase();
  return botUserAgentFragments.some((fragment) => lower.includes(fragment));
};

const currentUserAgent = (): string =>
  typeof globalThis.navigator === "object" &&
    globalThis.navigator !== null &&
    typeof globalThis.navigator.userAgent === "string"
    ? globalThis.navigator.userAgent
    : "";

const hasExtensionPrefix = (text: string): boolean =>
  extensionPrefixes.some((prefix) => text.includes(prefix));

const hasScriptExtension = (text: string): boolean =>
  scriptExtensions.some((ext) => text.includes(ext));

const isRecord = (val: unknown): val is Record<string, unknown> =>
  typeof val === "object" && val !== null;

const safeJsonStringify = (obj: unknown): string => {
  try {
    return JSON.stringify(obj);
  } catch {
    return String(obj);
  }
};

const extractPropertyMessage = (obj: Record<string, unknown>): string => {
  if (isRecord(obj.body) && typeof obj.body.message === "string") {
    return obj.body.message;
  }
  const matchingKey = errorKeys.find((key) => key in obj && Boolean(obj[key]));
  if (!matchingKey) {
    if ("status" in obj && typeof obj.status === "number") {
      const statusText = typeof obj.statusText === "string"
        ? obj.statusText
        : "";
      return statusText ? `${obj.status}: ${statusText}` : String(obj.status);
    }
    return safeJsonStringify(obj);
  }
  const val = obj[matchingKey];
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  return messageOf(val);
};

export const messageOf = (reason: unknown): string =>
  reason instanceof Error
    ? reason.message || reason.name
    : typeof reason === "string"
    ? reason || "Empty error string"
    : typeof reason === "number" || typeof reason === "boolean"
    ? String(reason)
    : reason === null
    ? "null"
    : reason === undefined
    ? "undefined"
    : isRecord(reason)
    ? extractPropertyMessage(reason)
    : String(reason) || "Empty error";

const extractStrings = (input: unknown): string[] => {
  if (typeof input === "string") return [input];
  if (!isRecord(input)) return [];
  const keys = [
    "message",
    "stack",
    "filename",
    "fileName",
    "sourceURL",
    "name",
  ];
  return keys
    .map((k) => input[k])
    .filter((v): v is string => typeof v === "string");
};

const extractEventStrings = (event: unknown): string[] =>
  isRecord(event)
    ? [...extractStrings(event.error), ...extractStrings(event)]
    : extractStrings(event);

export const isBrowserExtensionError = (reason: unknown): boolean =>
  extractStrings(reason).some(
    (str) =>
      hasExtensionPrefix(str) ||
      extensionMessages.some((msg) => str.includes(msg)),
  );

export const isExtensionHostObjectRejection = (reason: unknown): boolean =>
  isBrowserExtensionError(reason);

export const isMediaOrNetworkAbortError = (reason: unknown): boolean =>
  extractStrings(reason).some((str) =>
    abortMessages.some((msg) => str.includes(msg))
  );

export const isResizeObserverError = (reason: unknown): boolean =>
  extractStrings(reason).some((str) => str.includes("ResizeObserver"));

export const isNullRejection = (reason: unknown): boolean =>
  reason === null || reason === undefined;

const matchesNextSiblingNullStrings = (strings: string[]): boolean => {
  const combined = strings.join("\n");
  return (
    litDomMethods.some((method) => combined.includes(method)) &&
    (combined.includes("null") || combined.includes("undefined"))
  );
};

export const isNextSiblingNullError = (reason: unknown): boolean =>
  matchesNextSiblingNullStrings(extractEventStrings(reason));

const matchesTranslationStrings = (
  reason: unknown,
  strings: string[],
): boolean => {
  const combined = strings.join("\n");
  const filename = isRecord(reason) && typeof reason.filename === "string"
    ? reason.filename
    : "";
  const hasDocumentFilename =
    (filename.startsWith("http://") || filename.startsWith("https://")) &&
    !hasScriptExtension(filename);
  const hasInlineStackFrame =
    (combined.includes("@http://") || combined.includes("@https://")) &&
    !hasScriptExtension(combined);
  const isInlineInjectedCallStackOverflow =
    combined.includes("Maximum call stack size exceeded") &&
    (combined.includes("http://") || combined.includes("https://")) &&
    !hasScriptExtension(combined);
  return (
    hasDocumentFilename ||
    hasInlineStackFrame ||
    isInlineInjectedCallStackOverflow ||
    strings.some(
      (str) =>
        translationMessages.some((msg) => str.includes(msg)) ||
        (translationKeywords.some((kw) => str.includes(kw)) &&
          (str.includes("encodeURIComponent") ||
            str.includes("URI malformed") ||
            str.includes("URIError"))),
    )
  );
};

export const isBrowserTranslationError = (reason: unknown): boolean =>
  matchesTranslationStrings(reason, extractEventStrings(reason));

const constructorName = (obj: Record<string, unknown>): string =>
  typeof obj.constructor === "function" ? obj.constructor.name : "";

export const isEventRejection = (reason: unknown): boolean => {
  if (!isRecord(reason)) return false;
  if (typeof Event !== "undefined" && reason instanceof Event) return true;
  if (typeof DOMException !== "undefined" && reason instanceof DOMException) {
    return true;
  }
  const tag = Object.prototype.toString.call(reason);
  if (tag.endsWith("Event]") || tag === "[object DOMException]") return true;
  const name = constructorName(reason);
  if (name === "Event" || name.endsWith("Event") || name === "DOMException") {
    return true;
  }
  if (typeof reason.isTrusted === "boolean") return true;
  if (
    typeof reason.message === "string" && reason.message.includes("IDBDatabase")
  ) {
    return true;
  }
  return false;
};

export const isScriptError = (event: unknown): boolean =>
  isRecord(event) && event.message === "Script error." && !event.error;

export const isNextSiblingNullErrorEvent = (event: unknown): boolean =>
  isNextSiblingNullError(event);

export const isBrowserExtensionErrorEvent = (event: unknown): boolean =>
  isRecord(event) &&
  (isBrowserExtensionError(event.error) ||
    isBrowserExtensionError(event.filename) ||
    isBrowserExtensionError(event.message));

export const isResizeObserverErrorEvent = (event: unknown): boolean =>
  isRecord(event) &&
  (isResizeObserverError(event.error) || isResizeObserverError(event.message));

export const isMediaOrNetworkAbortErrorEvent = (event: unknown): boolean =>
  isRecord(event) &&
  (isMediaOrNetworkAbortError(event.error) ||
    isMediaOrNetworkAbortError(event.message));

export const isBrowserTranslationErrorEvent = (event: unknown): boolean =>
  isBrowserTranslationError(event);

export const isIgnorable = (reason: unknown): boolean => {
  if (
    isBotUserAgent(currentUserAgent()) ||
    isNullRejection(reason) ||
    isEventRejection(reason) ||
    isBrowserExtensionError(reason) ||
    isResizeObserverError(reason) ||
    isNextSiblingNullError(reason) ||
    isMediaOrNetworkAbortError(reason) ||
    isBrowserTranslationError(reason)
  ) {
    return true;
  }
  const message = messageOf(reason);
  const lowerMsg = message.toLowerCase().trim();
  if (nonActionableExactMessages.has(lowerMsg)) return true;
  return ignoredMessageFragments.some((fragment) =>
    lowerMsg.includes(fragment.toLowerCase())
  );
};

export const errorEventNames =
  (baseEvent: string) => (reason: unknown): string[] =>
    isIgnorable(reason)
      ? []
      : [baseEvent, `${baseEvent}: ${messageOf(reason)}`.slice(0, 120)];

export const isIgnoredRejection = isIgnorable;

export const isIgnoredErrorEvent = (event: unknown): boolean =>
  isScriptError(event) ||
  isBrowserExtensionErrorEvent(event) ||
  isResizeObserverErrorEvent(event) ||
  isNextSiblingNullErrorEvent(event) ||
  isMediaOrNetworkAbortErrorEvent(event) ||
  isBrowserTranslationErrorEvent(event) ||
  (isRecord(event) &&
    (event.error !== undefined || event.message !== undefined) &&
    isIgnorable(event.error ?? event.message));

const stopEvent = (event: SuppressibleEventLike): void => {
  if (typeof event.preventDefault === "function") event.preventDefault();
  if (typeof event.stopImmediatePropagation === "function") {
    event.stopImmediatePropagation();
  }
};

export const suppressClientErrorEvent = (event: unknown): boolean => {
  if (!isRecord(event) || !isIgnoredErrorEvent(event)) return false;
  stopEvent(event);
  return true;
};

export const suppressClientRejectionEvent = (event: unknown): boolean => {
  if (!isRecord(event) || !isIgnoredRejection(event.reason)) return false;
  stopEvent(event);
  return true;
};

export const suppressEventRejection = suppressClientRejectionEvent;
export const suppressScriptError = suppressClientErrorEvent;

export const installClientErrorSuppression = (
  target: EventTargetLike,
): void => {
  target.addEventListener(
    "error",
    (event) => {
      suppressClientErrorEvent(event);
    },
    true,
  );
  target.addEventListener(
    "unhandledrejection",
    (event) => {
      suppressClientRejectionEvent(event);
    },
    true,
  );
};

export const installEventRejectionSuppression = installClientErrorSuppression;

const report = (
  token: string,
  userId: string | undefined,
  baseUrl: string | undefined,
) => {
  const state: { reporting: boolean; queue: string[] } = {
    reporting: false,
    queue: [],
  };
  const drain = (): void => {
    if (state.reporting || state.queue.length === 0) return;
    const eventName = state.queue.shift();
    if (!eventName) return;
    state.reporting = true;
    sendEvent({
      token,
      eventName,
      ...(userId ? { userId } : {}),
      ...(baseUrl ? { baseUrl } : {}),
    })
      .catch(() => {})
      .finally(() => {
        state.reporting = false;
        drain();
      });
  };
  return (eventName: string) => {
    if (state.queue.length >= maxQueuedClientErrors) return;
    state.queue.push(eventName);
    drain();
  };
};

export const captureClientErrors = (
  { token, userId, baseUrl }: {
    token: string;
    userId?: string;
    baseUrl?: string;
  },
): (eventName: string) => void => {
  const capture = report(token, userId, baseUrl);
  if (typeof globalThis.addEventListener === "function") {
    globalThis.addEventListener(
      "error",
      (event: Event) => {
        if (suppressClientErrorEvent(event)) return;
        if (!(event instanceof ErrorEvent)) return;
        capture(uncaughtErrorEvent);
      },
      true,
    );
    globalThis.addEventListener(
      "unhandledrejection",
      (event: Event) => {
        if (suppressClientRejectionEvent(event)) return;
        capture(unhandledRejectionEvent);
      },
      true,
    );
  }
  return capture;
};
