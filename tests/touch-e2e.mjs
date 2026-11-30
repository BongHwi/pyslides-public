// E2E for phone and meeting-room use: swipe and edge-tap navigation, finger-size controls, reserved engine ids,
// the empty eyebrow, text_size "large", the figure-wide layout, low-specificity block text, check finding content
// cut off inside clipping boxes, and serve --host.
// Artifact: artifacts/touch-results.json
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright";

delete process.env.PYSLIDES_PROFILE;
const repo = fileURLToPath(new URL("../", import.meta.url));
const artifacts = path.join(repo, "artifacts");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "pyslides-touch-"));
const report = { startedAt: new Date().toISOString(), checks: [], errors: [] };
const check = async (id, fn) => {
  try { report.checks.push({ id, status: "passed", evidence: await fn() }); }
  catch (error) { report.checks.push({ id, status: "failed", error: String(error.stack || error) }); }
};
const cli = (...args) => spawnSync("python3", ["-m", "pyslides", ...args], { cwd: repo, encoding: "utf8" });
function deck(name, body, { assets = {}, extra = "" } = {}) {
  const folder = path.join(work, name);
  fs.mkdirSync(path.join(folder, "assets"), { recursive: true });
  for (const [file, text] of Object.entries(assets)) fs.writeFileSync(path.join(folder, "assets", file), text);
  fs.writeFileSync(path.join(folder, "deck.py"), "from pyslides import *\n" + body +
    `\nDECK = Deck(slides=SLIDES, title="t", components=globals().get("COMPONENTS", {})${extra})\n`);
  return folder;
}
const servers = [];
function serve(folder, ...more) {
  const server = spawn("python3", ["-m", "pyslides", "serve", folder, "--port", "0", "--no-browser", ...more], { cwd: repo });
  servers.push(server);
  return new Promise((resolve, reject) => {
    let log = "";
    server.stdout.on("data", d => { log += d; const m = log.match(/PySlides ready: (\S+)/); if (m) setTimeout(() => resolve({ url: m[1], log: () => log }), 200); });
    server.stderr.on("data", d => { log += d; });
    server.on("exit", code => reject(new Error("server exited " + code + log)));
  });
}

