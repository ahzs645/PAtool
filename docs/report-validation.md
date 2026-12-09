# Report validation

PAtool's report checks cover generated content, input handling, downloadable
files, and the built browser interface. The shared document and map dependency
boundaries are described in [document-kit.md](document-kit.md) and
[geo-toolkit.md](geo-toolkit.md).

## Report families

| Surface | Output and checks |
| --- | --- |
| PurpleAir summary report | JSON plan/summary/blueprint, printable HTML, actual browser PDF, and document-kit DOCX. Checks cover sensor selection, date ranges, all add-ons, source provenance, content parity, figures, and download status. |
| SENTINEL | Processed CSV, QA table CSV, and HTML report. Checks cover empty filtered data, chronological coverage, missing values, escaping, and source metadata. |
| EPA evaluation | Self-contained HTML bundle for all six pollutant choices. Its downloadable manifest and five CSV files include cleaned pairs, QC flags, metrics, decisions, and AQI-bin results. Empty result files retain their columns. |
| Reliability | Daily SOH and drift reporting, empty sensor sets, failed requests and retry, missing or nonfinite channels, invalid timestamps, and insufficient paired observations. |
| Sensor evaluation and pollutant templates | Empty climate bins display unavailable metrics. Known templates resolve normally; unknown keys do not return unrelated object members. |
| Model comparison | Empty/sparse/constant input checks, correct SMAPE percentage display, accurate model configuration notes, and request error/retry states. |

The shared summary-report matrix exercises all 256 combinations of the eight
sections and all 17 figure specifications across six data states. These are
programmatic section choices; the current report page displays the default
section list rather than offering a section-selection control.

## Correctness rules

- Explicitly selecting no sensors produces an empty plan. The browser disables
  export until a sensor is selected and all requested series have loaded.
- The browser allows up to 50 sensors per report and disables bulk selection
  when the inventory exceeds that limit. It does not silently truncate a user's
  chosen sensor set. Large analyses should be split into manageable reports.
- Invalid or reversed periods cannot export. Date-only boundaries represent
  sensor-local days, including 23/25-hour DST days and midnight transitions.
  Requests cover those boundaries before filtering; an unknown inventory
  timezone uses a wider request envelope and the returned series timezone for
  final inclusion.
- QC-rejected observations at the start or end do not shorten expected capture.
  Duplicate or unselected series do not inflate network summaries. Measured zero
  remains distinct from missing data.
- A loaded series with no eligible observations is reported as insufficient data,
  rather than described as a failed download or used to produce an empty chart
  marked ready.
- Fixture/demo, uploaded/local, archive, and live sources remain identified in
  the report. The calculation label describes the implemented uncorrected A/B
  channel mean; supplying a different label does not apply a calibration.
- Sensor map numbers refer to the inventory's `Map #` column. Callouts move to
  avoid overlap while coordinate markers remain fixed. Captions disclose any
  crowded callouts that cannot be placed.
- Diurnal and daily time-series plots show numeric concentration scales; the
  diurnal horizontal axis identifies sensor-local hours.
- Word tables can continue between pages, but individual rows are kept together.
  The HTML print path repeats table headers and keeps figures with their captions.

## Explicit input and implementation limits

Missing input is visible in both the readiness table and exported document.
Wildfire-included/excluded comparisons and separate seasonal IDW surfaces are
pending; the report does not reuse an unfiltered or overall chart under those
labels. A reference comparison needs paired reference-monitor observations.
Configured source sectors are a context diagram, with unmeasured contributions
stated explicitly. A region or source label does not supply meteorological or
wildfire observations.

The current report-period IDW graphic is identified as a schematic using inverse
squared longitude/latitude coordinate distance and the displayed sensor extent.
It requires distinct positions with valid means. Very dense fixed-size charts
can remain placeholders with a reason; their sensor data stays in the tables.

SENTINEL CSV exports append a `source` column so the downloaded file identifies
built-in demo, uploaded, or edited data. Consumers should match columns by header.

## Running the checks

Use Node 22.13 or newer and initialize both pinned submodules before installing.
The configuration audit uses Poppler's `pdfinfo` and `pdftotext`; install
`poppler-utils` on Linux if these commands are unavailable.

```bash
git submodule update --init --recursive
npm ci
npm run typecheck
npm test
npm run build:pages
npx playwright install chromium
npm run test:report-docx
npm run test:reports
npm run test:shared-maps
```

The browser checks run the actual production app at its `/PAtool/` subpath.
External requests are blocked. The report-map check supplies deterministic tile
images for complete/partial cases and also tests full failure. The configuration
matrix uses a bounded subset of the real inventory and actual sample series;
only its 51-sensor size-guard scenario uses a shorter real time-series slice.
Writers and analytical results are not mocked.

The matrix exercises native popup printing, popup-blocked HTML download, and
actual Word output. It extracts PDF text/page counts, checks for blank pages and
horizontal overflow, and verifies document content and figure counts. Visual
review of rendered Word and browser-PDF pages supplements these checks. Browser
artifacts are written to the ignored `tmp/report-audit` and smoke directories.

Pull-request CI runs the type, test, build, report-export, configuration/PDF,
and interactive-map checks. It checks the pinned dependency revisions without
deploying the PR.
