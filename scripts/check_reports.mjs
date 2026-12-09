/**
 * Report Builder option/output audit against the built app. Uses four real
 * inventory records and the real sample series to keep the option matrix
 * bounded; no writer or analytical result is mocked. External requests are
 * blocked. A separate 51-sensor fixture checks the report-size guard. Narrow
 * EPA and SENTINEL checks verify actual browser downloads from built-in data.
 *
 * npm run build:pages
 * PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/tmp/chromium FONTCONFIG_PATH=/tmp/fonts node scripts/check_reports.mjs
 * Requires pdfinfo and pdftotext for the actual popup/PDF checks.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { chromium } from "playwright";

const run = promisify(execFile);
const { unzipSync, strFromU8 } = createRequire(new URL("../app/package.json", import.meta.url))("fflate");
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = resolve(ROOT, "app/dist");
const OUTPUT = resolve(ROOT, process.env.PATOOL_REPORT_AUDIT_DIR ?? "tmp/report-audit");
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png" };
const normalize = (value) => value.replace(/\s+/g, " ").trim();

async function serve() {
  const server = createServer(async (request, response) => {
    try {
      const name = decodeURIComponent(new URL(request.url, "http://localhost").pathname).replace(/^\/PAtool\//, "");
      const artifact = name.startsWith("__audit__/");
      const base = artifact ? OUTPUT : DIST;
      const file = resolve(base, artifact ? name.slice("__audit__/".length) : name || "index.html");
      if (!file.startsWith(`${base}${sep}`)) return response.writeHead(404).end();
      const bytes = await readFile(file);
      response.writeHead(200, { "Content-Type": MIME[extname(file)] ?? "application/octet-stream", "Cache-Control": "no-store" }).end(bytes);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise((accept) => server.listen(0, "127.0.0.1", accept));
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

async function saveDownload(page, label, file) {
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 60_000 }),
    page.getByRole("button", { name: label, exact: true }).click(),
  ]);
  assert.equal(await download.failure(), null);
  assert.equal(extname(download.suggestedFilename()), extname(file), "The browser download should have the expected file extension");
  await download.saveAs(resolve(OUTPUT, file));
  return readFile(resolve(OUTPUT, file));
}

async function settle(page) {
  await page.waitForTimeout(100);
  await page.waitForFunction(() => {
    const article = [...document.querySelectorAll("article")].find((node) => node.querySelector("span")?.textContent === "Loaded series");
    const parts = article?.querySelector("strong")?.textContent.split("/").map(Number);
    const status = [...document.querySelectorAll('[role="alert"], [role="status"]')].map((node) => node.textContent).join(" ");
    return (parts && parts[0] === parts[1]) || /could not load|load errors|invalid|start.*(?:before|after)|at most|limit|maximum|select no more than/i.test(status);
  }, null, { timeout: 30_000 });
}

async function controls(page, values) {
  for (const [label, value] of Object.entries(values)) {
    // A select inside a wrapping label contributes option text to some
    // browsers' label query. Match the visible field caption explicitly.
    const control = page.locator("label").filter({ has: page.getByText(label, { exact: true }) }).locator("input,select").first();
    if (typeof value === "boolean") await control.setChecked(value);
    else if (await control.evaluate((element) => element.tagName === "SELECT")) await control.selectOption(value);
    else await control.fill(value);
  }
  await settle(page);
}

async function state(page) {
  return page.evaluate(() => ({
    stats: Object.fromEntries([...document.querySelectorAll("article")].filter((node) => node.querySelector("span") && node.querySelector("strong")).map((node) => [node.querySelector("span").textContent, node.querySelector("strong").textContent])),
    exports: Object.fromEntries([...document.querySelectorAll("button")].filter((button) => /^(Export package|Export DOCX|Open PDF print view)$/.test(button.textContent.trim())).map((button) => [button.textContent.trim(), !button.disabled])),
    text: document.body.innerText,
  }));
}

async function main() {
  await mkdir(OUTPUT, { recursive: true });
  const inventory = JSON.parse(await readFile(resolve(ROOT, "shared/src/generated/example_pas.collection.json"), "utf8"));
  const series = JSON.parse(await readFile(resolve(ROOT, "shared/src/generated/example_pat.series.json"), "utf8"));
  const seen = new Set();
  const sensors = inventory.records.filter((sensor) => {
    const key = `${sensor.latitude},${sensor.longitude}`;
    if (sensor.locationType === "inside" || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const results = { sourceInventoryCount: inventory.records.length, testSensors: sensors.slice(0, 4).map(({ id, label }) => ({ id, label })), checks: [], cases: [], browserErrors: [], pdfs: [] };
  const check = (name, pass, details = null) => {
    results.checks.push({ name, pass: Boolean(pass), details });
    if (!pass) console.error(`FAIL: ${name}${details ? ` — ${JSON.stringify(details)}` : ""}`);
  };
  const { server, origin } = await serve();
  let browser;
  let page;
  let context;
  let failSeries = false;
  const open = async (count = 4, shortSeries = false) => {
    await context?.close();
    context = await browser.newContext({ acceptDownloads: true, serviceWorkers: "block", viewport: { width: 1440, height: 1000 } });
    await context.addInitScript(() => {
      const originalPrint = window.print.bind(window);
      window.__reportPrintCalls = 0;
      window.print = (...args) => {
        window.__reportPrintCalls += 1;
        return originalPrint(...args);
      };
    });
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/data/example_pas.collection.json")) return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...inventory, records: sensors.slice(0, count) }) });
      if (failSeries && url.pathname.endsWith("/data/example_pat.series.json")) return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Audit fixture: temporarily unavailable" }) });
      if (shortSeries && url.pathname.endsWith("/data/example_pat.series.json")) return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...series, points: series.points.slice(0, 120) }) });
      if (url.origin === origin || url.protocol === "blob:" || url.protocol === "data:") return route.continue();
      return route.abort("blockedbyclient");
    });
    context.on("page", (openedPage) => openedPage.on("pageerror", (error) => results.browserErrors.push(error.message)));
    page = await context.newPage();
    page.setDefaultTimeout(30_000);
    await page.goto(`${origin}/PAtool/#/reports`, { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "PurpleAir summary report maker", exact: true }).waitFor();
    await controls(page, { Community: "Audit & Community", Title: "Air quality report: <audit> & options" });
  };
  const readPackage = async (id) => {
    const bytes = await saveDownload(page, "Export package", `${id}.json`);
    const value = JSON.parse(bytes.toString("utf8"));
    results.cases.push({ id, sensors: value.plan.sensors.length, period: value.plan.period, options: value.plan.options, validHours: value.summary.sensorMetrics.map((metric) => metric.validHourlyCount), findings: value.summary.findings, missingRequiredInputs: value.blueprint.missingRequiredInputs, readyFigures: value.summary.figureReadiness.filter((figure) => figure.ready).map((figure) => figure.figureId) });
    return value;
  };
  const fallbackHtml = async (id) => {
    await page.evaluate(() => { window.__savedOpen = window.open; window.open = () => null; });
    try {
      return (await saveDownload(page, "Open PDF print view", `${id}.html`)).toString("utf8");
    } finally { await page.evaluate(() => { window.open = window.__savedOpen; }); }
  };
  const word = async (id, html, value) => {
    const bytes = await saveDownload(page, "Export DOCX", `${id}.docx`);
    const entries = unzipSync(bytes);
    const details = await page.evaluate(({ html, xml, core }) => {
      const normalize = (text) => (text ?? "").replace(/\s+/g, " ").trim();
      const dom = new DOMParser().parseFromString(html, "text/html");
      const word = new DOMParser().parseFromString(xml, "application/xml");
      const metadata = new DOMParser().parseFromString(core, "application/xml");
      const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
      const text = normalize([...word.getElementsByTagNameNS(ns, "t")].map((node) => node.textContent).join(" "));
      const expected = [...dom.querySelectorAll("main h1, main h2, main p, main li, main th, main td, main figcaption")].map((node) => normalize(node.textContent)).filter(Boolean);
      return { malformed: Boolean(word.querySelector("parsererror")), missing: expected.filter((item) => !text.includes(item)), checks: expected.length, tables: word.getElementsByTagNameNS(ns, "tbl").length, expectedTables: dom.querySelectorAll("main table").length, figures: word.getElementsByTagNameNS(ns, "drawing").length, expectedFigures: dom.querySelectorAll("main figure").length, title: metadata.getElementsByTagNameNS("http://purl.org/dc/elements/1.1/", "title")[0]?.textContent };
    }, { html, xml: strFromU8(entries["word/document.xml"]), core: strFromU8(entries["docProps/core.xml"]) });
    check(`${id}: DOCX/HTML text parity`, !details.malformed && details.missing.length === 0, details);
    check(`${id}: DOCX tables/figures/title`, details.tables === details.expectedTables && details.figures === details.expectedFigures && details.title === value.plan.title, details);
    return details;
  };
  const popupPdf = async (id, value) => {
    const pending = context.waitForEvent("page");
    await page.getByRole("button", { name: "Open PDF print view", exact: true }).click();
    const popup = await pending;
    await popup.waitForFunction(() => Boolean(document.querySelector("main h1")?.textContent), null, { timeout: 30_000 });
    await popup.waitForFunction(() => window.__reportPrintCalls > 0, null, { timeout: 15_000 }).catch(() => {});
    const calls = await popup.evaluate(() => window.__reportPrintCalls ?? 0);
    check(`${id}: native popup print invoked once`, calls === 1, { calls });
    check(`${id}: PDF success status visible`, (await state(page)).text.includes("PDF print view opened."));
    const html = await popup.content();
    await writeFile(resolve(OUTPUT, `${id}.html`), html);
    await popup.emulateMedia({ media: "print" });
    await popup.setViewportSize({ width: 692, height: 1000 });
    const overflow = await popup.evaluate(() => ({ width: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth }));
    check(`${id}: printable content fits paper width`, overflow.scrollWidth <= overflow.width + 2, overflow);
    const path = resolve(OUTPUT, `${id}.pdf`);
    await popup.pdf({ path, format: "Letter", printBackground: true, preferCSSPageSize: true });
    await popup.close();
    const { stdout: info } = await run("pdfinfo", [path]);
    const { stdout: text } = await run("pdftotext", [path, "-"], { maxBuffer: 8 * 1024 * 1024 });
    const pages = Number(info.match(/^Pages:\s+(\d+)/m)?.[1]);
    await writeFile(resolve(OUTPUT, `${id}.txt`), text);
    const headings = ["Executive Summary", "1 Introduction", "2 Data Collection and Sensor Locations", "3 Temporal Variability", "4 Spatial Variability", "5 Conclusions and Recommendations", "A Appendix"];
    const missingHeadings = headings.filter((heading) => !normalize(text).includes(heading));
    check(`${id}: actual PDF contains title and all sections`, normalize(text).includes(normalize(value.plan.title)) && missingHeadings.length === 0, { pages, missingHeadings });
    const perPage = text.split("\f").slice(0, pages).map((pageText) => normalize(pageText).length);
    check(`${id}: actual PDF has no blank pages`, perPage.every((length) => length > 5), { pages, perPage });
    results.pdfs.push({ id, path, pages, perPage, printCalls: calls, overflow });
    return html;
  };
  const scenario = async (name, action) => {
    console.log(`Checking ${name}...`);
    try { await action(); }
    catch (error) { check(`${name}: completed`, false, { error: error.message }); }
    await writeFile(resolve(OUTPUT, "result.json"), `${JSON.stringify(results, null, 2)}\n`);
  };
  try {
    browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-webgl"] });
    await open();
    await writeFile(resolve(OUTPUT, "ui-controls.json"), JSON.stringify(await page.locator("label").evaluateAll((labels) => labels.map((label) => ({ label: label.innerText.trim(), type: label.querySelector("input,select")?.type })).filter((row) => row.type)), null, 2));
    await scenario("default outputs and normal popup", async () => {
      const value = await readPackage("default");
      check("Default uses all four bounded fixture sensors", value.plan.sensors.length === 4);
      check("JSON package success status visible", (await state(page)).text.includes("Report package downloaded."));
      const html = await popupPdf("default", value);
      check("Static fixture provenance is included in report output", /\b(?:demo|fixture|synthetic)\b/i.test(html));
      await word("default", html, value);
      check("DOCX success status visible", (await state(page)).text.includes("DOCX downloaded."));
    });
    await scenario("empty selection", async () => {
      await page.getByRole("button", { name: "Clear", exact: true }).click();
      await settle(page);
      const view = await state(page);
      check("Clear disables all exports", Object.values(view.exports).every((enabled) => !enabled), { stats: view.stats, exports: view.exports });
      if (view.exports["Export package"]) await readPackage("empty-selection-incorrect-export");
    });
    await scenario("one sensor and blocked popup", async () => {
      await page.getByLabel(`Select ${sensors[0].label}`, { exact: true }).check();
      await settle(page);
      const value = await readPackage("one-sensor");
      check("One selected sensor exports only that sensor", value.plan.sensors.length === 1 && value.plan.sensors[0].id === sensors[0].id);
      const html = await fallbackHtml("one-sensor");
      check("Blocked popup reports downloaded HTML", (await state(page)).text.includes("Popup blocked; downloaded print-ready HTML."));
      await word("one-sensor", html, value);
    });
    await page.getByRole("button", { name: "All outdoor", exact: true }).click();
    await settle(page);
    await scenario("management zones", async () => {
      for (const zone of ["unknown", "green", "yellow", "orange", "red"]) {
        await controls(page, { "AQMS zone": zone });
        const value = await readPackage(`zone-${zone}`);
        check(`Management zone ${zone} preserved`, value.plan.options.managementZone === zone);
      }
    });
    await scenario("emission inventory option", async () => {
      await controls(page, { "AQMS zone": "unknown", "Use emission inventory in AQMP recommendations": true, "Emission inventory label": "Audit inventory & source" });
      const value = await readPackage("inventory");
      check("Emission inventory option and label preserved", value.plan.options.emissionInventory.enabled && value.plan.options.emissionInventory.label === "Audit inventory & source");
      check("Inventory label is used in generated recommendations", value.summary.recommendations.some((item) => item.body.includes("Audit inventory & source")));
      await controls(page, { "Use emission inventory in AQMP recommendations": false, "Emission inventory label": "" });
    });
    await scenario("local bylaw option", async () => {
      await controls(page, { "Add local bylaw warning-period recommendation": true, "Bylaw name": "Audit bylaw <2026>" });
      const value = await readPackage("bylaw");
      check("Local bylaw recommendation contains entered name", value.summary.recommendations.some((item) => item.body.includes("Audit bylaw <2026>")));
      await controls(page, { "Add local bylaw warning-period recommendation": false, "Bylaw name": "" });
    });
    await scenario("clean air option", async () => {
      await controls(page, { "Include DIY clean-air-space guidance": true, "Clean-air partner": "Audit health partner" });
      const value = await readPackage("clean-air");
      check("Clean air option and partner preserved", value.plan.options.cleanAirSpaces.includeDiyAirCleaner && value.plan.options.cleanAirSpaces.partnerOrganization === "Audit health partner");
      check("Clean air partner is used in generated recommendations", value.summary.recommendations.some((item) => item.body.includes("Audit health partner")));
      await controls(page, { "Include DIY clean-air-space guidance": false, "Clean-air partner": "" });
    });
    await scenario("source attribution option", async () => {
      await controls(page, { "Add wind/source-sector attribution": true, "Attribution sensor": sensors[1].id, "Wind source": "Audit wind station", "Residential sector": "east", "Industrial sector": "west" });
      const value = await readPackage("sources");
      check("Source attribution values preserved", value.plan.options.sourceAttribution.hotspotSensorId === sensors[1].id && value.plan.options.sourceAttribution.sectors.length === 2);
      const sourceFigure = value.summary.figureReadiness.find((figure) => figure.figureId === "wind-contribution");
      check("Source names alone do not claim measured wind analysis", !sourceFigure?.ready || /context/i.test(sourceFigure.label), sourceFigure);
      check("Source names alone do not complete meteorology input", value.blueprint.missingOptionalInputs.includes("Meteorology"));
      const html = await fallbackHtml("sources");
      check("Source diagram explicitly distinguishes configured context from measured contributions", !sourceFigure?.ready || /context only; measured wind and PM2\.5 contributions are not calculated/i.test(html));
      await controls(page, { "Add wind/source-sector attribution": false, "Attribution sensor": sensors[0].id, "Wind source": "", "Residential sector": "", "Industrial sector": "" });
    });
    await scenario("wildfire comparison option", async () => {
      await controls(page, { "Add with/without wildfire diurnal comparison": true, "Wildfire exclusion region": "Audit smoke region" });
      const value = await readPackage("wildfire");
      check("Wildfire option and region preserved", value.plan.options.wildfireExclusion.enabled && value.plan.options.wildfireExclusion.region === "Audit smoke region");
      check("Region name alone does not claim wildfire-excluded analysis", !value.summary.figureReadiness.find((figure) => figure.figureId === "diurnal-wildfire-comparison")?.ready);
      check("Region name alone does not complete wildfire dates", value.blueprint.missingOptionalInputs.includes("Wildfire periods"));
      await fallbackHtml("wildfire");
      await controls(page, { "Add with/without wildfire diurnal comparison": false, "Wildfire exclusion region": "" });
    });
    await scenario("intervention monitoring off", async () => {
      await controls(page, { "Recommend smaller before/during/after intervention network": false });
      const value = await readPackage("intervention-off");
      check("Disabled intervention has no monitoring plan", value.summary.monitoringPlan == null);
    });
    await scenario("all add-ons together", async () => {
      await controls(page, { "AQMS zone": "red", "Use emission inventory in AQMP recommendations": true, "Emission inventory label": "Audit inventory & source", "Add local bylaw warning-period recommendation": true, "Bylaw name": "Audit bylaw <2026>", "Include DIY clean-air-space guidance": true, "Clean-air partner": "Audit health partner", "Add wind/source-sector attribution": true, "Attribution sensor": sensors[1].id, "Wind source": "Audit wind station", "Residential sector": "east", "Industrial sector": "west", "Add with/without wildfire diurnal comparison": true, "Wildfire exclusion region": "Audit smoke region", "Recommend smaller before/during/after intervention network": true });
      const value = await readPackage("all-options");
      const html = await popupPdf("all-options", value);
      await word("all-options", html, value);
    });
    await scenario("period boundaries", async () => {
      for (const [id, start, end] of [["period-bounded", "2018-08-03", "2018-08-07"], ["period-start-only", "2018-08-15", ""], ["period-end-only", "", "2018-08-10"], ["period-one-day", "2018-08-03", "2018-08-03"], ["period-empty", "", ""]]) {
        await controls(page, { Start: start, End: end });
        const value = await readPackage(id);
        check(`${id} retains entered boundaries`, (value.plan.period.start ?? "") === start && (value.plan.period.end ?? "") === end);
        check(`${id} has valid observations`, value.summary.sensorMetrics.some((metric) => metric.validHourlyCount > 0));
      }
    });
    await scenario("invalid calendar date", async () => {
      let rejected = false;
      try { await page.getByLabel("Start", { exact: true }).fill("2018-02-30"); } catch { rejected = true; }
      check("Native date input rejects invalid calendar date", rejected && await page.getByLabel("Start", { exact: true }).inputValue() === "");
    });
    await scenario("reversed period", async () => {
      await controls(page, { Start: "2018-08-15", End: "2018-08-03" });
      const view = await state(page);
      check("Reversed period disables export", Object.values(view.exports).every((enabled) => !enabled), { stats: view.stats, exports: view.exports });
      check("Reversed period explains invalid ordering", /start.*(?:before|after)|end.*(?:before|after)|invalid.*(?:date|period)/i.test(view.text));
      if (view.exports["Export package"]) await readPackage("reversed-period-incorrect-export");
    });
    await scenario("out-of-range period", async () => {
      await controls(page, { Start: "2035-01-01", End: "2035-01-07" });
      const view = await state(page);
      if (view.exports["Export package"]) {
        const value = await readPackage("no-data");
        check("Out-of-range period has zero valid data", value.summary.sensorMetrics.every((metric) => metric.validHourlyCount === 0) && value.summary.networkMeanPm25 === null);
        check("No-data findings are explicit", /no (?:valid|data)|not available|insufficient/i.test(value.summary.findings.join(" ")), value.summary.findings);
        check("No-data package lists missing time series", value.blueprint.missingRequiredInputs.includes("PurpleAir time series"), value.blueprint.missingRequiredInputs);
        const unexpectedReady = value.summary.figureReadiness.filter((figure) => figure.ready && !["sensor-location-map", "data-capture", "wind-contribution"].includes(figure.figureId));
        check("No-data report does not label analytical result charts as ready", unexpectedReady.length === 0, unexpectedReady);
        const html = await popupPdf("no-data", value);
        await word("no-data", html, value);
      } else check("Out-of-range export block explains absent data", /no (?:valid|data)|not available|no observations|no report-period/i.test(view.text));
    });
    await scenario("series failure and retry", async () => {
      failSeries = true;
      await open();
      const failed = await state(page);
      check("Failed series load disables all exports", Object.values(failed.exports).every((enabled) => !enabled), failed.stats);
      check("Failed series load explains the error and offers retry", /load errors|could not load/i.test(failed.text) && await page.getByRole("button", { name: "Retry sensor data", exact: true }).isVisible());
      failSeries = false;
      await page.getByRole("button", { name: "Retry sensor data", exact: true }).click();
      await settle(page);
      const recovered = await state(page);
      check("Retry restores loaded report exports", recovered.stats["Loaded series"] === "4/4" && Object.values(recovered.exports).every(Boolean), recovered.stats);
    });
    failSeries = false;
    await scenario("large inventory and 50-sensor cap", async () => {
      await open(51, true);
      const allOutdoor = page.getByRole("button", { name: "All outdoor", exact: true });
      check("Large inventory cannot select all 51 sensors", await allOutdoor.isDisabled());
      const initial = await state(page);
      check("Large inventory explains the 50-sensor limit", /50/.test(initial.text) && /limit|maximum|up to|at most|fewer|exceed/i.test(initial.text));
      check("Large inventory still loads the first eight sensors", initial.stats["Selected sensors"] === "8" && initial.stats["Loaded series"] === "8/8", initial.stats);
      const sensorCard = page.locator("section").filter({ has: page.getByRole("heading", { name: "Sensor set", exact: true }) });
      let selected = 8;
      for (let currentPage = 1; currentPage <= 5; currentPage += 1) {
        const choices = sensorCard.getByRole("checkbox");
        for (let index = 0; index < await choices.count(); index += 1) {
          const choice = choices.nth(index);
          if (await choice.isChecked() || selected >= 50) continue;
          await choice.check();
          selected += 1;
          if (selected === 36) {
            await settle(page);
            const view = await state(page);
            check("A 36-sensor network remains exportable", view.stats["Selected sensors"] === "36" && Object.values(view.exports).every(Boolean), view.stats);
          }
        }
        if (currentPage < 5) await sensorCard.getByRole("button", { name: "Next", exact: true }).click();
      }
      await settle(page);
      const capped = await state(page);
      check("Exactly 50 selected sensors remain exportable", capped.stats["Selected sensors"] === "50" && Object.values(capped.exports).every(Boolean), capped.stats);
      check("The 51st sensor checkbox is disabled", await page.getByLabel(`Select ${sensors[50].label}`, { exact: true }).isDisabled());
      await page.getByRole("button", { name: "First 8", exact: true }).click();
      await settle(page);
      const reset = await state(page);
      check("First 8 restores the small report selection", reset.stats["Selected sensors"] === "8" && Object.values(reset.exports).every(Boolean), reset.stats);
    });
    await scenario("EPA bundle browser download", async () => {
      await page.goto(`${origin}/PAtool/#/epa-evaluation`, { waitUntil: "domcontentloaded" });
      await page.getByRole("heading", { name: "Sensor performance wizard", exact: true }).waitFor();
      const bytes = await saveDownload(page, "Export bundle HTML", "epa-bundle.html");
      const bundlePage = await context.newPage();
      try {
        await bundlePage.goto(`${origin}/PAtool/__audit__/epa-bundle.html`, { waitUntil: "load" });
        const bundle = await bundlePage.evaluate(() => ({
          title: document.title,
          text: document.body.innerText,
          scripts: document.querySelectorAll("script").length,
          files: [...document.querySelectorAll("a[download]")].map((link) => ({ name: link.download, href: link.href, content: decodeURIComponent(link.href.slice(link.href.indexOf(",") + 1)) })),
        }));
        const expected = ["manifest.json", "cleaned-pairs.csv", "qc-flags.csv", "summary-metrics.csv", "evaluation-decisions.csv", "aqi-validation.csv"];
        check("EPA HTML opens as the selected pollutant's standalone report", bundle.title === "EPA evaluation - PM2.5" && bundle.text.includes("built-in demo") && bundle.scripts === 0 && bytes.length > 0);
        check("EPA bundle embeds the manifest and all five analysis files", JSON.stringify(bundle.files.map((file) => file.name)) === JSON.stringify(expected) && bundle.files.every((file) => /^data:(?:text\/csv|application\/json);charset=utf-8,/.test(file.href)), bundle.files.map((file) => file.name));
        const files = new Map(bundle.files.map((file) => [file.name, file.content]));
        const manifest = JSON.parse(files.get("manifest.json"));
        check("EPA manifest identifies demo source, pollutant, and exact file bytes", manifest.source === "built-in demo" && manifest.provenance.pollutant === "PM2.5" && manifest.files.length === 5 && manifest.files.every((file) => Buffer.byteLength(files.get(file.path), "utf8") === file.bytes), manifest.files);
        check("EPA exported CSVs retain expected headers and finite values", /^time,reference,sensor\n/.test(files.get("cleaned-pairs.csv")) && /^criterion,value,threshold,pass/.test(files.get("evaluation-decisions.csv")) && files.get("summary-metrics.csv").includes("\nPM2.5,") && [...files.values()].every((value) => !/\b(?:NaN|Infinity|undefined)\b/.test(value)));
        const [download] = await Promise.all([
          bundlePage.waitForEvent("download"),
          bundlePage.locator('a[download="cleaned-pairs.csv"]').click(),
        ]);
        assert.equal(await download.failure(), null);
        await download.saveAs(resolve(OUTPUT, "epa-cleaned-pairs.csv"));
        const actual = await readFile(resolve(OUTPUT, "epa-cleaned-pairs.csv"));
        check("An embedded EPA CSV actually downloads with identical bytes", download.suggestedFilename() === "cleaned-pairs.csv" && actual.equals(Buffer.from(files.get("cleaned-pairs.csv"), "utf8")), { bytes: actual.length });
      } finally { await bundlePage.close(); }
    });
    await scenario("SENTINEL browser downloads", async () => {
      await page.goto(`${origin}/PAtool/#/sentinel`, { waitUntil: "domcontentloaded" });
      await page.getByRole("heading", { name: "Fenceline sensor QA, rollups, and source direction", exact: true }).waitFor();
      const view = await state(page);
      const processed = (await saveDownload(page, "Processed CSV", "sentinel-processed.csv")).toString("utf8");
      const qa = (await saveDownload(page, "QA table CSV", "sentinel-qa.csv")).toString("utf8");
      const html = (await saveDownload(page, "HTML report", "sentinel-report.html")).toString("utf8");
      const records = processed.trim().split(/\r?\n/);
      const qaRows = qa.trim().split(/\r?\n/);
      check("SENTINEL processed CSV has the expected columns and every displayed bin", /^sensorId,timestamp,signal,/.test(records[0]) && records[0].endsWith(",source") && records.length - 1 === Number(view.stats["5-min bins"].replaceAll(",", "")), { header: records[0], rows: records.length - 1, bins: view.stats["5-min bins"] });
      check("SENTINEL QA CSV has the expected statistics columns", qaRows[0] === "variable,mean,std,median,max,min,count,completeness,source" && qaRows.length > 1, { header: qaRows[0], rows: qaRows.length - 1 });
      check("SENTINEL CSVs retain demo provenance on every row", records.slice(1).every((row) => row.endsWith(",built-in demo")) && qaRows.slice(1).every((row) => row.endsWith(",built-in demo")) && !/\b(?:NaN|Infinity|undefined)\b/.test(`${processed}\n${qa}`));
      const reportPage = await context.newPage();
      try {
        await reportPage.goto(`${origin}/PAtool/__audit__/sentinel-report.html`, { waitUntil: "load" });
        const document = await reportPage.evaluate(() => ({ title: window.document.title, text: window.document.body.innerText, headings: [...window.document.querySelectorAll("h2")].map((node) => node.textContent), headers: [...window.document.querySelectorAll("th")].map((node) => node.textContent), scripts: window.document.querySelectorAll("script").length }));
        check("SENTINEL standalone HTML opens with demo provenance and QA tables", document.title === "SENTINEL QA report" && document.text.includes("Source: built-in demo") && document.headings.includes("Sensor Check Summary") && document.headings.includes("Single-Node QA Table") && ["Sensor", "5-min bins", "Variable", "Mean", "SD", "% Complete"].every((header) => document.headers.includes(header)) && document.scripts === 0 && !/\b(?:NaN|Infinity|undefined)\b/.test(document.text), { title: document.title, headings: document.headings });
        check("SENTINEL HTML file contains the opened report", html.includes("Source: built-in demo") && html.includes("Single-Node QA Table"));
      } finally { await reportPage.close(); }
    });
    check("No unhandled browser errors", results.browserErrors.length === 0, results.browserErrors);
    await writeFile(resolve(OUTPUT, "result.json"), `${JSON.stringify(results, null, 2)}\n`);
    const failed = results.checks.filter((item) => !item.pass);
    console.log(`Report audit finished: ${results.checks.length - failed.length}/${results.checks.length} checks passed; ${results.pdfs.length} real browser PDFs. Evidence: ${OUTPUT}`);
    if (failed.length) process.exitCode = 1;
  } finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise((accept) => server.close(accept));
  }
}

await main();
