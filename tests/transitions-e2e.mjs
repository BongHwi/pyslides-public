// E2E for slide-to-slide transitions and serving details: onLeave/onShow context, rectIn and flyFrom,
// untitled figures without a bare "Figure:" caption, table height, Cache-Control and the vendored GLTFLoader.
// Artifact: artifacts/transitions-results.json
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

delete process.env.PYSLIDES_PROFILE;
const repo = fileURLToPath(new URL("../", import.meta.url));
const artifacts = path.join(repo, "artifacts");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "pyslides-trans-"));
const report = { startedAt: new Date().toISOString(), checks: [], errors: [] };
const check = async (id, fn) => {
  try { report.checks.push({ id, status: "passed", evidence: await fn() }); }
  catch (error) { report.checks.push({ id, status: "failed", error: String(error.stack || error) }); }
};

const folder = path.join(work, "trans");
fs.mkdirSync(path.join(folder, "assets"), { recursive: true });
fs.writeFileSync(path.join(folder, "assets", "deck.js"), `import { rectIn, flyFrom } from "/controls.js";
window.__log = [];
let carried = null;
export function onLeave(slide, { to, direction }) {
  const dot = slide.querySelector(".dot");
  if (dot) carried = rectIn(dot);
  window.__log.push({ hook: "leave", slide: slide.dataset.slideId, to: to.dataset.slideId, direction });
}
export function onShow(slide, { from, direction }) {
  window.__log.push({ hook: "show", slide: slide.dataset.slideId, from: from?.dataset.slideId ?? null, direction, carried });
  const dot = slide.querySelector(".dot");
  if (dot && from) window.__flew = !!flyFrom(dot, carried, { duration: 2000 });
}
`);
const dot = (id, left) => `Component('<div id="${id}" class="dot" style="position:relative;left:${left}px;width:100px;height:50px;background:red"></div>')`;
fs.writeFileSync(path.join(folder, "deck.py"), `from pyslides import *
COMPONENTS = {"d1": ${dot("dotA", 0)}, "d2": ${dot("dotB", 300)}}
SLIDES = (
    Slide("one", "S", "One", "EB", (component("d1", ""),)),
    Slide("two", "S", "Two", "EB", (component("d2", "Titled", "Detail."), table(("a", "b"), *[(str(i), str(i)) for i in range(40)], height=700))),
    Slide("three", "S", "Three", "EB", (table(("a",), ("1",)),)),
)
DECK = Deck(slides=SLIDES, title="t", components=COMPONENTS, scripts=("deck.js",))
`);

fs.mkdirSync(artifacts, { recursive: true });
let browser, server;
try {
  const built = spawnSync("python3", ["-m", "pyslides", "build", folder], { cwd: repo, encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  const html = fs.readFileSync(path.join(folder, "build", "index.html"), "utf8");

  await check("untitled-component-has-no-figure-caption-and-titled-one-keeps-it", async () => {
    const one = html.slice(html.indexOf('data-slide-id="one"'), html.indexOf('data-slide-id="two"'));
    const two = html.slice(html.indexOf('data-slide-id="two"'));
    assert.doesNotMatch(one, /figure-caption/);
    assert.match(two, /caption-label">Figure:<\/span> Titled\. Detail\./);
    return "ok";
  });
  await check("table-height-sets-scroll-limit", async () => {
    assert.match(html, /class="table-scroll" style="max-height:700px"/);
    assert.match(html, /class="table-scroll"><table><thead><tr><th>a<\/th><\/tr>/);
    return "ok";
  });

  server = spawn("python3", ["-m", "pyslides", "serve", folder, "--port", "0", "--no-browser"], { cwd: repo });
  const url = await new Promise((resolve, reject) => {
    let log = "";
    server.stdout.on("data", d => { log += d; const m = log.match(/PySlides ready: (\S+)/); if (m) resolve(m[1]); });
    server.stderr.on("data", d => { log += d; });
    server.on("exit", code => reject(new Error("server exited " + code + log)));
  });
  browser = await chromium.launch({ executablePath: process.env.PYSLIDES_BROWSER_EXECUTABLE || undefined, headless: true,
    args: process.platform === "win32" ? [] : ["--no-sandbox"] });

  await check("static-files-are-served-with-cache-control-no-cache", async () => {
    const base = new URL(url).origin;
    const headers = {};
    for (const file of ["/", "/slides.js", "/deck.js"]) {
      const response = await fetch(base + file);
      headers[file] = response.headers.get("cache-control");
      assert.equal(headers[file], "no-cache", file);
    }
    return headers;
  });

  await check("onLeave-and-onShow-get-neighbours-direction-and-rectIn-uses-the-1600x900-frame", async () => {
    // A window half the logical size: rectIn must still report logical px.
    const page = await browser.newPage({ viewport: { width: 800, height: 450 } });
    const errors = [];
    page.on("pageerror", e => errors.push(String(e)));
    await page.goto(url, { waitUntil: "networkidle" });
    await page.waitForFunction(() => window.PySlides);
    await page.evaluate(() => PySlides.goTo("two"));
    const flew = await page.evaluate(() => window.__flew);
    const moving = await page.evaluate(() => document.querySelector("#dotB").getAnimations().length);
    await page.evaluate(() => PySlides.goTo("one"));
    const log = await page.evaluate(() => window.__log);
    const leave = log.find(e => e.hook === "leave" && e.slide === "one");
    const show = log.find(e => e.hook === "show" && e.slide === "two");
    const back = log.find(e => e.hook === "show" && e.slide === "one" && e.from === "two");
    assert.deepEqual([leave.to, leave.direction], ["two", 1]);
    assert.equal(show.from, "one");
    assert.equal(back.direction, -1);
    assert.equal(log[0].from, null, "the first onShow has no previous slide");
    assert.ok(Math.abs(show.carried.width - 100) < 1 && Math.abs(show.carried.height - 50) < 1, JSON.stringify(show.carried));
    assert.equal(flew, true);
    assert.ok(moving >= 1, "flyFrom started an animation");
    assert.deepEqual(errors, []);
    await page.close();
    return { carried: show.carried, log: log.length };
  });

  await check("flyFrom-does-nothing-in-export-mode", async () => {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    await page.goto(url + (url.includes("?") ? "&" : "?") + "export", { waitUntil: "networkidle" });
    await page.waitForFunction(() => window.PySlides);
    await page.evaluate(() => PySlides.goTo("two"));
    assert.equal(await page.evaluate(() => window.__flew), false);
    await page.close();
    return "ok";
  });

  await check("vendored-gltfloader-and-buffergeometryutils-import", async () => {
    const page = await browser.newPage();
    await page.goto(url, { waitUntil: "networkidle" });
    const result = await page.evaluate(async () => {
      const { GLTFLoader } = await import("/vendor/three/GLTFLoader.js");
      const utils = await import("/vendor/three/BufferGeometryUtils.js");
      return { loader: typeof new GLTFLoader().parseAsync, merge: typeof utils.mergeGeometries };
    });
    assert.deepEqual(result, { loader: "function", merge: "function" });
    await page.close();
    return result;
  });
} catch (error) {
  report.errors.push(String(error.stack || error));
} finally {
  await browser?.close();
  server?.kill("SIGINT");
  fs.rmSync(work, { recursive: true, force: true });
  report.status = report.errors.length || report.checks.some(c => c.status !== "passed") ? "failed" : "passed";
  fs.writeFileSync(path.join(artifacts, "transitions-results.json"), JSON.stringify(report, null, 2) + "\n");
}
console.log(JSON.stringify(report, null, 2));
if (report.status !== "passed") process.exitCode = 1;
