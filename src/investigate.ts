import { empty, filter, join, map, nonempty, pipe } from "gamla";
import { z } from "zod/v4";
import { type Anomaly, maxFiniteZScore, stdDev } from "./anomaly.ts";
import {
  type BucketCount,
  formatAnomalyPeriod,
  formatMetricValue,
  hourlySparkWindow,
  metricLabel,
  sparkText,
} from "./format.ts";
import {
  type AlertFeedbackRecord,
  getAlertFeedback,
  renderDetails,
} from "./feedback.ts";
import {
  createGithubIssue,
  getAlertGithubIssue,
  getProjectGithubConfig,
  resolveGithubRepo,
  saveAlertGithubIssue,
  saveProjectGithubConfig,
} from "./github.ts";
import { centerPageStyles, escapeHtml, renderPage } from "./page.ts";

export type InvestigateResponse =
  | { kind: "html"; html: string; status: number }
  | { kind: "redirect"; location: string };

const anomalySchema = z.object({
  projectId: z.string(),
  eventName: z.string(),
  bucket: z.string(),
  expected: z.number(),
  actual: z.number(),
  zScore: z.number(),
  metric: z.enum([
    "totalCount",
    "userSpike",
    "percentageSpike",
    "percentageDrop",
    "conversionDrop",
  ]),
  detectedAt: z.string(),
  userId: z.string().optional(),
  trend: z.string().optional(),
});

const historySchema = z.object({
  counts: z.array(z.number()).optional(),
  buckets: z.array(z.object({ bucket: z.string(), count: z.number() }))
    .optional(),
});

