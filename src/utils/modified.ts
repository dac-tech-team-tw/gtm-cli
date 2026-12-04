/**
 * GTM fingerprint <-> modified timestamp utilities and `--modified-since` parsing
 *
 * GTM resource `fingerprint` values are Unix epoch millisecond timestamps encoded as strings.
 */

const DIGITS_ONLY = /^\d+$/;

const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const LOCAL_DATETIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;
const TZ_DATETIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/i;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function pad3(n: number): string {
  return String(n).padStart(3, "0");
}

function isValidCalendarDateTime(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number
): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    return false;
  }
  const probe = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day &&
    probe.getUTCHours() === hour &&
    probe.getUTCMinutes() === minute &&
    probe.getUTCSeconds() === second
  );
}

/**
 * Parse a GTM `fingerprint` string into epoch milliseconds, or null if absent/invalid.
 */
export function parseFingerprintMs(fingerprint?: string | null): number | null {
  if (typeof fingerprint !== "string") {
    return null;
  }
  const trimmed = fingerprint.trim();
  if (!trimmed || !DIGITS_ONLY.test(trimmed)) {
    return null;
  }
  const ms = Number(trimmed);
  if (!Number.isSafeInteger(ms) || ms <= 0) {
    return null;
  }
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return ms;
}

/**
 * Format epoch milliseconds as local wall-clock time `YYYY-MM-DD HH:mm:ss` (for table output).
 */
export function formatLocalDateTime(ms: number): string {
  const d = new Date(ms);
  return (
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ` +
    `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
  );
}

/**
 * Format epoch milliseconds as local ISO-8601 with milliseconds and explicit timezone offset
 * (e.g. `2026-12-03T16:08:06.984+08:00`, or `...Z` when local offset is 0).
 * Preserves millisecond precision so JSON `modified` can round-trip into `--modified-since`.
 */
