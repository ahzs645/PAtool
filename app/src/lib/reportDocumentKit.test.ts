import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import {
  buildPurpleAirReportDocument,
  buildPurpleAirReportSummary,
  createPurpleAirReportBlueprint,
  createPurpleAirReportPlan,
  renderReportDocumentDocx,
  type ReportDocument,
  type ReportDocumentDocxFigureAsset,
} from "@patool/shared";
import { samplePasCollection, samplePatSeries } from "@patool/shared/fixtures";
import { renderReportDocumentDocxWithKit, toDocumentKitReport } from "./reportDocumentKit";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const WP = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
const PNG = Uint8Array.from(atob(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/X1cAAAAASUVORK5CYII=",
), (character) => character.charCodeAt(0));
const pngAsset: ReportDocumentDocxFigureAsset = { data: PNG, extension: "png", contentType: "image/png" };

function xmlFile(files: Record<string, Uint8Array>, path: string): XMLDocument {
  expect(files[path], `Missing ${path}`).toBeDefined();
  const xml = new DOMParser().parseFromString(strFromU8(files[path]), "application/xml");
  expect(xml.getElementsByTagName("parsererror")).toHaveLength(0);
  return xml;
}

function paragraphs(xml: XMLDocument): string[] {
  return Array.from(xml.getElementsByTagNameNS(W, "p"), (paragraph) => (
    Array.from(paragraph.getElementsByTagNameNS(W, "t"), (text) => text.textContent).join("")
  )).filter(Boolean);
}

function generatedReport(): ReportDocument {
  const sensors = samplePasCollection.records.filter((sensor) => sensor.locationType !== "inside").slice(0, 2);
  const plan = createPurpleAirReportPlan(samplePasCollection, {
    communityName: "Export & Review Community",
    period: {},
    selectedSensorIds: sensors.map((sensor) => sensor.id),
  });
  const summary = buildPurpleAirReportSummary(plan, sensors.map((sensor) => ({
    ...samplePatSeries,
    meta: { ...samplePatSeries.meta, sensorId: sensor.id, label: sensor.label },
  })));
  summary.generatedAt = "2026-12-08T14:30:00.000Z";
  return buildPurpleAirReportDocument(plan, summary, createPurpleAirReportBlueprint(plan, summary));
}

function figureAssetsFor(report: ReportDocument): ReportDocumentDocxFigureAsset[] {
  return report.sections.flatMap((section) => section.blocks.filter((block) => block.kind === "figure").map(() => pngAsset));
}

