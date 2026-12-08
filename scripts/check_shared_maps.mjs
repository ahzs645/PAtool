/**
 * Focused production smoke for PAtool's shared toolkit map and PNG capture.
 * No basemap service is contacted: the real WebGL map must retain its sensor
 * layer on the tile-free light and dark fallbacks, including downloaded PNGs.
 *
 * Usage: npm run build:pages && node scripts/check_shared_maps.mjs
 * Optional: PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = resolve(ROOT, "app/dist");
const ARTIFACT_DIR = resolve(ROOT, process.env.PATOOL_SHARED_MAPS_ARTIFACT_DIR ?? "tmp/shared-maps-smoke");
const PROJECT_PATH = "/PAtool/";
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".wasm": "application/wasm" };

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
      response.writeHead(200, { "Content-Type": MIME[extname(path)] ?? "application/octet-stream", "Cache-Control": "no-store" }).end(bytes);
    } catch (error) {
      if (!response.headersSent) response.writeHead(error.code === "ENOENT" ? 404 : 500);
      response.end();
    }
  });
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

async function waitForMap(page, theme) {
  await page.locator(`.geo-toolkit.patool-map[data-theme="${theme}"] canvas.maplibregl-canvas`).waitFor({ state: "visible" });
  await page.waitForFunction(() => {
    const workspace = document.querySelector(".geo-toolkit.patool-map");
    const csv = [...document.querySelectorAll("button")].find((button) => button.textContent.trim() === "CSV (filtered sensors)");
    return workspace && !workspace.querySelector('[role="status"][aria-label="Loading map data"]') && csv && !csv.disabled;
  }, null, { timeout: 30_000 });
  // Exercise the toolkit's control and let its documented 300 ms transition
  // finish; this also gives the sensor source worker time to draw its frame.
  await page.getByRole("button", { name: "Zoom out", exact: true }).click();
  await page.waitForTimeout(400);
}

async function inspectSnapshot(page, bytes, background) {
  return page.evaluate(async ({ encoded, expected }) => {
    const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    image.close();
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let backgroundPixels = 0;
    let otherOpaquePixels = 0;
    let opaquePixels = 0;
    for (let offset = 0; offset < pixels.length; offset += 4) {
      if (pixels[offset + 3] < 250) continue;
      opaquePixels += 1;
      if (expected.every((channel, index) => Math.abs(channel - pixels[offset + index]) <= 3)) backgroundPixels += 1;
      else otherOpaquePixels += 1;
    }
    const totalPixels = canvas.width * canvas.height;
    return { width: canvas.width, height: canvas.height, backgroundPixels, otherOpaquePixels, opaquePixels, totalPixels };
  }, { encoded: bytes.toString("base64"), expected: background });
}

async function main() {
  await mkdir(ARTIFACT_DIR, { recursive: true });
  const { server, origin } = await startServer();
  const errors = [];
  const failedAssets = [];
  const blockedUrls = new Set();
  const snapshots = [];
  let browser;
  let page;
  try {
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
      // Real software WebGL, so the same MapLibre renderer runs on CI hosts
      // without a GPU. No map/canvas/runtime API is mocked.
      args: ["--no-sandbox", "--disable-dev-shm-usage", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    });
    const context = await browser.newContext({ acceptDownloads: true, serviceWorkers: "block", colorScheme: "light", viewport: { width: 1440, height: 1000 } });
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.protocol === "data:" || url.protocol === "blob:" || url.origin === origin) return route.continue();
      blockedUrls.add(url.toString());
      return route.abort("blockedbyclient");
    });
    page = await context.newPage();
    page.setDefaultTimeout(30_000);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("response", (response) => {
      if (response.url().startsWith(`${origin}${PROJECT_PATH}`) && response.status() >= 400) failedAssets.push(`${response.status()} ${response.url()}`);
    });
    await page.goto(`${origin}${PROJECT_PATH}#/map`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Markers", exact: true }).click();
    await page.getByLabel("Show markers", { exact: true }).check();
    for (const [theme, background] of [["light", [230, 235, 242]], ["dark", [11, 11, 11]]]) {
      if (theme === "dark") await page.getByRole("button", { name: "Switch to dark mode", exact: true }).click();
      await waitForMap(page, theme);
      assert.equal(await page.locator("html").getAttribute("data-theme"), theme, "The app and map themes diverged");
      const [download] = await Promise.all([
        page.waitForEvent("download", { timeout: 30_000 }),
        page.getByRole("button", { name: "PNG snapshot", exact: true }).click(),
      ]);
      assert.equal(await download.failure(), null, `${theme} map download failed`);
      assert.equal(extname(download.suggestedFilename()), ".png");
      const file = resolve(ARTIFACT_DIR, `map-${theme}.png`);
      await download.saveAs(file);
      const bytes = await readFile(file);
      assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], "Snapshot is not a PNG");
      const pixels = await inspectSnapshot(page, bytes, background);
      assert.ok(pixels.width >= 300 && pixels.height >= 300, `${theme} map canvas has collapsed`);
      assert.ok(pixels.opaquePixels / pixels.totalPixels > 0.95, `${theme} snapshot is a cleared WebGL buffer`);
      assert.ok(pixels.backgroundPixels / pixels.totalPixels > 0.6, `${theme} fallback background was not rendered`);
      assert.ok(pixels.otherOpaquePixels > 20, `${theme} snapshot lost its sensor layer`);
      snapshots.push({ theme, bytes: bytes.length, ...pixels });
      await page.screenshot({ path: resolve(ARTIFACT_DIR, `page-${theme}.png`), fullPage: false });
    }
    assert.ok([...blockedUrls].some((url) => url.includes("positron-gl-style/style.json")), "The light fallback was not exercised");
    assert.ok([...blockedUrls].some((url) => url.includes("dark-matter-gl-style/style.json")), "The dark fallback was not exercised");
    assert.deepEqual(errors, [], "The toolkit map produced browser errors");
    assert.deepEqual(failedAssets, [], "The production app failed to load its own assets");
    await writeFile(resolve(ARTIFACT_DIR, "result.json"), `${JSON.stringify({ route: "/map", projectSubpath: PROJECT_PATH, snapshots, externalRequestsBlocked: [...blockedUrls].sort(), browserErrors: errors }, null, 2)}\n`);
    console.log("Shared map passed: offline light/dark toolkit map, sensor layers, zoom controls and real PNG downloads.");
    console.log(`Map snapshots and browser evidence: ${ARTIFACT_DIR}`);
  } catch (error) {
    if (page && !page.isClosed()) {
      await page.screenshot({ path: resolve(ARTIFACT_DIR, "failure.png"), fullPage: false }).catch(() => {});
      await writeFile(resolve(ARTIFACT_DIR, "failure.txt"), `${error.stack ?? error}\n\n${errors.join("\n")}\n\n${await page.locator("body").innerText().catch(() => "")}`).catch(() => {});
    }
    throw error;
  } finally {
    try {
      await browser?.close();
    } finally {
      server.closeAllConnections();
      await new Promise((resolveClose) => server.close(resolveClose));
    }
  }
}

await main();
