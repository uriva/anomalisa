import { sendEvent, type SendEventPayload } from "../mod.ts";
import {
  analyzeConversionDrop,
  analyzeEventCounts,
  analyzeUserSpikes,
  type ConversionAnalysis,
  type ConversionRow,
  type CountAnalysis,
  parseConversionLine,
  parseEventCounts,
  type UserSpikeAnalysis,
} from "./stats.ts";

export const cliVersion = "0.3.1";

const defaultRepeatMultiplier = 2;
const defaultLongWindowDays = 3;
const defaultShortWindowDays = 1;
const longWindowMinRows = 7;

export type CliDeps = {
  args: string[];
  stdin: () => Promise<string>;
  env: (name: string) => string | undefined;
  version: string;
  send?: (payload: SendEventPayload) => Promise<Record<string, never>>;
};

export type CliResult = {
  exitCode: 0 | 1 | 2;
  stdout: string;
  stderr: string;
};

type ParseOutcome<T> = { ok: true; value: T } | { ok: false; error: string };

type CheckFlags = {
  help: boolean;
  conversion: boolean;
  userSpike: boolean;
  json: boolean;
  recentDays?: number;
  repeatMultiplier?: number;
  positional: string[];
};

type SendFlags = {
  help: boolean;
  json: boolean;
  token?: string;
  event?: string;
  user?: string;
  url?: string;
  count?: number;
};

const helpText = [
  "anomalisa - zero-config statistical anomaly detection CLI",
  "",
  "Usage:",
  "  anomalisa check [options] [counts|csv]",
  "  anomalisa send --token <tok> --event <name> [--user <id>] [--count <n>] [--url <url>]",
  "  anomalisa --help | --version",
  "",
  "Check options:",
  "  -c, --conversion             Check conversion drop from exposures,conversions CSV",
  "  --user-spike                 Check per-user hourly spikes (3.5-sigma Welford baseline)",
  "  --recent-days <n>            Recent window rows for --conversion (default: 3 if >=7 rows, else 1)",
  "  --repeat-multiplier <n>      Repeat-user design effect multiplier >= 1 (default: 2)",
  "  --json                       Print JSON output",
  "",
  "Send options:",
  "  -t, --token <tok>            Project token (or ANOMALISA_TOKEN env var)",
  "  -e, --event <name>           Event name to record",
  "  -u, --user <id>              Optional user identifier",
  "  -n, --count <n>              Optional positive integer count",
  "  --url <url>                  Optional self-hosted base URL (or ANOMALISA_URL env var)",
  "  --json                       Print JSON output",
  "",
  "Exit codes:",
  "  0  Normal / command succeeded",
  "  1  Anomaly detected (check) or request failed (send)",
  "  2  Usage or input parse error",
  "",
].join("\n");

const okResult = (stdout: string): CliResult => ({
  exitCode: 0,
  stdout,
  stderr: "",
});

const anomalyResult = (stdout: string): CliResult => ({
  exitCode: 1,
  stdout,
  stderr: "",
});

const usageError = (message: string): CliResult => ({
  exitCode: 2,
  stdout: "",
  stderr: `${message}\n`,
});

const runtimeError = (message: string): CliResult => ({
  exitCode: 1,
  stdout: "",
  stderr: `${message}\n`,
});

const splitFlagToken = (
  token: string,
): { name: string; inlineValue?: string } => {
  const eqIndex = token.indexOf("=");
  return eqIndex > 0
    ? { name: token.slice(0, eqIndex), inlineValue: token.slice(eqIndex + 1) }
    : { name: token };
};

const consumeFlagValue = (
  args: string[],
  index: number,
  name: string,
  inlineValue?: string,
): ParseOutcome<{ value: string; nextIndex: number }> =>
  inlineValue !== undefined
    ? { ok: true, value: { value: inlineValue, nextIndex: index + 1 } }
    : index + 1 < args.length
    ? { ok: true, value: { value: args[index + 1], nextIndex: index + 2 } }
    : { ok: false, error: `Missing value for ${name}.` };

const parsePositiveInt = (raw: string, flag: string): ParseOutcome<number> => {
  const num = Number(raw);
  return Number.isInteger(num) && num >= 1
    ? { ok: true, value: num }
    : { ok: false, error: `Invalid ${flag} "${raw}": expected integer >= 1.` };
};

