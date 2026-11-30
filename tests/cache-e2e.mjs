// E2E for browser caching under serve: files revalidate by content (ETag), so a file put back with an older
// modification time is not answered with a stale 304 (the folder URL / included); a folder without index.html is not listed; the page names every engine and deck file with ?v=<hash> and
// maps module imports through an import map, so a browser holding an old copy fetches the new one; and an open page
// that already cached the old engine picks up the new one on its automatic reload.
// Artifact: artifacts/cache-results.json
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
const work = fs.mkdtempSync(path.join(os.tmpdir(), "pyslides-cache-"));
const report = { startedAt: new Date().toISOString(), checks: [], errors: [] };
const check = async (id, fn) => {
  try { report.checks.push({ id, status: "passed", evidence: await fn() }); }
  catch (error) { report.checks.push({ id, status: "failed", error: String(error.stack || error) }); }
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (what, fn, ms = 10000) => { for (let t = 0; t < ms; t += 200) { if (await fn()) return; await sleep(200); } throw new Error("timed out: " + what); };
const folder = path.join(work, "talk");
fs.mkdirSync(path.join(folder, "assets"), { recursive: true });
const helper = path.join(folder, "assets", "helper.js");
fs.writeFileSync(helper, `export const word = "first";\n`);
fs.writeFileSync(path.join(folder, "assets", "deck.js"), `import { word } from "/helper.js";
export function init() { document.documentElement.dataset.word = word; }
`);
fs.writeFileSync(path.join(folder, "deck.py"), `from pyslides import *
SLIDES = (Slide("a", "S", "A", "", (text("x"),)), Slide("b", "S", "B", "", (text("y"),)))
DECK = Deck(slides=SLIDES, title="t", lang="en", scripts=("deck.js",))
`);
let server, log = "";
fs.mkdirSync(artifacts, { recursive: true });
let browser;
try {
  server = spawn("python3", ["-m", "pyslides", "serve", folder, "--port", "0", "--no-browser"], { cwd: repo });
  server.stdout.on("data", d => { log += d; });
  server.stderr.on("data", d => { log += d; });
  await until("ready", () => /PySlides ready: /.test(log));
  const url = log.match(/PySlides ready: (\S+)/)[1];
  browser = await chromium.launch({ executablePath: process.env.PYSLIDES_BROWSER_EXECUTABLE || undefined, headless: true,
    args: process.platform === "win32" ? [] : ["--no-sandbox"] });

  await check("revalidation-is-by-content-not-by-date", async () => {
    const first = await fetch(url + "theme.css");
    const etag = first.headers.get("etag");
    assert.match(etag, /^"[0-9a-f]{20}(-gz)?"$/);
    assert.equal(first.headers.get("cache-control"), "no-cache");
    assert.equal((await fetch(url + "theme.css", { headers: { "If-None-Match": etag } })).status, 304);
    // A date in the future used to mean 304 whatever the content; only the ETag decides now.
    assert.equal((await fetch(url + "theme.css", { headers: { "If-Modified-Since": "Wed, 01 Jan 2031 00:00:00 GMT" } })).status, 200);
    return etag;
  });

  await check("the-folder-url-revalidates-like-its-index-html", async () => {
    const etag = (await fetch(url + "index.html")).headers.get("etag");
    assert.match(etag, /^"[0-9a-f]{20}(-gz)?"$/);
    const root = await fetch(url);
    assert.equal(root.headers.get("etag"), etag);
    assert.equal((await fetch(url, { headers: { "If-None-Match": etag } })).status, 304);
    return etag;
  });

  await check("text-goes-out-gzipped-and-fonts-do-not", async () => {
    const plain = await fetch(url + "theme.css", { headers: { "Accept-Encoding": "identity" } });
    assert.equal(plain.headers.get("content-encoding"), null);
    const size = Number(plain.headers.get("content-length")), text = await plain.text();
    const packed = await fetch(url + "theme.css", { headers: { "Accept-Encoding": "gzip" } });
    assert.equal(packed.headers.get("content-encoding"), "gzip");
    assert.equal(packed.headers.get("vary"), "Accept-Encoding");
    const sent = Number(packed.headers.get("content-length"));
    assert.ok(sent < size / 2, `${sent} of ${size} bytes`);
    assert.equal(await packed.text(), text);
    // The two forms have their own tags, and a browser holding either one gets 304.
    assert.equal(packed.headers.get("etag"), plain.headers.get("etag").replace(/"$/, '-gz"'));
    for (const tag of [plain.headers.get("etag"), packed.headers.get("etag")])
      assert.equal((await fetch(url + "theme.css", { headers: { "If-None-Match": tag } })).status, 304);
    const font = await fetch(url + "fonts/pretendard/Pretendard-Light.woff2", { headers: { "Accept-Encoding": "gzip" } });
    assert.equal(font.headers.get("content-encoding"), null);
    return `${size} -> ${sent} bytes`;
  });

  await check("the-japanese-font-is-built-in-only-for-japanese-text", async () => {
    const html = await (await fetch(url)).text();
    assert.doesNotMatch(html, /line-seed-jp/);
    assert.equal((await fetch(url + "fonts/line-seed-jp/line-seed-jp.css")).status, 404);
    assert.ok(!fs.existsSync(path.join(folder, "build", "fonts", "line-seed-jp")));
    const build = (name, lang, body) => {
      const dir = path.join(work, name);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "deck.py"), `from pyslides import *\nDECK = Deck(slides=(Slide("a", "S", "A", "", (text("${body}"),)),), title="t", lang="${lang}")\n`);
      const run = spawnSync("python3", ["-m", "pyslides", "build", dir], { cwd: repo, encoding: "utf8" });
      assert.equal(run.status, 0, run.stderr);
      return /line-seed-jp\.css\?v=/.test(fs.readFileSync(path.join(dir, "build", "index.html"), "utf8")) && fs.existsSync(path.join(dir, "build", "fonts", "line-seed-jp", "line-seed-jp.css"));
    };
    assert.equal(build("kana", "en", "こんにちは"), true, "Japanese text in a slide");
    assert.equal(build("ja", "ja", "x"), true, "lang ja");
    assert.equal(build("ko", "ko", "안녕하세요"), false, "Korean only");
    return "ok";
  });

  await check("folders-are-not-listed", async () => {
    const listing = await fetch(url + "vendor/");
    assert.equal(listing.status, 404);
    assert.doesNotMatch(await listing.text(), /Directory listing/);
    assert.equal((await fetch(url + "vendor", { redirect: "manual" })).status, 301);   // http.server still adds the slash first
    return "404";
  });

  await check("urls-and-module-imports-carry-a-content-version", async () => {
    const html = await (await fetch(url)).text();
    assert.match(html, /src="\/slides\.js\?v=[0-9a-f]{10}"/);
    assert.match(html, /href="\/theme\.css\?v=[0-9a-f]{10}"/);
    const map = JSON.parse(html.match(/<script type="importmap">([^<]*)<\/script>/)[1]).imports;
    for (const name of ["/steps.js", "/laser.js", "/controls.js", "/helper.js", "/deck.js"]) assert.match(map[name], new RegExp(`^${name.replace(".", "\\.")}\\?v=[0-9a-f]{10}$`), name);
    return Object.keys(map).length + " modules";
  });

  await check("an-open-page-gets-a-changed-module-on-its-reload", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(url + "#b");
    await page.waitForFunction(() => document.documentElement.dataset.word === "first");
    await sleep(2500);
    // Same size, and the modification time put back: the old server answered such a request with 304.
    const stat = fs.statSync(helper);
    fs.writeFileSync(helper, `export const word = "after";\n`);
    fs.utimesSync(helper, stat.atime, new Date(stat.mtimeMs - 3600e3));
    await page.waitForFunction(() => document.documentElement.dataset.word === "after", null, { timeout: 15000 });
    assert.equal(await page.evaluate(() => window.PySlides.getSnapshot().slideId), "b");
    // A plain reload (no cache bypass) keeps the new code.
    await page.reload();
    await page.waitForFunction(() => document.documentElement.dataset.word === "after");
    await context.close();
    return "ok";
  });
} catch (error) {
  report.errors.push(String(error.stack || error));
} finally {
  await browser?.close();
  server?.kill("SIGINT");
  fs.rmSync(work, { recursive: true, force: true });
  report.status = report.errors.length || report.checks.some(c => c.status !== "passed") ? "failed" : "passed";
  fs.writeFileSync(path.join(artifacts, "cache-results.json"), JSON.stringify(report, null, 2) + "\n");
}
console.log(JSON.stringify(report, null, 2));
if (report.status !== "passed") process.exitCode = 1;
