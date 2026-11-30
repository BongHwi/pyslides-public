// E2E for fitting the 1600 x 900 frame to the window. Chrome and Firefox keep transform: scale() on every slide.
// Safari and iOS browsers (WebKit) use CSS zoom on a slide that holds a canvas, video or iframe, so the frame is drawn at
// its final size instead of as a stretched GPU bitmap, and keep the transform elsewhere. Chromium stands in for WebKit
// here through its user agent; both report getBoundingClientRect in window pixels under zoom.
// Artifact: artifacts/stage-fit-results.json
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

delete process.env.PYSLIDES_PROFILE;
const repo = fileURLToPath(new URL("../", import.meta.url));
const artifacts = path.join(repo, "artifacts");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "pyslides-fit-"));
const report = { startedAt: new Date().toISOString(), checks: [], errors: [] };
const check = async (id, fn) => {
  try { report.checks.push({ id, status: "passed", evidence: await fn() }); }
  catch (error) { report.checks.push({ id, status: "failed", error: String(error.stack || error) }); }
};
const SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15";

const folder = path.join(work, "fit");
fs.mkdirSync(path.join(folder, "assets"), { recursive: true });
fs.writeFileSync(path.join(folder, "assets", "late.js"), `export default {
  onShow(slide) { if (slide.dataset.slideId === "late" && !slide.querySelector("canvas")) slide.querySelector("#host").append(document.createElement("canvas")); }
};\n`);
fs.writeFileSync(path.join(folder, "deck.py"), `from pyslides import *
COMPONENTS = {
    "gl": Component('<canvas id="gl" width="400" height="300" style="width:400px;height:300px"></canvas>'),
    "host": Component('<div id="host" style="width:400px;height:300px"></div>'),
}
SLIDES = (
    Slide("plain", "S", "Plain", "", (text("plain text"),)),
    Slide("three", "S", "Canvas", "", (component("gl", "GL"), text("next to a canvas"))),
    Slide("late", "S", "Late", "", (component("host", "Host"),)),
)
DECK = Deck(slides=SLIDES, title="t", components=COMPONENTS, scripts=("late.js",))
`);

const servers = [];
function serve(dir) {
  const server = spawn("python3", ["-m", "pyslides", "serve", dir, "--port", "0", "--no-browser", "--no-pdf", "--no-watch"], { cwd: repo });
  servers.push(server);
  return new Promise((resolve, reject) => {
    let log = "";
    server.stdout.on("data", d => { log += d; const m = log.match(/PySlides ready: (\S+)/); if (m) setTimeout(() => resolve(m[1]), 200); });
    server.stderr.on("data", d => { log += d; });
    server.on("exit", code => reject(new Error("server exited " + code + log)));
  });
}
const state = page => page.evaluate(() => {
  const stage = document.querySelector("#stage"), r = stage.getBoundingClientRect(), scale = +stage.style.getPropertyValue("--stage-scale");
  return { fit: stage.dataset.fit, zoom: stage.style.zoom, transform: stage.style.transform, width: r.width, scale };
});
async function go(page, id) {
  await page.evaluate(id => { location.hash = "#" + id; }, id);
  await page.waitForFunction(id => document.querySelector(".slide.is-active")?.dataset.slideId === id, id);
  await page.waitForTimeout(80);
}

