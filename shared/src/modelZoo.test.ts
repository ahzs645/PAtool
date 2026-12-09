import { describe, expect, it } from "vitest";

import {
  MODEL_ZOO_MODEL_IDS,
  MODEL_ZOO_MODEL_KINDS,
  buildModelZooReport,
  type ModelZooPoint,
} from "./modelZoo";

const points: ModelZooPoint[] = [
  { id: "a", x: -103.0, y: 44.0, value: 10 },
  { id: "b", x: -103.1, y: 44.0, value: 12 },
  { id: "c", x: -103.0, y: 44.1, value: 11 },
  { id: "d", x: -103.1, y: 44.1, value: 13 },
  { id: "e", x: -103.05, y: 44.05, value: 11.5 },
];

describe("model zoo report", () => {
  it.each([
    [],
    points.slice(0, 1),
    points.map((point) => ({ ...point, value: 0 })),
    points.map((point) => ({ ...point, x: 0, y: 0 })),
    [{ x: NaN, y: 0, value: 1 }, { x: 0, y: Infinity, value: 2 }, { x: 0, y: 0, value: NaN }],
  ].map((input) => ({ input })))("keeps edge-case reports serializable: $input", ({ input }) => {
    const before = structuredClone(input);
    const report = buildModelZooReport(input, { includePredictions: true });
    expect(report.pointsUsed + report.pointsDropped).toBe(input.length);
    for (const row of report.models) {
      expect(row.predictions).toHaveLength(row.metrics.n);
      for (const value of Object.values(row.metrics)) expect(value === null || Number.isFinite(value)).toBe(true);
      for (const prediction of row.predictions) {
        expect(Number.isFinite(prediction.predicted)).toBe(true);
        expect(prediction.error).toBeCloseTo(prediction.predicted - prediction.observed);
      }
    }
    expect(input).toEqual(before);
  });

  it("evaluates every lightweight model with leave-one-out metrics", () => {
    const report = buildModelZooReport(points, { includePredictions: true });

    expect(report.pointsUsed).toBe(points.length);
    expect(report.pointsDropped).toBe(0);
    expect(report.models.map((model) => model.modelId)).toEqual([...MODEL_ZOO_MODEL_IDS]);

    for (const model of report.models) {
      expect(model.metrics.n).toBe(points.length);
      expect(model.predictions).toHaveLength(points.length);
      expect(model.metrics.rmse).toBeGreaterThanOrEqual(0);
      expect(model.metrics.mae).toBeGreaterThanOrEqual(0);
      expect(model.metrics.smape).toBeGreaterThanOrEqual(0);
      expect(model.metrics.rSquared).not.toBeNull();
      expect(model.notes.join(" ")).toMatch(/leave-one-out|deterministic|Approximation|ordinary-kriging|mean|forest|RFSI|kriging/i);
    }
  });

  it("drops invalid points and can limit the requested model list", () => {
    const report = buildModelZooReport(
      [
        ...points,
        { id: "bad", x: Number.NaN, y: 44.2, value: 20 },
      ],
      { modelIds: ["spatial-mean", "IDW"] },
    );

    expect(report.pointsUsed).toBe(points.length);
    expect(report.pointsDropped).toBe(1);
    expect(report.models.map((model) => model.modelId)).toEqual(["spatial-mean", "IDW"]);
    expect(report.models.every((model) => model.predictions.length === 0)).toBe(true);
  });

  it("tags built-in baselines as production and trend+residual sketches as prototypes", () => {
    const report = buildModelZooReport(points);
    for (const row of report.models) {
      expect(row.kind).toBe(MODEL_ZOO_MODEL_KINDS[row.modelId]);
    }
    expect(report.models.find((row) => row.modelId === "IDW")?.kind).toBe("production");
    expect(report.models.find((row) => row.modelId === "RFSI-lite")?.kind).toBe("prototype");
    expect(report.models.find((row) => row.modelId === "RFK-lite")?.kind).toBe("prototype");
  });

  it("reports infeasible models honestly for very small datasets", () => {
    const report = buildModelZooReport(points.slice(0, 2), {
      modelIds: ["spatial-mean", "ordinary-kriging", "RFSI-lite"],
    });

    expect(report.models.find((model) => model.modelId === "spatial-mean")?.metrics.n).toBe(2);
    expect(report.models.find((model) => model.modelId === "ordinary-kriging")?.metrics.n).toBe(0);
    expect(report.models.find((model) => model.modelId === "ordinary-kriging")?.metrics.rmse).toBeNull();
    expect(report.models.find((model) => model.modelId === "RFSI-lite")?.notes.join(" ")).toContain("Skipped");
  });
});
