import { renderRasterTileSnapshot } from "@pgmaps/geo-toolkit/map/raster-snapshot";
import {
  renderReportMapMarkers,
  type ReportDocument,
  type ReportDocumentBlock,
  type ReportDocumentDocxFigureAsset,
  type ReportGenerationPlan,
  type ReportNetworkSummary,
  type ReportSensorMetrics,
} from "@patool/shared";

type FigureBlock = Extract<ReportDocumentBlock, { kind: "figure" }>;

function figureBlocks(document: ReportDocument): FigureBlock[] {
  return document.sections.flatMap((section) => section.blocks.filter((block): block is FigureBlock => block.kind === "figure"));
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function imageLoaded(image: HTMLImageElement): Promise<void> {
  return new Promise((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("Failed to rasterize report figure."));
  });
}

async function svgToPngAsset(block: FigureBlock): Promise<ReportDocumentDocxFigureAsset> {
  const scale = 2;
  const blob = new Blob([block.svg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.decoding = "async";
    const loaded = imageLoaded(image);
    image.src = url;
    await loaded;

    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(block.width * scale);
    canvas.height = Math.ceil(block.height * scale);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas 2D context is unavailable.");

    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((result) => {
        if (result) {
          resolve(result);
        } else {
          reject(new Error("Failed to create PNG figure asset."));
        }
      }, "image/png");
    });

    return {
      data: new Uint8Array(await pngBlob.arrayBuffer()),
      extension: "png",
      contentType: "image/png",
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

const MAP = { left: 70, top: 76, width: 580, height: 220 };

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function heatColor(value: number | null, min: number, max: number): string {
  if (value === null || !Number.isFinite(value)) return "#f8fafc";
  const t = Math.max(0, Math.min(1, (value - min) / Math.max(0.001, max - min)));
  if (t < 0.5) {
    const local = t / 0.5;
    return `rgb(${Math.round(219 + (251 - 219) * local)},${Math.round(234 + (191 - 234) * local)},${Math.round(254 + (36 - 254) * local)})`;
  }
  const local = (t - 0.5) / 0.5;
  return `rgb(${Math.round(251 + (185 - 251) * local)},${Math.round(191 + (28 - 191) * local)},${Math.round(36 + (28 - 36) * local)})`;
}

function sensorMetricById(summary: ReportNetworkSummary): Map<string, ReportSensorMetrics> {
  return new Map(summary.sensorMetrics.map((metric) => [metric.sensorId, metric]));
}

function withoutBasemap(block: FigureBlock): FigureBlock {
  const note = "Basemap unavailable; displaying the coordinate plot.";
  return {
    ...block,
    caption: `${block.caption} ${note}`,
    altText: `${block.altText} ${note}`,
  };
}

async function basemapSensorFigure(
  block: FigureBlock,
  plan: ReportGenerationPlan,
  summary: ReportNetworkSummary,
): Promise<FigureBlock> {
  const metrics = sensorMetricById(summary);
  const points = plan.sensors
    .map((sensor, index) => ({ ...sensor, mapNumber: index + 1 }))
    .filter((sensor) => Number.isFinite(sensor.latitude) && Number.isFinite(sensor.longitude)
      && Math.abs(sensor.latitude) <= 90 && Math.abs(sensor.longitude) <= 180)
    .map((sensor) => ({
      id: sensor.id,
      label: sensor.label,
      mapNumber: sensor.mapNumber,
      latitude: sensor.latitude,
      longitude: sensor.longitude,
      meanPm25: metrics.get(sensor.id)?.meanPm25 ?? null,
    }));

  if (!points.length) return block;

  try {
    const mosaic = await renderRasterTileSnapshot(
      points.map((point) => [point.longitude, point.latitude] as const),
      {
        width: MAP.width,
        height: MAP.height,
        scale: 2,
        minZoom: 0,
        maxZoom: 15,
        paddingRatio: { x: 0.72, y: 0.68 },
        background: "#edf2f7",
        timeoutMs: 8000,
        tileUrl: ({ x, y, z }) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`,
      },
    );
    if (mosaic.loadedTileCount === 0) return withoutBasemap(block);
    const basemapDescription = mosaic.failedTileCount > 0
      ? "OpenStreetMap basemap partially available; selected sensor locations shown."
      : "OpenStreetMap basemap with selected sensor locations.";
    const means = points.map((point) => point.meanPm25).filter(isFiniteNumber);
    const meanMin = means.length ? Math.min(...means) : 0;
    const meanMax = means.length ? Math.max(...means) : 1;
    const markers = renderReportMapMarkers(points.map((point) => {
      const position = mosaic.project([point.longitude, point.latitude]);
      return { x: MAP.left + position.x, y: MAP.top + position.y, mapNumber: point.mapNumber,
        label: point.label, fill: heatColor(point.meanPm25, meanMin, meanMax) };
    }));
    const crowded = markers.omittedLabels ? ` ${markers.omittedLabels} crowded callouts omitted; all sensors remain in the inventory.` : "";
    const caption = `Sensor location map. ${basemapDescription} Marker color follows report-period mean PM2.5. Numbered callouts refer to Map # in the sensor inventory table.${crowded}`;
    const svg = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${block.width}" height="${block.height}" viewBox="0 0 ${block.width} ${block.height}" role="img" aria-label="${escapeXml(block.label)}">`,
      "<rect width=\"100%\" height=\"100%\" rx=\"10\" fill=\"#ffffff\"/>",
      "<rect x=\"1\" y=\"1\" width=\"718\" height=\"358\" rx=\"10\" fill=\"none\" stroke=\"#cbd5e1\"/>",
      `<text x="24" y="30" font-family="Arial, Helvetica, sans-serif" font-size="18" font-weight="700" fill="#111827">${escapeXml(block.label)}</text>`,
      `<text x="24" y="52" font-family="Arial, Helvetica, sans-serif" font-size="11" fill="#64748b">${escapeXml(basemapDescription)}</text>`,
      `<clipPath id="sensor-map-clip"><rect x="${MAP.left}" y="${MAP.top}" width="${MAP.width}" height="${MAP.height}"/></clipPath>`,
      `<g clip-path="url(#sensor-map-clip)"><image href="${mosaic.imageDataUrl}" x="${MAP.left}" y="${MAP.top}" width="${MAP.width}" height="${MAP.height}" preserveAspectRatio="none"/><rect x="${MAP.left}" y="${MAP.top}" width="${MAP.width}" height="${MAP.height}" fill="#ffffff" opacity="0.12"/>${markers.svg}</g>`,
      `<rect x="${MAP.left}" y="${MAP.top}" width="${MAP.width}" height="${MAP.height}" fill="none" stroke="#94a3b8"/>`,
      "<text x=\"70\" y=\"320\" font-family=\"Arial, Helvetica, sans-serif\" font-size=\"10\" fill=\"#64748b\">Map data: OpenStreetMap contributors. Marker color follows mean PM2.5.</text>",
      "<text x=\"70\" y=\"336\" font-family=\"Arial, Helvetica, sans-serif\" font-size=\"10\" fill=\"#64748b\">Numbered callouts refer to Map # in the sensor inventory table.</text>",
      "</svg>",
    ].join("");

    return {
      ...block,
      svg,
      caption,
      altText: `${block.label}. ${basemapDescription} Zoom ${mosaic.zoom}. Numbered callouts refer to the sensor inventory.${crowded}`,
      status: "ready",
    };
  } catch (error) {
    console.warn(error);
    return withoutBasemap(block);
  }
}

export async function prepareReportDocumentFigures(
  document: ReportDocument,
  plan: ReportGenerationPlan,
  summary: ReportNetworkSummary,
): Promise<ReportDocument> {
  const sections: ReportDocument["sections"] = [];

  for (const section of document.sections) {
    const blocks: ReportDocumentBlock[] = [];
    for (const block of section.blocks) {
      if (block.kind === "figure" && block.label === "Sensor location map") {
        blocks.push(await basemapSensorFigure(block, plan, summary));
      } else {
        blocks.push(block);
      }
    }
    sections.push({ ...section, blocks });
  }

  return {
    ...document,
    sections,
  };
}

export async function rasterizeReportDocumentFigures(document: ReportDocument): Promise<ReportDocumentDocxFigureAsset[]> {
  return Promise.all(figureBlocks(document).map(svgToPngAsset));
}
