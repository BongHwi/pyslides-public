// E2E for the manual laser pointer and its drawing: L held shows it only while held, a short tap of L or the toolbar button toggles it,
// Escape turns it off, the dot follows the mouse with the cursor hidden, clicks still work, and export/PDF captures
// never show it.
// Artifact: artifacts/pointer-results.json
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
const work = fs.mkdtempSync(path.join(os.tmpdir(), "pyslides-pointer-"));
const report = { startedAt: new Date().toISOString(), checks: [], errors: [] };
const check = async (id, fn) => {
  try { report.checks.push({ id, status: "passed", evidence: await fn() }); }
  catch (error) { report.checks.push({ id, status: "failed", error: String(error.stack || error) }); }
};
const folder = path.join(work, "pointer");
fs.mkdirSync(folder, { recursive: true });
fs.writeFileSync(path.join(folder, "deck.py"), `from pyslides import *
SLIDES = (
    Slide("a", "S", "A", "", (text("one"),)),
    Slide("b", "S", "B", "", (text("two"),)),
    Slide("c", "S", "C", "", (component("toy", "Toy"),)),
)
COMPONENTS = {"toy": Component('<button id="toyButton" onclick="window.hits.click++">press</button>'
    '<canvas id="toyCanvas" width="300" height="150" style="display:block;width:300px;height:150px;background:#ddd" '
    'onpointerdown="window.hits.down++" onpointermove="window.hits.move++" onwheel="window.hits.wheel++"></canvas>'
    '<script>window.hits={click:0,down:0,move:0,wheel:0}</script>')}
DECK = Deck(slides=SLIDES, title="t", lang="ko", components=COMPONENTS)
`);
let server;
const serve = () => new Promise((resolve, reject) => {
  server = spawn("python3", ["-m", "pyslides", "serve", folder, "--port", "0", "--no-browser", "--no-pdf"], { cwd: repo });
  let log = "";
  server.stdout.on("data", d => { log += d; const m = log.match(/PySlides ready: (\S+)/); if (m) setTimeout(() => resolve(m[1]), 200); });
  server.stderr.on("data", d => { log += d; });
  server.on("exit", code => reject(new Error("server exited " + code + log)));
});

