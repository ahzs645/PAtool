/**
 * PAtool's report model adapted to the shared document-kit Word writer.
 * Loaded only when exporting a report. Figure preparation/rasterization stays
 * with the caller; this module has no DOM or network access.
 */
import type {
  ReportDocument,
  ReportDocumentBlock,
  ReportDocumentDocxOptions,
} from "@patool/shared";
import { imageInfo, type Block, type Document, type ThemeInput } from "document-kit";
import { writeDocx } from "document-kit/docx";

const PAGE_MARGIN = 46.8;
const CONTENT_WIDTH = 612 - PAGE_MARGIN * 2;
const FIGURE_WIDTH = 478.8;

// Preserve the existing report's Letter page, typography and table treatment.
// Content, styles and application names belong here, not in document-kit.
const REPORT_THEME: ThemeInput = {
  body: { font: "Arial", size: 10, color: "000000", before: 0, after: 5, line: 1.15 },
  title: { size: 17, bold: true, align: "left", before: 0, after: 6 },
  subtitle: { size: 10.5, color: "000000", align: "left", before: 0, after: 5 },
  headings: [{ size: 12, bold: true, before: 0, after: 5 }],
  caption: { size: 10, bold: false, before: 5, after: 5 },
  table: {
    size: 8,
    headerFill: "FFFFFF",
    headerText: { size: 8, bold: true, color: "000000" },
    headerAlign: "left",
    outerBorder: { style: "single", width: 0.5, color: "CBD5E1" },
    innerBorder: { style: "single", width: 0.5, color: "CBD5E1" },
    cellPadding: { top: 4, right: 4, bottom: 4, left: 4 },
    line: 220 / 240,
    spaceAfter: 5,
  },
};

/** Match the legacy writer: XML-invalid characters become spaces, not joins. */
function cleanText(value: string): string {
  return Array.from(value, (character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint === 0x09 || codePoint === 0x0a || codePoint === 0x0d ||
      (codePoint >= 0x20 && codePoint <= 0xd7ff) ||
      (codePoint >= 0xe000 && codePoint <= 0xfffd) ||
      (codePoint >= 0x10000 && codePoint <= 0x10ffff)
      ? character
      : " ";
  }).join("");
}

/**
 * Adapt every authored block without changing the report calculations or input.
 * PNG assets must follow the same section/block order as the report figures.
 * Reject incomplete figures rather than downloading a report missing a chart.
 */
export function toDocumentKitReport(
  report: ReportDocument,
  options: ReportDocumentDocxOptions = {},
): Document {
  const generated = new Date(report.generatedAt);
  if (!Number.isFinite(generated.getTime())) {
    throw new Error("The report generation date is invalid.");
  }
  const figureAssets = options.figureAssets ?? [];
  const figureCount = report.sections.reduce(
    (count, section) => count + section.blocks.filter((block) => block.kind === "figure").length,
    0,
  );
  if (figureAssets.length !== figureCount) {
    throw new Error(`Expected ${figureCount} prepared PNG figures; received ${figureAssets.length}.`);
  }
  let figureIndex = 0;

  const convertBlock = (block: ReportDocumentBlock): Block => {
    switch (block.kind) {
      case "paragraph":
        return { type: "paragraph", content: cleanText(block.text) };
      case "list":
        return { type: "list", ordered: false, items: block.items.map(cleanText) };
      case "table":
        return {
          type: "table",
          cantSplit: true,
          width: (500 / CONTENT_WIDTH) * 100,
          align: "left",
          rows: [
            { role: "header", repeat: true, cells: block.columns.map(cleanText) },
            ...block.rows.map((row) => ({ cells: row.map(cleanText) })),
          ],
        };
      case "figure": {
        const asset = figureAssets[figureIndex++];
        if (asset.extension !== "png" || asset.contentType !== "image/png" ||
            !(asset.data instanceof Uint8Array) || imageInfo(asset.data)?.format !== "png") {
          throw new Error(`Report figure ${figureIndex} (${cleanText(block.label)}) needs prepared PNG bytes.`);
        }
        return {
          type: "figure",
          image: { bytes: asset.data, format: "png" },
          fit: { width: FIGURE_WIDTH, upscale: true },
          align: "left",
          // Captions and placeholder artwork are already authored by PAtool.
          caption: { text: cleanText(block.caption), numbered: false },
          alt: cleanText(block.altText),
        };
      }
    }
  };

  const body: Block[] = [
    { type: "paragraph", content: "ENVIRONMENTAL QUALITY SERIES", style: "subtitle", keepWithNext: true },
    { type: "paragraph", content: cleanText(report.title), style: "title", keepWithNext: true },
    { type: "paragraph", content: cleanText(report.subtitle), style: "subtitle", keepWithNext: true },
    { type: "paragraph", content: generated.toLocaleDateString("en-CA") },
    { type: "pageBreak" },
  ];
  for (const section of report.sections) {
    body.push({ type: "heading", level: 1, content: cleanText(section.title) });
    body.push(...section.blocks.map(convertBlock));
  }

  return {
    metadata: {
      title: cleanText(report.title),
      author: "PAtool",
      subject: cleanText(report.subtitle),
      created: generated.toISOString(),
      modified: generated.toISOString(),
    },
    theme: REPORT_THEME,
    // These are logical report headings, not separate Word page sections.
    sections: [{
      page: {
        paper: "letter",
        margins: { top: PAGE_MARGIN, right: PAGE_MARGIN, bottom: PAGE_MARGIN, left: PAGE_MARGIN },
      },
      body,
    }],
  };
}

/** The browser's DOCX path. The shared synchronous legacy writer remains available. */
export async function renderReportDocumentDocxWithKit(
  report: ReportDocument,
  options: ReportDocumentDocxOptions = {},
): Promise<Uint8Array> {
  return writeDocx(toDocumentKitReport(report, options));
}
