# anomalisa

You're shipping fast. Multiple projects, lots of moving parts. Something breaks
or spikes at 2am and you find out the next morning from a user complaint.

Anomalisa watches your event streams and emails you when something weird
happens. A sudden spike in signups, a drop in purchases, one user hammering your
API 100x more than normal. You send events, it learns what's normal, and it
tells you when things aren't.

No dashboards to check. No thresholds to configure. Just email alerts when the
math says something is off.

**Try it now at [anomalisa.uriv.me](https://anomalisa.uriv.me)**

- **Get a free project token:**
  [anomalisa.uriv.me/app](https://anomalisa.uriv.me/app)
- **Zero-login anomaly & conversion-drop calculator:**
  [anomalisa.uriv.me/calculator](https://anomalisa.uriv.me/calculator)
- **Try the interactive simulator:**
  [anomalisa.uriv.me/#playground](https://anomalisa.uriv.me/#playground)
- **TypeScript framework & use-case guides:**
  [anomalisa.uriv.me/guides](https://anomalisa.uriv.me/guides)

This is also fully open source. Run it yourself, fork it, rip it apart.

## how it works

You send events with a project token and optional user id. Anomalisa counts them
in hourly buckets (`YYYY-MM-DDTHH`) and maintains a decaying Welford's online
algorithm baseline (`statsDecay = 0.98`, `minDataPoints = 3`,
`minColdStartCount = 5`) per event.

It tracks five metrics independently:

- **`totalCount`**: Uses a two-sided Poisson test (`p < 1e-3`, encoding
  `-log10(p)` in `zScore`) when variance is near-Poisson, falling back to `3σ`
  (`zScoreThreshold = 3`) when overdispersed (`stdDev > max(1, sqrt(mean))`).
  Includes cold-start burst detection (`count >= 5` when `n < 3`), live mid-hour
  spike checks, and per-hour-of-day (`byHour:<HH>`) seasonality.
- **`percentageSpike`**: Fires when an hourly count is `>100%` above the rolling
  mean (`diff >= 3`, `mean >= 10`, `z >= 2.5`) and is not explained by
  `byHour:<HH>` seasonality.
- **`percentageDrop`**: Fires on a single-hour `>50%` drop (`mean >= 30`,
  `diff >= 3`, `z >= 1.05`) or a rolling 2h/6h/24h drop against the prior 3-6
  days (`z >= 2.5`; skipped for error/failure events).
- **`userSpike`**: Tracks the highest single-user count per hourly bucket into a
  per-event `"perUser"` Welford baseline (`0.98` decay), and alerts when any
  single user's current-hour count exceeds it by `> 3.5σ` (`minDataPoints = 3`,
  `count >= 3`, and `count >= 5` if `0 < mean < 1`).
- **`conversionDrop`**: Zero-config cross-event funnel detection. Discovers
  coupled event pairs (`A -> B`, baseline conversion `>= 25%`) from daily unique
  identified users (`>= 15` distinct users) and alerts once daily when the 2-4
  day conversion rate drops significantly below the prior 14-day baseline
  (`z <= -3.0`, `>= 8` percentage points and `>= 10%` relative drop).

No configuration needed. It learns from the data, applies a 48-hour directional
cooldown to prevent alert spam unless an anomaly escalates by >2x, and stays
quiet during the initial cold start (`minDataPoints = 3`) unless a rare burst
(`count >= 5`) occurs.

## quickstart

Install with npm:

```
npm i anomalisa
```

Or with Deno:

```
deno add npm:anomalisa
```

Send events from your app with a typed client (`createClient<EventName>`):

```ts
import { createClient } from "anomalisa";

type AppEvent = "signup" | "purchase" | "api_5xx";

const anomalisa = createClient<AppEvent>({
  token: process.env.ANOMALISA_TOKEN ?? "",
});

await anomalisa.sendEvent({
  eventName: "purchase",
  userId: "user-123",
});
```

Or call the standalone `sendEvent` helper directly:

```ts
import { sendEvent } from "anomalisa";

await sendEvent({
  token: "your-project-token",
  userId: "user-123",
  eventName: "purchase",
});
```

Get your token by signing up at
[anomalisa.uriv.me/app](https://anomalisa.uriv.me/app), creating a project, and
copying the token.

## cli (`npx anomalisa`)

Run local statistical checks with zero install (exits `0` normal, `1` anomaly
detected, `2` usage/parse error) or send live events from scripts and CI:

```bash
# Check hourly event counts (Welford + Poisson / 3-sigma)
npx anomalisa check "46,51,44,49,4"
npx anomalisa check --json "46,51,44,49,47"

# Check per-user hourly spikes (3.5-sigma Welford baseline)
npx anomalisa check --user-spike "1,2,1,2,14"

# Check funnel conversion drops (naive vs repeat-user dispersion-adjusted)
printf "120,18\n115,17\n125,19\n118,3\n" | npx anomalisa check --conversion

# Send a live event (or set ANOMALISA_TOKEN)
npx anomalisa send --token "your-project-token" --event purchase --user user-123
```

Or send an event directly over HTTP with `curl`:

```bash
curl -X POST https://anomalisa.uriv.me \
  -H "Content-Type: application/json" \
  -d '{"endpoint":"sendEvent","payload":{"token":"your-project-token","userId":"user-123","eventName":"purchase"}}'
```

For high-throughput workloads, send up to 500 events in one request with
`sendEvents` or coalesce counts in memory with `createEventBatcher`:

```ts
import { createEventBatcher, sendEvents } from "anomalisa";

await sendEvents({
  token: "your-project-token",
  events: [
    { eventName: "purchase", userId: "user-123" },
    { eventName: "api_request", count: 25 },
  ],
});

const batcher = createEventBatcher({
  token: "your-project-token",
  flushIntervalMs: 10_000,
  maxBatchSize: 100,
  maxPendingEvents: 500,
});
batcher.record("api_request", "user-123");
batcher.record("api_request", "user-123");
await batcher.stop();
```

View detected anomalies and hourly event counts in the
[dashboard](https://anomalisa.uriv.me/app), or query them programmatically by
passing your project owner session `authToken` (sent as
`Authorization: Bearer <authToken>`; omitting `authToken` returns `HTTP 401`):

```ts
import { getAnomalies, getEventCounts } from "anomalisa";

const token = "your-project-token";
const authToken = process.env.ANOMALISA_AUTH_TOKEN ?? "";

const { anomalies } = await getAnomalies({ token, authToken });
const { events } = await getEventCounts({ token, authToken });
```

Each anomaly looks like:

```json
{
  "projectId": "abc-123",
  "eventName": "purchase",
  "bucket": "2026-02-23T14",
  "expected": 48.5,
  "actual": 3,
  "zScore": 4.21,
  "metric": "totalCount",
  "detectedAt": "2026-02-23T15:00:01.234Z"
}
```

`metric` can be `"totalCount"`, `"percentageSpike"`, `"percentageDrop"`,
`"userSpike"`, or `"conversionDrop"`. For per-user spikes, `metric` is
`"userSpike"` and `userId` is included.

Pass an optional `baseUrl` (defaults to `"https://anomalisa.uriv.me"`) to
`sendEvent`, `sendEvents`, `createEventBatcher`, `getAnomalies`,
`getEventCounts`, or `captureClientErrors` when pointing at a self-hosted
instance.

Verify signed webhook deliveries (`X-Anomalisa-Signature`) using Web Crypto
HMAC-SHA256:

```ts
import { verifyWebhookSignature } from "anomalisa";

const valid = await verifyWebhookSignature({
  payload: rawBody,
  signature: req.headers.get("x-anomalisa-signature") ?? "",
  secret: process.env.ANOMALISA_WEBHOOK_SECRET ?? "",
});
```

Capture frontend browser errors automatically (filters out bots, browser
extensions, and opaque cross-origin noise; sends zero PII):

```ts
import { captureClientErrors } from "anomalisa";

captureClientErrors({ token: "your-project-token" });
```

See the full API, detection math, and signed webhook docs at
[anomalisa.uriv.me/docs](https://anomalisa.uriv.me/docs) and the package on
[npm](https://www.npmjs.com/package/anomalisa).

## self-hosting

Clone the repo and create a `.env`:

```
# Required
TURSO_DATABASE_URL=your-turso-database-url
TURSO_AUTH_TOKEN=your-turso-auth-token
INSTANTDB_APP_ID=your-instantdb-app-id
INSTANTDB_ADMIN_TOKEN=your-instantdb-admin-token
AGENTMAIL_API_KEY=your-agentmail-api-key
GEMINI_API_KEY=your-gemini-api-key
STRIPE_SECRET_KEY=your-stripe-secret-key
STRIPE_WEBHOOK_SECRET=your-stripe-webhook-secret

# Optional (falls back to inline $15/mo recurring price)
STRIPE_PRO_PRICE_ID=your-stripe-pro-price-id

# Optional: only needed if you self-host InstantDB (omit to use InstantDB Cloud)
INSTANTDB_API_URI=https://api.instantdb.example.com
# Optional: defaults to ws(s)://<INSTANTDB_API_URI host>/runtime/session
INSTANTDB_WEBSOCKET_URI=wss://api.instantdb.example.com/runtime/session
```

You'll need a [Turso](https://turso.tech) database for event counts, Welford
baselines, and anomalies, an [InstantDB](https://instantdb.com) app for
user/project management, and an [AgentMail](https://theagentmail.net) account
for email alerts (`GEMINI_API_KEY` is optional for automatic GitHub issue
triage). Leave `INSTANTDB_API_URI` unset to use InstantDB Cloud; if deploying to
Cloudflare Workers, update `routes` and `vars` in `wrangler.jsonc` for your own
domain and InstantDB setup.

Push the schema and permissions:

```
npx instant-cli push schema --app $INSTANTDB_APP_ID --token $INSTANTDB_ADMIN_TOKEN
npx instant-cli push perms --app $INSTANTDB_APP_ID --token $INSTANTDB_ADMIN_TOKEN
```

Run locally:

```
deno run --allow-net --allow-env --allow-read src/server.ts
```

## license

MIT
