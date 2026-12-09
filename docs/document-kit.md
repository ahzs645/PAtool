# Shared document framework

PAtool pins [document-kit](https://github.com/ahzs645/document-kit) as a Git submodule at
`vendor/document-kit`, alongside its existing map toolkit at `packages/geo-toolkit`.
The application depends on it through `"document-kit": "file:../vendor/document-kit"`
in `app/package.json`. Git records the exact kit commit in PAtool: a new commit on
document-kit's `main` does not change PAtool until its submodule pointer is updated.

## Ownership and report flow

PAtool owns the PurpleAir report plan, sensor calculations, findings, sections, and
figures. Its `ReportDocument` remains in `shared/src/reporting/document.ts`.
The browser adapter in `app/src/lib/reportDocumentKit.ts` maps that document into
document-kit's generic blocks and calls its asynchronous DOCX writer. The report
page loads the adapter on demand when a Word export is requested.

PAtool also prepares its figure assets, using [geo-toolkit](geo-toolkit.md) for the
sensor map's raster tiles and geographic positioning. Document-kit receives bytes
and content; it does not fetch PAtool data, basemaps, fonts, or templates. Existing JSON report
packages, the HTML print view, and the synchronous writer exported by
`@patool/shared` remain available. Other exports can migrate separately after
their output has been checked.

Reusable layout or writer fixes belong in document-kit. PurpleAir-specific
content and analysis belong here. The submodule is a dependency, so avoid copying
its source into PAtool or maintaining app-specific changes inside it.

## Clean checkout

Use Node 22.13 or newer; CI uses the current Node 22 release.

```bash
git clone --recurse-submodules https://github.com/ahzs645/PAtool.git
cd PAtool
npm ci
npm run prepare:static-data
npm run dev
```

For an existing checkout:

```bash
git submodule update --init --recursive
npm ci
```

The kit's published entries point at `dist/`, which is not committed. PAtool's
root `dev`, `dev:app`, `build`, `build:pages`, `typecheck`, and `test` commands
prepare those entries automatically. `scripts/ensure-document-kit.mjs` installs
the kit's build tools with its own `package-lock.json` and builds it. Source and
lockfile content hashes skip unchanged builds and detect submodule updates,
rollbacks, and source deletions. Cache stamps live under the kit's ignored
`node_modules/` and `dist/` directories. A new root npm installation invalidates
the kit's dependency cache as well: npm can rewrite dependencies of linked
packages, so the kit restores its own locked versions before the next build.

Document-kit is deliberately outside PAtool's npm workspaces. Its separate
toolchain stays pinned, and `npm test` does not run the kit's full engine test
suites. The first preparation needs access to the npm registry. Subsequent
unchanged builds reuse the prepared dependency.

To build the dependency directly, including before running an app workspace
command without a root lifecycle hook:

```bash
npm run dependencies:build
```

The root lockfile records the application's dependency link and runtime
dependencies. The submodule's own lockfile records its build tools. Both remain
under version control in their respective repositories.

## Validation

```bash
npm run typecheck
npm test
npm run build:pages
npx playwright install chromium
npm run test:report-docx
npm run test:reports
npm run test:shared-maps
```

The report integration tests inspect generated Word XML and figure media. The
browser check exercises the export through the built static app with complete,
partially available, and unavailable basemaps. The shared-map check covers the
interactive map's light/dark offline fallback and actual PNG downloads. The pull-request
workflow initializes the exact submodule commits and runs these checks without
deploying the PR. The existing Pages workflow still publishes changes on `main`.
The configuration audit also prints real PDFs and uses Poppler's `pdfinfo` and
`pdftotext` commands; install `poppler-utils` on Linux before running it locally.
See [report validation](report-validation.md) for the report families, edge cases,
and remaining input requirements covered by these checks.

## Updating document-kit

Make and test shared changes in the document-kit repository first. Its own
`AGENTS.md` requires `npm run check` for kit changes. Once the desired commit is
available upstream, select it explicitly in PAtool:

```bash
git -C vendor/document-kit fetch origin
git -C vendor/document-kit checkout <reviewed-commit>
npm install
npm run typecheck
npm test
npm run build:pages
npm run test:report-docx
git add vendor/document-kit package-lock.json
```

Commit the updated pointer and any lockfile change in a PAtool pull request.
Do not use `git submodule update --remote` in CI: it would build a different
dependency revision from the one reviewed with PAtool. To return to the revision
already recorded in the current PAtool commit, run
`git submodule update --init --recursive`.

If dependency preparation fails, inspect the pinned kit directly:

```bash
npm --prefix vendor/document-kit ci --include=dev
npm --prefix vendor/document-kit run build
```
