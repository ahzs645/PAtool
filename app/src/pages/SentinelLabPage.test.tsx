import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SentinelLabPage from "./SentinelLabPage";

vi.mock("../components/EChart", () => ({ EChart: () => null }));

const downloads: Array<{ blob: Blob; filename: string }> = [];
const objectUrls = new Map<string, Blob>();
const originalCreateUrl = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
const originalRevokeUrl = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
const CSV = `Local Date Time,Sensor ID,pid1_PPB_Calc,ws_speed,ws_direction,temp,rh_Humd,lat,long
2024-01-01 00:00:00,<sensor&1>,10,2,90,20,45,49,-123
2024-01-01 00:05:00,<sensor&1>,20,2,90,20,45,49,-123`;

function blobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsText(blob);
  });
}

beforeEach(() => {
  downloads.length = 0;
  objectUrls.clear();
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn((blob: Blob) => {
    const url = `blob:sentinel-${objectUrls.size}`;
    objectUrls.set(url, blob);
    return url;
  }) });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push({ blob: objectUrls.get(this.href)!, filename: this.download });
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  if (originalCreateUrl) Object.defineProperty(URL, "createObjectURL", originalCreateUrl);
  else Reflect.deleteProperty(URL, "createObjectURL");
  if (originalRevokeUrl) Object.defineProperty(URL, "revokeObjectURL", originalRevokeUrl);
  else Reflect.deleteProperty(URL, "revokeObjectURL");
});

describe("SENTINEL report downloads", () => {
  it("downloads processed CSV, QA statistics CSV, and standalone escaped HTML", async () => {
    render(<SentinelLabPage />);
    fireEvent.change(screen.getByLabelText("CSV data"), { target: { value: CSV } });
    fireEvent.click(screen.getByRole("button", { name: "Processed CSV" }));
    fireEvent.click(screen.getByRole("button", { name: "QA table CSV" }));
    fireEvent.click(screen.getByRole("button", { name: "HTML report" }));
    expect(downloads).toHaveLength(3);
    expect(downloads.map((download) => download.filename)).toEqual([
      expect.stringMatching(/^sentinel-processed-5min-.*\.csv$/),
      expect.stringMatching(/^sentinel-qa-table-.*\.csv$/),
      expect.stringMatching(/^sentinel-qa-report-.*\.html$/),
    ]);
    const [processed, qa, html] = await Promise.all(downloads.map((download) => blobText(download.blob)));
    expect(downloads[0].blob.type).toContain("text/csv");
    expect(processed).toContain("sensorId,timestamp,signal");
    expect(processed).toContain("<sensor&1>,2024-01-01T00:05:00.000Z,20");
    expect(qa).toContain("variable,mean,std,median,max,min,count,completeness");
    expect(qa).toContain("signal,15,7.071,15,20,10,2,100");
    expect(downloads[2].blob.type).toBe("text/html");
    const document = new DOMParser().parseFromString(html, "text/html");
    expect(document.title).toBe("SENTINEL QA report");
    expect(document.body.textContent).toContain("<sensor&1>");
    expect(document.body.textContent).toContain("15.00");
    expect(document.querySelectorAll("sensor")).toHaveLength(0);
    expect(document.body.textContent).not.toMatch(/NaN|Infinity/);
    expect(document.body.textContent).toContain("Source: pasted or edited CSV");
    expect(processed).toContain(",source\n");
    expect(processed).toContain(",pasted or edited CSV");
    expect(qa).toContain(",source\n");
    expect(qa).toContain(",pasted or edited CSV");
    await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledTimes(3), { timeout: 2000 });
  });

  it("identifies demo output and carries an uploaded filename into every export", async () => {
    render(<SentinelLabPage />);
    fireEvent.click(screen.getByRole("button", { name: "HTML report" }));
    expect(await blobText(downloads[0].blob)).toContain("Source: built-in demo");

    const file = new File([CSV], "field-samples.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: async () => CSV });
    fireEvent.change(screen.getByLabelText("CSV file"), { target: { files: [file] } });
    expect(await screen.findByText("Source: field-samples.csv")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "QA table CSV" })).toBeEnabled());
    for (const name of ["Processed CSV", "QA table CSV", "HTML report"]) {
      fireEvent.click(screen.getByRole("button", { name }));
    }
    expect(downloads).toHaveLength(4);
    for (const download of downloads.slice(1)) {
      expect(await blobText(download.blob)).toContain("field-samples.csv");
    }
    await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledTimes(4), { timeout: 2000 });
  });

  it("disables exports when no source records exist", () => {
    render(<SentinelLabPage />);
    fireEvent.change(screen.getByLabelText("CSV data"), { target: { value: "timestamp,sensorId,signal\n" } });
    for (const name of ["Processed CSV", "QA table CSV", "HTML report"]) {
      expect(screen.getByRole("button", { name })).toBeDisabled();
    }
  });

  it("disables filtered QA exports while retaining the processed source export", () => {
    render(<SentinelLabPage />);
    fireEvent.change(screen.getByRole("combobox", { name: "QA filter" }), { target: { value: "pass" } });
    expect(screen.getByRole("button", { name: "Processed CSV" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "QA table CSV" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "HTML report" })).toBeDisabled();
  });
});