const parseMultiplier = (raw: string, flag: string): ParseOutcome<number> => {
  const num = Number(raw);
  return Number.isFinite(num) && num >= 1
    ? { ok: true, value: num }
    : { ok: false, error: `Invalid ${flag} "${raw}": expected number >= 1.` };
};

const parseCheckArgsAt = (
  args: string[],
  index: number,
  acc: CheckFlags,
): ParseOutcome<CheckFlags> => {
  if (index >= args.length) return { ok: true, value: acc };
  const token = args[index];
  if (token === "--") {
    return {
      ok: true,
      value: {
        ...acc,
        positional: [...acc.positional, ...args.slice(index + 1)],
      },
    };
  }
  if (!token.startsWith("-") || token === "-" || /^-\d/.test(token)) {
    return parseCheckArgsAt(args, index + 1, {
      ...acc,
      positional: [...acc.positional, token],
    });
  }
  const { name, inlineValue } = splitFlagToken(token);
  if (name === "--help" || name === "-h") {
    return { ok: true, value: { ...acc, help: true } };
  }
  if (name === "--conversion" || name === "-c") {
    return parseCheckArgsAt(args, index + 1, { ...acc, conversion: true });
  }
  if (name === "--user-spike") {
    return parseCheckArgsAt(args, index + 1, { ...acc, userSpike: true });
  }
  if (name === "--json") {
    return parseCheckArgsAt(args, index + 1, { ...acc, json: true });
  }
  if (name === "--recent-days") {
    const taken = consumeFlagValue(args, index, name, inlineValue);
    if (!taken.ok) return taken;
    const parsed = parsePositiveInt(taken.value.value, name);
    return parsed.ok
      ? parseCheckArgsAt(args, taken.value.nextIndex, {
        ...acc,
        recentDays: parsed.value,
      })
      : parsed;
  }
  if (name === "--repeat-multiplier") {
    const taken = consumeFlagValue(args, index, name, inlineValue);
    if (!taken.ok) return taken;
    const parsed = parseMultiplier(taken.value.value, name);
    return parsed.ok
      ? parseCheckArgsAt(args, taken.value.nextIndex, {
        ...acc,
        repeatMultiplier: parsed.value,
      })
      : parsed;
  }
  return { ok: false, error: `Unknown option: ${name}` };
};

const parseSendArgsAt = (
  args: string[],
  index: number,
  acc: SendFlags,
): ParseOutcome<SendFlags> => {
  if (index >= args.length) return { ok: true, value: acc };
  const token = args[index];
  const { name, inlineValue } = splitFlagToken(token);
  if (name === "--help" || name === "-h") {
    return { ok: true, value: { ...acc, help: true } };
  }
  if (name === "--json") {
    return parseSendArgsAt(args, index + 1, { ...acc, json: true });
  }
  if (name === "--token" || name === "-t") {
    const taken = consumeFlagValue(args, index, name, inlineValue);
    return taken.ok
      ? parseSendArgsAt(args, taken.value.nextIndex, {
        ...acc,
        token: taken.value.value,
      })
      : taken;
  }
  if (name === "--event" || name === "-e") {
    const taken = consumeFlagValue(args, index, name, inlineValue);
    return taken.ok
      ? parseSendArgsAt(args, taken.value.nextIndex, {
        ...acc,
        event: taken.value.value,
      })
      : taken;
  }
  if (name === "--user" || name === "-u") {
    const taken = consumeFlagValue(args, index, name, inlineValue);
    return taken.ok
      ? parseSendArgsAt(args, taken.value.nextIndex, {
        ...acc,
        user: taken.value.value,
      })
      : taken;
  }
  if (name === "--url") {
    const taken = consumeFlagValue(args, index, name, inlineValue);
    return taken.ok
      ? parseSendArgsAt(args, taken.value.nextIndex, {
        ...acc,
        url: taken.value.value,
      })
      : taken;
  }
  if (name === "--count" || name === "-n") {
    const taken = consumeFlagValue(args, index, name, inlineValue);
    if (!taken.ok) return taken;
    const parsed = parsePositiveInt(taken.value.value, name);
    return parsed.ok
      ? parseSendArgsAt(args, taken.value.nextIndex, {
        ...acc,
        count: parsed.value,
      })
      : parsed;
  }
  return { ok: false, error: `Unknown option: ${token}` };
};

