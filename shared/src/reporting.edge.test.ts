import { describe, expect, it } from "vitest";
import type { PasCollection, PasRecord, PatPoint, PatSeries } from "./domain";
import {
  DEFAULT_PURPLEAIR_REPORT_QC_SETTINGS,
  PURPLEAIR_REPORT_FIGURE_SPECS,
  PURPLEAIR_REPORT_SECTION_DEFINITIONS,
  buildPurpleAirReportDocument,
  buildPurpleAirReportSummary,
  buildReportFigure,
  computeReportSensorMetrics,
  createPurpleAirReportBlueprint,
  createPurpleAirReportPlan,
  renderReportDocumentDocx,
  renderReportDocumentHtml,
  renderReportMapMarkers,
  reportPeriodBounds,
  selectReportSensors,
  validateReportPeriod,
  type ReportGeneratorInput,
} from "./reporting";

function sensor(id: string, overrides: Partial<PasRecord> = {}): PasRecord {
  return { id, label: `Sensor ${id}`, latitude: 49, longitude: -123, timezone: "UTC", locationType: "outside", ...overrides };
}
const sensors = [sensor("a"), sensor("b", { latitude: 49.05 }), sensor("c", { longitude: -122.95 })];
function collection(records = sensors, source: PasCollection["source"] = "archive"): PasCollection {
  return { source, generatedAt: "2024-01-01T00:00:00Z", records };
}
function point(timestamp: string, value: number | null = 10): PatPoint {
  return { timestamp, pm25A: value, pm25B: value, humidity: 50 };
}
function fromPoints(id: string, points: PatPoint[], timezone = "UTC"): PatSeries {
  return { meta: { sensorId: id, label: `Series ${id}`, timezone }, points };
}
function dailySeries(id: string, days: Record<string, number | null>): PatSeries {
  return fromPoints(id, Object.entries(days).flatMap(([date, value]) => Array.from({ length: 24 }, (_, hour) =>
    point(`${date}T${String(hour).padStart(2, "0")}:00:00Z`, value))));
}
function makePlan(input: Partial<ReportGeneratorInput> = {}, records = sensors, source: PasCollection["source"] = "archive") {
  return createPurpleAirReportPlan(collection(records, source), { communityName: "Test community", period: {}, ...input });
}
const validSeries = sensors.map((item, index) => dailySeries(item.id, {
  "2024-01-01": 10 * (index + 1), "2024-01-02": 15 * (index + 1), "2024-01-03": 12 * (index + 1),
}));
function documentFor(plan = makePlan(), series: PatSeries[] = validSeries) {
  const summary = buildPurpleAirReportSummary(plan, series);
  const blueprint = createPurpleAirReportBlueprint(plan, summary);
  return { summary, blueprint, document: buildPurpleAirReportDocument(plan, summary, blueprint) };
}
function figureFor(id: string, plan = makePlan(), series: PatSeries[] = validSeries) {
  const summary = buildPurpleAirReportSummary(plan, series);
  return buildReportFigure(plan, summary, plan.figures.find((item) => item.id === id)!);
}

