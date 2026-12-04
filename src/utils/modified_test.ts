import assert from "node:assert/strict";
import {
  attachModifiedForJson,
  formatFingerprintIso,
  formatFingerprintTable,
  formatLocalDateTime,
  formatLocalIsoDateTime,
  isModifiedSince,
  parseFingerprintMs,
  parseModifiedSince,
} from "./modified.ts";

Deno.test("parseFingerprintMs parses valid positive millisecond strings and rejects invalid inputs", () => {
  assert.equal(parseFingerprintMs("1733217600000"), 1733217600000);
  assert.equal(parseFingerprintMs(" 1733217600000 "), 1733217600000);
  assert.equal(parseFingerprintMs("0"), null);
  assert.equal(parseFingerprintMs(""), null);
  assert.equal(parseFingerprintMs("abc"), null);
  assert.equal(parseFingerprintMs("1733217600000abc"), null);
  assert.equal(parseFingerprintMs("-1000"), null);
  assert.equal(parseFingerprintMs(null), null);
  assert.equal(parseFingerprintMs(undefined), null);
});

Deno.test("formatLocalDateTime and formatLocalIsoDateTime format local wall-clock time consistently", () => {
  const localNoon = new Date(2026, 10, 23, 14, 5, 9, 0).getTime();
  assert.equal(formatLocalDateTime(localNoon), "2026-11-23 14:05:09");

  const iso = formatLocalIsoDateTime(localNoon);
  assert.ok(iso.startsWith("2026-11-23T14:05:09"));
  assert.equal(Date.parse(iso), localNoon);

  assert.equal(formatFingerprintTable(String(localNoon)), "2026-11-23 14:05:09");
  assert.equal(formatFingerprintIso(String(localNoon)), iso);
  assert.equal(formatFingerprintTable("invalid"), "");
  assert.equal(formatFingerprintIso("invalid"), undefined);
});

Deno.test("parseModifiedSince parses local dates, local datetimes, and ISO-8601 with timezone, rejecting invalid dates", () => {
  // Date-only -> local midnight
  const expectedLocalMidnight = new Date(2026, 10, 23, 0, 0, 0, 0).getTime();
  assert.equal(parseModifiedSince("2026-11-23"), expectedLocalMidnight);

  // Local datetime (space or T)
  const expectedLocalDt = new Date(2026, 10, 23, 9, 30, 15, 0).getTime();
  assert.equal(parseModifiedSince("2026-11-23 09:30:15"), expectedLocalDt);
  assert.equal(parseModifiedSince("2026-11-23T09:30:15"), expectedLocalDt);

  // Explicit UTC / offset
  assert.equal(parseModifiedSince("2026-11-23T00:00:00Z"), Date.UTC(2026, 10, 23, 0, 0, 0));
  assert.equal(parseModifiedSince("2026-11-23T08:00:00+08:00"), Date.UTC(2026, 10, 23, 0, 0, 0));

  // Invalid inputs & non-existent calendar dates must throw
  assert.throws(() => parseModifiedSince(""), /Invalid --modified-since/);
  assert.throws(() => parseModifiedSince("   "), /Invalid --modified-since/);
  assert.throws(() => parseModifiedSince("not-a-date"), /Invalid --modified-since/);
  assert.throws(() => parseModifiedSince("2026-02-30"), /Invalid --modified-since/);
  assert.throws(() => parseModifiedSince("2026-13-01"), /Invalid --modified-since/);
  assert.throws(() => parseModifiedSince("2026-11-23T25:00:00"), /Invalid --modified-since/);
  assert.throws(() => parseModifiedSince("2026-11-23T00:00:00+25:00"), /Invalid --modified-since/);
});

Deno.test("isModifiedSince is inclusive and excludes missing/invalid fingerprints", () => {
  const cutoff = new Date(2026, 10, 23, 0, 0, 0, 0).getTime();
  assert.equal(isModifiedSince(String(cutoff - 1), cutoff), false);
  assert.equal(isModifiedSince(String(cutoff), cutoff), true);
  assert.equal(isModifiedSince(String(cutoff + 1000), cutoff), true);
  assert.equal(isModifiedSince(undefined, cutoff), false);
  assert.equal(isModifiedSince("0", cutoff), false);
});

Deno.test("attachModifiedForJson adds modified field to objects, arrays, and FolderEntities without mutating", () => {
  const ts = new Date(2026, 10, 23, 10, 0, 0, 0).getTime();
  const expectedIso = formatLocalIsoDateTime(ts);

  const tag = { tagId: "1", name: "T1", fingerprint: String(ts) };
  const enrichedSingle = attachModifiedForJson(tag) as Record<string, unknown>;
  assert.equal(enrichedSingle.fingerprint, String(ts));
  assert.equal(enrichedSingle.modified, expectedIso);
  assert.equal("modified" in tag, false);

  const entities = {
    tag: [{ tagId: "1", fingerprint: String(ts) }],
    trigger: [{ triggerId: "2", fingerprint: "invalid" }],
    variable: [],
  };
  const enrichedEntities = attachModifiedForJson(entities) as {
    tag: Array<Record<string, unknown>>;
    trigger: Array<Record<string, unknown>>;
    variable: unknown[];
  };
  assert.equal(enrichedEntities.tag[0].modified, expectedIso);
  assert.equal(enrichedEntities.trigger[0].modified, undefined);
});
