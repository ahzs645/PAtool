# Shared map framework

PAtool pins [geo-toolkit](https://github.com/ahzs645/geo-toolkit) as a Git submodule
at `packages/geo-toolkit`. It is an npm workspace, and the application consumes
`@pgmaps/geo-toolkit` through `file:../packages/geo-toolkit`. The submodule records
an exact commit, so upstream changes take effect only after that pin is updated.

## Ownership and map paths

The interactive maps already share `PaMap`, which wraps the toolkit's `Map` and
`WorkspaceProvider`. This covers the main sensor map, time lapse, AirFuse,
trajectories, mobile campaigns, POI exposure, and environmental-justice coverage.
The toolkit supplies rendering, layers, controls, and canvas capture. PAtool owns
its data, calculations, theme, layer choices, and interaction state.

The report sensor map follows the same dependency boundary. The adapter in
`app/src/lib/reportFigureRaster.ts` calls
`@pgmaps/geo-toolkit/map/raster-snapshot` to fit the coordinates, load XYZ raster
tiles, and compose an image. The toolkit returns a projection function so PAtool
can position its sensor markers and labels on that same image. PAtool chooses the
tile provider, supplies attribution, calculates marker colours from report-period
PM2.5, and writes the report captions.

This report path uses Canvas2D and does not need a hidden interactive map or a
WebGL context. The resulting report figure is reused by the HTML print view and
the Word export through document-kit. The JSON report package retains its source
plan, summary, and blueprint.

The report handles external tile availability explicitly:

- With all tiles available, it embeds the basemap and sensor annotations.
- With some tiles unavailable, it keeps the received imagery and identifies the
  basemap as partially available in the figure, caption, and alternative text.
- With no tiles available, or a rendering failure, it keeps the original
  coordinate plot and adds a fallback description to the caption and alternative
  text. Export can still complete.

Tile requests have an eight-second deadline. The toolkit also bounds image size
and tile count, and handles coordinates crossing the antimeridian. Interactive
maps retain their existing Carto light/dark styles and tile-free fallback.

## Build and validation

Clone with `--recurse-submodules`, or initialize an existing checkout with
`git submodule update --init --recursive`. Then use the normal root commands:

```bash
npm ci
npm run typecheck
npm test
npm run build:pages
npx playwright install chromium
npm run test:report-docx
npm run test:shared-maps
```

Root lifecycle scripts compile the toolkit before the application consumes its
`dist/` exports. During toolkit development, run `npm run toolkit:watch` beside
the app. Geo-toolkit remains an npm workspace so its React and MapLibre peer
dependencies are shared with PAtool.

The report browser check supplies deterministic raster tiles through Playwright
and covers complete, partial, and unavailable basemaps. It also checks the HTML
and Word content and decodes the exported figure images. The interactive-map
check runs the real WebGL renderer with external requests blocked, exercises
light and dark fallback styles and zoom, and verifies that downloaded PNGs
contain both the background and sensor layer. Both checks run against the built
Pages app under its `/PAtool/` project path, and both run in pull-request CI.

## Updating the shared dependency

Implement generic map features in geo-toolkit, following its `AGENTS.md` and
`API.md`, and publish that commit upstream before changing PAtool's pin. Keep
PurpleAir-specific calculations and presentation in PAtool's adapters.

```bash
git -C packages/geo-toolkit fetch origin
git -C packages/geo-toolkit checkout <reviewed-commit>
npm install
npm run typecheck
npm test
npm run build:pages
npm run test:report-docx
npm run test:shared-maps
git add packages/geo-toolkit package-lock.json
```

Commit the pointer and any dependency-lock change together. A feature branch
containing a pinned commit must remain available until the commit is reachable
from upstream history or PAtool has moved to its merged replacement. CI checks
out the recorded commit; it does not follow upstream `main` automatically.