const parseStrictCounts = (raw: string): ParseOutcome<number[]> => {
  const tokens = raw
    .trim()
    .split(/[\s,;]+/)
    .filter((token) => token.length > 0);
  if (tokens.length === 0) {
    return {
      ok: false,
      error:
        "No event counts provided. Pass counts as an argument or via stdin.",
    };
  }
  const invalid = tokens.find((token) => {
    const n = Number(token);
    return !Number.isFinite(n) || n < 0;
  });
  return invalid !== undefined
    ? {
      ok: false,
      error: `Invalid event count "${invalid}": expected number >= 0.`,
    }
    : { ok: true, value: parseEventCounts(raw) };
};

const isHeaderLine = (line: string): boolean => {
  const parts = line
    .trim()
    .split(/[,\t\s]+/)
    .filter((p) => p.length > 0);
  return parts.length >= 2 &&
    parts.every((part) => !Number.isFinite(Number(part)));
};

const splitConversionLines = (raw: string): string[] =>
  (raw.includes("\n") ? raw.split(/\r?\n/) : raw.split(";"))
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

const parseStrictConversionRows = (
  raw: string,
): ParseOutcome<ConversionRow[]> => {
  const lines = splitConversionLines(raw);
  if (lines.length === 0) {
    return {
      ok: false,
      error:
        "No conversion rows provided. Pass exposures,conversions rows as an argument or via stdin.",
    };
  }
  const dataLines = isHeaderLine(lines[0]) ? lines.slice(1) : lines;
  const parsed = dataLines.reduce<
    { rows: ConversionRow[]; badLine?: string }
  >((acc, line) => {
    if (acc.badLine !== undefined) return acc;
    const row = parseConversionLine(line, acc.rows.length);
    return row
      ? { rows: [...acc.rows, row] }
      : { rows: acc.rows, badLine: line };
  }, { rows: [] });
  if (parsed.badLine !== undefined) {
    return {
      ok: false,
      error:
        `Invalid conversion row "${parsed.badLine}": expected exposures,conversions.`,
    };
  }
  return parsed.rows.length < 2
    ? {
      ok: false,
      error: "Need at least 2 conversion rows (baseline + recent).",
    }
    : { ok: true, value: parsed.rows };
};

const formatFixed = (n: number, digits: number): string =>
  Number.isFinite(n) ? n.toFixed(digits) : String(n);

const formatPValue = (p: number): string =>
  p < 1e-3 ? p.toExponential(2) : p.toFixed(4);

const formatPct = (ratio: number): string => `${(ratio * 100).toFixed(1)}%`;

const formatCountText = (analysis: CountAnalysis): string => {
  const header = analysis.verdict === "normal"
    ? "NORMAL"
    : `ANOMALY (${analysis.verdict})`;
  return `${header}  latest=${analysis.latest}  baseline=${
    formatFixed(analysis.baselineMean, 1)
  }±${formatFixed(analysis.baselineStdDev, 1)} (n=${
    formatFixed(analysis.baselineN, 1)
  })  z=${formatFixed(analysis.zScore, 2)}  p=${
    formatPValue(analysis.poissonP)
  }  rule=${analysis.rule}\n`;
};

const formatCountJson = (analysis: CountAnalysis): string =>
  `${
    JSON.stringify({
      mode: "counts",
      anomaly: analysis.verdict !== "normal",
      verdict: analysis.verdict,
      rule: analysis.rule,
      count: analysis.values.length,
      latest: analysis.latest,
      baselineN: analysis.baselineN,
      baselineMean: analysis.baselineMean,
      baselineStdDev: analysis.baselineStdDev,
      overdispersed: analysis.overdispersed,
      zScore: Number.isFinite(analysis.zScore) ? analysis.zScore : null,
      poissonP: analysis.poissonP,
      flaggedIndices: analysis.flaggedIndices,
    })
  }\n`;