const parseJsonSafe = (raw: string) => {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

export const parseAnomalies = (raw: string): Anomaly[] => {
  const parsed = z.array(anomalySchema).safeParse(parseJsonSafe(raw));
  return parsed.success ? parsed.data : [];
};

export const parseHistory = (raw: string) => {
  const parsed = historySchema.safeParse(parseJsonSafe(raw));
  return {
    counts: parsed.success ? parsed.data.counts ?? [] : [],
    buckets: parsed.success ? parsed.data.buckets ?? [] : [],
  };
};

const statRowSchema = z.object({
  type: z.string(),
  mean: z.number(),
  m2: z.number(),
  n: z.number(),
  lastBucket: z.string(),
});

type StatRow = z.infer<typeof statRowSchema>;

type SignalRow = {
  metric: string;
  label: string;
  actual: number;
  expected: number;
  zScore: number;
  userId?: string;
  trend?: string;
};

const parseStats = (raw: string | null): StatRow[] => {
  if (!raw) return [];
  const parsed = z.array(statRowSchema).safeParse(parseJsonSafe(raw));
  return parsed.success ? parsed.data : [];
};

const inlineCode = (text: string): string => {
  const flat = text.replace(/\r?\n/g, " ");
  if (!flat.includes("`")) return `\`${flat}\``;
  const pad = flat.startsWith("`") || flat.endsWith("`") ? " " : "";
  return `\`\`${pad}${flat}${pad}\`\``;
};

const escapeTablePipes = (text: string) => text.replace(/\|/g, "\\|");

const formatStatNum = (x: number, decimals: number) =>
  Math.abs(x) < 0.005 ? "0" : Number(x.toFixed(decimals)).toString();

const formatZScore = (zScore: number) =>
  zScore >= maxFiniteZScore ? "∞" : String(zScore);

const formatChange = (actual: number, expected: number): string => {
  if (actual >= expected) {
    if (expected <= 0) return `+${actual}`;
    const ratio = actual / expected;
    return ratio >= 10
      ? `${Math.round(ratio)}×`
      : ratio >= 2
      ? `${Number(ratio.toFixed(1))}×`
      : `+${Math.round((ratio - 1) * 100)}%`;
  }
  return expected <= 0
    ? `${actual - expected}`
    : `${Math.round(((actual - expected) / expected) * 100)}%`;
};

const anomalyKindLabel = ({
  metric,
  actual,
  expected,
}: Pick<AlertFeedbackRecord, "metric" | "actual" | "expected">): string =>
  metric === "conversionDrop"
    ? "Conversion drop"
    : actual < expected
    ? "Drop"
    : metric === "userSpike"
    ? "User spike"
    : "Spike";

const metricDisplay = (metric: string) =>
  metric === "totalCount" ||
    metric === "userSpike" ||
    metric === "percentageSpike" ||
    metric === "percentageDrop" ||
    metric === "conversionDrop"
    ? metricLabel(metric)
    : metric;

const toSignals = (
  record: AlertFeedbackRecord,
  anomalies: Anomaly[],
): SignalRow[] =>
  empty(anomalies)
    ? [{
      metric: record.metric,
      label: metricDisplay(record.metric),
      actual: record.actual,
      expected: record.expected,
      zScore: record.zScore,
      ...(record.userId !== "_" ? { userId: record.userId } : {}),
    }]
    : map((a: Anomaly): SignalRow => ({
      metric: a.metric,
      label: metricLabel(a.metric),
      actual: a.actual,
      expected: a.expected,
      zScore: a.zScore,
      ...(a.userId ? { userId: a.userId } : {}),
      ...(a.trend ? { trend: a.trend } : {}),
    }))(anomalies);

const formatRecordPeriod = (record: AlertFeedbackRecord): string =>
  formatAnomalyPeriod(
    record.metric,
    record.bucket,
    parseAnomalies(record.anomaliesJson)[0]?.trend,
  );

const renderLeadSummary = (record: AlertFeedbackRecord): string =>
  `**${anomalyKindLabel(record)}** in ${
    inlineCode(record.eventName)
  } during **${formatRecordPeriod(record)}** — **${
    formatMetricValue(record.metric, record.actual)
  }** vs **${formatMetricValue(record.metric, record.expected)}** expected (**${
    formatChange(record.actual, record.expected)
  }**, z-score ${inlineCode(formatZScore(record.zScore))})${
    record.userId !== "_" ? ` for user ${inlineCode(record.userId)}` : ""
  }.`;

const renderTrends = (signals: SignalRow[]): string => {
  const trends = [
    ...new Set(
      signals.map(({ trend }) => trend).filter((t): t is string => Boolean(t)),
    ),
  ];
  return empty(trends) ? "" : trends.map((t) => `> ${t}`).join("\n");
};

const renderSignalRow =
  (hasUser: boolean) =>
  ({ metric, label, actual, expected, zScore, userId }: SignalRow): string => {
    const dir = actual < expected ? "▼ Drop" : "▲ Spike";
    const base = `| ${escapeTablePipes(label)} | ${dir} | **${
      formatMetricValue(metric, actual)
    }** | ${formatMetricValue(metric, expected)} | ${
      formatChange(actual, expected)
    } | ${inlineCode(formatZScore(zScore))} |`;
    return hasUser
      ? `${base} ${userId ? escapeTablePipes(inlineCode(userId)) : "—"} |`
      : base;
  };

const renderSignalsSection = (signals: SignalRow[]): string => {
  const hasUser = signals.some(({ userId }) => Boolean(userId));
  const header = hasUser
    ? "| Signal | Direction | Actual | Expected | Change | Z-score | User |\n| --- | --- | ---: | ---: | ---: | ---: | --- |"
    : "| Signal | Direction | Actual | Expected | Change | Z-score |\n| --- | --- | ---: | ---: | ---: | ---: |";
  return `### Signals\n\n${header}\n${
    pipe(map(renderSignalRow(hasUser)), join("\n"))(signals)
  }`;
};

const renderBucketRow =
  (anomalyBucket: string) => ({ bucket, count }: BucketCount): string =>
    bucket === anomalyBucket
      ? `| ${inlineCode(bucket)} ← anomaly | **${count}** |`
      : `| ${inlineCode(bucket)} | ${count} |`;

const renderRecentBucketsDetails = (
  anomalyBucket: string,
  buckets: BucketCount[],
): string => {
  const first = buckets[0].bucket;
  const last = buckets[buckets.length - 1].bucket;
  const rows = pipe(
    map(renderBucketRow(anomalyBucket)),
    join("\n"),
  )([...buckets].reverse());
  return `<details>\n<summary>Recent non-zero buckets (${buckets.length} ${
    buckets.length === 1 ? "bucket" : "buckets"
  }, ${first} – ${last})</summary>\n\n| Bucket (UTC) | Count |\n| --- | ---: |\n${rows}\n\n</details>`;
};

const joinSections = pipe(
  filter((s: string) => s.length > 0),
  join("\n\n"),
);

const renderRecentActivitySection = (
  anomalyBucket: string,
  counts: number[],
  buckets: BucketCount[],
): string => {
  if (nonempty(buckets)) {
    const { buckets: windowBuckets, counts: windowCounts, anomalyIndex } =
      hourlySparkWindow(anomalyBucket, buckets);
    const min = Math.min(...windowCounts);
    const max = Math.max(...windowCounts);
    const peakBucket = max > 0
      ? windowBuckets[windowCounts.lastIndexOf(max)]
      : "";
    const sparkLine = anomalyIndex >= 0
      ? `${
        inlineCode(sparkText(windowCounts, anomalyIndex))
      } · min \`${min}\` · max \`${max}\`${
        peakBucket ? ` (peak ${inlineCode(peakBucket)})` : ""
      }`
      : "";
    return joinSections([
      "### Recent Activity (30h)",
      sparkLine,
      renderRecentBucketsDetails(anomalyBucket, buckets),
    ]);
  }
  if (nonempty(counts)) {
    const min = Math.min(...counts);
    const max = Math.max(...counts);
    return `### Recent Activity\n\n${
      inlineCode(sparkText(counts, counts.length - 1))
    } · min \`${min}\` · max \`${max}\``;
  }
  return "";
};

const statSortKey = (type: string): number =>
  type === "total"
    ? 0
    : type === "perUser"
    ? 1
    : type.startsWith("byHour:")
    ? 10 + Number(type.slice(7))
    : 100;

const anomalyHourKey = (bucket: string): string =>
  bucket.length >= 13 ? `byHour:${Number(bucket.slice(11, 13))}` : "";

const renderStatRow = (hourKey: string) => (row: StatRow): string => {
  const label = row.type === hourKey
    ? `${escapeTablePipes(inlineCode(row.type))} ← anomaly hour`
    : escapeTablePipes(inlineCode(row.type));
  return `| ${label} | ${formatStatNum(row.mean, 2)} | ${
    formatStatNum(stdDev(row), 2)
  } | ${formatStatNum(row.n, 1)} | ${inlineCode(row.lastBucket)} |`;
};

const renderBaselineStatsDetails = (
  anomalyBucket: string,
  stats: StatRow[],
): string => {
  if (empty(stats)) return "";
  const sorted = [...stats].sort((a, b) =>
    statSortKey(a.type) - statSortKey(b.type) || a.type.localeCompare(b.type)
  );
  const rows = pipe(
    map(renderStatRow(anomalyHourKey(anomalyBucket))),
    join("\n"),
  )(sorted);
  return `<details>\n<summary>Baseline stats (${stats.length} series)</summary>\n\n| Series | Mean | Std Dev | Samples (n) | Last Updated |\n| --- | ---: | ---: | ---: | --- |\n${rows}\n\n</details>`;
};

const renderConversionInvestigation = (eventName: string): string => {
  const [sourceEvent, targetEvent] = eventName.split(" → ");
  const transitionLabel = sourceEvent && targetEvent
    ? `${inlineCode(sourceEvent)} → ${inlineCode(targetEvent)}`
    : inlineCode(eventName);
  return `### Investigation\n\n- [ ] Compare users completing ${transitionLabel} to pinpoint where users drop off before reaching the downstream step.\n- [ ] Check recent deploys, model/prompt changes, tool-call failures, or silent fallbacks between the two events.\n- [ ] Check downstream events noted above (if any) to separate root causes from cascading effects.`;
};

const renderInvestigationSection = (
  record: AlertFeedbackRecord,
  stats: StatRow[],
): string => {
  if (record.metric === "conversionDrop") {
    return renderConversionInvestigation(record.eventName);
  }
  const hourKey = anomalyHourKey(record.bucket);
  const hourStat = stats.find(({ type, n }) => type === hourKey && n >= 2);
  const secondItem = record.userId !== "_"
    ? `- [ ] Inspect activity for user ${inlineCode(record.userId)} around ${
      inlineCode(record.bucket)
    } (retry loop, abuse, or broken state).`
    : record.actual === 0
    ? "- [ ] Verify the emitter, ingestion pipeline, and upstream dependencies aren't down or silently failing."
    : "- [ ] Check upstream services, logs, and whether traffic concentrates on a single user, bot, or route.";
  const hourHint = hourStat
    ? ` (${inlineCode(hourKey)} baseline: \`${
      formatStatNum(hourStat.mean, 2)
    } ± ${formatStatNum(stdDev(hourStat), 2)}\`)`
    : "";
  return `### Investigation\n\n- [ ] Find where ${
    inlineCode(record.eventName)
  } is emitted and check recent deploys or config changes on that path.\n${secondItem}\n- [ ] Compare adjacent hours and the same UTC hour on previous days${hourHint}.`;
};

const formatDetectedAt = (iso?: string) =>
  iso ? iso.replace(/\.\d+Z$/, "Z") : "";

const renderFooter = (
  record: AlertFeedbackRecord,
  projectName: string,
  detectedAt?: string,
): string => {
  const detected = formatDetectedAt(detectedAt);
  return `---\n<sub>Opened by [Anomalisa](https://anomalisa.uriv.me) · Project: **${
    projectName || record.projectId
  }** (${inlineCode(record.projectId)}) · Bucket ${inlineCode(record.bucket)}${
    detected ? ` · Detected ${inlineCode(detected)}` : ""
  }</sub>`;
};

export const buildIssueTitle = (record: AlertFeedbackRecord): string =>
  `[Anomalisa] ${anomalyKindLabel(record)} in ${record.eventName}: ${
    formatMetricValue(record.metric, record.actual)
  } vs ${formatMetricValue(record.metric, record.expected)} expected (${
    formatRecordPeriod(record)
  })`;

export const buildAgentPrompt = (
  record: AlertFeedbackRecord,
  projectName: string,
): string => {
  const anomalies = parseAnomalies(record.anomaliesJson);
  const { counts, buckets } = parseHistory(record.historyJson);
  const stats = parseStats(record.statsJson);
  const signals = toSignals(record, anomalies);
  return joinSections([
    renderLeadSummary(record),
    renderTrends(signals),
    renderSignalsSection(signals),
    renderRecentActivitySection(record.bucket, counts, buckets),
    renderBaselineStatsDetails(record.bucket, stats),
    renderInvestigationSection(record, stats),
    renderFooter(record, projectName, anomalies[0]?.detectedAt),
  ]);
};

const investigateStyles = `
    ${centerPageStyles}
    .card { max-width: 520px; text-align: left; }
    .subtitle { font-size: 0.9rem; color: #a1a1aa; margin: 0 0 1.25rem 0; line-height: 1.45; }
    .error-box { background: rgba(239, 68, 68, 0.12); border: 1px solid rgba(248, 113, 113, 0.35); color: #fca5a5; border-radius: 8px; padding: 0.7rem 0.9rem; font-size: 0.85rem; line-height: 1.4; margin-bottom: 1.1rem; }
    .field-group { margin-bottom: 1rem; }
    .field-label { display: block; font-size: 0.82rem; font-weight: 600; color: #d4d4d8; margin-bottom: 0.35rem; }
    .optional-tag { font-weight: 400; color: #71717a; }
    .field-input { width: 100%; background: #0f0f0f; border: 1px solid #27272a; border-radius: 6px; padding: 0.6rem 0.75rem; color: #f4f4f5; font-family: inherit; font-size: 0.9rem; }
    .field-input:focus { outline: none; border-color: #52525b; }
    .field-hint { font-size: 0.78rem; color: #71717a; line-height: 1.4; margin: 0.35rem 0 0 0; }
    .submit-btn { cursor: pointer; font-family: inherit; margin-top: 0.5rem; }
    .submit-btn:disabled { opacity: 0.6; cursor: wait; }
    .footer-links { text-align: center; margin-top: 1.1rem; }
`;

const disableOnSubmitScript = `<script>
  const form = document.getElementById("github-setup-form");
  const submitBtn = document.getElementById("submit-btn");
  if (form && submitBtn) {
    form.addEventListener("submit", () => {
      submitBtn.disabled = true;
      submitBtn.textContent = "Creating issue…";
    });
  }
</script>`;

const autoSubmitScript = `<script>
  const autoForm = document.getElementById("auto-create-form");
  const autoBtn = document.getElementById("submit-btn");
  if (autoForm) {
    if (autoBtn) {
      autoBtn.disabled = true;
      autoBtn.textContent = "Creating GitHub issue…";
    }
    autoForm.submit();
  }
</script>`;

export const renderNotFoundHtml = (): string =>
  renderPage({
    title: "Alert Details Not Found — Anomalisa",
    styles: centerPageStyles,
    body: `<div class="card">
    <h1>Alert Details Not Found</h1>
    <p>This alert link is invalid or has expired.</p>
    <p style="margin-top: 1.5rem;"><a href="/app">Go to Anomalisa Dashboard</a></p>
  </div>`,
  });

const renderRepoOption = (selectedRepo: string) => (repo: string) =>
  `<option value="${escapeHtml(repo)}"${
    repo === selectedRepo ? " selected" : ""
  }>${escapeHtml(repo)}</option>`;

const renderRepoField = (githubRepo: string, repos: string[]): string =>
  nonempty(repos)
    ? `<select class="field-input" id="github-repo" name="githubRepo">${
      pipe(map(renderRepoOption(githubRepo)), join(""))(repos)
    }</select>`
    : `<input class="field-input" id="github-repo" name="githubRepo" type="text" value="${
      escapeHtml(githubRepo)
    }" placeholder="owner/repo" autocomplete="off" />`;

export const renderTokenFormHtml = ({
  record,
  projectName,
  githubRepo,
  error,
  repos,
}: {
  record: AlertFeedbackRecord;
  projectName: string;
  githubRepo: string;
  error: string;
  repos: string[];
}): string => {
  const displayProject = projectName || record.projectId;
  return renderPage({
    title: `Create GitHub Issue — ${displayProject} — Anomalisa`,
    styles: investigateStyles,
    script: disableOnSubmitScript,
    body: `<div class="card">
    <div class="brand">Anomalisa · GitHub Issue</div>
    <h1>Connect GitHub for ${escapeHtml(displayProject)}</h1>
    <p class="subtitle">Enter a GitHub token for this project to open an issue for <code>${
      escapeHtml(record.eventName)
    }</code>. It will be saved for future alerts.</p>
    ${renderDetails(record)}
    ${error ? `<div class="error-box">${escapeHtml(error)}</div>` : ""}
    <form id="github-setup-form" method="POST" action="/investigate">
      <input type="hidden" name="token" value="${escapeHtml(record.token)}" />
      <div class="field-group">
        <label class="field-label" for="github-token">GitHub Personal Access Token</label>
        <input class="field-input" id="github-token" name="githubToken" type="password" placeholder="github_pat_... or ghp_..." required autocomplete="off" autofocus />
        <p class="field-hint"><a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener noreferrer">Create a fine-grained token</a> with <strong>Issues: Read and write</strong> permission.</p>
      </div>
      <div class="field-group">
        <label class="field-label" for="github-repo">Repository <span class="optional-tag">(optional if token is scoped to one repo)</span></label>
        ${renderRepoField(githubRepo, repos)}
      </div>
      <button class="btn-primary submit-btn" id="submit-btn" type="submit">Save token &amp; create issue</button>
    </form>
    <div class="footer-links">
      <a class="home-link" href="/app">Go to Dashboard</a>
    </div>
  </div>`,
  });
};

export const renderAutoCreateHtml = (
  record: AlertFeedbackRecord,
  githubRepo: string,
): string =>
  renderPage({
    title: `Creating GitHub Issue — Anomalisa`,
    styles: investigateStyles,
    script: autoSubmitScript,
    body: `<div class="card">
    <div class="brand">Anomalisa · GitHub Issue</div>
    <h1>Creating GitHub issue…</h1>
    <p class="subtitle">Opening an issue in <code>${
      escapeHtml(githubRepo)
    }</code> for <code>${escapeHtml(record.eventName)}</code>.</p>
    ${renderDetails(record)}
    <form id="auto-create-form" method="POST" action="/investigate">
      <input type="hidden" name="token" value="${escapeHtml(record.token)}" />
      <button class="btn-primary submit-btn" id="submit-btn" type="submit">Create GitHub issue</button>
    </form>
  </div>`,
  });

const createAndSaveWithSubmittedToken = async ({
  record,
  projectName,
  submittedToken,
  rawRepo,
}: {
  record: AlertFeedbackRecord;
  projectName: string;
  submittedToken: string;
  rawRepo: string;
}): Promise<InvestigateResponse> => {
  const resolution = await resolveGithubRepo(
    submittedToken,
    rawRepo,
    projectName,
  );
  if (!resolution.ok) {
    return {
      kind: "html",
      html: renderTokenFormHtml({
        record,
        projectName,
        githubRepo: rawRepo,
        error: resolution.error,
        repos: resolution.repos,
      }),
      status: 400,
    };
  }
  const creation = await createGithubIssue({
    githubToken: submittedToken,
    githubRepo: resolution.githubRepo,
    title: buildIssueTitle(record),
    body: buildAgentPrompt(record, projectName),
  });
  if (!creation.ok) {
    return {
      kind: "html",
      html: renderTokenFormHtml({
        record,
        projectName,
        githubRepo: resolution.githubRepo,
        error: creation.error,
        repos: [],
      }),
      status: 400,
    };
  }
  await saveProjectGithubConfig({
    projectId: record.projectId,
    githubToken: submittedToken,
    githubRepo: resolution.githubRepo,
  });
  await saveAlertGithubIssue(record.token, creation.issue);
  return { kind: "redirect", location: creation.issue.issueUrl };
};

const createWithStoredConfig = async (
  record: AlertFeedbackRecord,
  projectName: string,
  fallbackRepo: string,
): Promise<InvestigateResponse> => {
  const config = await getProjectGithubConfig(record.projectId);
  if (!config) {
    return {
      kind: "html",
      html: renderTokenFormHtml({
        record,
        projectName,
        githubRepo: fallbackRepo,
        error: "Enter a GitHub token to create the issue.",
        repos: [],
      }),
      status: 400,
    };
  }
  const creation = await createGithubIssue({
    githubToken: config.githubToken,
    githubRepo: config.githubRepo,
    title: buildIssueTitle(record),
    body: buildAgentPrompt(record, projectName),
  });
  if (!creation.ok) {
    return {
      kind: "html",
      html: renderTokenFormHtml({
        record,
        projectName,
        githubRepo: config.githubRepo,
        error: creation.error,
        repos: [],
      }),
      status: 400,
    };
  }
  await saveAlertGithubIssue(record.token, creation.issue);
  return { kind: "redirect", location: creation.issue.issueUrl };
};

export const handleInvestigate = async (
  url: URL,
  resolveProjectName: (projectId: string) => Promise<string>,
): Promise<InvestigateResponse> => {
  const token = url.searchParams.get("token");
  if (!token) return { kind: "html", html: renderNotFoundHtml(), status: 404 };
  const record = await getAlertFeedback(token);
  if (!record) return { kind: "html", html: renderNotFoundHtml(), status: 404 };
  const existingIssue = await getAlertGithubIssue(token);
  if (existingIssue) {
    return { kind: "redirect", location: existingIssue.issueUrl };
  }
  const config = await getProjectGithubConfig(record.projectId);
  return config
    ? {
      kind: "html",
      html: renderAutoCreateHtml(record, config.githubRepo),
      status: 200,
    }
    : {
      kind: "html",
      html: renderTokenFormHtml({
        record,
        projectName: await resolveProjectName(record.projectId),
        githubRepo: "",
        error: "",
        repos: [],
      }),
      status: 200,
    };
};

export const handleInvestigatePost = async (
  bodyText: string,
  resolveProjectName: (projectId: string) => Promise<string>,
): Promise<InvestigateResponse> => {
  const params = new URLSearchParams(bodyText);
  const token = (params.get("token") ?? "").trim();
  if (!token) return { kind: "html", html: renderNotFoundHtml(), status: 404 };
  const record = await getAlertFeedback(token);
  if (!record) return { kind: "html", html: renderNotFoundHtml(), status: 404 };
  const existingIssue = await getAlertGithubIssue(token);
  if (existingIssue) {
    return { kind: "redirect", location: existingIssue.issueUrl };
  }
  const projectName = await resolveProjectName(record.projectId);
  const submittedToken = (params.get("githubToken") ?? "").trim();
  const rawRepo = (params.get("githubRepo") ?? "").trim();
  return submittedToken
    ? createAndSaveWithSubmittedToken({
      record,
      projectName,
      submittedToken,
      rawRepo,
    })
    : createWithStoredConfig(record, projectName, rawRepo);
};
