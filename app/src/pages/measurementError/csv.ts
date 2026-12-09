import type { MeasurementPair } from "@patool/shared";

import type { ExampleDataset } from "./examples";

export type CsvRow = Record<string, string>;

export type UploadedMeasurementFile = {
  name: string;
  rows: CsvRow[];
  columns: string[];
};

function parseCsvRecords(text: string): string[][] {
  const records: string[][] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;

  const finishRecord = () => {
    cells.push(cell);
    if (cells.some((value) => value.trim())) records.push(cells);
    cells = [];
    cell = "";
  };
  const source = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    const next = source[i + 1];
    if (char === "\"" && quoted && next === "\"") {
      cell += "\"";
      i += 1;
    } else if (char === "\"") {
      quoted = !quoted;
    } else if (char === "," && !quoted) {
      cells.push(cell);
      cell = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      finishRecord();
      if (char === "\r" && next === "\n") i += 1;
    } else {
      cell += char;
    }
  }

  if (cell || cells.length) finishRecord();
  return records;
}

export function parseCsv(text: string): CsvRow[] {
  const [header = [], ...records] = parseCsvRecords(text);
  const headers = header.map((cell) => cell.trim());
  return records.map((values) => {
    const row: CsvRow = {};
    headers.forEach((header, index) => {
      row[header] = values[index] ?? "";
    });
    return row;
  });
}

export async function loadCsv(path: string): Promise<CsvRow[]> {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`Unable to load ${path}`);
  return parseCsv(await response.text());
}

export async function readUploadedCsv(file: File): Promise<UploadedMeasurementFile> {
  const text = await file.text();
  const rows = parseCsv(text);
  return {
    name: file.name,
    rows,
    columns: (parseCsvRecords(text)[0] ?? []).map((header) => header.trim()),
  };
}

export function rowsToPairs(rows: CsvRow[], columns: Pick<ExampleDataset, "reference" | "sensor"> & { time?: string }): MeasurementPair[] {
  const measurement = (value: string | undefined) => value?.trim() ? Number(value) : Number.NaN;
  return rows.map((row) => ({
    time: columns.time ? row[columns.time] : row.Timestamp,
    reference: measurement(row[columns.reference]),
    sensor: measurement(row[columns.sensor]),
  }));
}

export function inferMeasurementColumns(columns: string[]) {
  const lower = columns.map((column) => column.toLowerCase());
  const time = columns[lower.findIndex((column) => column.includes("time") || column.includes("date"))] ?? columns[0] ?? "";
  const reference = columns[lower.findIndex((column) => column.includes("ref") || column.includes("fidas") || column.includes("bam") || column.includes("t500") || column.includes("49i"))] ?? columns[1] ?? "";
  const sensor = columns.find((column) => column !== time && column !== reference && Number.isNaN(Number(column))) ?? columns[2] ?? reference;

  return { time, reference, sensor };
}