describe("document-kit report export", () => {
  it("preserves the full generated report's text, tables, figures, metadata and page setup", async () => {
    const report = generatedReport();
    const before = JSON.stringify(report);
    const figureAssets = figureAssetsFor(report);
    const bytes = await renderReportDocumentDocxWithKit(report, { figureAssets });
    const files = unzipSync(bytes);
    const document = xmlFile(files, "word/document.xml");
    const legacy = xmlFile(unzipSync(renderReportDocumentDocx(report, { figureAssets })), "word/document.xml");

    // Native Word bullets replace the old literal '- ' prefix; every authored
    // paragraph, heading, cell, list item and caption must remain in order.
    expect(paragraphs(document)).toEqual(paragraphs(legacy).map((text) => text.replace(/^- /, "")));
    const blocks = report.sections.flatMap((section) => section.blocks);
    const tables = blocks.filter((block) => block.kind === "table");
    const figures = blocks.filter((block) => block.kind === "figure");
    expect(tables.length).toBeGreaterThan(0);
    expect(figures.some((figure) => figure.status === "ready")).toBe(true);
    expect(figures.some((figure) => figure.status === "placeholder")).toBe(true);
    expect(document.getElementsByTagNameNS(W, "tbl")).toHaveLength(tables.length);
    expect(document.getElementsByTagNameNS(W, "tblHeader")).toHaveLength(tables.length);
    expect(document.getElementsByTagNameNS(W, "cantSplit")).toHaveLength(
      tables.reduce((count, table) => count + table.rows.length + 1, 0),
    );
    expect(document.getElementsByTagNameNS(W, "drawing")).toHaveLength(figures.length);
    expect(Array.from(document.getElementsByTagNameNS(WP, "docPr"), (drawing) => drawing.getAttribute("descr")))
      .toEqual(figures.map((figure) => figure.altText));

    const relationships = xmlFile(files, "word/_rels/document.xml.rels");
    const byId = new Map(Array.from(relationships.getElementsByTagNameNS(RELS, "Relationship"), (rel) => [rel.getAttribute("Id"), rel]));
    for (const drawing of document.getElementsByTagNameNS(A, "blip")) {
      const rel = byId.get(drawing.getAttributeNS(R, "embed"));
      expect(rel).toBeDefined();
      expect(rel?.getAttribute("TargetMode")).not.toBe("External");
      const target = rel?.getAttribute("Target");
      expect(target).toMatch(/^media\/.*\.png$/);
      expect(files[`word/${target}`]).toEqual(PNG);
    }

    expect(document.getElementsByTagNameNS(W, "sectPr")).toHaveLength(1);
    const page = document.getElementsByTagNameNS(W, "pgSz")[0];
    expect(page.getAttributeNS(W, "w")).toBe("12240");
    expect(page.getAttributeNS(W, "h")).toBe("15840");
    const margins = document.getElementsByTagNameNS(W, "pgMar")[0];
    for (const side of ["top", "right", "bottom", "left"]) expect(margins.getAttributeNS(W, side)).toBe("936");
    expect(document.getElementsByTagNameNS(W, "pageBreakBefore")).toHaveLength(1);
    const styles = xmlFile(files, "word/styles.xml");
    expect(Array.from(styles.getElementsByTagNameNS(W, "rFonts")).some((font) => font.getAttributeNS(W, "ascii") === "Arial"))
      .toBe(true);

    const core = xmlFile(files, "docProps/core.xml");
    expect(core.getElementsByTagName("dc:creator")[0].textContent).toBe("PAtool");
    expect(core.getElementsByTagName("dc:title")[0].textContent).toBe(report.title);
    expect(new Date(core.getElementsByTagName("dcterms:created")[0].textContent!).toISOString()).toBe(report.generatedAt);
    expect(new Date(core.getElementsByTagName("dcterms:modified")[0].textContent!).toISOString()).toBe(report.generatedAt);
    expect(JSON.stringify(report)).toBe(before);
  });

  it("preserves XML escaping and replaces invalid characters without joining words", async () => {
    const dirty = "A & <B>\u0000C\u001FD\uD800E 🧪";
    const clean = "A & <B> C D E 🧪";
    const report: ReportDocument = {
      title: dirty,
      subtitle: dirty,
      communityName: dirty,
      generatedAt: "2026-12-08T14:30:00.000Z",
      sections: [{ id: "escaping", title: dirty, blocks: [
        { kind: "paragraph", text: dirty },
        { kind: "list", items: [dirty] },
        { kind: "table", columns: [dirty], rows: [[dirty]] },
        { kind: "figure", label: dirty, caption: dirty, altText: dirty, status: "ready", svg: "", width: 1, height: 1 },
      ] }],
    };
    const files = unzipSync(await renderReportDocumentDocxWithKit(report, { figureAssets: [pngAsset] }));
    const document = xmlFile(files, "word/document.xml");
    expect(paragraphs(document).filter((text) => text === clean)).toHaveLength(8);
    expect(document.getElementsByTagNameNS(WP, "docPr")[0].getAttribute("descr")).toBe(clean);
    const core = xmlFile(files, "docProps/core.xml");
    expect(core.getElementsByTagName("dc:title")[0].textContent).toBe(clean);
    expect(core.getElementsByTagName("dc:subject")[0].textContent).toBe(clean);
  });

  it("rejects missing or surplus figures instead of silently dropping or misaligning charts", () => {
    const report = generatedReport();
    const figureAssets = figureAssetsFor(report);
    expect(() => toDocumentKitReport(report)).toThrow(/Expected \d+ prepared PNG figures; received 0/);
    expect(() => toDocumentKitReport(report, { figureAssets: figureAssets.slice(1) })).toThrow(/prepared PNG figures/);
    expect(() => toDocumentKitReport(report, { figureAssets: [...figureAssets, pngAsset] })).toThrow(/prepared PNG figures/);
  });

  it.each<ReportDocumentDocxFigureAsset>([
    { data: "<svg/>", extension: "svg", contentType: "image/svg+xml" },
    { data: PNG, extension: "png", contentType: "image/svg+xml" },
    { data: new Uint8Array([137, 80, 78, 71]), extension: "png", contentType: "image/png" },
    { data: "not image bytes", extension: "png", contentType: "image/png" },
  ])("rejects a figure that has not been rasterized to PNG (%j)", (invalidAsset) => {
    const report = generatedReport();
    const figureAssets = figureAssetsFor(report);
    figureAssets[0] = invalidAsset;
    expect(() => toDocumentKitReport(report, { figureAssets })).toThrow(/figure 1 .*needs prepared PNG bytes/);
  });

  it("supports a text-only report and rejects invalid creation dates", async () => {
    const report: ReportDocument = {
      title: "Text report",
      subtitle: "No charts requested",
      communityName: "Test Community",
      generatedAt: "2026-12-08T14:30:00.000Z",
      sections: [{ id: "summary", title: "Summary", blocks: [{ kind: "paragraph", text: "No observations available." }] }],
    };
    const files = unzipSync(await renderReportDocumentDocxWithKit(report));
    expect(paragraphs(xmlFile(files, "word/document.xml"))).toContain("No observations available.");
    expect(() => toDocumentKitReport({ ...report, generatedAt: "not a date" })).toThrow("report generation date is invalid");
  });
});
