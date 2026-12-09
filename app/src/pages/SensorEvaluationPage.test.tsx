import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import SensorEvaluationPage from "./SensorEvaluationPage";

vi.mock("../components/EChart", () => ({ EChart: () => null }));
afterEach(cleanup);

describe("sensor evaluation report tables", () => {
  it("lists every pollutant template and distinguishes empty climate bins from measured zero error", () => {
    render(<SensorEvaluationPage />);
    for (const pollutant of ["PM25", "PM10", "NO2", "O3", "CO", "SO2"]) {
      expect(screen.getByText(pollutant)).toBeInTheDocument();
    }
    for (const label of [">30°C", "<25%", ">75%"]) {
      const row = screen.getByText(label).closest<HTMLElement>('[role="row"]')!;
      expect(within(row).getAllByRole("cell").map((cell) => cell.textContent))
        .toEqual([label, "0", "-", "-", "-", "0.0%"]);
    }
    expect(screen.queryByText(/NaN|Infinity/)).not.toBeInTheDocument();
  });
});
