// E2E for serve's watch: a change to deck.py rebuilds and the open page reloads on the same slide, a deck.py that does
// not build leaves the last good build served, an engine Python change restarts serve on the same port (an engine that
// does not import does not), files the OS or an editor leaves in assets/ (.DS_Store, vim swap files) neither rebuild nor
// reach the build, and --no-watch turns all of it off.
// Artifact: artifacts/watch-results.json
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
const work = fs.mkdtempSync(path.join(os.tmpdir(), "pyslides-watch-"));
const report = { startedAt: new Date().toISOString(), checks: [], errors: [] };
const check = async (id, fn) => {
  try { report.checks.push({ id, status: "passed", evidence: await fn() }); }
  catch (error) { report.checks.push({ id, status: "failed", error: String(error.stack || error) }); }
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (what, fn, ms = 10000) => { for (let t = 0; t < ms; t += 200) { if (await fn()) return; await sleep(200); } throw new Error("timed out: " + what); };
function deck(name, title) {
  const folder = path.join(work, name);
  fs.mkdirSync(path.join(folder, "assets"), { recursive: true });
  fs.writeFileSync(path.join(folder, "deck.py"), `from pyslides import *
SLIDES = (
    Slide("a", "S", "${title} one", "", (text("x"),)),
    Slide("b", "S", "${title} two", "", (text("y"),)),
)
DECK = Deck(slides=SLIDES, title="t", lang="en")
`);
  return folder;
}
const servers = [];
function serve(folder, ...more) {
  const server = spawn("python3", ["-m", "pyslides", "serve", folder, "--port", "0", "--no-browser", ...more], { cwd: repo });
  servers.push(server);
  let log = "";
  server.stdout.on("data", d => { log += d; });
  server.stderr.on("data", d => { log += d; });
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => { const m = log.match(/PySlides ready: (\S+)/); if (m) { clearInterval(timer); resolve({ url: m[1], log: () => log, server }); } }, 100);
    server.on("exit", code => { clearInterval(timer); reject(new Error("server exited " + code + log)); });
  });
}
const edit = (file, from, to) => fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(from, to));