describe("report selection and source provenance", () => {
  it("distinguishes omitted selection from Clear and excludes only known indoor sites", () => {
    const data = collection([sensor("outside"), sensor("inside", { locationType: "inside" }), sensor("unknown", { locationType: "unknown", label: "(Indoors) unverified label" })]);
    expect(selectReportSensors(data, { outsideOnly: true }).map((item) => item.id)).toEqual(["outside", "unknown"]);
    expect(selectReportSensors(data, { sensorIds: [] })).toEqual([]);
    const empty = createPurpleAirReportPlan(data, { communityName: "Empty", period: {}, selectedSensorIds: [] });
    expect(empty.sensors).toEqual([]);
    expect(empty.seriesRequests).toEqual([]);
    expect(buildPurpleAirReportSummary(empty, validSeries).sensorMetrics).toEqual([]);
    const { document } = documentFor(createPurpleAirReportPlan(data, { communityName: "Mixed", period: {} }), []);
    expect(JSON.stringify(document)).toContain("1 marked outdoor and 1 with indoor/outdoor placement unspecified");
  });

  it("honors every combination of the eight section flags in plan, blueprint and document", () => {
    const ids = PURPLEAIR_REPORT_SECTION_DEFINITIONS.map((section) => section.id);
    for (let mask = 0; mask < 2 ** ids.length; mask += 1) {
      const selected = ids.filter((_, index) => (mask & (1 << index)) !== 0);
      const plan = makePlan({ sections: selected });
      const { blueprint, document } = documentFor(plan, []);
      expect(plan.sections.map((section) => section.id)).toEqual(selected);
      expect(document.sections.filter((section) => section.id !== "contents").map((section) => section.id).sort()).toEqual([...selected].sort());
      expect(plan.figures.every((figure) => selected.includes(figure.sectionId))).toBe(true);
      expect(blueprint.steps.every((step) => selected.includes(step.sectionId))).toBe(true);
      const contents = document.sections.find((section) => section.id === "contents");
      if (selected.includes("front-matter") && selected.length > 1) {
        expect(contents?.blocks[0]).toEqual({ kind: "list", items: document.sections.filter((section) => section.id !== "contents" && section.id !== "front-matter").map((section) => section.title) });
      } else expect(contents).toBeUndefined();
    }
    expect(documentFor(makePlan({ sections: [] }), []).blueprint.requiredInputs).toEqual([]);
  });

  it.each(PURPLEAIR_REPORT_SECTION_DEFINITIONS.map((section) => section.id))("exports the standalone %s section", (id) => {
    const { document } = documentFor(makePlan({ sections: [id] }));
    expect(document.sections.map((section) => section.id)).toEqual([id]);
    expect(renderReportDocumentHtml(document)).toContain(document.sections[0].title);
    expect(new TextDecoder().decode(renderReportDocumentDocx(document))).toContain(document.sections[0].title);
  });

  it.each(["fixture", "local", "archive", "live"] as const)("discloses %s source in plan and every document export", (source) => {
    const plan = makePlan({}, sensors, source);
    const { document } = documentFor(plan);
    const disclosure = plan.notes[0];
    expect(plan.dataSource).toBe(source);
    expect(JSON.stringify(plan)).toContain(`"dataSource":"${source}"`);
    expect(document.subtitle).toContain(disclosure);
    for (const id of ["front-matter", "appendix"]) {
      expect(JSON.stringify(document.sections.find((section) => section.id === id))).toContain(disclosure);
    }
    expect(renderReportDocumentHtml(document)).toContain(disclosure);
    expect(new TextDecoder().decode(renderReportDocumentDocx(document))).toContain(disclosure);
    if (source === "fixture") expect(disclosure).toBe("Fixture/demo data; results are not observations from these displayed sensors.");
    else expect(disclosure).not.toMatch(/synthetic|Fixture\/demo/);
    const standalone = documentFor(makePlan({ sections: ["temporal-results"] }, sensors, source)).document;
    expect(standalone.subtitle).toContain(disclosure);
  });

  it("uses only the selected series once and keeps inventory labels", () => {
    const summary = buildPurpleAirReportSummary(makePlan({ selectedSensorIds: ["a"] }), [validSeries[0], ...validSeries, dailySeries("extra", { "2024-01-01": 999 })]);
    expect(summary.sensorMetrics).toHaveLength(1);
    expect(summary.sensorMetrics[0].label).toBe("Sensor a");
    expect(summary.networkMeanPm25).toBeCloseTo(12.333, 3);
    expect(summary.hottestSensor).toBeNull();
    expect(summary.coldestSensor).toBeNull();
    expect(summary.monitoringPlan).toBeNull();
  });
});