const formatUserSpikeText = (analysis: UserSpikeAnalysis): string => {
  const header = analysis.verdict === "normal"
    ? "NORMAL"
    : `ANOMALY (${analysis.verdict})`;
  return `${header}  latest=${analysis.latest}  baseline=${
    formatFixed(analysis.baselineMean, 1)
  }±${formatFixed(analysis.baselineStdDev, 1)} (n=${
    formatFixed(analysis.baselineN, 1)
  })  z=${formatFixed(analysis.zScore, 2)}  rule=${analysis.rule}\n`;
};

const formatUserSpikeJson = (analysis: UserSpikeAnalysis): string =>
  `${
    JSON.stringify({
      mode: "userSpike",
      anomaly: analysis.verdict !== "normal",
      verdict: analysis.verdict,
      rule: analysis.rule,
      count: analysis.values.length,
      latest: analysis.latest,
      baselineN: analysis.baselineN,
      baselineMean: analysis.baselineMean,
      baselineStdDev: analysis.baselineStdDev,
      zScore: Number.isFinite(analysis.zScore) ? analysis.zScore : null,
      flaggedIndices: analysis.flaggedIndices,
    })
  }\n`;

const formatConversionText = (analysis: ConversionAnalysis): string => {
  const header = analysis.adjustedAlert
    ? "ANOMALY (conversion drop)"
    : analysis.naiveAlert
    ? "NORMAL (overdispersed, naive false alarm suppressed)"
    : "NORMAL";
  const line1 = `${header}  baseline=${
    formatPct(analysis.p0)
  } (${analysis.c0}/${analysis.n0}, ${analysis.baselineDays}d) -> recent=${
    formatPct(analysis.p1)
  } (${analysis.c1}/${analysis.n1}, ${analysis.recentDays}d)  drop=${
    formatFixed(-analysis.absDrop * 100, 1)
  }pp (${formatFixed(-analysis.relDrop * 100, 1)}%)`;
  const line2 = `naive: z=${formatFixed(analysis.naiveZ, 2)} (${
    analysis.naiveAlert ? "alert" : "normal"
  })  adjusted: z=${formatFixed(analysis.adjustedZ, 2)} (${
    analysis.adjustedAlert ? "alert" : "normal"
  }, phi=${formatFixed(analysis.phi, 2)}, repeat=${
    formatFixed(analysis.repeatMultiplier, 1)
  }x, sustained=${analysis.sustainedDailyDrop ? "yes" : "no"})`;
  return `${line1}\n${line2}\n`;
};

const formatConversionJson = (analysis: ConversionAnalysis): string =>
  `${
    JSON.stringify({
      mode: "conversion",
      anomaly: analysis.adjustedAlert,
      verdict: analysis.adjustedAlert ? "drop" : "normal",
      baselineDays: analysis.baselineDays,
      recentDays: analysis.recentDays,
      n0: analysis.n0,
      c0: analysis.c0,
      p0: analysis.p0,
      n1: analysis.n1,
      c1: analysis.c1,
      p1: analysis.p1,
      absDrop: analysis.absDrop,
      relDrop: analysis.relDrop,
      phi: analysis.phi,
      deffBaseline: analysis.deffBaseline,
      deffRecent: analysis.deffRecent,
      repeatMultiplier: analysis.repeatMultiplier,
      naiveZ: analysis.naiveZ,
      naiveP: analysis.naiveP,
      naiveAlert: analysis.naiveAlert,
      adjustedZ: analysis.adjustedZ,
      adjustedP: analysis.adjustedP,
      sustainedDailyDrop: analysis.sustainedDailyDrop,
      adjustedAlert: analysis.adjustedAlert,
    })
  }\n`;