fs.mkdirSync(artifacts, { recursive: true });
let browser;
const engineFile = path.join(repo, "pyslides", "ui.py"), engineText = fs.readFileSync(engineFile, "utf8");
try {
  browser = await chromium.launch({ executablePath: process.env.PYSLIDES_BROWSER_EXECUTABLE || undefined, headless: true,
    args: process.platform === "win32" ? [] : ["--no-sandbox"] });
  const folder = deck("talk", "Alpha"), source = path.join(folder, "deck.py");
  const { url, log, server } = await serve(folder);

  await check("deck-change-rebuilds-and-the-page-reloads-on-its-slide", async () => {
    const page = await browser.newPage();
    await page.goto(url + "#b");
    await page.waitForFunction(() => window.PySlides?.getSnapshot().slideId === "b");
    await sleep(2500);   // the page has read the first version
    edit(source, "Alpha two", "Beta two");
    await until("rebuild", () => /Rebuilt/.test(log()));
    await page.waitForFunction(() => document.querySelector("#b h1, #b .frametitle, #b")?.textContent.includes("Beta two"), null, { timeout: 10000 });
    assert.equal(await page.evaluate(() => window.PySlides.getSnapshot().slideId), "b");
    await page.close();
    return "ok";
  });

  await check("os-and-editor-junk-in-assets-is-ignored", async () => {
    const rebuilds = () => (log().match(/Rebuilt/g) || []).length, before = rebuilds();
    fs.writeFileSync(path.join(folder, "assets", ".DS_Store"), "junk");
    fs.writeFileSync(path.join(folder, "assets", ".notes.md.swp"), "junk");
    await sleep(3000);
    assert.equal(rebuilds(), before, "a .DS_Store or swap file must not rebuild");
    fs.writeFileSync(path.join(folder, "assets", "real.txt"), "real");
    await until("rebuild after a real asset", () => rebuilds() > before);
    const built = fs.readdirSync(path.join(folder, "build"));
    assert.ok(built.includes("real.txt"));
    assert.ok(!built.includes(".DS_Store") && !built.includes(".notes.md.swp"), built.join(" "));
    return { rebuildsForJunk: 0, built: built.length };
  });

  await check("data-files-and-helper-packages-of-the-deck-rebuild-too", async () => {
    const rebuilds = () => (log().match(/Rebuilt/g) || []).length;
    let before = rebuilds();
    fs.writeFileSync(path.join(folder, "numbers.json"), "[1]");
    await until("rebuild after a data file next to deck.py", () => rebuilds() > before);
    before = rebuilds();
    fs.mkdirSync(path.join(folder, "helpers", "plots"), { recursive: true });
    fs.writeFileSync(path.join(folder, "helpers", "plots", "curves.py"), "X = 1\n");
    await until("rebuild after a module in a helper package", () => rebuilds() > before);
    await sleep(1500);
    before = rebuilds();
    // Not sources: export/ (PDFs, check shots) and files that are not Python below the deck's folder.
    fs.mkdirSync(path.join(folder, "export"), { recursive: true });
    fs.writeFileSync(path.join(folder, "export", "old.py"), "X = 1\n");
    fs.writeFileSync(path.join(folder, "helpers", "figure.pdf"), "x");
    await sleep(3000);
    assert.equal(rebuilds(), before, "export/ and non-Python files in subfolders must not rebuild");
    return "ok";
  });

  await check("a-broken-deck-keeps-the-last-good-build", async () => {
    const before = (log().match(/Rebuilt/g) || []).length;
    edit(source, "DECK = Deck(", "DECK = Deck((");
    await until("failed rebuild", () => /Rebuild failed, still serving the last good build/.test(log()));
    const html = await (await fetch(url)).text();
    assert.match(html, /Beta two/);
    edit(source, "DECK = Deck((", "DECK = Deck(");
    await until("rebuild after the fix", () => (log().match(/Rebuilt/g) || []).length > before);
    return "ok";
  });

  await check("engine-change-restarts-on-the-same-port-unless-it-does-not-import", async () => {
    // Restart right after start, before any rebuild: the version must still change, or open pages would not reload.
    const fresh = await serve(deck("fresh", "Fresh"));
    const first = await (await fetch(fresh.url + "__pyslides__/version")).text();
    fs.writeFileSync(engineFile, engineText + "\n");
    await until("fresh restart", async () => { try { const v = await (await fetch(fresh.url + "__pyslides__/version")).text(); return v !== first; } catch { return false; } }, 15000);
    fs.writeFileSync(engineFile, engineText);
    await until("ready after the second restart", () => (fresh.log().match(/PySlides ready: /g) || []).length === 3, 15000);
    await until("main server restarted too", () => (log().match(/PySlides ready: /g) || []).length === 3, 15000);
    await sleep(1500);
    const version = await (await fetch(url + "__pyslides__/version")).text();
    fs.writeFileSync(engineFile, engineText + "\nthis is not python\n");
    await until("refusal", () => /does not import; not restarting/.test(log()));
    assert.equal(await (await fetch(url + "__pyslides__/version")).text(), version, "the old process keeps serving");
    fs.writeFileSync(engineFile, engineText);
    await until("restart", () => /restarting serve on the same port/.test(log()));
    await until("ready again", () => (log().match(/PySlides ready: /g) || []).length === 4);
    assert.equal(log().match(/PySlides ready: (\S+)/g)[3], "PySlides ready: " + url);
    await until("serving", async () => { try { return (await fetch(url + "__pyslides__/version")).ok; } catch { return false; } });
    const now = await (await fetch(url + "__pyslides__/version")).text();
    assert.notEqual(now, version);
    assert.equal(server.exitCode, null, "the same process id, replaced by exec");
    return { before: version, after: now };
  });

  await check("no-watch-turns-it-off", async () => {
    const other = deck("still", "Gamma"), off = await serve(other, "--no-watch");
    assert.equal((await fetch(off.url + "__pyslides__/version")).status, 404);
    edit(path.join(other, "deck.py"), "Gamma two", "Delta two");
    await sleep(2500);
    assert.doesNotMatch(off.log(), /Rebuilt/);
    assert.match(await (await fetch(off.url)).text(), /Gamma two/);
    return "ok";
  });
} catch (error) {
  report.errors.push(String(error.stack || error));
} finally {
  fs.writeFileSync(engineFile, engineText);
  await browser?.close();
  servers.forEach(s => s.kill("SIGINT"));
  fs.rmSync(work, { recursive: true, force: true });
  report.status = report.errors.length || report.checks.some(c => c.status !== "passed") ? "failed" : "passed";
  fs.writeFileSync(path.join(artifacts, "watch-results.json"), JSON.stringify(report, null, 2) + "\n");
}
console.log(JSON.stringify(report, null, 2));
if (report.status !== "passed") process.exitCode = 1;
