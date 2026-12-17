import type { Anomaly } from "./anomaly.ts";

export type BucketCount = { bucket: string; count: number };

const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const months = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const sparkLevels = "▁▂▃▄▅▆▇█";
export const sparkWindowHours = 30;
export const hourMs = 60 * 60 * 1000;

export const bucketToMs = (bucket: string) =>
  new Date(`${bucket}:00:00Z`).getTime();

export const msToBucket = (ms: number) =>
  new Date(ms).toISOString().slice(0, 13);

export const sparkChars = (counts: number[]) => {
  const max = Math.max(...counts);
  const min = Math.min(...counts);
  const range = max - min || 1;
  return counts.map((c) =>
    sparkLevels[Math.round(((c - min) / range) * (sparkLevels.length - 1))]
  );
};

export const sparkText = (counts: number[], anomalyIndex: number) =>
  sparkChars(counts)
    .map((ch, i) => (i === anomalyIndex ? `[${ch}]` : ch))
    .join("");

const sparkEndMs = (anomalyMs: number, buckets: BucketCount[]) => {
  const latestMs = Math.max(...buckets.map(({ bucket }) => bucketToMs(bucket)));
  return latestMs > anomalyMs &&
      latestMs - anomalyMs < sparkWindowHours * hourMs
    ? latestMs
    : anomalyMs;
};

export const hourlySparkWindow = (
  anomalyBucket: string,
  buckets: BucketCount[],
) => {
  const countByBucket = new Map(
    buckets.map(({ bucket, count }) => [bucket, count]),
  );
  const endMs = sparkEndMs(bucketToMs(anomalyBucket), buckets);
  const startMs = endMs - (sparkWindowHours - 1) * hourMs;
  const windowBuckets = Array.from(
    { length: sparkWindowHours },
    (_, i) => msToBucket(startMs + i * hourMs),
  );
  return {
    buckets: windowBuckets,
    counts: windowBuckets.map((b) => countByBucket.get(b) ?? 0),
    anomalyIndex: windowBuckets.indexOf(anomalyBucket),
  };
};

const dayMs = 24 * hourMs;
const parseUtcDay = (day: string) => new Date(`${day}T00:00:00Z`);
const monthDayLabel = (d: Date) =>
  `${months[d.getUTCMonth()]} ${d.getUTCDate()}`;

export const formatDayRange = (startDay: string, endDay: string): string => {
  const start = parseUtcDay(startDay);
  const end = parseUtcDay(endDay);
  return startDay === endDay
    ? monthDayLabel(start)
    : start.getUTCFullYear() === end.getUTCFullYear() &&
        start.getUTCMonth() === end.getUTCMonth()
    ? `${months[start.getUTCMonth()]} ${start.getUTCDate()}–${end.getUTCDate()}`
    : `${monthDayLabel(start)}–${monthDayLabel(end)}`;
};

export const formatConversionWindow = (
  bucket: string,
  trend?: string,
): string => {
  const targetDay = bucket.slice(0, 10);
  const match = trend?.match(/^(\d+)d\b/);
  const windowDays = match ? Number(match[1]) : 0;
  if (windowDays >= 2) {
    const startDay = new Date(
      parseUtcDay(targetDay).getTime() - (windowDays - 1) * dayMs,
    )
      .toISOString()
      .slice(0, 10);
    return `${formatDayRange(startDay, targetDay)} UTC (${windowDays}d)`;
  }
  const d = parseUtcDay(targetDay);
  return `${days[d.getUTCDay()]} ${monthDayLabel(d)} UTC`;
};

export const formatAnomalyPeriod = (
  metric: string,
  bucket: string,
  trend?: string,
): string =>
  metric === "conversionDrop"
    ? formatConversionWindow(bucket, trend)
    : formatBucket(bucket);

const hourLabel = (h: number) =>
  h === 0 ? "12am" : h < 12 ? `${h}am` : h === 12 ? "12pm" : `${h - 12}pm`;

export const formatBucket = (bucket: string) => {
  const d = new Date(`${bucket}:00:00Z`);
  const h = d.getUTCHours();
  return `${days[d.getUTCDay()]} ${
    months[d.getUTCMonth()]
  } ${d.getUTCDate()}, ${hourLabel(h)}–${hourLabel((h + 1) % 24)} UTC`;
};

export const metricLabel = (metric: Anomaly["metric"]) =>
  metric === "userSpike"
    ? "User Spike"
    : metric === "percentageSpike"
    ? "Percentage Spike"
    : metric === "percentageDrop"
    ? "Percentage Drop"
    : metric === "conversionDrop"
    ? "Conversion Drop"
    : "Total Count";

export const formatMetricValue = (metric: string, value: number): string =>
  metric === "conversionDrop" ? `${value}%` : String(value);