export function formatLocalIsoDateTime(ms: number): string {
  const d = new Date(ms);
  const base =
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T` +
    `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}.${pad3(d.getMilliseconds())}`;

  const offsetMinutes = -d.getTimezoneOffset();
  if (offsetMinutes === 0) {
    return `${base}Z`;
  }
  const sign = offsetMinutes > 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  const offHours = Math.floor(abs / 60);
  const offMins = abs % 60;
  return `${base}${sign}${pad2(offHours)}:${pad2(offMins)}`;
}

/**
 * Convert a fingerprint string directly to local table display string (`YYYY-MM-DD HH:mm:ss`),
 * or empty string if invalid/absent.
 */
export function formatFingerprintTable(fingerprint?: string | null): string {
  const ms = parseFingerprintMs(fingerprint);
  return ms === null ? "" : formatLocalDateTime(ms);
}

/**
 * Convert a fingerprint string directly to local ISO-8601 string, or undefined if invalid/absent.
 */
export function formatFingerprintIso(fingerprint?: string | null): string | undefined {
  const ms = parseFingerprintMs(fingerprint);
  return ms === null ? undefined : formatLocalIsoDateTime(ms);
}

function buildValidatedLocalTimestamp(
  input: string,
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  millis: number
): number {
  const d = new Date(year, month - 1, day, hour, minute, second, millis);
  if (
    Number.isNaN(d.getTime()) ||
    d.getFullYear() !== year ||
    d.getMonth() !== month - 1 ||
    d.getDate() !== day ||
    d.getHours() !== hour ||
    d.getMinutes() !== minute ||
    d.getSeconds() !== second ||
    d.getMilliseconds() !== millis
  ) {
    throw new Error(
      `Invalid --modified-since local date/time: ${JSON.stringify(input)} does not exist in the local timezone (DST/timezone transition). Specify an explicit timezone offset.`
    );
  }
  return d.getTime();
}

/**
 * Parse a `--modified-since` CLI value into epoch milliseconds.
 *
 * Accepted formats:
 * - `YYYY-MM-DD` (interpreted as local midnight `00:00:00.000`)
 * - `YYYY-MM-DD HH:mm[:ss[.sss]]` or `YYYY-MM-DDTHH:mm[:ss[.sss]]` (local timezone;
 *   nonexistent DST spring-forward / skipped-date wall-clock times are rejected; for
 *   ambiguous fall-back repeated times, pass an explicit `±HH:MM` or `Z` offset)
 * - ISO-8601 datetime with explicit `Z` or `±HH:MM` offset
 */
export function parseModifiedSince(input: string): number {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error(
      `Invalid --modified-since value: ${JSON.stringify(input)}. Expected YYYY-MM-DD or ISO-8601 date/time.`
    );
  }

  const dateOnly = trimmed.match(DATE_ONLY_PATTERN);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (!isValidCalendarDateTime(year, month, day, 0, 0, 0)) {
      throw new Error(
        `Invalid --modified-since date: ${JSON.stringify(input)}. Please provide a valid calendar date.`
      );
    }
    return buildValidatedLocalTimestamp(input, year, month, day, 0, 0, 0, 0);
  }

  const localDt = trimmed.match(LOCAL_DATETIME_PATTERN);
  if (localDt) {
    const year = Number(localDt[1]);
    const month = Number(localDt[2]);
    const day = Number(localDt[3]);
    const hour = Number(localDt[4]);
    const minute = Number(localDt[5]);
    const second = localDt[6] ? Number(localDt[6]) : 0;
    const millis = localDt[7] ? Number(localDt[7].padEnd(3, "0")) : 0;
    if (!isValidCalendarDateTime(year, month, day, hour, minute, second)) {
      throw new Error(
        `Invalid --modified-since date/time: ${JSON.stringify(input)}. Please provide a valid calendar date/time.`
      );
    }
    return buildValidatedLocalTimestamp(input, year, month, day, hour, minute, second, millis);
  }

  const tzDt = trimmed.match(TZ_DATETIME_PATTERN);
  if (tzDt) {
    const year = Number(tzDt[1]);
    const month = Number(tzDt[2]);
    const day = Number(tzDt[3]);
    const hour = Number(tzDt[4]);
    const minute = Number(tzDt[5]);
    const second = tzDt[6] ? Number(tzDt[6]) : 0;
    const tz = tzDt[8];

    if (!isValidCalendarDateTime(year, month, day, hour, minute, second)) {
      throw new Error(
        `Invalid --modified-since date/time: ${JSON.stringify(input)}. Please provide a valid calendar date/time.`
      );
    }

    if (tz.toUpperCase() !== "Z") {
      const tzHours = Number(tz.slice(1, 3));
      const tzMins = Number(tz.slice(4, 6));
      if (tzHours > 23 || tzMins > 59) {
        throw new Error(
          `Invalid --modified-since timezone offset: ${JSON.stringify(input)}.`
        );
      }
    }

    const normalized = trimmed.replace(" ", "T");
    const parsed = Date.parse(normalized);
    if (Number.isNaN(parsed)) {
      throw new Error(
        `Invalid --modified-since value: ${JSON.stringify(input)}. Expected YYYY-MM-DD or ISO-8601 date/time.`
      );
    }
    return parsed;
  }

  throw new Error(
    `Invalid --modified-since value: ${JSON.stringify(input)}. Expected YYYY-MM-DD or ISO-8601 date/time.`
  );
}

/**
 * Check whether a resource's `fingerprint` represents a timestamp >= `sinceMs`.
 */
export function isModifiedSince(fingerprint: string | null | undefined, sinceMs: number): boolean {
  const ms = parseFingerprintMs(fingerprint);
  return ms !== null && ms >= sinceMs;
}

/**
 * Return a shallow copy of an object (or array of objects / FolderEntities map)
 * with a `modified` local ISO-8601 field attached whenever a valid `fingerprint` is present.
 * Does not mutate the original value and preserves existing `fingerprint` untouched.
 */
export function attachModifiedForJson(data: unknown): unknown {
  if (Array.isArray(data)) {
    return data.map((item) => attachModifiedForJson(item));
  }
  if (data && typeof data === "object") {
    const record = data as Record<string, unknown>;
    const copy: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      if ((k === "tag" || k === "trigger" || k === "variable") && Array.isArray(v)) {
        copy[k] = attachModifiedForJson(v);
      } else {
        copy[k] = v;
      }
    }
    if (typeof record.fingerprint === "string" && copy.modified === undefined) {
      const iso = formatFingerprintIso(record.fingerprint);
      if (iso !== undefined) {
        copy.modified = iso;
      }
    }
    return copy;
  }
  return data;
}
