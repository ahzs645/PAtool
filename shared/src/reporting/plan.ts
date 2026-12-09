import type { PasCollection, PasRecord, PatSeries } from "../domain";
import { computeReportSensorMetrics } from "./metrics";
import { reportPeriodBounds, validateReportPeriod } from "./period";
import { reportSourceDirectionAngle } from "./sourceDirections";
import { reportDataSourceDisclosure } from "./provenance";
import {
  DEFAULT_PURPLEAIR_REPORT_QC_SETTINGS,
  DEFAULT_REPORT_GENERATOR_OPTIONS,
  PURPLEAIR_REPORT_FIGURE_SPECS,
  PURPLEAIR_REPORT_SECTION_DEFINITIONS,
  type ReportGeneratorOptions,
  type ReportFigureReadiness,
  type ReportGenerationPlan,
  type ReportGeneratorInput,
  type ReportMonitoringCandidate,
  type ReportMonitoringPlan,
  type ReportNetworkSummary,
  type ReportRecommendation,
  type ReportPeriod,
  type ReportQcSettings,
  type ReportSourceType,
  type ResolvedReportGeneratorOptions,
  type ReportSectionDefinition,
  type ReportSectionId,
  type ReportSensorPercentDifference,
  type ReportSensorSelection,
  type ReportSensorMetrics,
} from "./types";

function normalizeText(value: string): string {
  return value.trim().toLowerCase();
}

function sensorHasCoordinates(sensor: PasRecord): boolean {
  return Number.isFinite(sensor.latitude) && Number.isFinite(sensor.longitude)
    && Math.abs(sensor.latitude) <= 90 && Math.abs(sensor.longitude) <= 180;
}

function mergeReportOptions(options: ReportGeneratorOptions | undefined): ResolvedReportGeneratorOptions {
  return {
    managementZone: options?.managementZone ?? DEFAULT_REPORT_GENERATOR_OPTIONS.managementZone,
    emissionInventory: {
      ...DEFAULT_REPORT_GENERATOR_OPTIONS.emissionInventory,
      ...options?.emissionInventory,
    },
    localBylaw: {
      ...DEFAULT_REPORT_GENERATOR_OPTIONS.localBylaw,
      ...options?.localBylaw,
    },
    cleanAirSpaces: {
      ...DEFAULT_REPORT_GENERATOR_OPTIONS.cleanAirSpaces,
      ...options?.cleanAirSpaces,
    },
    sourceAttribution: {
      ...DEFAULT_REPORT_GENERATOR_OPTIONS.sourceAttribution,
      ...options?.sourceAttribution,
      sectors: options?.sourceAttribution?.sectors ?? DEFAULT_REPORT_GENERATOR_OPTIONS.sourceAttribution.sectors,
    },
    wildfireExclusion: {
      ...DEFAULT_REPORT_GENERATOR_OPTIONS.wildfireExclusion,
      ...options?.wildfireExclusion,
      dates: options?.wildfireExclusion?.dates ?? DEFAULT_REPORT_GENERATOR_OPTIONS.wildfireExclusion.dates,
    },
    interventionMonitoring: options?.interventionMonitoring ?? DEFAULT_REPORT_GENERATOR_OPTIONS.interventionMonitoring,
    diurnalWildfireComparison: options?.diurnalWildfireComparison ?? DEFAULT_REPORT_GENERATOR_OPTIONS.diurnalWildfireComparison,
  };
}

function selectedSections(sectionIds?: readonly ReportSectionId[]): ReportSectionDefinition[] {
  if (sectionIds === undefined) return [...PURPLEAIR_REPORT_SECTION_DEFINITIONS];
  const requested = new Set(sectionIds);
  return PURPLEAIR_REPORT_SECTION_DEFINITIONS.filter((section) => requested.has(section.id));
}

