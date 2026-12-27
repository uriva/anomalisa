import { type Client, createClient } from "@libsql/client/web";
import { context } from "@uri/inject";

export const tursoRequestTimeoutMs = 10_000;

export const {
  inject: injectTursoFetch,
  access: tursoFetch,
} = context(
  (input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
    fetch(input, init),
);

export const {
  inject: injectTursoTimeoutMs,
  access: tursoTimeoutMs,
} = context(() => tursoRequestTimeoutMs);

const boundedTursoFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> => {
  const timeoutMs = tursoTimeoutMs();
  const controller = new AbortController();
  const timer = setTimeout(
    () =>
      controller.abort(
        new DOMException(
          `Turso request timeout after ${timeoutMs}ms`,
          "TimeoutError",
        ),
      ),
    timeoutMs,
  );
  const callerSignal = init?.signal ??
    (input instanceof Request ? input.signal : undefined);
  const signal = callerSignal
    ? AbortSignal.any([callerSignal, controller.signal])
    : controller.signal;
  return tursoFetch(input, { ...(init ?? {}), signal }).finally(() =>
    clearTimeout(timer)
  );
};

const formatTursoUrl = (url: string) =>
  url.replace(/^turso:\/\//, "https://").replace(/^libsql:\/\//, "https://");

export const createTursoClient = (): Client =>
  createClient({
    url: formatTursoUrl(Deno.env.get("TURSO_DATABASE_URL") ?? ""),
    authToken: Deno.env.get("TURSO_AUTH_TOKEN") ?? "",
    fetch: boundedTursoFetch,
  });

const {
  inject: injectTursoClient,
  access: scopedTursoClient,
} = context((): (() => Client) | null => null);

const createLazyTursoScope = () => {
  const slot: { client: Client | null } = { client: null };
  return {
    get: (): Client => {
      if (!slot.client) slot.client = createTursoClient();
      return slot.client;
    },
    close: () => slot.client?.close(),
  };
};

export const withScopedTurso = <T>(fn: () => Promise<T>): Promise<T> => {
  const scope = createLazyTursoScope();
  return injectTursoClient(() => scope.get)(fn)().finally(scope.close);
};

export const getTurso = (): Client =>
  scopedTursoClient()?.() ?? createTursoClient();

export const conversionSchemaStatements: string[] = [
  `CREATE INDEX IF NOT EXISTS idx_user_counts_project_bucket
      ON user_counts (project_id, bucket);`,
  `CREATE TABLE IF NOT EXISTS daily_event_users (
      project_id TEXT NOT NULL,
      day TEXT NOT NULL,
      event_name TEXT NOT NULL,
      user_count INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, day, event_name)
    );`,
  `CREATE TABLE IF NOT EXISTS daily_pair_users (
      project_id TEXT NOT NULL,
      day TEXT NOT NULL,
      event_a TEXT NOT NULL,
      event_b TEXT NOT NULL,
      user_count INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, day, event_a, event_b)
    );`,
  `CREATE INDEX IF NOT EXISTS idx_daily_event_users_created ON daily_event_users (created_at);`,
  `CREATE INDEX IF NOT EXISTS idx_daily_pair_users_created ON daily_pair_users (created_at);`,
];

export const initTursoSchema = () =>
  getTurso().batch([
    `CREATE TABLE IF NOT EXISTS counts (
      project_id TEXT NOT NULL,
      event_name TEXT NOT NULL,
      bucket TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, event_name, bucket)
    );`,
    `CREATE TABLE IF NOT EXISTS user_counts (
      project_id TEXT NOT NULL,
      event_name TEXT NOT NULL,
      bucket TEXT NOT NULL,
      user_id TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, event_name, bucket, user_id)
    );`,
    `CREATE TABLE IF NOT EXISTS max_user_counts (
      project_id TEXT NOT NULL,
      event_name TEXT NOT NULL,
      bucket TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, event_name, bucket)
    );`,
    `CREATE TABLE IF NOT EXISTS stats (
      project_id TEXT NOT NULL,
      event_name TEXT NOT NULL,
      type TEXT NOT NULL,
      mean REAL NOT NULL,
      m2 REAL NOT NULL,
      n REAL NOT NULL,
      last_bucket TEXT NOT NULL,
      PRIMARY KEY (project_id, event_name, type)
    );`,
    `CREATE TABLE IF NOT EXISTS anomalies (
      project_id TEXT NOT NULL,
      event_name TEXT NOT NULL,
      bucket TEXT NOT NULL,
      metric TEXT NOT NULL,
      user_id TEXT NOT NULL DEFAULT "_",
      expected REAL NOT NULL,
      actual REAL NOT NULL,
      z_score REAL NOT NULL,
      detected_at TEXT NOT NULL,
      trend TEXT,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, event_name, bucket, metric, user_id)
    );`,
    `CREATE TABLE IF NOT EXISTS cooldowns (
      project_id TEXT NOT NULL,
      event_name TEXT NOT NULL,
      metric TEXT NOT NULL,
      direction TEXT NOT NULL,
      user_id TEXT NOT NULL DEFAULT "_",
      actual REAL NOT NULL,
      expires_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, event_name, metric, direction, user_id)
    );`,
    `CREATE TABLE IF NOT EXISTS outgoing_alerts (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      payload TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );`,
    `CREATE TABLE IF NOT EXISTS email_rate_limits (
      to_email TEXT NOT NULL,
      project_name TEXT NOT NULL,
      event_name TEXT NOT NULL,
      day_bucket TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      expires_at INTEGER NOT NULL,
      PRIMARY KEY (to_email, project_name, event_name, day_bucket)
    );`,
    `CREATE TABLE IF NOT EXISTS admin_notifications (
      key TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL
    );`,
    `CREATE TABLE IF NOT EXISTS alert_feedback (
      token TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      event_name TEXT NOT NULL,
      bucket TEXT NOT NULL,
      metric TEXT NOT NULL,
      user_id TEXT NOT NULL DEFAULT "_",
      expected REAL NOT NULL,
      actual REAL NOT NULL,
      z_score REAL NOT NULL,
      anomalies_json TEXT NOT NULL,
      history_json TEXT NOT NULL,
      stats_json TEXT,
      rating TEXT,
      feedback_at INTEGER,
      created_at INTEGER NOT NULL
    );`,
    `CREATE INDEX IF NOT EXISTS idx_alert_feedback_rating ON alert_feedback (rating);`,
    `CREATE INDEX IF NOT EXISTS idx_alert_feedback_project ON alert_feedback (project_id);`,
    `CREATE TABLE IF NOT EXISTS project_github (
      project_id TEXT PRIMARY KEY,
      github_token TEXT NOT NULL,
      github_repo TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );`,
    `CREATE TABLE IF NOT EXISTS alert_github_issues (
      token TEXT PRIMARY KEY,
      issue_url TEXT NOT NULL,
      issue_number INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );`,
    `CREATE TABLE IF NOT EXISTS user_subscriptions (
      user_id TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      plan TEXT NOT NULL DEFAULT 'free',
      status TEXT NOT NULL DEFAULT 'free',
      stripe_customer_id TEXT,
      stripe_subscription_id TEXT,
      current_period_end INTEGER,
      cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );`,
    `CREATE INDEX IF NOT EXISTS idx_user_subscriptions_customer ON user_subscriptions (stripe_customer_id);`,
    `CREATE INDEX IF NOT EXISTS idx_user_subscriptions_sub ON user_subscriptions (stripe_subscription_id);`,
    `CREATE TABLE IF NOT EXISTS monthly_usage (
      user_id TEXT NOT NULL,
      month_bucket TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, month_bucket)
    );`,
    `CREATE TABLE IF NOT EXISTS project_alert_settings (
      project_id TEXT PRIMARY KEY,
      alert_emails TEXT NOT NULL DEFAULT '[]',
      webhook_secret TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL
    );`,
    ...conversionSchemaStatements,
  ], "write");

const knownAdminNotifications = new Set<string>();

export const recordAdminNotificationOnce = async (
  key: string,
): Promise<boolean> => {
  if (knownAdminNotifications.has(key)) return false;
  const res = await getTurso().execute({
    sql:
      `INSERT INTO admin_notifications (key, created_at) VALUES (?, ?) ON CONFLICT DO NOTHING;`,
    args: [key, Date.now()],
  });
  knownAdminNotifications.add(key);
  return res.rowsAffected > 0;
};
