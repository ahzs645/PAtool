# PAtool

`PAtool` is a static-first PurpleAir analysis utility built from the AirSensor example datasets. It ships as a Vite + React + TypeScript app and is designed to deploy directly to GitHub Pages without requiring a live backend.

## Repo layout

- `app`: React frontend published to GitHub Pages
- `shared`: TypeScript domain models, QC helpers, SoH calculations, interpolation, and diagnostics logic
- `worker`: optional Cloudflare Worker API for local API-style development
- `scripts`: fixture conversion and static-data preparation
- `packages/geo-toolkit`: the [geo-toolkit](https://github.com/ahzs645/geo-toolkit) map library, pinned as a Git submodule (shared with PG Maps)
- `vendor/document-kit`: the [document-kit](https://github.com/ahzs645/document-kit) document framework, pinned as a Git submodule (shared with PG Maps and nalsreport)

## Static deployment model

The published Pages build does not call `/api` at runtime. Instead it:

1. Copies the committed generated fixture JSON into `app/public/data/`.
2. Uses a browser-side static adapter to emulate the app's API calls from local assets and shared TypeScript logic.

That means GitHub Pages can host the full demo as a static site.

## Local development

Use Node 22.13 or newer. Clone with both toolkit submodules (or run `git submodule update --init --recursive` in an existing checkout), then from the repo root:

```bash
npm ci
npm run prepare:static-data
npm run dev
```

The default development app still proxies `/api/*` to the local Worker on `http://127.0.0.1:8787`.

## Maps

Every map is built from `@pgmaps/geo-toolkit`, an npm workspace at `packages/geo-toolkit`. The app imports its compiled output, so `npm run dev`, `npm run typecheck` and `npm run build:pages` build it first (`npm run toolkit:build`). While editing the toolkit, run `npm run toolkit:watch` beside the dev server.

- `app/src/components/map/PaMap.tsx` is the app's map: it follows PAtool's light/dark theme, uses the Carto basemaps with a tile-free fallback for offline use, and maps PAtool's colour tokens onto the toolkit's (`PaMap.css`).
- Pages compose toolkit layers inside it (`MapCircleLayer`, `MapFillLayer`, `MapLineLayer`, `MapGeoJsonLayer`, `MapCanvasLayer` for the interpolated heatmap). `FitMapToPoints` frames data and `ReceptorMap` draws receptors over the sensor network.
- Toolkit UI outside a map, such as `PlaybackControls`, goes inside `ToolkitScope` so it gets the toolkit's styles.
- Report sensor maps use the toolkit's `map/raster-snapshot` entry for raster tiles and geographic positioning. PAtool adds sensor colours, labels, attribution, and report captions. If tiles are unavailable, the report keeps its coordinate plot and describes that fallback.

Toolkit changes are made in the geo-toolkit repository first; then move the submodule pointer here (`git -C packages/geo-toolkit checkout <commit>` and commit `packages/geo-toolkit`). See [the map integration guide](docs/geo-toolkit.md) for ownership, validation, and the update workflow.

## Reports

The report builder uses `document-kit` for Word exports through a PAtool adapter.
PAtool owns the PurpleAir calculations, report content, and figure preparation;
the shared kit writes the document. JSON report packages and the HTML print view
remain available, as does the existing synchronous writer in `@patool/shared`.

Root development, build, typecheck, and test commands prepare the kit automatically
using its own pinned build tools. The kit stays outside the npm workspaces and is
loaded only when an export needs it. See [the integration guide](docs/document-kit.md)
for clean-checkout setup, validation, and the submodule update workflow.
The [report validation guide](docs/report-validation.md) covers configuration,
empty-data behavior, source provenance, and the separate evaluation/QA reports.

## Optional live and LAN data

The Worker can use the PurpleAir API when a read key is configured:

```bash
export PURPLEAIR_API_KEY="your-purpleair-read-key"
npm run dev:worker
```

For local-network sensors, configure one or more LAN JSON URLs. This follows the pattern used by community tools such as `purpleair2mqtt`, `purpleair-prometheus`, Home Assistant local configs, and PurpleAir LAN apps that read directly from a sensor's `http://<sensor-ip>/json?live=true` endpoint.

```bash
export PURPLEAIR_LOCAL_SENSOR_URLS="garage=192.168.1.24,deck=http://192.168.1.25/json"
npm run dev
```

Configured LAN sensors are exposed through `/api/local-sensors`, merged into `/api/pas`, and available through `/api/pat?id=<configured-name>` as latest-point series. Live PurpleAir history requests now forward `start`, `end`, and `aggregate=hourly` to the upstream history endpoint instead of only filtering locally.

The app reads `/api/status` and shows a provenance banner when it is serving static fixtures or fallback data. In static mode, PAT series are deterministic per-sensor demo series scaled from each sensor's PAS snapshot instead of one identical template attached to every sensor.

## GitHub Pages build

```bash
npm run build:pages
```

The output is written to `app/dist/`.

## Upload your own data

PAtool can run the entire interface on your own PurpleAir network instead of the
bundled demo. Open **Upload Data** in the sidebar (or visit `/#/import`) and drop
your PurpleAir daily/hourly export CSVs — the columns documented in
[`data/prince-george-sample/`](data/prince-george-sample/README.md)
(`time_stamp, sensor_number, latitude, longitude, pm2.5_cf_1, humidity, …`).

Parsing happens entirely in the browser; nothing is sent to a server. The parsed
dataset is stored in IndexedDB, so it persists across reloads until you choose
**Revert to demo data**. While a dataset is active, the provenance banner reads
"Serving your uploaded data" and every page (Explorer, map, QC, corrections,
comparison, analytics, …) reflects your sensors. Because these exports carry a
single combined PM2.5 per sensor-hour, A/B channel-agreement diagnostics will
show identical channels.

## Data pipeline

The path from raw sources to the committed fixtures the static app reads is
documented in [`docs/DATA_PIPELINE.md`](docs/DATA_PIPELINE.md), including each
generator script and which fixtures ship at runtime.

A committed sample of the raw PurpleAir daily CSV exports lives in
[`data/prince-george-sample/`](data/prince-george-sample/README.md) (Prince
George, BC; 36 sensors; Nov 2022 – Jan 2023). It documents the expected CSV
shape and makes the `NetworkTimeSeries` build reproducible from a clean checkout:

```bash
npm run network:build   # data/prince-george-sample -> network_timeseries.sample.json
```

## Notes

- The original AirSensor R package remains in the parent repository where this web workspace was first developed.
- The committed `shared/src/generated/*.json` files are what make the public Pages deployment self-contained.
- `worker/` is still useful for local API prototyping, but it is not required for the Pages deployment.

## AirFuse static artifact viewer

PAtool includes an AirFuse viewer that was ported from `/Users/ahmadjalil/Downloads/airfuse-main/examples/typical/map.html` in the downloaded AirFuse checkout. The viewer renders already-published AirFuse/GOES GeoJSON surfaces and validation CSVs; it does not run the Python AirFuse model in production.

Because the public AirFuse S3 bucket does not expose browser CORS headers, the Cloudflare Worker exposes a serverless proxy at `/api/airfuse/proxy?path=...`. If the React app is deployed separately from the Worker, build it with `VITE_AIRFUSE_API_BASE` set to the Worker origin.

## PurpleAir ecosystem ideas incorporated

- Local sensor `/json` ingestion inspired by [purpleair2mqtt](https://github.com/pridkett/purpleair2mqtt), [purpleair-prometheus](https://github.com/deaddawg/purpleair-prometheus), [homeassistant-local-purpleair](https://github.com/tommack/homeassistant-local-purpleair), and [PurpleAir LAN](https://github.com/shrisha/purpleair-lan).
- History request shaping and transient retry behavior inspired by the [PurpleAir R package](https://github.com/cole-brokamp/PurpleAir).
- A US EPA-style PurpleAir PM2.5 correction helper inspired by AQI-focused widgets such as [PurpleAir-AQI-Scriptable-Widget](https://github.com/jasonsnell/PurpleAir-AQI-Scriptable-Widget).
