import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildPurpleAirReportDocument,
  buildPurpleAirReportSummary,
  createPurpleAirReportBlueprint,
  createPurpleAirReportPlan,
  type ReportDocument,
  type ReportDocumentBlock,
} from "@patool/shared";
import { samplePasCollection, samplePatSeries } from "@patool/shared/fixtures";
import { renderRasterTileSnapshot } from "@pgmaps/geo-toolkit/map/raster-snapshot";
import { prepareReportDocumentFigures } from "./reportFigureRaster";

vi.mock("@pgmaps/geo-toolkit/map/raster-snapshot", () => ({ renderRasterTileSnapshot: vi.fn() }));

const sensors = samplePasCollection.records.filter((sensor) => sensor.locationType !== "inside").slice(0, 2);
const plan = createPurpleAirReportPlan(samplePasCollection, {
  communityName: "Report map test",
  period: {},
  selectedSensorIds: sensors.map((sensor) => sensor.id),
});
plan.sensors[0].label = "Sensor <A> & B";
const summary = buildPurpleAirReportSummary(plan, sensors.map((sensor) => ({
  ...samplePatSeries,
  meta: { ...samplePatSeries.meta, sensorId: sensor.id, label: sensor.label },
})));
const report = buildPurpleAirReportDocument(plan, summary, createPurpleAirReportBlueprint(plan, summary));
type FigureBlock = Extract<ReportDocumentBlock, { kind: "figure" }>;
function sensorMap(document: ReportDocument): FigureBlock {
  return document.sections.flatMap((section) => section.blocks).find(
    (block): block is FigureBlock => block.kind === "figure" && block.label === "Sensor location map",
  )!;
}
const snapshot = {
  imageDataUrl: "data:image/png;base64,dGVzdA==",
  zoom: 10,
  project: vi.fn(() => ({ x: 100, y: 80 })),
  tileCount: 6,
  loadedTileCount: 6,
  failedTileCount: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(renderRasterTileSnapshot).mockResolvedValue(snapshot);
});

describe("report map toolkit adapter", () => {
  it("delegates geometry and imagery while preserving report annotations and source data", async () => {
    const original = JSON.stringify(report);
    const prepared = await prepareReportDocumentFigures(report, plan, summary);
    expect(renderRasterTileSnapshot).toHaveBeenCalledOnce();
    const [points, options] = vi.mocked(renderRasterTileSnapshot).mock.calls[0];
    expect(points).toEqual(plan.sensors.map((sensor) => [sensor.longitude, sensor.latitude]));
    expect(options).toMatchObject({ width: 580, height: 220, scale: 2, minZoom: 0, maxZoom: 15, timeoutMs: 8000 });
    expect(options.tileUrl({ x: 12, y: 8, z: 5 })).toBe("https://tile.openstreetmap.org/5/12/8.png");
    const figure = sensorMap(prepared);
    expect(figure.svg).toContain(snapshot.imageDataUrl);
    expect(figure.svg).toContain('cx="170" cy="156"');
    expect(figure.svg).toContain("Sensor &lt;A&gt; &amp; B");
    expect(figure.svg).toContain("Map data: OpenStreetMap contributors");
    expect(figure.caption).toContain("report-period mean PM2.5");
    expect(figure.altText).toContain("Zoom 10");
    expect(JSON.stringify(report)).toBe(original);
    expect(prepared.sections.flatMap((section) => section.blocks).filter((block) => block.kind !== "figure"))
      .toEqual(report.sections.flatMap((section) => section.blocks).filter((block) => block.kind !== "figure"));
  });

  it("identifies an incomplete basemap while retaining the received map imagery", async () => {
    vi.mocked(renderRasterTileSnapshot).mockResolvedValue({ ...snapshot, loadedTileCount: 4, failedTileCount: 2 });
    const prepared = await prepareReportDocumentFigures(report, plan, summary);
    const figure = sensorMap(prepared);
    expect(figure.svg).toContain(snapshot.imageDataUrl);
    expect(figure.svg).toContain("basemap partially available");
    expect(figure.caption).toContain("basemap partially available");
    expect(figure.altText).toContain("basemap partially available");
  });

  it("keeps the coordinate plot when all map tiles are unavailable", async () => {
    vi.mocked(renderRasterTileSnapshot).mockResolvedValue({ ...snapshot, loadedTileCount: 0, failedTileCount: 6 });
    const prepared = await prepareReportDocumentFigures(report, plan, summary);
    const figure = sensorMap(prepared);
    expect(figure.svg).toBe(sensorMap(report).svg);
    expect(figure.status).toBe(sensorMap(report).status);
    expect(figure.caption).toContain("Basemap unavailable; displaying the coordinate plot.");
    expect(figure.altText).toContain("Basemap unavailable");
  });

  it("still exports the original figure if the browser cannot assemble the map", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      vi.mocked(renderRasterTileSnapshot).mockRejectedValue(new Error("Canvas unavailable"));
      const prepared = await prepareReportDocumentFigures(report, plan, summary);
      expect(sensorMap(prepared).svg).toBe(sensorMap(report).svg);
      expect(sensorMap(prepared).caption).toContain("Basemap unavailable");
    } finally {
      warning.mockRestore();
    }
  });

  it("does not request a basemap for an empty sensor selection", async () => {
    const prepared = await prepareReportDocumentFigures(report, { ...plan, sensors: [] }, summary);
    expect(renderRasterTileSnapshot).not.toHaveBeenCalled();
    expect(sensorMap(prepared)).toEqual(sensorMap(report));
  });
});
