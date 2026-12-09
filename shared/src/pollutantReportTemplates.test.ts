import { describe, expect, it } from "vitest";
import { getPollutantReportTemplate, listPollutantReportTemplates } from "./pollutantReportTemplates";
import { getSdfsParameter } from "./sdfsParameters";

describe("pollutant report templates", () => {
  it("provides complete, uniquely identified sections for all six supported pollutants", () => {
    const templates = listPollutantReportTemplates();
    expect(templates.map((template) => template.pollutant)).toEqual(["pm25", "pm10", "no2", "o3", "co", "so2"]);
    for (const template of templates) {
      expect(getPollutantReportTemplate(template.pollutant.toUpperCase())).toEqual(template);
      expect(getSdfsParameter(template.pollutant)?.averagingPeriods).toContain(template.averagingPeriod);
      expect(new Set(template.sections.map((section) => section.id)).size).toBe(template.sections.length);
      expect(template.sections.filter((section) => section.required).map((section) => section.id))
        .toEqual(expect.arrayContaining(["cover", "data-completeness", "metrics-summary", "scatter", "timeseries"]));
      expect(template.sections.every((section) => section.title && section.description)).toBe(true);
      expect(JSON.stringify(template)).not.toMatch(/NaN|Infinity|undefined/);
    }
    expect(getPollutantReportTemplate("co")?.performanceTargetsTable).toEqual([]);
    expect(getPollutantReportTemplate("so2")?.performanceTargetsTable).toEqual([]);
  });

  it.each(["", "unknown", "__proto__", "constructor", "toString"])("returns null for unsupported pollutant %s", (pollutant) => {
    expect(getPollutantReportTemplate(pollutant)).toBeNull();
  });
});