function requestPath(sensor: PasRecord, period: ReportPeriod): string {
  const params = new URLSearchParams({ id: sensor.id, aggregate: "raw" });
  const bounds = reportPeriodBounds(period, sensor.timezone);
  if (bounds.start !== null) params.set("start", new Date(bounds.start).toISOString());
  if (bounds.end !== null) params.set("end", new Date(bounds.end).toISOString());
  return `/api/pat?${params.toString()}`;
}

function reportTitle(communityName: string, period: ReportPeriod, title?: string): string {
  if (title?.trim()) return title.trim();
  const suffix = [period.start, period.end].filter(Boolean).join(" to ");
  return suffix
    ? `PurpleAir sensor Air Quality Summary Report: ${communityName} ${suffix}`
    : `PurpleAir sensor Air Quality Summary Report: ${communityName}`;
}

export function selectReportSensors(
  collection: PasCollection,
  selection: ReportSensorSelection = {},
): PasRecord[] {
  const selectedIds = new Set(selection.sensorIds ?? []);
  const labelQuery = selection.labelQuery ? normalizeText(selection.labelQuery) : "";
  const maxSensors = selection.maxSensors ?? Number.POSITIVE_INFINITY;

  return collection.records
    .filter((sensor) => {
      if (selection.outsideOnly && sensor.locationType === "inside") return false;
      if (selection.sensorIds !== undefined && !selectedIds.has(sensor.id)) return false;
      if (labelQuery && !normalizeText(sensor.label).includes(labelQuery)) return false;
      return true;
    })
    .slice(0, maxSensors);
}

export function createPurpleAirReportPlan(
  collection: PasCollection,
  input: ReportGeneratorInput,
): ReportGenerationPlan {
  const periodErrors = validateReportPeriod(input.period);
  if (periodErrors.length) throw new RangeError(periodErrors.join(" "));
  const qc: ReportQcSettings = {
    ...DEFAULT_PURPLEAIR_REPORT_QC_SETTINGS,
    ...input.qc,
    correctionModelLabel: DEFAULT_PURPLEAIR_REPORT_QC_SETTINGS.correctionModelLabel,
  };
  const options = mergeReportOptions(input.options);
  const sensors = selectReportSensors(collection, {
    sensorIds: input.selectedSensorIds,
    outsideOnly: true,
    maxSensors: input.selectedSensorIds?.length ? undefined : 12,
  });
  const sections = selectedSections(input.sections);
  const sectionIds = new Set(sections.map((section) => section.id));
  const figures = PURPLEAIR_REPORT_FIGURE_SPECS.filter((figure) => sectionIds.has(figure.sectionId));
  const notes: string[] = [reportDataSourceDisclosure(collection.source)];
  if (input.qc?.correctionModelLabel && input.qc.correctionModelLabel !== qc.correctionModelLabel) {
    notes.push(`The requested correction label "${input.qc.correctionModelLabel}" is not applied by this generator; values use ${qc.correctionModelLabel.toLowerCase()}.`);
  }

  if (!sensors.length) {
    notes.push("No sensors selected for this report.");
  }
  if (sensors.some((sensor) => !sensorHasCoordinates(sensor))) {
    notes.push("One or more selected sensors are missing coordinates; map and IDW outputs may be incomplete.");
  }
  const unknownLocations = sensors.filter((sensor) => sensor.locationType === "unknown").length;
  if (unknownLocations) notes.push(`${unknownLocations} selected sensors have unspecified indoor/outdoor placement.`);
  if ((input.period.start || input.period.end) && sensors.some((sensor) => !sensor.timezone)) {
    notes.push("Sensors without inventory timezones are requested with surrounding UTC hours, then filtered using each returned series timezone.");
  }

  return {
    title: reportTitle(input.communityName, input.period, input.title),
    communityName: input.communityName,
    dataSource: collection.source,
    period: input.period,
    sensors,
    sections,
    figures,
    qc,
    options,
    seriesRequests: sensors.map((sensor) => ({
      sensorId: sensor.id,
      path: requestPath(sensor, input.period),
      aggregate: "raw" as const,
    })),
    notes,
  };
}

