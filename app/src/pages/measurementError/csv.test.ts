import { describe, expect, it } from "vitest";
import { evaluateEpaSensorPerformance } from "@patool/shared";
import { parseCsv, readUploadedCsv, rowsToPairs } from "./csv";

describe("measurement inputs for evaluation reports", () => {
  it("preserves quoted multiline records and empty columns in an uploaded CSV", async () => {
    expect(parseCsv('\uFEFFtime,reference,sensor,notes\r\n2026-01-01T00:00:00Z,1,2,"first line\r\nsecond, \"\"quoted\"\" line"\r\n2026-01-01T01:00:00Z,3,,ok\r\n'))
      .toEqual([
        { time: "2026-01-01T00:00:00Z", reference: "1", sensor: "2", notes: 'first line\r\nsecond, "quoted" line' },
        { time: "2026-01-01T01:00:00Z", reference: "3", sensor: "", notes: "ok" },
      ]);
    const file = { name: "empty.csv", text: async () => "time,reference,sensor\n" } as File;
    expect(await readUploadedCsv(file)).toEqual({ name: "empty.csv", rows: [], columns: ["time", "reference", "sensor"] });
  });

  it("keeps missing measurements distinct from measured zeros", () => {
    const pairs = rowsToPairs([
      { time: "2026-01-01T00:00:00Z", reference: "", sensor: "10" },
      { time: "2026-01-01T01:00:00Z", reference: "5", sensor: "   " },
      { time: "2026-01-01T02:00:00Z", reference: "0", sensor: "0" },
      { time: "2026-01-01T03:00:00Z", reference: "2.5", sensor: "3.5" },
    ], { time: "time", reference: "reference", sensor: "sensor" });
    expect(Number.isNaN(pairs[0].reference)).toBe(true);
    expect(Number.isNaN(pairs[1].sensor)).toBe(true);
    expect(pairs[2]).toMatchObject({ reference: 0, sensor: 0 });
    const additionalPairs = Array.from({ length: 23 }, (_, index) => ({ reference: index + 1, sensor: index + 1 }));
    const evaluation = evaluateEpaSensorPerformance([...pairs, ...additionalPairs]);
    expect(evaluation.pairs).toHaveLength(25);
    expect(evaluation.pairs.slice(0, 2)).toEqual([pairs[2], pairs[3]]);
  });
});