const runCheckCommand = async (
  args: string[],
  stdin: () => Promise<string>,
): Promise<CliResult> => {
  const parsed = parseCheckArgsAt(args, 0, {
    help: false,
    conversion: false,
    userSpike: false,
    json: false,
    positional: [],
  });
  if (!parsed.ok) return usageError(parsed.error);
  if (parsed.value.help) return okResult(helpText);
  if (parsed.value.conversion && parsed.value.userSpike) {
    return usageError("Cannot combine --conversion and --user-spike.");
  }

  const raw = parsed.value.positional.length > 0
    ? parsed.value.positional.join(" ")
    : await stdin();

  if (parsed.value.conversion) {
    const rowsOutcome = parseStrictConversionRows(raw);
    if (!rowsOutcome.ok) return usageError(rowsOutcome.error);
    const defaultRecent = rowsOutcome.value.length >= longWindowMinRows
      ? defaultLongWindowDays
      : defaultShortWindowDays;
    const analysis = analyzeConversionDrop({
      rows: rowsOutcome.value,
      repeatMultiplier: parsed.value.repeatMultiplier ??
        defaultRepeatMultiplier,
      recentWindowDays: parsed.value.recentDays ?? defaultRecent,
    });
    const out = parsed.value.json
      ? formatConversionJson(analysis)
      : formatConversionText(analysis);
    return analysis.adjustedAlert ? anomalyResult(out) : okResult(out);
  }

  const countsOutcome = parseStrictCounts(raw);
  if (!countsOutcome.ok) return usageError(countsOutcome.error);
  if (parsed.value.userSpike) {
    const analysis = analyzeUserSpikes(countsOutcome.value);
    const out = parsed.value.json
      ? formatUserSpikeJson(analysis)
      : formatUserSpikeText(analysis);
    return analysis.verdict !== "normal" ? anomalyResult(out) : okResult(out);
  }
  const analysis = analyzeEventCounts(countsOutcome.value);
  const out = parsed.value.json
    ? formatCountJson(analysis)
    : formatCountText(analysis);
  return analysis.verdict !== "normal" ? anomalyResult(out) : okResult(out);
};

const formatSendText = ({
  eventName,
  userId,
  count,
}: {
  eventName: string;
  userId?: string;
  count?: number;
}): string =>
  `Sent event "${eventName}"${userId ? ` for user "${userId}"` : ""}${
    count !== undefined ? ` (count=${count})` : ""
  }\n`;

const runSendCommand = (
  args: string[],
  env: (name: string) => string | undefined,
  send: (payload: SendEventPayload) => Promise<Record<string, never>>,
): Promise<CliResult> => {
  const parsed = parseSendArgsAt(args, 0, { help: false, json: false });
  if (!parsed.ok) return Promise.resolve(usageError(parsed.error));
  if (parsed.value.help) return Promise.resolve(okResult(helpText));

  const token = parsed.value.token ?? env("ANOMALISA_TOKEN");
  if (!token) {
    return Promise.resolve(
      usageError(
        "Missing token: pass --token <token> or set ANOMALISA_TOKEN.",
      ),
    );
  }
  const eventName = parsed.value.event;
  if (!eventName) {
    return Promise.resolve(
      usageError("Missing event name: pass --event <name>."),
    );
  }
  const baseUrl = parsed.value.url ?? env("ANOMALISA_URL");
  const payload: SendEventPayload = {
    token,
    eventName,
    ...(parsed.value.user ? { userId: parsed.value.user } : {}),
    ...(parsed.value.count !== undefined ? { count: parsed.value.count } : {}),
    ...(baseUrl ? { baseUrl } : {}),
  };

  return send(payload).then(
    () =>
      okResult(
        parsed.value.json
          ? `${
            JSON.stringify({
              ok: true,
              eventName,
              ...(parsed.value.user ? { userId: parsed.value.user } : {}),
              ...(parsed.value.count !== undefined
                ? { count: parsed.value.count }
                : {}),
              ...(baseUrl ? { url: baseUrl } : {}),
            })
          }\n`
          : formatSendText({
            eventName,
            userId: parsed.value.user,
            count: parsed.value.count,
          }),
      ),
    (err) =>
      runtimeError(
        `Failed to send event: ${
          err instanceof Error ? err.message : String(err)
        }`,
      ),
  );
};

export const runCli = (
  { args, stdin, env, version, send }: CliDeps,
): Promise<CliResult> => {
  if (args.length === 0) {
    return Promise.resolve({ exitCode: 2, stdout: "", stderr: helpText });
  }
  const [command, ...rest] = args;
  if (command === "--help" || command === "-h" || command === "help") {
    return Promise.resolve(okResult(helpText));
  }
  if (command === "--version" || command === "-v" || command === "-V") {
    return Promise.resolve(okResult(`anomalisa ${version}\n`));
  }
  if (command === "check") return runCheckCommand(rest, stdin);
  if (command === "send") return runSendCommand(rest, env, send ?? sendEvent);
  return Promise.resolve(
    usageError(
      `Unknown command "${command}". Run "anomalisa --help" for usage.`,
    ),
  );
};