function computePercentDifferences(
  plan: ReportGenerationPlan,
  sensorMetrics: readonly ReportSensorMetrics[],
  networkMean: number | null,
): ReportSensorPercentDifference[] {
  return plan.sensors.map((sensor) => {
    const meanPm25 = sensorMetrics.find((item) => item.sensorId === sensor.id)?.meanPm25 ?? null;
    return {
      sensorId: sensor.id,
      label: sensor.label,
      meanPm25,
      percentDifference: meanPm25 === null || networkMean === null || networkMean === 0
        ? null
        : Number((((meanPm25 - networkMean) / networkMean) * 100).toFixed(1)),
    };
  });
}

function readyMessage(ready: boolean, reason: string): string {
  return ready ? "Ready" : reason;
}

function hasCorrelatedDailyPair(metrics: readonly ReportSensorMetrics[]): boolean {
  for (let i = 0; i < metrics.length; i += 1) {
    for (let j = i + 1; j < metrics.length; j += 1) {
      const right = new Map(metrics[j].daily.map((day) => [day.date, day.meanPm25]));
      const pairs = metrics[i].daily.map((day) => [day.meanPm25, right.get(day.date)] as const)
        .filter((pair): pair is readonly [number, number] => typeof pair[0] === "number" && Number.isFinite(pair[0])
          && typeof pair[1] === "number" && Number.isFinite(pair[1]));
      if (pairs.length >= 2 && new Set(pairs.map(([value]) => value)).size > 1
        && new Set(pairs.map(([, value]) => value)).size > 1) return true;
    }
  }
  return false;
}

function computeFigureReadiness(
  plan: ReportGenerationPlan,
  percentDifferences: readonly ReportSensorPercentDifference[],
  metrics: readonly ReportSensorMetrics[],
): ReportFigureReadiness[] {
  const validMeanIds = new Set(metrics.filter((metric) => metric.meanPm25 !== null).map((metric) => metric.sensorId));
  const positions = new Set(plan.sensors.filter((sensor) => sensorHasCoordinates(sensor) && validMeanIds.has(sensor.id))
    .map((sensor) => `${sensor.longitude},${sensor.latitude}`));
  const hasDaily = metrics.some((metric) => metric.validDailyCount > 0);
  const hasPercentDifferences = percentDifferences.some((row) => row.percentDifference !== null);
  const dailyDates = new Set(metrics.flatMap((metric) => metric.daily.filter((day) => day.meanPm25 !== null).map((day) => day.date)));

  return plan.figures.map((figure) => {
    let ready = false;
    let reason = "No deterministic renderer is available for this figure yet.";
    switch (figure.id) {
      case "sensor-location-map":
        ready = plan.sensors.some(sensorHasCoordinates);
        reason = "Needs selected sensors with valid coordinates.";
        break;
      case "monthly-mean-tile":
      case "monthly-p98-tile":
        ready = metrics.some((metric) => metric.monthly.some((month) => month.meanPm25 !== null));
        reason = "Needs at least one valid daily mean for a monthly summary.";
        break;
      case "seasonal-diurnal":
        ready = metrics.some((metric) => metric.diurnalProfiles.some((row) => row.meanPm25 !== null));
        reason = "Needs valid hourly PM2.5 values.";
        break;
      case "diurnal-wildfire-comparison":
        reason = "Pending: wildfire dates must be applied to hourly data before separate included/excluded profiles can be generated.";
        break;
      case "sensor-correlation":
        ready = hasCorrelatedDailyPair(metrics);
        reason = "Needs at least two aligned valid days and varying values for two sensors.";
        break;
      case "weekday-pattern":
      case "daily-distribution-boxplot":
        ready = hasDaily;
        reason = "Needs at least one valid daily mean.";
        break;
      case "percent-difference-ranking":
      case "seasonal-percent-difference-ranking":
        ready = hasPercentDifferences;
        reason = "Needs valid sensor means and a nonzero network baseline.";
        break;
      case "wildfire-excluded-percent-difference-ranking":
        reason = "Pending: wildfire dates must be applied before seasonal sensor means and their network baseline are compared.";
        break;
      case "annual-idw":
        ready = positions.size >= 3;
        reason = "Needs at least three distinct sensor positions with valid means.";
        break;
      case "seasonal-idw":
        reason = "Pending: separate seasonal interpolation surfaces are not implemented; the report-period IDW is available separately.";
        break;
      case "wind-contribution":
        ready = Boolean(plan.options.sourceAttribution.enabled
          && plan.sensors.some((sensor) => sensor.id === plan.options.sourceAttribution.hotspotSensorId)
          && plan.options.sourceAttribution.windSourceLabel?.trim()
          && plan.options.sourceAttribution.sectors.some((sector) => reportSourceDirectionAngle(sector.direction) !== null));
        reason = "Needs a selected sensor, a wind-source label, and configured directions. This diagram is context, not measured wind contributions.";
        break;
      case "co-location":
        reason = "Needs a paired FEM/reference monitor series.";
        break;
      case "data-capture":
        ready = metrics.some((metric) => metric.seasonalCapture.some((season) => season.expectedDailyCount > 0));
        reason = "Needs a known report period or timestamped observations to calculate expected capture.";
        break;
      case "full-timeseries":
        ready = dailyDates.size >= 2;
        reason = "Needs at least two valid daily network means.";
        break;
    }
    return { figureId: figure.id, label: figure.label, ready, reason: readyMessage(ready, reason) };
  });
}

