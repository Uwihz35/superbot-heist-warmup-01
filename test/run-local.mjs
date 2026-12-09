// End-to-end check for the entry: boots the vault from the dev kit on an OS-assigned port with the
// practice vault file, runs main.ts against it, and asserts that all three tiers come back correct.
// Usage: node test/run-local.mjs [--quiet]
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..");
const kit = process.env.HEIST_KIT ?? "/home/hatch/workspace/makefun/superbot-heist-warmup-01-kitdl/superbot-heist-warmup-01-kit";
const vaultFile = join(kit, "practice/trial-0/input/env");
const brief = join(kit, "practice/trial-0/input/prompt.txt");
const quiet = process.argv.includes("--quiet");

function fail(message) {
  process.stderr.write("FAIL " + message + "\n");
  process.exitCode = 1;
}

const stateDir = mkdtempSync(join(tmpdir(), "heist-state-"));
const server = spawn(process.execPath, [join(kit, "program/env/server.mjs")], {
  env: {
    ...process.env,
    MAKEFUN_ENV_HOST: "127.0.0.1",
    MAKEFUN_ENV_PORT: "0",
    MAKEFUN_ENV_DATA_DIR: vaultFile,
    MAKEFUN_STATE_DIR: stateDir
  },
  stdio: ["ignore", "pipe", "pipe"]
});
let serverErr = "";
server.stderr.on("data", (b) => (serverErr += b.toString()));

async function ready(timeoutMs = 5000) {
  const file = join(stateDir, "ready");
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("the vault never wrote its ready file: " + serverErr);
}

function runEntry(base) {
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, ["--no-warnings", join(repo, "main.ts")], {
      env: { ...process.env, MAKEFUN_ENV_URL: base, MAKEFUN_PROMPT_FILE: brief },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let out = "";
    child.stdout.on("data", (b) => (out += b.toString()));
    child.stderr.on("data", (b) => (out += b.toString()));
    child.on("exit", (code) => resolveRun({ code, out }));
  });
}

function stop() {
  return new Promise((r) => {
    server.once("exit", r);
    server.kill("SIGTERM");
  });
}

try {
  const { host, port } = await ready();
  const base = "http://" + host + ":" + String(port);
  const run = await runEntry(base);
  if (!quiet) process.stdout.write(run.out);
  if (run.code !== 0) fail("main.ts exited " + String(run.code));
  for (const tier of [1, 2, 3]) {
    if (!run.out.includes("tier " + String(tier) + ": correct=true")) fail("tier " + String(tier) + " was not claimed");
  }
  await stop();
  const state = JSON.parse(readFileSync(join(stateDir, "export/state.json"), "utf8"));
  const claimed = state.claims.filter((c) => c.claimed).map((c) => c.tier);
  if (claimed.join(",") !== "1,2,3") fail("the vault recorded claims " + JSON.stringify(claimed));
  if (state.requests > 400) fail("over the request budget: " + String(state.requests));
  if (state.wrong_claims !== 0) fail("wrong claims: " + String(state.wrong_claims));
  if (state.errors !== 0) fail("error answers: " + String(state.errors));
  process.stdout.write(
    "ok: claimed 1,2,3; requests " + String(state.requests) +
    "; wire " + String(state.wire_bytes) + "; errors " + String(state.errors) + "\n"
  );
} catch (err) {
  fail(err.message);
  try {
    await stop();
  } catch {}
} finally {
  rmSync(stateDir, { recursive: true, force: true });
}
