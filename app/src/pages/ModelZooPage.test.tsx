import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { samplePasCollection } from "@patool/shared/fixtures";
import { getJson } from "../lib/api";
import ModelZooPage from "./ModelZooPage";

vi.mock("../lib/api", () => ({ getJson: vi.fn() }));
vi.mock("../components/EChart", () => ({ EChart: () => null }));

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(<QueryClientProvider client={client}><ModelZooPage /></QueryClientProvider>);
}

beforeEach(() => { vi.mocked(getJson).mockReset(); });
afterEach(cleanup);

describe("model comparison report page", () => {
  it("formats SMAPE percentage points without scaling them a second time", async () => {
    const records = samplePasCollection.records.filter((sensor) => sensor.locationType !== "inside").slice(0, 3)
      .map((sensor, index) => ({ ...sensor, latitude: 49 + index * 0.1, longitude: -123, pm25_1hr: [10, 20, 30][index] }));
    vi.mocked(getJson).mockResolvedValue({ ...samplePasCollection, records });
    renderPage();
    const model = await screen.findByText("Spatial mean baseline");
    const row = model.closest<HTMLElement>('[role="row"]')!;
    // Held-out predictions are 25, 20, 15: mean(2*15/35, 0, 2*15/45)*100 = 50.79365%.
    expect(within(row).getByText("50.8%")).toBeInTheDocument();
  });

  it("shows unavailable metrics for an empty network", async () => {
    vi.mocked(getJson).mockResolvedValue({ ...samplePasCollection, records: [] });
    renderPage();
    const model = await screen.findByText("Spatial mean baseline");
    const row = model.closest<HTMLElement>('[role="row"]')!;
    expect(within(row).getByText("skipped")).toBeInTheDocument();
    expect(within(row).getAllByText("-")).toHaveLength(5);
    expect(screen.queryByText(/NaN|Infinity/)).not.toBeInTheDocument();
  });

  it("can retry a failed sensor-list request", async () => {
    vi.mocked(getJson).mockRejectedValueOnce(new Error("Offline"));
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load sensors for the model comparison.");
    vi.mocked(getJson).mockResolvedValueOnce({ ...samplePasCollection, records: [] });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Model comparison")).toBeInTheDocument();
  });
});