function sourceTypeLabel(sourceType: ReportSourceType): string {
  switch (sourceType) {
    case "residential-wood-smoke":
      return "residential wood-burning";
    case "industrial":
      return "industrial emissions";
    case "transportation":
      return "transportation";
    case "open-burning":
      return "open burning";
    case "wildfire":
      return "wildfire smoke";
    case "other":
      return "other local sources";
  }
}

function managementZoneMessage(zone: ResolvedReportGeneratorOptions["managementZone"]): string | null {
  if (zone === "red") {
    return "The selected community is configured as a red management zone, so recommendations should emphasize active emission reductions and follow-up monitoring.";
  }
  if (zone === "orange") {
    return "The selected community is configured as an orange management zone, so recommendations should emphasize preventing CAAQS exceedance.";
  }
  if (zone === "green" || zone === "yellow") {
    return `The selected community is configured as a ${zone} management zone; recommendations can focus on maintenance and targeted prevention.`;
  }
  return null;
}

function buildRecommendations(
  plan: ReportGenerationPlan,
  percentDifferences: readonly ReportSensorPercentDifference[],
): ReportRecommendation[] {
  const recommendations: ReportRecommendation[] = [];
  const hottest = pickExtreme(percentDifferences, "max");
  const sectors = plan.options.sourceAttribution.enabled ? plan.options.sourceAttribution.sectors : [];
  const sourceTypes = new Set(sectors.map((sector) => sector.sourceType));
  const zoneMessage = managementZoneMessage(plan.options.managementZone);
  const emissionInventoryLabel = plan.options.emissionInventory.label ?? "local emission inventory";

  if (zoneMessage || plan.options.emissionInventory.enabled) {
    recommendations.push({
      id: "governance-aqmp",
      category: "governance",
      title: "Use a working group to turn findings into an AQMP workplan",
      body: [
        zoneMessage,
        plan.options.emissionInventory.enabled
          ? `Use the ${emissionInventoryLabel} to connect observed hotspots with known source categories and short-, medium-, and long-term reduction actions.`
          : "Use the sensor findings to focus local air quality planning on observed hotspots and source categories.",
      ].filter(Boolean).join(" "),
      priority: "conditional",
    });
  }

  if (plan.options.cleanAirSpaces.enabled) {
    const partnerText = plan.options.cleanAirSpaces.partnerOrganization
      ? ` Partner with ${plan.options.cleanAirSpaces.partnerOrganization} on public guidance.`
      : "";
    const diyText = plan.options.cleanAirSpaces.includeDiyAirCleaner
      ? " Include practical guidance for portable HEPA cleaners and DIY box-fan/furnace-filter cleaners."
      : "";
    recommendations.push({
      id: "wildfire-clean-air-spaces",
      category: "wildfire-smoke",
      title: "Provide clean-air-space guidance for wildfire smoke",
      body: `Identify public clean air spaces and educate residents on creating cleaner indoor air at home.${diyText}${partnerText}`,
      priority: "core",
    });
  }

  if (sourceTypes.has("industrial") || plan.options.emissionInventory.enabled) {
    const industrialSector = sectors.find((sector) => sector.sourceType === "industrial");
    recommendations.push({
      id: "industrial-emissions-review",
      category: "industrial",
      title: "Review industrial PM2.5 reduction opportunities",
      body: industrialSector
        ? `The configured source context places ${industrialSector.label ?? sourceTypeLabel(industrialSector.sourceType)} in the ${industrialSector.direction} sector. Check this context against observations before attributing measured PM2.5; assess emission-control opportunities where supported.`
        : "Assess local industrial sources, available emission-control technology, and options to reduce emissions during poor-air-quality periods.",
      priority: "conditional",
    });
  }

  if (sourceTypes.has("residential-wood-smoke")) {
    recommendations.push({
      id: "wood-smoke-reduction",
      category: "wood-smoke",
      title: "Target wood-smoke reduction toward recurring hotspots",
      body: hottest
        ? `Prioritize outreach and wood-smoke reduction programs near ${hottest.label}, the highest relative sensor in the selected report period.`
        : "Prioritize outreach and wood-smoke reduction programs near recurring winter or fall hotspots.",
      priority: "core",
    });
  }

  if (plan.options.localBylaw.enabled) {
    const bylawName = plan.options.localBylaw.name ?? "local solid-fuel-burning bylaw";
    const trigger = plan.options.localBylaw.trigger ?? DEFAULT_REPORT_GENERATOR_OPTIONS.localBylaw.trigger;
    recommendations.push({
      id: "local-bylaw",
      category: "bylaw",
      title: "Connect local bylaw language to warning periods",
      body: `Reference ${bylawName} in public communication, especially when ${trigger}.`,
      priority: "conditional",
    });
  }

  if (plan.options.interventionMonitoring) {
    recommendations.push({
      id: "intervention-monitoring",
      category: "monitoring",
      title: "Retain a smaller network for before/during/after intervention checks",
      body: hottest
        ? "Consider continued monitoring at distinct higher and lower concentration sites to evaluate whether reduction efforts change PM2.5 patterns."
        : "Establish sufficient valid coverage and differences between sites before selecting a smaller network for intervention checks.",
      priority: "conditional",
    });
  }

  return recommendations;
}

