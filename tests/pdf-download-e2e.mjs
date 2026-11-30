// E2E for the PDF button of `serve`: the button appears only when the server can make a PDF, a click (or P) downloads a
// vector PDF with one page per slide and step, the second download reuses the file until the build changes,
// `serve --no-pdf` and a static copy of the build show no button, and a deck that fails to export reports the failure.
// Artifact: artifacts/pdf-download-results.json
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

delete process.env.PYSLIDES_PROFILE;
const repo = fileURLToPath(new URL("../", import.meta.url));
const artifacts = path.join(repo, "artifacts");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "pyslides-pdfdl-"));
const report = { startedAt: new Date().toISOString(), checks: [], errors: [] };
const check = async (id, fn) => {
  try { report.checks.push({ id, status: "passed", evidence: await fn() }); }
  catch (error) { report.checks.push({ id, status: "failed", error: String(error.stack || error) }); }
};
function deck(name, body) {
  const folder = path.join(work, name);
  fs.mkdirSync(path.join(folder, "assets"), { recursive: true });
  fs.writeFileSync(path.join(folder, "deck.py"), "from pyslides import *\n" + body +
    `\nDECK = Deck(slides=SLIDES, title="t", lang="en", components=globals().get("COMPONENTS", {}))\n`);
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
const pages = file => Number(/Pages:\s+(\d+)/.exec(spawnSync("pdfinfo", [file], { encoding: "utf8" }).stdout)?.[1]);

// Two slides, the second with two steps: 1 + 3 = 4 states.
const talk = `COMPONENTS = {"box": Component('<p id="msg">start</p><button id="go" onclick="document.getElementById(\\'msg\\').textContent=\\'end\\'">go</button><button id="mid" onclick="document.getElementById(\\'msg\\').textContent=\\'middle\\'">mid</button>')}
SLIDES = (
    Slide("a", "S", "Alpha slide", "", (text("one"),)),
    Slide("b", "S", "Beta slide", "", (component("box", "Box"),), steps=(step(press("mid")), step(press("go")))),
)`;
fs.mkdirSync(artifacts, { recursive: true });
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.PYSLIDES_BROWSER_EXECUTABLE || undefined, headless: true,
    args: process.platform === "win32" ? [] : ["--no-sandbox"] });
  const folder = deck("talk", talk);
  const { url, log } = await serve(folder);

  await check("button-downloads-a-vector-pdf-of-every-step-and-reuses-it", async () => {
    const page = await browser.newPage({ acceptDownloads: true });
    await page.goto(url);
    const button = page.locator("#downloadPdf");
    await button.waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await button.textContent(), "PDF");
    const started = Date.now();
    const [download] = await Promise.all([page.waitForEvent("download", { timeout: 120000 }), button.click()]);
    const first = Date.now() - started;
    assert.equal(download.suggestedFilename(), "talk.pdf");
    const saved = path.join(artifacts, "pdf-download.pdf");
    await download.saveAs(saved);
    assert.equal(fs.readFileSync(saved).subarray(0, 5).toString(), "%PDF-");
    assert.equal(pages(saved), 4);
    const text = spawnSync("pdftotext", [saved, "-"], { encoding: "utf8" }).stdout;
    assert.match(text, /Beta slide/);
    assert.match(text, /end/);
    assert.match(log(), /PDF: exporting talk\.pdf/);
    assert.equal(await button.textContent(), "PDF");
    // P downloads too; the build has not changed, so the same file comes back without a second export.
    await page.locator("#presentation").focus();
    const again = Date.now();
    const [second] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), page.keyboard.press("p")]);
    const reused = Date.now() - again;
    assert.equal(second.suggestedFilename(), "talk.pdf");
    assert.equal((log().match(/PDF: exporting/g) || []).length, 1, "the second download must not export again");
    await page.close();
    return { firstMs: first, reusedMs: reused };
  });

  await check("a-changed-build-is-exported-again", async () => {
    fs.writeFileSync(path.join(folder, "deck.py"), fs.readFileSync(path.join(folder, "deck.py"), "utf8").replace("Alpha slide", "Gamma slide"));
    // serve rebuilds by itself after the change (see watch-e2e); wait for it.
    for (let i = 0; i < 50 && !/Rebuilt/.test(log()); i++) await new Promise(r => setTimeout(r, 200));
    assert.match(log(), /Rebuilt/);
    const response = await fetch(new URL("__pyslides__/deck.pdf", url));
    assert.equal(response.status, 200);
    const file = path.join(work, "changed.pdf");
    fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()));
    assert.match(spawnSync("pdftotext", [file, "-"], { encoding: "utf8" }).stdout, /Gamma slide/);
    assert.equal((log().match(/PDF: exporting/g) || []).length, 2);
    return "ok";
  });

  await check("serve-no-pdf-and-static-hosting-show-no-button", async () => {
    const off = await serve(deck("off", talk), "--no-pdf");
    const page = await browser.newPage();
    await page.goto(off.url);
    await page.waitForFunction(() => !!window.PySlides);
    await page.waitForTimeout(500);
    assert.equal(await page.locator("#downloadPdf").isHidden(), true);
    assert.equal((await fetch(new URL("__pyslides__/deck.pdf", off.url))).status, 404);
    // A plain static server of the same build (GitHub Pages and the like): the probe gets a 404 and the button stays hidden.
    const root = path.join(folder, "build");
    const statik = http.createServer((req, res) => {
      const file = path.join(root, decodeURIComponent(new URL(req.url, "http://x").pathname));
      const target = fs.existsSync(file) && fs.statSync(file).isDirectory() ? path.join(file, "index.html") : file;
      if (!target.startsWith(root) || !fs.existsSync(target)) { res.writeHead(404); return res.end(); }
      const type = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html" }[path.extname(target)] || "application/octet-stream";
      res.writeHead(200, { "Content-Type": type }); res.end(fs.readFileSync(target));
    });
    await new Promise(resolve => statik.listen(0, "127.0.0.1", resolve));
    await page.goto(`http://127.0.0.1:${statik.address().port}/`);
    await page.waitForFunction(() => !!window.PySlides);
    await page.waitForTimeout(500);
    assert.equal(await page.locator("#downloadPdf").isHidden(), true);
    statik.close();
    await page.close();
    return "ok";
  });

  await check("a-failed-export-shows-on-the-button", async () => {
    const bad = await serve(deck("bad", `SLIDES = (Slide("a", "S", "A", "", (equation(r"\\notamacro x"),)),)`));
    const page = await browser.newPage();
    await page.goto(bad.url);
    const button = page.locator("#downloadPdf");
    await button.waitFor({ state: "visible", timeout: 5000 });
    await button.click();
    await page.waitForFunction(() => document.querySelector("#downloadPdf").textContent === "PDF failed", null, { timeout: 120000 });
    assert.match(await button.getAttribute("title"), /LaTeX error/);
    assert.equal((await fetch(new URL("__pyslides__/deck.pdf", bad.url))).status, 500);
    await page.close();
    return "ok";
  });
} catch (error) {
  report.errors.push(String(error.stack || error));
} finally {
  await browser?.close();
  servers.forEach(s => s.kill("SIGINT"));
  fs.rmSync(work, { recursive: true, force: true });
  report.status = report.errors.length || report.checks.some(c => c.status !== "passed") ? "failed" : "passed";
  fs.writeFileSync(path.join(artifacts, "pdf-download-results.json"), JSON.stringify(report, null, 2) + "\n");
}
console.log(JSON.stringify(report, null, 2));
if (report.status !== "passed") process.exitCode = 1;
