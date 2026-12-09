import type { PasCollection } from "../domain";

export function reportDataSourceDisclosure(source: PasCollection["source"] | undefined): string {
  switch (source) {
    case "fixture":
      return "Fixture/demo data; results are not observations from these displayed sensors.";
    case "local":
      return "Data source: locally supplied or uploaded data; provenance and any prior corrections depend on the supplied files.";
    case "archive":
      return "Data source: archive collection; results depend on the archived series supplied for this report.";
    case "live":
      return "Data source: live API collection; results depend on the sensor series supplied for this report.";
    default:
      return "Data source: not recorded in this report plan.";
  }
}