fs.mkdirSync(artifacts, { recursive: true });
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.PYSLIDES_BROWSER_EXECUTABLE || undefined, headless: true,
    args: process.platform === "win32" ? [] : ["--no-sandbox"] });
  const url = await serve(folder);

  await check("chrome-keeps-the-transform-on-every-slide", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    await page.goto(url);
    const seen = {};
    for (const id of ["plain", "three", "late"]) {
      await go(page, id);
      const s = seen[id] = await state(page);
      assert.equal(s.fit, "transform", id);
      assert.equal(s.zoom, "", id);
      assert.match(s.transform, /^scale\(0\.8\)$/, id);
    }
    await page.close();
    return seen;
  });

  await check("safari-zooms-only-slides-with-a-canvas-and-keeps-window-pixel-geometry", async () => {
    const context = await browser.newContext({ viewport: { width: 1512, height: 850 }, userAgent: SAFARI });
    const page = await context.newPage();
    await page.goto(url + "#plain");
    const seen = {};
    await go(page, "plain");
    seen.plain = await state(page);
    assert.equal(seen.plain.fit, "transform");
    await go(page, "three");
    seen.three = await state(page);
    assert.equal(seen.three.fit, "zoom");
    assert.equal(seen.three.transform, "none");
    assert.ok(Math.abs(seen.three.width - 1600 * seen.three.scale) < 1, JSON.stringify(seen.three));
    // A canvas that a plugin adds after the slide is shown switches the slide to zoom too.
    await go(page, "late");
    await page.waitForFunction(() => document.querySelector("#stage").dataset.fit === "zoom");
    seen.late = await state(page);
    // Back on a plain slide the transform returns, at the same scale.
    await go(page, "plain");
    seen.back = await state(page);
    assert.equal(seen.back.fit, "transform");
    assert.equal(seen.back.zoom, "");
    assert.equal(seen.back.scale, seen.three.scale);
    // The canvas sits where the same layout puts it under the transform: same place in slide units.
    const where = () => page.evaluate(() => {
      const s = document.querySelector("#stage").getBoundingClientRect(), r = document.querySelector("#gl").getBoundingClientRect(), k = s.width / 1600;
      return [(r.left - s.left) / k, (r.top - s.top) / k, r.width / k, r.height / k].map(v => Math.round(v));
    });
    await go(page, "three");
    seen.zoomBox = await where();
    await page.goto(url + "?stage=transform#three");
    await go(page, "three");
    assert.equal((await state(page)).fit, "transform");
    seen.transformBox = await where();
    seen.zoomBox.forEach((v, i) => assert.ok(Math.abs(v - seen.transformBox[i]) <= 2, JSON.stringify(seen)));
    await context.close();
    return seen;
  });

  await check("laser-pointer-lands-under-the-mouse-on-a-zoomed-slide", async () => {
    const context = await browser.newContext({ viewport: { width: 1512, height: 850 }, userAgent: SAFARI });
    const page = await context.newPage();
    await page.goto(url + "#three");
    await go(page, "three");
    assert.equal((await state(page)).fit, "zoom");
    await page.keyboard.press("l");
    await page.waitForTimeout(400);
    const box = await page.locator("#gl").boundingBox();
    const at = { x: Math.round(box.x + 50), y: Math.round(box.y + 40) };
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x + 120, at.y + 60, { steps: 6 });
    await page.mouse.up();
    // The ink canvas covers the window; its red pixels must start where the drag started.
    const hit = await page.evaluate(({ x, y }) => {
      const c = document.querySelector(".pyslides-ink"), ratio = c.width / innerWidth, g = c.getContext("2d");
      const red = (px, py) => { const d = g.getImageData(Math.round(px * ratio) - 3, Math.round(py * ratio) - 3, 7, 7).data; for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] < 90 && d[i + 3] > 100) return true; return false; };
      return { start: red(x, y), end: red(x + 120, y + 60), away: red(x - 80, y + 120), hidden: c.hidden };
    }, at);
    assert.deepEqual(hit, { start: true, end: true, away: false, hidden: false });
    await context.close();
    return hit;
  });

  await check("export-and-query-override-win-over-the-browser", async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, userAgent: SAFARI });
    const page = await context.newPage();
    await page.goto(url + "?export#three");
    await page.waitForFunction(() => document.querySelector("#stage").dataset.fit);
    const exported = (await state(page)).fit;
    assert.equal(exported, "transform");
    await page.goto(url + "?stage=zoom#plain");
    await go(page, "plain");
    const forced = (await state(page)).fit;
    assert.equal(forced, "zoom");
    await context.close();
    return { exported, forced };
  });
} catch (error) {
  report.errors.push(String(error.stack || error));
} finally {
  await browser?.close();
  servers.forEach(s => s.kill("SIGINT"));
  fs.rmSync(work, { recursive: true, force: true });
  report.status = report.errors.length || report.checks.some(c => c.status !== "passed") ? "failed" : "passed";
  fs.writeFileSync(path.join(artifacts, "stage-fit-results.json"), JSON.stringify(report, null, 2) + "\n");
}
console.log(JSON.stringify(report, null, 2));
if (report.status !== "passed") process.exitCode = 1;