const three = `SLIDES = (
    Slide("a", "S", "A", "", (text("one"),)),
    Slide("b", "S", "B", "EB", (text("two"),)),
    Slide("c", "S", "C", "", (text("three"),)),
)`;
fs.mkdirSync(artifacts, { recursive: true });
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.PYSLIDES_BROWSER_EXECUTABLE || undefined, headless: true,
    args: process.platform === "win32" ? [] : ["--no-sandbox"] });

  await check("build-rejects-ids-the-engine-page-uses", async () => {
    const seen = {};
    for (const ident of ["next", "previous", "chooser", "stage"]) {
      const r = cli("build", deck("r-" + ident, `SLIDES = (Slide("${ident}", "S", "T", "", (text("x"),)),)`));
      assert.notEqual(r.status, 0, ident);
      seen[ident] = (r.stderr + r.stdout).trim().split("\n").pop();
      assert.match(seen[ident], new RegExp(`Duplicate element id '${ident}'.*engine`));
    }
    const inner = cli("build", deck("r-inner", `COMPONENTS = {"c": Component('<button id="next">x</button>')}\nSLIDES = (Slide("s", "S", "T", "", (component("c", "x"),)),)`));
    assert.notEqual(inner.status, 0, "a component element with id next");
    return seen;
  });

  await check("empty-eyebrow-leaves-no-subtitle-and-text-size-large-and-figure-wide", async () => {
    const folder = deck("look", `COMPONENTS = {"fig": Component('<svg viewBox="0 0 10 10" style="width:100%"></svg>')}
SLIDES = (
    Slide("plain", "S", "Plain", "", (text("x"),)),
    Slide("eb", "S", "With", "EB", (text("x"),)),
    Slide("wide", "S", "Wide", "", (component("fig", "F"), text("side")), layout="figure-wide"),
)`, { assets: { "deck.css": ".note{font-size:41px}" }, extra: ', styles=("deck.css",), theme={"text_size": "large"}' });
    assert.equal(cli("build", folder).status, 0);
    const html = fs.readFileSync(path.join(folder, "build", "index.html"), "utf8");
    const plain = html.slice(html.indexOf('data-slide-id="plain"'), html.indexOf('data-slide-id="eb"'));
    assert.doesNotMatch(plain, /framesubtitle/);
    assert.match(html.slice(html.indexOf('data-slide-id="eb"')), /class="framesubtitle">EB</);
    assert.match(html, /<html lang="ko" data-text-size="large"/);
    const bad = cli("build", deck("badsize", three, { extra: ', theme={"text_size": "huge"}' }));
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr + bad.stdout, /text_size must be "normal" or "large"/);

    const { url } = await serve(folder);
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    await page.goto(url + "#wide", { waitUntil: "networkidle" });
    await page.waitForFunction(() => window.PySlides);
    const sizes = await page.evaluate(() => {
      const body = document.querySelector("#wide .slide-body");
      const cols = getComputedStyle(body).gridTemplateColumns.split(" ").map(parseFloat);
      const p = document.createElement("p"); p.className = "note"; p.textContent = "n";
      const q = document.createElement("p"); q.textContent = "q";
      const host = document.createElement("div"); host.className = "block-body"; host.append(p, q); body.append(host);
      const text = parseFloat(getComputedStyle(document.querySelector("#wide .text-block")).fontSize);
      return { ratio: cols[0] / cols[1], note: parseFloat(getComputedStyle(p).fontSize), plain: parseFloat(getComputedStyle(q).fontSize), text };
    });
    assert.ok(Math.abs(sizes.ratio - 1.85) < 0.05, "figure-wide is 1.85 : 1, got " + sizes.ratio);
    assert.equal(sizes.note, 41, "a deck .note beats the engine's block text");
    assert.equal(sizes.plain, 32, "large block text");
    assert.equal(sizes.text, 40, "large text block");
    await page.close();
    return sizes;
  });

  await check("swipe-and-edge-taps-move-and-controls-grow-on-a-phone", async () => {
    const folder = deck("touch", `COMPONENTS = {"btn": Component('<button id="go">go</button><div class="seg" id="seg"><button data-v="x">x</button></div>', frame="block")}
SLIDES = (
    Slide("a", "S", "A", "", (text("one"),)),
    Slide("b", "S", "B", "", (component("btn", "B"),)),
    Slide("c", "S", "C", "", (text("three"),)),
)`);
    const { url } = await serve(folder);
    const context = await browser.newContext({ ...devices["iPhone 14"] });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: "networkidle" });
    // Each call waits for the runtime first: under a loaded machine (tests run in parallel) the page's module can
    // still be loading, or a live reload can have replaced the document, when the check asks.
    const runtime = async fn => { await page.waitForFunction(() => window.PySlides); return page.evaluate(fn); };
    const at = () => runtime(() => window.PySlides.getSnapshot().slideId);
    const cdp = await context.newCDPSession(page);
    const swipe = async (x0, x1, y) => {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x0, y }] });
      for (let i = 1; i <= 5; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x0 + (x1 - x0) * i / 5, y }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await page.waitForTimeout(150);
    };
    const { width, height } = page.viewportSize();
    const y = height / 2;
    const trail = [await at()];
    await swipe(width * 0.7, width * 0.3, y); trail.push(await at());          // swipe left: next
    await swipe(width * 0.3, width * 0.7, y); trail.push(await at());          // swipe right: previous
    await page.touchscreen.tap(width - 10, y); await page.waitForTimeout(150); trail.push(await at());   // right edge tap: next
    await page.touchscreen.tap(10, y); await page.waitForTimeout(150); trail.push(await at());          // left edge tap: previous
    await page.touchscreen.tap(width / 2, y); await page.waitForTimeout(150); trail.push(await at());   // middle tap: stays
    assert.deepEqual(trail, ["a", "b", "a", "b", "a", "a"]);
    // A swipe that starts on a control stays with the control.
    await runtime(() => window.PySlides.goTo("b"));
    const box = await page.locator("#go").boundingBox();
    await swipe(box.x + box.width / 2, box.x + box.width / 2 - 120, box.y + box.height / 2);
    assert.equal(await at(), "b", "swipe on a button does not navigate");
    const button = await page.locator("#next").boundingBox();
    assert.ok(button.height >= 18, "the Next button is at least 18 screen px tall on a phone, got " + button.height);
    await context.close();
    return { trail, nextButton: button };
  });

  await check("check-reports-content-cut-off-in-clipping-boxes-and-skips-data-scroll", async () => {
    const rows = 'table(("a", "b"), *[(str(i), str(i)) for i in range(40)])';
    const cut = deck("cut", `COMPONENTS = {"tall": Component('<div style="height:300px;overflow:hidden"><svg viewBox="0 0 100 200" style="width:400px;height:800px;display:block"></svg></div>')}
SLIDES = (Slide("t", "S", "T", "", (${rows},)), Slide("f", "S", "F", "", (component("tall", "Tall"),)))`);
    const r = cli("check", cut);
    assert.notEqual(r.status, 0, "check must fail");
    const report = JSON.parse(fs.readFileSync(path.join(cut, "export", "check", "check.json"), "utf8"));
    const problems = JSON.stringify(report);
    assert.match(problems, /table-scroll hides \d+ px of its content below its bottom edge/);
    assert.match(problems, /svg is cut off by \d+ px/);
    const ok = deck("scroll", `COMPONENTS = {"box": Component('<div data-scroll style="height:200px;overflow:auto"><div style="height:900px"></div></div>')}
SLIDES = (Slide("s", "S", "S", "", (component("box", "Box"),)),)`);
    const r2 = cli("check", ok);
    assert.equal(r2.status, 0, r2.stdout.slice(-400) + r2.stderr);
    return "ok";
  });

  await check("serve-host-listens-beyond-loopback-and-still-prints-a-loopback-url", async () => {
    const { url, log } = await serve(deck("host", three), "--host", "0.0.0.0");
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    assert.match(log(), /Listening on 0\.0\.0\.0:\d+/);
    const response = await fetch(url);
    assert.equal(response.status, 200);
    return url;
  });
} catch (error) {
  report.errors.push(String(error.stack || error));
} finally {
  await browser?.close();
  servers.forEach(s => s.kill("SIGINT"));
  fs.rmSync(work, { recursive: true, force: true });
  report.status = report.errors.length || report.checks.some(c => c.status !== "passed") ? "failed" : "passed";
  fs.writeFileSync(path.join(artifacts, "touch-results.json"), JSON.stringify(report, null, 2) + "\n");
}
console.log(JSON.stringify(report, null, 2));
if (report.status !== "passed") process.exitCode = 1;
