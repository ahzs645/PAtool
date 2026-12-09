import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { downloadBlob } from "../lib/exporters";
import EpaEvaluationPage from "./EpaEvaluationPage";

vi.mock("../components/EChart", () => ({ EChart: () => null }));
vi.mock("../lib/exporters", async (importOriginal) => ({
  ...await importOriginal<typeof import("../lib/exporters")>(), downloadBlob: vi.fn(),
}));

function blobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsText(blob);
  });
}

async function downloadedFiles() {
  const [filename, blob] = vi.mocked(downloadBlob).mock.calls.at(-1)!;
  expect(filename).toMatch(/^epa-evaluation-bundle-.*\.html$/);
  expect(blob.type).toBe("text/html;charset=utf-8");
  const html = await blobText(blob);
  const document = new DOMParser().parseFromString(html, "text/html");
  const files = new Map(Array.from(document.querySelectorAll<HTMLAnchorElement>("a[download]")).map((link) => {
    expect(link.href).toMatch(/^data:(text\/csv|application\/json);charset=utf-8,/);
    return [link.download, decodeURIComponent(link.href.slice(link.href.indexOf(",") + 1))];
  }));
  expect([...files.keys()]).toEqual([
    "manifest.json", "cleaned-pairs.csv", "qc-flags.csv", "summary-metrics.csv", "evaluation-decisions.csv", "aqi-validation.csv",
  ]);
  expect(document.querySelectorAll("script")).toHaveLength(0);
  for (const content of files.values()) expect(content).not.toMatch(/NaN|Infinity|undefined/);
  return { document, files };
}

async function uploadCsv(csv: string) {
  const file = new File([csv], "uploaded-evaluation.csv", { type: "text/csv" });
  Object.defineProperty(file, "text", { value: async () => csv });
  await act(async () => {
    fireEvent.change(screen.getByLabelText("Upload CSV"), { target: { files: [file] } });
  });
  expect(screen.getByLabelText("Candidate")).toHaveValue("sensor");
}

beforeEach(() => { vi.mocked(downloadBlob).mockClear(); });
afterEach(cleanup);

describe("EPA evaluation report export", () => {
  it.each(["PM2.5", "PM10", "O3", "NO2", "CO", "SO2"])("downloads a readable self-contained %s bundle", async (pollutant) => {
    render(<EpaEvaluationPage />);
    fireEvent.change(screen.getByLabelText("Pollutant"), { target: { value: pollutant } });
    fireEvent.click(screen.getByRole("button", { name: "Export bundle HTML" }));
    const { document, files } = await downloadedFiles();
    expect(document.title).toBe(`EPA evaluation - ${pollutant}`);
    const manifest = JSON.parse(files.get("manifest.json")!);
    expect(manifest.source).toBe("built-in demo");
    expect(manifest.provenance.pollutant).toBe(pollutant);
    expect(manifest.files).toHaveLength(5);
    for (const entry of manifest.files) {
      expect(entry.bytes).toBe(new TextEncoder().encode(files.get(entry.path)!).byteLength);
    }
    expect(files.get("cleaned-pairs.csv")).toMatch(/^time,reference,sensor\n/);
    expect(files.get("evaluation-decisions.csv")).toMatch(/^criterion,value,threshold,pass/);
    expect(files.get("summary-metrics.csv")).toContain(`\n${pollutant},`);
  });

  it("disables bundle export for a header-only upload", async () => {
    render(<EpaEvaluationPage />);
    await uploadCsv("timestamp,reference,sensor\n");
    expect(screen.getByRole("button", { name: "Export bundle HTML" })).toBeDisabled();
    expect(screen.getByText("Load measurement rows before exporting an evaluation bundle.")).toBeInTheDocument();
    expect(downloadBlob).not.toHaveBeenCalled();
  });

  it("retains QC evidence and file headers when every uploaded measurement pair is incomplete", async () => {
    render(<EpaEvaluationPage />);
    await uploadCsv("timestamp,reference,sensor\n2024-01-01T00:00:00Z,10,\n2024-01-01T01:00:00Z,,12\n");
    await waitFor(() => expect(screen.getByText("0/2")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Export bundle HTML" }));
    const { files } = await downloadedFiles();
    expect(files.get("cleaned-pairs.csv")).toBe("time,reference,sensor");
    expect(files.get("qc-flags.csv")!.trim().split("\n")).toHaveLength(3);
    expect(files.get("qc-flags.csv")).toContain("2024-01-01T00:00:00Z,10,,false,");
    expect(files.get("summary-metrics.csv")).toContain("\nPM2.5,0,");
    expect(JSON.parse(files.get("manifest.json")!).source).toBe("uploaded-evaluation.csv");
  });
});
