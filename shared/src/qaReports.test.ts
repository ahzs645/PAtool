import { describe, expect, it } from "vitest";
import {
  buildSentinelCollocationTable,
  buildSentinelQaTable,
  renderSentinelQaReportHtml,
  summarizeSentinelSensors,
} from "./qaReports";
import type { SentinelAggregatedRecord } from "./timeAggregation";

function record(overrides: Partial<SentinelAggregatedRecord> = {}): SentinelAggregatedRecord {
  return {
    sensorId: "A", timestamp: "2024-01-01T00:00:00Z", signal: 10,
    windSpeed: 2, windDirection: 90, temperature: 20, humidity: 45,
    latitude: 49, longitude: -123, canister: null, qaFlags: [], count: 1,
    ...overrides,
  };
}

describe("SENTINEL report outputs", () => {
  it("retains the schema but reports unavailable statistics for empty data", () => {
    const rows = buildSentinelQaTable([]);
    expect(rows.map((row) => row.variable)).toEqual(["signal", "windSpeed", "windDirection", "temperature", "humidity"]);
    for (const row of rows) {
      expect(row).toMatchObject({ mean: null, std: null, median: null, min: null, max: null, count: 0, completeness: 0 });
    }
    expect(summarizeSentinelSensors([])).toEqual([]);
    expect(buildSentinelCollocationTable([], []).every((row) => row.meanDelta === null && row.medianDelta === null)).toBe(true);
  });

  it("excludes nonfinite measurements and accounts for expected observations", () => {
    const rows = [1, 3, null, NaN, Infinity].map((signal) => record({ signal }));
    const before = structuredClone(rows);
    expect(buildSentinelQaTable(rows, { expectedCount: 8 })[0]).toMatchObject({
      mean: 2, std: 1.414, median: 2, min: 1, max: 3, count: 2, completeness: 25,
    });
    expect(rows).toEqual(before);
    const comparison = buildSentinelCollocationTable(rows, [record({ signal: null })])[0];
    expect(comparison.meanDelta).toBeNull();
    expect(comparison.sensorB.count).toBe(0);
  });

  it.each([0, -1, 0.5, 1, NaN, Infinity])("keeps completeness finite and bounded for expectedCount=%s", (expectedCount) => {
    const rows = buildSentinelQaTable([record(), record()], { expectedCount });
    expect(rows.every((row) => row.completeness === 100)).toBe(true);
  });

  it("uses chronological time bounds and finite coordinates without changing input order", () => {
    const records = [
      record({ timestamp: "2024-01-01T00:00:00-08:00", latitude: NaN, longitude: Infinity }),
      record({ timestamp: "2024-01-01T04:00:00Z", latitude: 48, longitude: -122 }),
      record({ timestamp: "not-a-date", latitude: null, longitude: null }),
    ];
    const before = structuredClone(records);
    expect(summarizeSentinelSensors(records)[0]).toMatchObject({
      startTime: "2024-01-01T04:00:00Z", endTime: "2024-01-01T00:00:00-08:00",
      latitude: 48, longitude: -122, count: 3,
    });
    expect(summarizeSentinelSensors([record({ timestamp: "bad" })])[0]).toMatchObject({ startTime: null, endTime: null });
    expect(records).toEqual(before);
  });

  it("escapes uploaded labels and displays missing numeric values safely in standalone HTML", () => {
    const qaTable = buildSentinelQaTable([record()]);
    qaTable[0] = { ...qaTable[0], mean: NaN, completeness: Infinity };
    const html = renderSentinelQaReportHtml({
      title: '<img src=x onerror="bad()"> & report',
      generatedAt: "2024-01-01T00:00:00Z", sensorId: "<sensor>",
      source: '<input source="uploaded">',
      sensorSummaries: summarizeSentinelSensors([record({ sensorId: "<sensor>", canister: "<script>bad()</script>" })]),
      qaTable,
    });
    expect(html).toMatch(/^<!doctype html>/);
    expect(html).toContain('<meta charset="utf-8" />');
    expect(html).toContain("&lt;img src=x onerror=&quot;bad()&quot;&gt; &amp; report");
    expect(html).toContain("&lt;script&gt;bad()&lt;/script&gt;");
    expect(html).toContain("Source: &lt;input source=&quot;uploaded&quot;&gt;");
    expect(html).not.toMatch(/<script>|<img |NaN|Infinity/);
    expect(html).not.toContain("Collocated-Node Comparison");
  });
});