describe("report calendar boundaries and QC", () => {
  it.each([
    { start: "2024-02-30" }, { start: "bad" }, { end: "2024-01-01T12:00:00" },
    { start: "2024-02-02", end: "2024-02-01" },
    { start: "2024-01-01T02:00:00Z", end: "2024-01-01T01:00:00Z" },
  ])("rejects invalid or reversed period %j", (period) => {
    expect(validateReportPeriod(period).length).toBeGreaterThan(0);
    expect(() => makePlan({ period })).toThrow(RangeError);
  });

  it("requests complete local days and filters adjacent-day samples", () => {
    const period = { start: "2024-01-01", end: "2024-01-01" };
    const record = sensor("a", { timezone: "America/Vancouver" });
    const plan = makePlan({ period }, [record]);
    const url = new URL(plan.seriesRequests[0].path, "https://example.test");
    expect(url.searchParams.get("start")).toBe("2024-01-01T08:00:00.000Z");
    expect(url.searchParams.get("end")).toBe("2024-01-02T07:59:59.999Z");
    const series = fromPoints("a", [point("2024-01-01T07:59:59Z", 100), point("2024-01-01T08:00:00Z", 8), point("2024-01-02T07:59:59Z", 12), point("2024-01-02T08:00:00Z", 100)], record.timezone);
    const metrics = computeReportSensorMetrics(series, period, { minDailyValidHours: 1 });
    expect(metrics.validHourlyCount).toBe(2);
    expect(metrics.daily.map((row) => [row.date, row.meanPm25])).toEqual([["2024-01-01", 10]]);
  });

  it.each([
    ["2024-03-10", "2024-03-10T08:00:00Z", 23],
    ["2024-11-03", "2024-11-03T07:00:00Z", 25],
  ] as const)("counts elapsed hours on DST day %s", (date, start, hours) => {
    const period = { start: date, end: date };
    const bounds = reportPeriodBounds(period, "America/Vancouver");
    expect(bounds.end! - bounds.start! + 1).toBe(hours * 3_600_000);
    const points = Array.from({ length: hours }, (_, index) => point(new Date(Date.parse(start) + index * 3_600_000).toISOString(), index + 1));
    const metrics = computeReportSensorMetrics(fromPoints("a", points, "America/Vancouver"), period);
    expect(metrics.validHourlyCount).toBe(hours);
    expect(metrics.daily[0].validHourCount).toBe(hours);
    expect(metrics.daily[0].meanPm25).toBe((hours + 1) / 2);
    if (hours === 25) expect(metrics.diurnalProfiles.find((row) => row.hour === 1)?.count).toBe(2);
  });

  it("defers mixed date/timestamp ordering until timezone conversion", () => {
    const west = { start: "2024-01-02T07:00:00Z", end: "2024-01-01" };
    const east = { start: "2024-01-02", end: "2024-01-01T18:00:00Z" };
    expect(validateReportPeriod(west)).toEqual([]);
    expect(validateReportPeriod(east)).toEqual([]);
    expect(reportPeriodBounds(west, "America/Vancouver").end).toBe(Date.parse("2024-01-02T07:59:59.999Z"));
    expect(reportPeriodBounds(east, "Pacific/Auckland").start).toBe(Date.parse("2024-01-01T11:00:00Z"));
    expect(() => reportPeriodBounds(west, "UTC")).toThrow(RangeError);
  });

  it("keeps midnight DST transitions on their real local dates", () => {
    const timezone = "America/Santiago";
    const current = reportPeriodBounds({ start: "2024-09-08", end: "2024-09-08" }, timezone);
    const previous = reportPeriodBounds({ start: "2024-09-07", end: "2024-09-07" }, timezone);
    expect(current.start).toBe(Date.parse("2024-09-08T04:00:00Z"));
    expect(current.end! - current.start! + 1).toBe(23 * 3_600_000);
    expect(previous.end).toBe(current.start! - 1);
    const series = fromPoints("a", [point("2024-09-08T03:00:00Z", 100), point("2024-09-08T04:00:00Z", 10)], timezone);
    const metrics = computeReportSensorMetrics(series, { start: "2024-09-08", end: "2024-09-08" }, { minDailyValidHours: 1 });
    expect(metrics.daily.map((row) => [row.date, row.meanPm25])).toEqual([["2024-09-08", 10]]);
  });

  it("uses a safe request envelope when inventory timezone is missing", () => {
    const period = { start: "2024-01-01", end: "2024-01-01" };
    const plan = makePlan({ period }, [sensor("a", { timezone: undefined })]);
    const query = new URL(plan.seriesRequests[0].path, "https://example.test").searchParams;
    expect(query.get("start")).toBe("2023-12-31T10:00:00.000Z");
    expect(query.get("end")).toBe("2024-01-02T13:59:59.999Z");
    const metrics = computeReportSensorMetrics(fromPoints("a", [point("2023-12-31T10:00:00Z", 9), point("2024-01-01T10:00:00Z", 99)], "Pacific/Kiritimati"), period, { minDailyValidHours: 1 });
    expect(metrics.daily.map((row) => row.meanPm25)).toEqual([9]);
  });

  it("retains QC-failed edge days in the capture denominator for unordered input", () => {
    const series = dailySeries("a", { "2024-01-03": null, "2024-01-02": 10, "2024-01-01": null });
    const metrics = computeReportSensorMetrics(series);
    expect(metrics.expectedDailyCount).toBe(3);
    expect(metrics.validDailyCount).toBe(1);
    expect(metrics.dailyCaptureFraction).toBeCloseTo(1 / 3, 4);
    expect(metrics.daily.map((row) => row.date)).toEqual(["2024-01-01", "2024-01-02", "2024-01-03"]);
  });

  it("labels the actual A/B mean and does not apply a correction based on a requested label", () => {
    const plan = makePlan({ qc: { correctionModelLabel: "Nilson model" }, period: { start: "2024-01-01", end: "2024-01-01" } }, [sensor("a")]);
    const series = dailySeries("a", { "2024-01-01": 10 });
    series.points = series.points.map((row) => ({ ...row, pm25B: 12 }));
    const { summary, document } = documentFor(plan, [series]);
    expect(plan.qc.correctionModelLabel).toBe("Uncorrected A/B channel mean");
    expect(summary.networkMeanPm25).toBe(11);
    expect(plan.notes.join(" ")).toContain('The requested correction label "Nilson model" is not applied');
    expect(JSON.stringify(document)).toContain("does not apply an additional calibration or correction model");
    expect(plan.qc.absoluteChannelDifference).toBe(DEFAULT_PURPLEAIR_REPORT_QC_SETTINGS.absoluteChannelDifference);
  });
});