function buildMonitoringPlan(
  plan: ReportGenerationPlan,
  percentDifferences: readonly ReportSensorPercentDifference[],
): ReportMonitoringPlan | null {
  if (!plan.options.interventionMonitoring) return null;
  const valid = percentDifferences.filter((row) => row.percentDifference !== null);
  if (valid.length < 2 || valid.every((row) => row.percentDifference === valid[0].percentDifference)) return null;
  const retainIds = new Set(
    [...valid]
      .sort((left, right) => Math.abs(right.percentDifference ?? 0) - Math.abs(left.percentDifference ?? 0))
      .slice(0, Math.min(4, valid.length))
      .map((row) => row.sensorId),
  );

  const retainedSensors: ReportMonitoringCandidate[] = percentDifferences.map((row) => {
    const retain = retainIds.has(row.sensorId);
    return {
      sensorId: row.sensorId,
      label: row.label,
      meanPm25: row.meanPm25,
      percentDifference: row.percentDifference,
      retain,
      reason: retain
        ? "Retain for follow-up because it is one of the most distinct selected sensors."
        : row.percentDifference === null
          ? "Insufficient data for a relative ranking; investigate coverage before deciding whether to retain this sensor."
          : "Candidate for removal if future monitoring needs a smaller focused network.",
    };
  });

  return {
    enabled: true,
    retainedSensors,
    rationale: "Retain the strongest relative hotspots/coldspots for intervention tracking and remove less distinctive sensors when a smaller future network is needed.",
  };
}

