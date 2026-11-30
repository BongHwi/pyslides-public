// Runs the engine's E2E test files as child processes, several at a time.
// Run: node tests/run.mjs [name ...]     e.g. node tests/run.mjs touch pointer
// PYSLIDES_TEST_JOBS=N sets how many files run at once (default: min(4, cores)); 1 runs them one after another.
// Each file's output is printed whole when it ends, then one summary line per file. Every file runs even after a
// failure; the exit code is 1 if any failed.
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
// Files that share nothing: each serves on --port 0 and works in its own temp folder and artifacts/<name>-results.json.
// Longest first, so the short ones fill the gaps at the end.
const parallel = ["robustness", "profile", "clicker", "scaffold", "pdf-download", "presenter", "touch", "vector-pdf",
  "cache", "stage-fit", "pointer", "transitions"];
// Run alone, after the rest: watch edits pyslides/ui.py, which restarts every watching `serve` started from this repo.
const serial = ["watch"];

const wanted = process.argv.slice(2).map(name => name.replace(/^tests\//, "").replace(/(-e2e)?(\.mjs)?$/, ""));
const unknown = wanted.filter(name => !parallel.includes(name) && !serial.includes(name));
if (unknown.length) {
  console.error(`Unknown test file: ${unknown.join(", ")}. Known: ${[...parallel, ...serial].join(", ")}`);
  process.exit(2);
}
const pick = list => wanted.length ? list.filter(name => wanted.includes(name)) : list;
const env = process.env.PYSLIDES_TEST_JOBS;
const jobs = env === undefined || env === "" ? Math.min(4, os.availableParallelism()) : Number(env);
if (!Number.isInteger(jobs) || jobs < 1) {
  console.error(`PYSLIDES_TEST_JOBS must be a whole number of 1 or more, got "${env}"`);
  process.exit(2);
}

const results = [];
function run(name) {
  const file = path.join(here, `${name}-e2e.mjs`);
  const started = performance.now();
  return new Promise(resolve => {
    const child = spawn(process.execPath, [file], { stdio: ["ignore", "pipe", "pipe"] });
    const chunks = [];
    child.stdout.on("data", d => chunks.push(d));
    child.stderr.on("data", d => chunks.push(d));
    const finish = (code, note = "") => {
      const seconds = (performance.now() - started) / 1000;
      const output = Buffer.concat(chunks).toString();
      process.stdout.write(`\n===== ${name} (${code === 0 ? "passed" : "FAILED"}, ${seconds.toFixed(1)} s) =====\n${output}${note}`);
      if (output && !output.endsWith("\n")) process.stdout.write("\n");
      results.push({ name, passed: code === 0, seconds });
      resolve();
    };
    child.on("error", error => finish(1, String(error.stack || error) + "\n"));
    child.on("close", (code, signal) => finish(code, signal ? `killed by ${signal}\n` : ""));
  });
}
async function pool(names, limit) {
  const queue = [...names];
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length) await run(queue.shift());
  }));
}

const started = performance.now();
await pool(pick(parallel), jobs);
await pool(pick(serial), 1);
const total = (performance.now() - started) / 1000;
const failed = results.filter(r => !r.passed);
console.log(`\n===== summary (${jobs} at a time) =====`);
for (const r of results) console.log(`${r.passed ? "pass" : "FAIL"}  ${r.name.padEnd(13)} ${r.seconds.toFixed(1).padStart(6)} s`);
console.log(`${results.length - failed.length} passed, ${failed.length} failed, ${total.toFixed(1)} s in all`);
if (failed.length) process.exitCode = 1;
