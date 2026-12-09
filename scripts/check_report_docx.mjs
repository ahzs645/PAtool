/**
 * Exercise the production Report Builder without any external network access.
 *
 * The browser downloads its real JSON package, printable HTML and DOCX. The
 * existing HTML writer supplies the content/count expectations for the Word
 * file, so a migration cannot silently drop tables, captions or figures. Map
 * exports cover unavailable, complete and partial basemaps using local tiles.
 *
 * Usage: npm run build:pages && npm run test:report-docx
 * Optional: PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium
 * Artifacts: tmp/report-docx-smoke (or PATOOL_REPORT_DOCX_ARTIFACT_DIR).
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

// fflate is an app test dependency; resolve it there even without npm hoisting.
const { unzipSync, strFromU8 } = createRequire(new URL("../app/package.json", import.meta.url))("fflate");
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = resolve(ROOT, "app/dist");
const ARTIFACT_DIR = resolve(ROOT, process.env.PATOOL_REPORT_DOCX_ARTIFACT_DIR ?? "tmp/report-docx-smoke");
const PROJECT_PATH = "/PAtool/";
const DOCX_CHUNK = /\/reportDocumentKit-[^/]+\.js(?:\?|$)/;
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
};

async function startServer() {
  await access(resolve(DIST, "index.html")).catch(() => {
    throw new Error("Missing production app. Run npm run build:pages before this smoke check.");
  });
  const server = createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, "http://127.0.0.1").pathname);
      if (!pathname.startsWith(PROJECT_PATH)) {
        response.writeHead(404).end();
        return;
      }
      const path = resolve(DIST, pathname.slice(PROJECT_PATH.length) || "index.html");
      if (!path.startsWith(`${DIST}${sep}`)) {
        response.writeHead(403).end();
        return;
      }
      const bytes = await readFile(path);
      response.writeHead(200, {
        "Content-Type": MIME[extname(path)] ?? "application/octet-stream",
        "Cache-Control": "no-store",
      }).end(bytes);
    } catch (error) {
      response.writeHead(error.code === "ENOENT" ? 404 : 500).end();
    }
  });
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

async function downloadFromButton(page, label, outputName) {
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 60_000 }),
    page.getByRole("button", { name: label, exact: true }).click(),
  ]);
  assert.equal(await download.failure(), null, `${label} download failed`);
  assert.equal(extname(download.suggestedFilename()), extname(outputName), `${label} returned the wrong file type`);
  const path = resolve(ARTIFACT_DIR, outputName);
  await download.saveAs(path);
  return readFile(path);
}

async function inspectDocuments(page, html, entries) {
  for (const path of ["[Content_Types].xml", "word/document.xml", "word/_rels/document.xml.rels", "docProps/core.xml"]) {
    assert.ok(entries[path]?.length, `DOCX is missing ${path}`);
  }
  return page.evaluate(({ html, documentXml, relationshipsXml, coreXml }) => {
    const parseXml = (xml) => {
      const parsed = new DOMParser().parseFromString(xml, "application/xml");
      const problem = parsed.querySelector("parsererror");
      if (problem) throw new Error(`Malformed DOCX XML: ${problem.textContent}`);
      return parsed;
    };
    const normalize = (text) => (text ?? "").replace(/\s+/g, " ").trim();
    const wordNs = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    const drawingNs = "http://schemas.openxmlformats.org/drawingml/2006/main";
    const pictureNs = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
    const officeRelNs = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    const packageRelNs = "http://schemas.openxmlformats.org/package/2006/relationships";
    const dcNs = "http://purl.org/dc/elements/1.1/";
    const print = new DOMParser().parseFromString(html, "text/html");
    const word = parseXml(documentXml);
    const relationships = parseXml(relationshipsXml);
    const core = parseXml(coreXml);
    const main = print.querySelector("main");
    if (!main) throw new Error("Printable HTML has no report body");
    const expectedText = [...main.querySelectorAll("h1, h2, p, li, th, td, figcaption")]
      .map((node) => normalize(node.textContent)).filter(Boolean);
    const actualText = normalize([...word.getElementsByTagNameNS(wordNs, "t")].map((node) => node.textContent).join(" "));
    const imageRelationships = [...relationships.getElementsByTagNameNS(packageRelNs, "Relationship")]
      .filter((node) => node.getAttribute("Type")?.endsWith("/image"))
      .map((node) => ({ id: node.getAttribute("Id"), target: node.getAttribute("Target"), mode: node.getAttribute("TargetMode") }));
    return {
      expectedTextCount: expectedText.length,
      missingText: expectedText.filter((text) => !actualText.includes(text)),
      expectedTableCount: main.querySelectorAll("table").length,
      tableCount: word.getElementsByTagNameNS(wordNs, "tbl").length,
      expectedFigureCount: main.querySelectorAll("figure").length,
      figureCount: word.getElementsByTagNameNS(wordNs, "drawing").length,
      expectedAlt: [...main.querySelectorAll(".figure-art")].map((node) => node.getAttribute("aria-label")),
      alt: [...word.getElementsByTagNameNS(pictureNs, "docPr")].map((node) => node.getAttribute("descr")),
      embeddedImages: [...word.getElementsByTagNameNS(drawingNs, "blip")].map((node) => node.getAttributeNS(officeRelNs, "embed")),
      imageRelationships,
      title: core.getElementsByTagNameNS(dcNs, "title")[0]?.textContent,
      author: core.getElementsByTagNameNS(dcNs, "creator")[0]?.textContent,
    };
  }, {
    html,
    documentXml: strFromU8(entries["word/document.xml"]),
    relationshipsXml: strFromU8(entries["word/_rels/document.xml.rels"]),
    coreXml: strFromU8(entries["docProps/core.xml"]),
  });
}

async function inspectSensorMap(page, html) {
  return page.evaluate((source) => {
    const print = new DOMParser().parseFromString(source, "text/html");
    const figures = [...print.querySelectorAll("main figure")];
    const index = figures.findIndex((figure) => figure.querySelector("figcaption")?.textContent.startsWith("Sensor location map."));
    if (index < 0) throw new Error("The report is missing its sensor location map");
    const figure = figures[index];
    return {
      index,
      caption: figure.querySelector("figcaption").textContent,
      basemapDataUrl: figure.querySelector("svg image")?.getAttribute("href") ?? null,
    };
  }, html);
}

function assertContentParity(report, reportPackage) {
  assert.deepEqual(report.missingText, [], "Word export lost text from the printable report");
  assert.ok(report.expectedTextCount > 30, "Too little report content was exercised");
  assert.ok(report.expectedTableCount > 0, "The printable report has no tables to compare");
  assert.equal(report.tableCount, report.expectedTableCount, "Word export changed the number of tables");
  assert.equal(report.expectedFigureCount, reportPackage.plan.figures.length, "The printable report omitted planned figures");
  assert.equal(report.figureCount, report.expectedFigureCount, "Word export lost figures");
  assert.deepEqual(report.alt, report.expectedAlt, "Word export changed figure descriptions or ordering");
  assert.equal(report.title, reportPackage.plan.title, "Word document title differs from the report package");
  assert.equal(report.author, "PAtool", "Word export lost PAtool authorship");
}

function mapPng(entries, report, figureIndex) {
  const imageId = report.embeddedImages[figureIndex];
  const relationship = report.imageRelationships.find((image) => image.id === imageId);
  assert.ok(relationship, "The Word map has no embedded image relationship");
  const bytes = entries[`word/${relationship.target}`];
  assert.ok(bytes?.length, "The Word map has no embedded PNG");
  return Buffer.from(bytes);
}

async function fixturePixels(page, encoded) {
  return page.evaluate(async (source) => {
    const bytes = Uint8Array.from(atob(source), (char) => char.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let green = 0;
    for (let offset = 0; offset < data.length; offset += 4) {
      if (data[offset + 1] > data[offset] + 50 && data[offset + 1] > data[offset + 2] + 40) green += 1;
    }
    image.close();
    return green;
  }, encoded);
}

async function main() {
  await mkdir(ARTIFACT_DIR, { recursive: true });
  const { server, origin } = await startServer();
  const errors = [];
  const requests = [];
  const blockedExternal = new Set();
  const failedAssets = [];
  let tileMode = "offline";
  let fixtureTile;
  let tileCounts = { attempted: 0, fulfilled: 0, rejected: 0 };
  let browser;
  let page;
  try {
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
      // Report maps use Canvas2D; unlike interactive maps, exports must also
      // work on devices where WebGL is disabled or unavailable.
      args: ["--disable-dev-shm-usage", "--no-sandbox", "--disable-webgl"],
    });
    let context;
    const openReport = async () => {
      // A new context isolates each tile scenario from Chromium's decoded-image
      // reuse; real report HTML and DOCX still share a context within the case.
      await context?.close();
      context = await browser.newContext({ acceptDownloads: true, serviceWorkers: "block", viewport: { width: 1440, height: 1000 } });
      await context.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.protocol === "data:" || url.protocol === "blob:" || url.origin === origin) return route.continue();
        if (url.hostname === "tile.openstreetmap.org" && url.pathname.endsWith(".png")) {
          tileCounts.attempted += 1;
          const coordinates = url.pathname.split("/").slice(-2).map((part) => Number.parseInt(part, 10));
          const provideTile = tileMode === "complete" || (tileMode === "partial" && (coordinates[0] + coordinates[1]) % 2 === 0);
          if (provideTile) {
            tileCounts.fulfilled += 1;
            return route.fulfill({
              status: 200,
              contentType: "image/png",
              headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" },
              body: fixtureTile,
            });
          }
          tileCounts.rejected += 1;
        }
        blockedExternal.add(url.origin);
        return route.abort("blockedbyclient");
      });
      page = await context.newPage();
      page.setDefaultTimeout(30_000);
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("request", (request) => requests.push(request.url()));
      page.on("response", (response) => {
        if (response.url().startsWith(`${origin}${PROJECT_PATH}`) && response.status() >= 400) {
          failedAssets.push(`${response.status()} ${response.url()}`);
        }
      });
      await page.goto(`${origin}${PROJECT_PATH}#/reports`, { waitUntil: "domcontentloaded" });
      await page.getByRole("heading", { name: "PurpleAir summary report maker", exact: true }).waitFor();
      await page.getByLabel("Community", { exact: true }).fill("Offline & Export Test");
      await page.getByLabel("Title", { exact: true }).fill("Air quality <DOCX> & browser validation");
      await page.waitForFunction(() => [...document.querySelectorAll("button")]
        .some((button) => button.textContent.trim() === "Export DOCX" && !button.disabled), null, { timeout: 45_000 });
      // Simulate a popup blocker, not a writer: the app must still download its
      // complete printable report using the existing HTML fallback.
      await page.evaluate(() => { window.open = () => null; });
    };
    await openReport();
    assert.ok(!requests.some((url) => DOCX_CHUNK.test(url)), "The Word writer loaded before export was requested");
    assert.equal(await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      return canvas.getContext("webgl2") === null && canvas.getContext("webgl") === null;
    }), true, "Report export smoke must exercise the environment without WebGL");
    // A deliberately distinctive, deterministic tile; it never leaves this
    // test. Canvas creates real PNG bytes without an additional image library.
    fixtureTile = Buffer.from(await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 256;
      canvas.height = 256;
      const context = canvas.getContext("2d");
      context.fillStyle = "#40c050";
      context.fillRect(0, 0, 256, 256);
      context.strokeStyle = "#165254";
      context.lineWidth = 4;
      context.strokeRect(2, 2, 252, 252);
      context.beginPath();
      context.moveTo(0, 0);
      context.lineTo(256, 256);
      context.stroke();
      return canvas.toDataURL("image/png").split(",")[1];
    }), "base64");

    const reportPackage = JSON.parse((await downloadFromButton(page, "Export package", "report-package.json")).toString("utf8"));
    assert.ok(reportPackage.plan.sensors.length > 0, "The report has no selected sensors");
    assert.ok(reportPackage.summary.sensorMetrics.length > 0, "The report has no calculated sensor metrics");
    assert.equal(reportPackage.plan.title, "Air quality <DOCX> & browser validation");

    const html = (await downloadFromButton(page, "Open PDF print view", "report-print.html")).toString("utf8");
    assert.ok(!requests.some((url) => DOCX_CHUNK.test(url)), "Printable HTML unnecessarily loaded the Word writer");
    const offlineMap = await inspectSensorMap(page, html);
    assert.ok(offlineMap.caption.includes("Basemap unavailable; displaying the coordinate plot."), "The offline map does not disclose its coordinate fallback");
    assert.equal(offlineMap.basemapDataUrl, null, "Offline export replaced the coordinate plot with an empty tile mosaic");

    const requestsBeforeDocx = requests.length;
    const bytes = await downloadFromButton(page, "Export DOCX", "report.docx");
    const docxRequests = requests.slice(requestsBeforeDocx);
    assert.ok(docxRequests.some((url) => DOCX_CHUNK.test(url)), "DOCX did not load the document-kit adapter");
    assert.ok(!docxRequests.some((url) => /\.(?:ttf|otf|woff2?)(?:\?|$)|\/(?:layout|ream|pdf-preview|pdf-attachments)[-.]/i.test(url)),
      "Word export unexpectedly loaded PDF layout or font assets");
    assert.ok(bytes.length > 1000, "Word export produced an empty or truncated file");
    const entries = unzipSync(bytes);
    const contentTypes = strFromU8(entries["[Content_Types].xml"] ?? new Uint8Array());
    assert.ok(contentTypes.includes("application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"), "Export is not a Word document");
    assert.ok(contentTypes.includes("image/png"), "Word export has no PNG content type");
    const report = await inspectDocuments(page, html, entries);
    assertContentParity(report, reportPackage);
    const imagesById = new Map(report.imageRelationships.map((image) => [image.id, image]));
    assert.equal(report.embeddedImages.length, report.figureCount, "Some Word figures have no embedded picture");
    for (const id of report.embeddedImages) assert.ok(imagesById.has(id), `Picture ${id} has no relationship`);
    const imageSizes = [];
    for (const image of report.imageRelationships) {
      assert.notEqual(image.mode, "External", "Word export linked an external image");
      assert.match(image.target, /^media\/[^/]+\.png$/i, "Word export used a non-PNG picture");
      const png = entries[`word/${image.target}`];
      assert.ok(png?.length > 100, `Embedded image ${image.target} is missing or truncated`);
      assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], `Invalid PNG: ${image.target}`);
      const dimensions = await page.evaluate(async (encoded) => {
        const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
        const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
        const dimensions = { width: image.width, height: image.height };
        image.close();
        return dimensions;
      }, Buffer.from(png).toString("base64"));
      assert.ok(dimensions.width > 0 && dimensions.height > 0, `Embedded image ${image.target} has no pixels`);
      imageSizes.push({ path: image.target, bytes: png.length, ...dimensions });
    }
    assert.ok(tileCounts.attempted > 0 && tileCounts.fulfilled === 0, "Offline case did not exercise failed tile loading");
    const offlinePng = mapPng(entries, report, offlineMap.index);
    const basemapCases = [{ mode: "offline", caption: offlineMap.caption, tiles: { ...tileCounts } }];
    console.log("Report map passed: unavailable basemap retains the coordinate plot.");
    for (const mode of ["complete", "partial"]) {
      tileMode = mode;
      tileCounts = { attempted: 0, fulfilled: 0, rejected: 0 };
      await openReport();
      const mapHtml = (await downloadFromButton(page, "Open PDF print view", `report-${mode}.html`)).toString("utf8");
      const map = await inspectSensorMap(page, mapHtml);
      assert.match(map.basemapDataUrl ?? "", /^data:image\/png;base64,/, `${mode} basemap was not embedded in the report`);
      assert.ok(!map.caption.includes("Basemap unavailable"), `${mode} basemap incorrectly used the offline caption`);
      if (mode === "partial") assert.match(map.caption, /partial|incomplete/i, "Partial tile loading was not disclosed");
      else assert.ok(!/partial|incomplete/i.test(map.caption), "Complete tile loading was reported as partial");
      const mapBytes = await downloadFromButton(page, "Export DOCX", `report-${mode}.docx`);
      const mapEntries = unzipSync(mapBytes);
      const mapReport = await inspectDocuments(page, mapHtml, mapEntries);
      assertContentParity(mapReport, reportPackage);
      const renderedMap = mapPng(mapEntries, mapReport, map.index);
      assert.notDeepEqual(renderedMap, offlinePng, `${mode} Word export reused the offline map`);
      const greenPixels = await fixturePixels(page, renderedMap.toString("base64"));
      assert.ok(greenPixels > 1000, `${mode} Word export did not render the fixture tiles`);
      assert.ok(tileCounts.fulfilled > 0, `${mode} case did not load any fixture tiles`);
      if (mode === "complete") assert.equal(tileCounts.rejected, 0, "Complete case rejected some tiles");
      else assert.ok(tileCounts.rejected > 0, "Partial case did not exercise unavailable tiles");
      basemapCases.push({ mode, caption: map.caption, tiles: { ...tileCounts }, fixturePixels: greenPixels, docxBytes: mapBytes.length });
      console.log(`Report map passed: ${mode} fixture tiles (${tileCounts.fulfilled} loaded, ${tileCounts.rejected} rejected).`);
    }
    assert.deepEqual(errors, [], "The report export produced browser errors");
    assert.deepEqual(failedAssets, [], "The production app failed to load its own assets");
    await page.screenshot({ path: resolve(ARTIFACT_DIR, "report-builder.png"), fullPage: false });
    const result = {
      textChecks: report.expectedTextCount,
      tables: report.tableCount,
      figures: report.figureCount,
      embeddedPngs: imageSizes,
      docxBytes: bytes.length,
      lazyWordAdapter: true,
      webglDisabled: true,
      projectSubpath: PROJECT_PATH,
      externalRequestsBlocked: [...blockedExternal].sort(),
      browserErrors: errors,
      basemapCases,
    };
    await writeFile(resolve(ARTIFACT_DIR, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
    console.log(`Report export passed: ${report.expectedTextCount} text checks, ${report.tableCount} tables, ${report.figureCount} figures, ${bytes.length} DOCX bytes.`);
    console.log("Report basemaps passed: unavailable coordinate fallback, complete fixture tiles, partial fixture tiles.");
    console.log(`JSON, HTML, DOCX and browser evidence: ${ARTIFACT_DIR}`);
  } catch (error) {
    if (page && !page.isClosed()) {
      await page.screenshot({ path: resolve(ARTIFACT_DIR, "failure.png"), fullPage: false }).catch(() => {});
      const status = await page.locator("body").innerText().catch(() => "");
      await writeFile(resolve(ARTIFACT_DIR, "failure.txt"), `${error.stack ?? error}\n\nBrowser errors:\n${errors.join("\n")}\n\n${status}`).catch(() => {});
    }
    throw error;
  } finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise((resolveClose) => server.close(resolveClose));
  }
}

await main();