function pickExtreme(
  rows: readonly ReportSensorPercentDifference[],
  direction: "max" | "min",
): ReportSensorPercentDifference | null {
  const valid = rows.filter((row) => row.percentDifference !== null);
  if (valid.length < 2 || valid.every((row) => row.percentDifference === valid[0].percentDifference)) return null;
  return valid.reduce((best, row) => {
    if (best.percentDifference === null || row.percentDifference === null) return best;
    return direction === "max"
      ? (row.percentDifference > best.percentDifference ? row : best)
      : (row.percentDifference < best.percentDifference ? row : best);
  }, valid[0]);
}

function buildFindings(
  networkMean: number | null,
  hottestSensor: ReportSensorPercentDifference | null,
  coldestSensor: ReportSensorPercentDifference | null,
  hasSeries: boolean,
): string[] {
  const findings: string[] = [];
  if (networkMean !== null) {
    findings.push(`Network mean PM2.5 is ${networkMean.toFixed(1)} ug/m3 for the selected sensors and period.`);
  }
  if (hottestSensor?.percentDifference !== null && hottestSensor?.percentDifference !== undefined) {
    findings.push(`${hottestSensor.label} is the highest relative sensor at ${hottestSensor.percentDifference.toFixed(1)}% from the network mean.`);
  }
  if (coldestSensor?.percentDifference !== null && coldestSensor?.percentDifference !== undefined) {
    findings.push(`${coldestSensor.label} is the lowest relative sensor at ${coldestSensor.percentDifference.toFixed(1)}% from the network mean.`);
  }
  if (!findings.length) {
    findings.push(hasSeries
      ? "No valid daily PM2.5 values are available after QC and data-capture rules."
      : "Load sensor time series to generate data-driven report findings.");
  }
  return findings;
}

export function buildPurpleAirReportSummary(
  plan: ReportGenerationPlan,
  seriesList: readonly PatSeries[],
): ReportNetworkSummary {
  const sensorMetrics = plan.sensors.flatMap((sensor) => {
    const series = seriesList.find((item) => item.meta.sensorId === sensor.id);
    return series ? [{ ...computeReportSensorMetrics(series, plan.period, plan.qc), label: sensor.label }] : [];
  });
  const validMeans = sensorMetrics.map((metrics) => metrics.meanPm25).filter((value): value is number => value !== null);
  const networkMean = validMeans.length
    ? Number((validMeans.reduce((sum, value) => sum + value, 0) / validMeans.length).toFixed(3))
    : null;
  const percentDifferences = computePercentDifferences(plan, sensorMetrics, networkMean);
  const hottestSensor = pickExtreme(percentDifferences, "max");
  const coldestSensor = pickExtreme(percentDifferences, "min");
  const recommendations = buildRecommendations(plan, percentDifferences);
  const monitoringPlan = buildMonitoringPlan(plan, percentDifferences);

  return {
    title: plan.title,
    communityName: plan.communityName,
    generatedAt: new Date().toISOString(),
    period: plan.period,
    sensorMetrics,
    networkMeanPm25: networkMean,
    hottestSensor,
    coldestSensor,
    percentDifferences,
    figureReadiness: computeFigureReadiness(plan, percentDifferences, sensorMetrics),
    recommendations,
    monitoringPlan,
    findings: buildFindings(networkMean, hottestSensor, coldestSensor, sensorMetrics.length > 0),
  };
}
