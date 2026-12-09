import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import type { ReportPeriod } from "./types";

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const OFFSET_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i;
const DAY_MS = 86_400_000;

export function isReportDate(value: string): boolean {
  if (!DATE_ONLY.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Date-only boundaries are sensor-local dates; timestamps must carry an explicit offset. */
export function validateReportPeriod(period: ReportPeriod): string[] {
  const errors: string[] = [];
  for (const [label, value] of [["Start", period.start], ["End", period.end]] as const) {
    if (!value) continue;
    const valid = isReportDate(value) || (
      OFFSET_TIMESTAMP.test(value) && isReportDate(value.slice(0, 10)) && Number.isFinite(Date.parse(value))
    );
    if (!valid) errors.push(`${label} must be a valid date (YYYY-MM-DD) or timestamp with a timezone offset.`);
  }
  // A mixed date/timestamp pair cannot be ordered until the sensor timezone is known.
  if (!errors.length && period.start && period.end && isReportDate(period.start) === isReportDate(period.end)) {
    const start = Date.parse(period.start);
    const end = Date.parse(period.end) + (isReportDate(period.end) ? DAY_MS - 1 : 0);
    if (start > end) errors.push("The report end must be on or after the start.");
  }
  return errors;
}

export type ReportPeriodBounds = { start: number | null; end: number | null };

function startOfLocalDate(date: string, timezone: string): number {
  const candidate = fromZonedTime(`${date}T00:00:00.000`, timezone).getTime();
  if (!Number.isFinite(candidate)) throw new RangeError(`Invalid report timezone: ${timezone}`);
  const dateAt = (instant: number) => formatInTimeZone(instant, timezone, "yyyy-MM-dd");
  if (dateAt(candidate) === date && dateAt(candidate - 1) < date) return candidate;
  // Some timezones skip or repeat midnight. Find the first real instant of the
  // local date instead of letting a nonexistent midnight spill into yesterday.
  let before = candidate - 2 * DAY_MS;
  let after = candidate + 2 * DAY_MS;
  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2);
    if (dateAt(middle) < date) before = middle;
    else after = middle;
  }
  return after;
}

/**
 * Inclusive request/filter bounds. When inventory timezone is missing, date-only requests
 * cover the full UTC−14 to UTC+14 envelope; metrics then filter in the series' actual timezone.
 */
export function reportPeriodBounds(period: ReportPeriod, timezone?: string): ReportPeriodBounds {
  const errors = validateReportPeriod(period);
  if (errors.length) throw new RangeError(errors.join(" "));
  const boundary = (value: string | undefined, end: boolean): number | null => {
    if (!value) return null;
    if (!isReportDate(value)) return Date.parse(value);
    const midnight = Date.parse(`${value}T00:00:00.000Z`);
    if (!timezone) return midnight + (end ? DAY_MS + 14 * 3_600_000 - 1 : -14 * 3_600_000);
    const date = new Date(midnight + (end ? DAY_MS : 0)).toISOString().slice(0, 10);
    return startOfLocalDate(date, timezone) - (end ? 1 : 0);
  };
  const bounds = { start: boundary(period.start, false), end: boundary(period.end, true) };
  if (bounds.start !== null && bounds.end !== null && bounds.start > bounds.end) {
    throw new RangeError("The report end must be on or after the start in the sensor timezone.");
  }
  return bounds;
}