fs.mkdirSync(artifacts, { recursive: true });
let browser;
try {
  const url = await serve();
  browser = await chromium.launch({ executablePath: process.env.PYSLIDES_BROWSER_EXECUTABLE || undefined, headless: true,
    args: process.platform === "win32" ? [] : ["--no-sandbox"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto(url);
  await page.waitForFunction(() => window.PySlides);
  await page.focus("#presentation");
  const state = () => page.evaluate(() => {
    const dot = document.querySelector(".pyslides-pointer"), box = dot.getBoundingClientRect();
    return { on: document.documentElement.classList.contains("is-laser-pointer"), visible: !dot.hidden,
      x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2),
      pressed: document.querySelector("#laserPointer").getAttribute("aria-pressed"),
      cursor: getComputedStyle(document.querySelector(".stage")).cursor, slide: window.PySlides.getSnapshot().slideId };
  });

  await check("off-by-default-with-a-labelled-button", async () => {
    await page.mouse.move(400, 300);
    const s = await state();
    assert.equal(s.on, false); assert.equal(s.visible, false); assert.equal(s.pressed, "false");
    assert.equal(await page.textContent("#laserPointer"), "레이저");
    return s;
  });

  await check("holding-l-shows-the-dot-at-the-mouse-only-while-held", async () => {
    await page.keyboard.down("l");
    await page.mouse.move(500, 320);
    const held = await state();
    assert.equal(held.on, true); assert.equal(held.visible, true); assert.equal(held.cursor, "none");
    assert.ok(Math.abs(held.x - 500) <= 1 && Math.abs(held.y - 320) <= 1, JSON.stringify(held));
    await page.waitForTimeout(450);
    await page.keyboard.up("l");
    const released = await state();
    assert.equal(released.on, false); assert.equal(released.visible, false); assert.equal(released.pressed, "false");
    return { held, released };
  });

  await check("a-short-tap-of-l-toggles-and-escape-turns-it-off", async () => {
    await page.keyboard.press("L");
    await page.mouse.move(600, 340);
    const on = await state();
    assert.equal(on.on, true); assert.equal(on.visible, true); assert.equal(on.pressed, "true");
    await page.keyboard.press("ArrowRight");
    const moved = await state();
    assert.equal(moved.slide, "b"); assert.equal(moved.on, true);
    await page.keyboard.press("l");
    assert.equal((await state()).on, false);
    await page.keyboard.press("l");
    assert.equal((await state()).on, true);
    await page.keyboard.press("Escape");
    const off = await state();
    assert.equal(off.on, false); assert.equal(off.pressed, "false");
    return { on, moved, off };
  });

  await check("korean-input-mode-l-key-also-works", async () => {
    await page.evaluate(() => {
      const root = document.querySelector("#presentation");
      root.dispatchEvent(new KeyboardEvent("keydown", { key: "ㅣ", code: "KeyL", bubbles: true }));
      root.dispatchEvent(new KeyboardEvent("keyup", { key: "ㅣ", code: "KeyL", bubbles: true }));
    });
    const s = await state();
    assert.equal(s.on, true);
    await page.keyboard.press("Escape");
    return s;
  });

  await check("toolbar-button-toggles-and-l-keeps-working-after-clicking-it", async () => {
    await page.click("#laserPointer");
    const on = await state();
    assert.equal(on.on, true); assert.equal(on.pressed, "true");
    assert.equal(await page.evaluate(() => document.activeElement.id), "presentation");
    await page.keyboard.press("l");
    assert.equal((await state()).on, false);
    return on;
  });

  await check("clicks-still-reach-the-controls-while-the-pointer-is-on", async () => {
    await page.keyboard.press("l");
    await page.click("#previous");
    const s = await state();
    assert.equal(s.slide, "a"); assert.equal(s.on, true);
    await page.keyboard.press("l");
    assert.equal((await state()).on, false, "L works with the focus on a toolbar button");
    return s;
  });

  // Lines are painted on the next animation frame, so wait for one before reading pixels.
  const nextFrame = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const ink = () => nextFrame().then(() => page.evaluate(() => {
    const c = document.querySelector(".pyslides-ink"), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let red = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] < 90 && d[i + 3] > 200) red += 1;
    return { hidden: c.hidden, red };
  }));
  const drag = async (points) => {
    await page.mouse.move(...points[0]); await page.mouse.down();
    for (const p of points.slice(1)) await page.mouse.move(...p, { steps: 4 });
    await page.mouse.up();
  };

  await check("dragging-draws-only-while-the-mode-is-on", async () => {
    await page.focus("#presentation");
    await drag([[300, 400], [500, 420], [600, 500]]);
    const off = await ink();
    assert.equal(off.red, 0);
    await page.keyboard.press("l");
    await drag([[300, 400], [500, 420], [600, 500]]);
    const on = await ink();
    assert.equal(on.hidden, false); assert.ok(on.red > 200, JSON.stringify(on));
    assert.equal((await state()).slide, "a", "a drag is not a click");
    const box = await page.locator(".slide.is-active h1, .slide.is-active h2, .slide.is-active .title").first().boundingBox();
    await drag([[box.x + 5, box.y + box.height / 2], [box.x + box.width - 5, box.y + box.height / 2]]);
    const selected = await page.evaluate(() => String(document.getSelection()));
    assert.equal(selected, "", "dragging over text draws instead of selecting it");
    return { off, on };
  });

  await check("lines-stay-on-resize-and-tapping-l-again-clears-them", async () => {
    await page.setViewportSize({ width: 1000, height: 600 });
    await page.waitForTimeout(150);
    const resized = await ink();
    assert.ok(resized.red > 100, JSON.stringify(resized));
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.keyboard.press("l");
    const cleared = await ink();
    assert.equal(cleared.hidden, true); assert.equal(cleared.red, 0);
    return { resized, cleared };
  });

  await check("a-long-stroke-repaints-once-per-frame-not-once-per-move", async () => {
    await page.keyboard.press("l");
    await page.evaluate(() => {
      const p = CanvasRenderingContext2D.prototype, c = p.clearRect;
      window.__clears = 0; window.__restoreClear = () => { p.clearRect = c; };
      p.clearRect = function () { window.__clears += 1; return c.apply(this, arguments); };
    });
    const moves = 120;
    await page.mouse.move(200, 300); await page.mouse.down();
    // A fast mouse or pen sends several moves per frame: send them all in one task.
    await page.evaluate(n => {
      for (let i = 1; i <= n; i += 1) {
        const at = { clientX: 200 + i * 6, clientY: 300 + 40 * Math.sin(i / 8), pointerType: "mouse", buttons: 1, bubbles: true };
        document.dispatchEvent(new PointerEvent("pointermove", { ...at, coalescedEvents: [new PointerEvent("pointermove", at)] }));
      }
    }, moves);
    await page.mouse.up();
    const drawn = await ink();
    const clears = await page.evaluate(() => { window.__restoreClear(); return window.__clears; });
    assert.ok(drawn.red > 500, JSON.stringify(drawn));
    assert.ok(clears < moves / 4, `${clears} canvas clears for ${moves} moves`);
    await page.setViewportSize({ width: 1000, height: 600 });
    const resized = await ink();
    await page.setViewportSize({ width: 1280, height: 720 });
    const restored = await ink();
    // Redrawn at the new size, and back to the same picture at the old size.
    assert.ok(resized.red > 300 && resized.red < drawn.red, JSON.stringify({ drawn, resized }));
    assert.ok(Math.abs(restored.red - drawn.red) <= drawn.red * 0.02, JSON.stringify({ drawn, restored }));
    await page.keyboard.press("l");
    assert.equal((await ink()).red, 0);
    return { moves, clears, drawn, resized, restored };
  });

  await check("moving-to-another-slide-or-escape-clears-the-lines", async () => {
    await page.keyboard.press("l");
    await drag([[300, 400], [600, 450]]);
    assert.ok((await ink()).red > 0);
    await page.keyboard.press("ArrowRight");
    const next = await ink();
    assert.equal(next.red, 0); assert.equal((await state()).on, true);
    await drag([[300, 400], [600, 450]]);
    await page.keyboard.press("Escape");
    const escaped = await ink();
    assert.equal(escaped.red, 0); assert.equal((await state()).on, false);
    await page.keyboard.press("ArrowLeft");
    return { next, escaped };
  });

  await check("a-plain-click-on-a-button-still-works-in-draw-mode", async () => {
    await page.keyboard.press("l");
    await page.click("#next");
    const s = await state();
    assert.equal(s.slide, "b"); assert.equal((await ink()).red, 0);
    await page.click("#previous");
    await page.keyboard.press("l");
    return s;
  });

  await check("slide-controls-and-3d-views-get-no-input-while-the-pointer-is-on", async () => {
    await page.evaluate(() => window.PySlides.goTo("c"));
    await page.focus("#presentation");
    await page.evaluate(() => { window.hits = { click: 0, down: 0, move: 0, wheel: 0 }; });
    const canvas = await page.locator("#toyCanvas").boundingBox();
    const cx = canvas.x + canvas.width / 2, cy = canvas.y + canvas.height / 2;
    await page.click("#toyButton");
    await page.mouse.move(cx, cy); await page.mouse.down(); await page.mouse.move(cx + 40, cy, { steps: 4 }); await page.mouse.up();
    await page.mouse.wheel(0, 100);
    const off = await page.evaluate(() => ({ ...window.hits }));
    assert.ok(off.click === 1 && off.down === 1 && off.move > 0 && off.wheel === 1, JSON.stringify(off));
    await page.keyboard.press("l");
    await page.evaluate(() => { window.hits = { click: 0, down: 0, move: 0, wheel: 0 }; });
    await page.click("#toyButton");
    await page.mouse.move(cx, cy); await page.mouse.down(); await page.mouse.move(cx + 40, cy, { steps: 4 }); await page.mouse.up();
    await page.mouse.wheel(0, 100);
    const on = await page.evaluate(() => ({ ...window.hits }));
    assert.deepEqual(on, { click: 0, down: 0, move: 0, wheel: 0 });
    assert.ok((await ink()).red > 0, "the drag over the 3D view drew a line");
    await page.click("#previous");
    const s = await state();
    assert.equal(s.slide, "b", "the toolbar still works"); assert.equal(s.on, true);
    await page.keyboard.press("l");
    await page.evaluate(() => window.PySlides.goTo("a"));
    return { off, on };
  });

  await check("export-mode-has-no-pointer-or-button", async () => {
    const exported = await browser.newPage();
    await exported.goto(url + "?export");
    await exported.waitForFunction(() => window.PySlides);
    await exported.keyboard.down("l");
    const s = await exported.evaluate(() => ({ dot: !!document.querySelector(".pyslides-pointer"),
      on: document.documentElement.classList.contains("is-laser-pointer"), button: document.querySelector("#laserPointer").hidden }));
    await exported.close();
    assert.deepEqual(s, { dot: false, on: false, button: true });
    return s;
  });
} catch (error) {
  report.errors.push(String(error.stack || error));
} finally {
  await browser?.close();
  server?.kill("SIGINT");
  fs.rmSync(work, { recursive: true, force: true });
  report.status = report.errors.length || report.checks.some(c => c.status !== "passed") ? "failed" : "passed";
  fs.writeFileSync(path.join(artifacts, "pointer-results.json"), JSON.stringify(report, null, 2) + "\n");
}
console.log(JSON.stringify(report, null, 2));
if (report.status !== "passed") process.exitCode = 1;
