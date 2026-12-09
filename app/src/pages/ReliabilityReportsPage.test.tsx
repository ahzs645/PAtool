import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { samplePasCollection, samplePatSeries } from "@patool/shared/fixtures";
import { getJson } from "../lib/api";
import ReliabilityReportsPage from "./ReliabilityReportsPage";

vi.mock("../lib/api", () => ({ getJson: vi.fn() }));
const sensors = samplePasCollection.records.filter((sensor) => sensor.locationType !== "inside").slice(0, 2);
const collection = { ...samplePasCollection, records: sensors };

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(<QueryClientProvider client={client}><ReliabilityReportsPage /></QueryClientProvider>);
}

beforeEach(() => { vi.mocked(getJson).mockReset(); });
afterEach(cleanup);

describe("reliability report page", () => {
  it("waits for the actual sensor list before requesting a report", async () => {
    vi.mocked(getJson).mockImplementation(() => new Promise(() => {}));
    renderPage();
    await waitFor(() => expect(getJson).toHaveBeenCalledWith("/api/pas"));
    expect(getJson).toHaveBeenCalledTimes(1);
  });

  it("explains an empty outdoor selection instead of requesting a nonexistent sensor", async () => {
    vi.mocked(getJson).mockResolvedValue({ ...collection, records: [] });
    renderPage();
    expect(await screen.findByText("No outdoor sensors are available for a reliability report.")).toBeInTheDocument();
    expect(getJson).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Building reliability report...")).not.toBeInTheDocument();
  });

  it("shows a recoverable sensor-list error", async () => {
    vi.mocked(getJson).mockRejectedValue(new Error("Offline"));
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the sensor list.");
    vi.mocked(getJson).mockResolvedValueOnce(collection).mockResolvedValueOnce(samplePatSeries);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Completeness and correction")).toBeInTheDocument();
  });

  it("keeps sensor selection usable after a series request fails", async () => {
    vi.mocked(getJson).mockResolvedValueOnce(collection).mockRejectedValueOnce(new Error("Missing series"));
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load this sensor's time series.");
    vi.mocked(getJson).mockResolvedValueOnce({ ...samplePatSeries, points: [] });
    fireEvent.change(screen.getByRole("combobox", { name: "Sensor" }), { target: { value: sensors[1].id } });
    expect(await screen.findByText("Completeness and correction")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText(/NaN|Infinity/)).not.toBeInTheDocument();
    expect(getJson).toHaveBeenLastCalledWith(`/api/pat?id=${encodeURIComponent(sensors[1].id)}&aggregate=raw`);
  });
});