describe("all report figure specifications and missing-input behavior", () => {
  it.each([
    ["no series", []],
    ["empty series", sensors.map((item) => fromPoints(item.id, []))],
    ["all QC-invalid", sensors.map((item) => dailySeries(item.id, { "2024-01-01": null }))],
    ["one sensor", [validSeries[0]]],
    ["three valid sensors", validSeries],
    ["zero concentrations", sensors.map((item) => dailySeries(item.id, { "2024-01-01": 0, "2024-01-02": 0 }))],
  ] as const)("renders every figure safely with %s", (_name, series) => {
    const plan = makePlan();
    const summary = buildPurpleAirReportSummary(plan, series);
    expect(summary.figureReadiness).toHaveLength(17);
    expect(plan.figures).toHaveLength(PURPLEAIR_REPORT_FIGURE_SPECS.length);
    for (const spec of plan.figures) {
      const figure = buildReportFigure(plan, summary, spec);
      const readiness = summary.figureReadiness.find((item) => item.figureId === spec.id)!;
      expect(figure.status === "ready", spec.id).toBe(readiness.ready);
      expect(figure.svg, spec.id).not.toMatch(/NaN|Infinity|(?:width|height)="-/);
      expect(figure.svg).toContain("<svg");
    }
    if (!summary.sensorMetrics.some((metric) => metric.validHourlyCount)) {
      expect(summary.figureReadiness.filter((figure) => figure.ready).map((figure) => figure.figureId)).toEqual(
        _name === "all QC-invalid" ? ["sensor-location-map", "data-capture"] : ["sensor-location-map"],
      );
      if (series.length) expect(summary.findings).toContain("No valid daily PM2.5 values are available after QC and data-capture rules.");
    }
  });

  it("keeps unsupported seasonal/wildfire comparisons pending even with configured labels and dates", () => {
    const plan = makePlan({ options: { wildfireExclusion: { enabled: true, sourceLabel: "Smoke dates", dates: ["2024-01-02"] }, diurnalWildfireComparison: true } });
    const { summary, blueprint } = documentFor(plan);
    for (const id of ["seasonal-idw", "diurnal-wildfire-comparison", "wildfire-excluded-percent-difference-ranking", "co-location"]) {
      expect(summary.figureReadiness.find((figure) => figure.figureId === id)?.ready).toBe(false);
      expect(figureFor(id, plan).status).toBe("placeholder");
    }
    expect(blueprint.missingOptionalInputs).not.toContain("Wildfire periods");
    expect(blueprint.missingOptionalInputs).toContain("Meteorology");
    expect(figureFor("annual-idw", plan).status).toBe("ready");
  });

  it("wraps long placeholder reasons inside the figure panel", () => {
    const plan = makePlan();
    const summary = buildPurpleAirReportSummary(plan, validSeries);
    const reasons = [
      ...summary.figureReadiness.filter((item) => !item.ready).map((item) => item.reason),
      "An unusually long missing-input explanation ".repeat(15),
      "unbroken".repeat(20),
    ];
    for (const reason of reasons) {
      const spec = plan.figures[0];
      const figure = buildReportFigure(plan, { ...summary, figureReadiness: [{ figureId: spec.id, label: spec.label, ready: false, reason }] }, spec);
      const lines = [...figure.svg.matchAll(/<text x="360" y="(\d+)"[^>]*font-size="13"[^>]*>([^<]*)<\/text>/g)];
      expect(lines.length).toBeGreaterThan(0);
      expect(lines.length).toBeLessThanOrEqual(4);
      for (const [index, line] of lines.entries()) {
        expect(Number(line[1])).toBe(184 + index * 21);
        expect(Number(line[1])).toBeLessThanOrEqual(247);
        expect(line[2].length).toBeLessThanOrEqual(70);
      }
      expect(figure.caption).toContain(reason);
      expect(figure.altText).toContain(reason);
    }
  });

  it("requires varying aligned daily samples for correlation and co-located data for IDW", () => {
    const constant = sensors.map((item, index) => dailySeries(item.id, { "2024-01-01": index + 1, "2024-01-02": index + 1 }));
    expect(figureFor("sensor-correlation", makePlan(), constant).status).toBe("placeholder");
    const unaligned = sensors.map((item, index) => dailySeries(item.id, { [`2024-01-0${index + 1}`]: index + 1 }));
    expect(figureFor("sensor-correlation", makePlan(), unaligned).status).toBe("placeholder");
    const duplicateLocations = sensors.map((item) => ({ ...item, latitude: 49, longitude: -123 }));
    expect(figureFor("annual-idw", makePlan({}, duplicateLocations)).status).toBe("placeholder");
    expect(figureFor("annual-idw", makePlan(), [validSeries[0], validSeries[1]]).status).toBe("placeholder");
  });

  it("preserves zero means without dividing by a zero network baseline", () => {
    const { summary } = documentFor(makePlan(), sensors.map((item) => dailySeries(item.id, { "2024-01-01": 0 })));
    expect(summary.networkMeanPm25).toBe(0);
    expect(summary.percentDifferences.every((row) => row.meanPm25 === 0 && row.percentDifference === null)).toBe(true);
    expect(summary.hottestSensor).toBeNull();
    expect(summary.coldestSensor).toBeNull();
  });

  it("uses real seasonal capture and the configured seasonal threshold", () => {
    const plan = makePlan({ selectedSensorIds: ["a"], period: { start: "2024-02-28", end: "2024-03-01" }, qc: { seasonalCaptureThreshold: 0.5 } });
    const series = [dailySeries("a", { "2024-02-28": 10, "2024-02-29": null, "2024-03-01": null })];
    const figure = figureFor("data-capture", plan, series);
    expect(figure.svg).toContain("2023 win:");
    expect(figure.svg).toContain("2024 spr:");
    expect(figure.svg).toContain('fill="#16a34a"');
    expect(figure.svg).toContain('fill="#f97316"');
    expect(figure.caption).toContain("Seasonal valid daily capture");
  });

  it("plots calendar gaps at their true spacing without connecting missing daily means", () => {
    const plan = makePlan({ selectedSensorIds: ["a"] });
    const figure = figureFor("full-timeseries", plan, [dailySeries("a", { "2024-01-01": 10, "2024-01-02": 12, "2024-01-11": 14 })]);
    const path = figure.svg.match(/<path d="([^"]+)"/)![1];
    expect((path.match(/M /g) ?? [])).toHaveLength(2);
    expect((path.match(/L /g) ?? [])).toHaveLength(1);
    const x = [...figure.svg.matchAll(/<circle cx="([\d.]+)"/g)].map((match) => Number(match[1]));
    expect((x[1] - x[0]) / (x[2] - x[0])).toBeCloseTo(0.1, 3);
  });

  it("shows numeric vertical scales that quantify diurnal and time-series lines", () => {
    const plan = makePlan({ selectedSensorIds: ["a"] });
    const series = [dailySeries("a", { "2024-01-01": 10, "2024-01-02": 20 })];
    for (const [id, firstValue] of [["seasonal-diurnal", 15], ["full-timeseries", 10]] as const) {
      const figure = figureFor(id, plan, series);
      const ticks = [...figure.svg.matchAll(/<text x="82" y="([\d.]+)"[^>]*>([\d.]+)<\/text>/g)]
        .map((match) => ({ y: Number(match[1]) - 3.5, value: Number(match[2]) }));
      expect(ticks).toHaveLength(5);
      expect(ticks[0]).toEqual({ y: 302, value: 0 });
      expect(ticks.at(-1)!.y).toBe(80);
      const top = ticks.at(-1)!;
      for (const tick of ticks) {
        expect(figure.svg).toContain(`<line x1="92" y1="${tick.y}" x2="690" y2="${tick.y}"`);
        // Tick text uses three significant digits while grid placement uses the full value.
        expect(tick.value).toBeCloseTo(top.value * (302 - tick.y) / (302 - 80), 1);
      }
      const firstY = Number(figure.svg.match(/<path d="M [\d.]+ ([\d.]+)/)![1]);
      expect(top.value * (302 - firstY) / (302 - 80)).toBeCloseTo(firstValue, 2);
      expect(figure.svg).toContain('transform="translate(24 191) rotate(-90)"');
      if (id === "seasonal-diurnal") expect(figure.svg).toContain("Local hour (sensor timezone)");
    }
  });

  it("uses year-month headers and finite geometry for a large selected set", () => {
    const many = Array.from({ length: 120 }, (_, index) => sensor(String(index)));
    const series = many.map((item) => dailySeries(item.id, { "2023-01-01": 1, "2024-01-01": 2 }));
    const plan = makePlan({ selectedSensorIds: many.map((item) => item.id) }, many);
    const figure = figureFor("monthly-mean-tile", plan, series);
    expect(figure.svg).toContain(">2023-01</text>");
    expect(figure.svg).toContain(">2024-01</text>");
    expect(figure.svg).not.toMatch(/NaN|Infinity|(?:width|height)="-/);
    const { document } = documentFor(makePlan({ sections: ["temporal-results"] }));
    expect(JSON.stringify(document)).toContain("Mean sensor monthly 98th percentile");
  });
});

describe("optional report context and map references", () => {
  it("does not infer sources from disabled metadata or a hotspot alone", () => {
    const plan = makePlan({ options: { cleanAirSpaces: { enabled: false }, localBylaw: { enabled: false, name: "Stale bylaw" }, emissionInventory: { enabled: false, label: "Stale inventory" }, sourceAttribution: { enabled: false, hotspotSensorId: "a", sectors: [{ direction: "east", sourceType: "industrial" }] }, interventionMonitoring: false } });
    const { summary, blueprint } = documentFor(plan);
    expect(summary.recommendations).toEqual([]);
    expect(summary.monitoringPlan).toBeNull();
    expect(blueprint.missingRequiredInputs).toContain("Recommendation context");
  });

  it("treats valid compass sectors as context and never invents bearings for unknown directions", () => {
    const base = { enabled: true, hotspotSensorId: "a", windSourceLabel: "Tower" };
    const invalid = makePlan({ options: { sourceAttribution: { ...base, sectors: [{ direction: "somewhere nearby", sourceType: "industrial" }] } } });
    expect(figureFor("wind-contribution", invalid).status).toBe("placeholder");
    const valid = makePlan({ options: { sourceAttribution: { ...base, sectors: [{ direction: "NNE", sourceType: "industrial", label: "Factory" }, { direction: "unknown", sourceType: "other", label: "Unlocated source" }] } } });
    const { blueprint } = documentFor(valid);
    const figure = figureFor("wind-contribution", valid);
    expect(figure.status).toBe("ready");
    expect(figure.caption).toContain("Configured directional context only");
    expect(figure.svg).not.toContain("Unlocated source");
    expect(blueprint.missingOptionalInputs).toContain("Meteorology");
  });

  it("keeps actual coordinates fixed and separates numbered map callouts", () => {
    const points = Array.from({ length: 8 }, (_, index) => ({ x: 180 + index / 10, y: 170 + index / 10, mapNumber: index + 1, label: `Very nearby sensor ${index}`, fill: "#abcdef" }));
    const result = renderReportMapMarkers(points);
    expect(result.omittedLabels).toBe(0);
    for (const point of points) expect(result.svg).toContain(`<circle cx="${point.x}" cy="${point.y}"`);
    const badges = [...result.svg.matchAll(/<rect x="([^"]+)" y="([^"]+)" width="([^"]+)" height="18"/g)]
      .map((match) => ({ x: Number(match[1]), y: Number(match[2]), width: Number(match[3]) }));
    expect(badges).toHaveLength(points.length);
    for (let index = 0; index < badges.length; index += 1) {
      for (const other of badges.slice(index + 1)) {
        const badge = badges[index];
        expect(badge.x + badge.width <= other.x || other.x + other.width <= badge.x || badge.y + 18 <= other.y || other.y + 18 <= badge.y).toBe(true);
      }
    }
    const records = [sensor("invalid", { latitude: Number.NaN }), ...sensors];
    const plan = makePlan({}, records);
    const { document } = documentFor(plan);
    const inventory = document.sections.find((section) => section.id === "data-collection")!.blocks.find((block) => block.kind === "table")!;
    expect(inventory.kind === "table" && inventory.columns[0]).toBe("Map #");
    expect(JSON.stringify(inventory)).toContain("not available");
    expect(figureFor("sensor-location-map", plan).svg).toContain("2: Sensor a");
  });
});
