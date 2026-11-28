// Tests the database migrations on a throwaway Postgres in Docker, without touching Supabase:
//   1. starts postgres:17-alpine (no published port; removed again at the end)
//   2. applies supabase-stand-in.sql (what a Supabase project already has), then every file in
//      supabase/migrations in name order, each in its own transaction as Supabase does
//   3. checks every .rpc("...") call in src against the functions in the database: each argument
//      the app sends must exist, every argument without a default must be sent, and each function
//      must have exactly one version (PostgREST finds functions by name and argument names)
//   4. runs behaviour-tests.sql, which uses the functions as signed-in users
//
// Usage: npm run test:migrations            needs Docker Desktop running
//        npm run test:migrations -- --keep  leaves the database up to look around in:
//          docker exec -it biznizer-migration-test psql -U postgres
//        then remove it with: docker rm -f biznizer-migration-test

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
const CONTAINER = "biznizer-migration-test";
const IMAGE = "postgres:17-alpine";
const keep = process.argv.includes("--keep");

let docker = null;

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** SQL files with Windows line endings would leave a stray \r on psql's backslash commands. */
const readSql = (file) => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");

function dockerRun(args, input) {
  return spawnSync(docker, args, { encoding: "utf8", input, maxBuffer: 64 * 1024 * 1024 });
}

function stop(message) {
  console.error(`\n${message}`);
  if (docker && !keep) dockerRun(["rm", "-f", CONTAINER]);
  if (docker && keep) console.error(`The database is still up: docker exec -it ${CONTAINER} psql -U postgres`);
  process.exit(1);
}

function findDocker() {
  const candidates = ["docker"];
  // Docker Desktop on Windows is not always on PATH (Git Bash, for one).
  if (process.platform === "win32") candidates.push("C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe");
  let installed = false;
  for (const candidate of candidates) {
    const result = spawnSync(candidate, ["version", "--format", "{{.Server.Version}}"], { encoding: "utf8" });
    if (result.error) continue;
    installed = true;
    if (result.status === 0) return candidate;
  }
  docker = null;
  stop(installed ? "Docker is installed but not running. Start Docker Desktop and try again." : "Docker was not found. Install Docker Desktop to test the migrations.");
}

/** Runs SQL through psql in the container. Errors and notices are merged into stdout in order. */
function psql(sql, extra = []) {
  return dockerRun(["exec", "-i", CONTAINER, "sh", "-c", `psql -U postgres -X -q -v ON_ERROR_STOP=1 ${extra.join(" ")} 2>&1`], sql);
}

/** One value from a query, or null if it failed. */
function query(sql) {
  const result = dockerRun(["exec", CONTAINER, "psql", "-U", "postgres", "-X", "-qtAc", sql]);
  return result.status === 0 ? result.stdout.trim() : null;
}

// ---------- 1. A fresh database ----------

docker = findDocker();
dockerRun(["rm", "-f", CONTAINER]);
console.log(`Starting a throwaway ${IMAGE} (the first run downloads it)...`);
const started = dockerRun(["run", "-d", "--name", CONTAINER, "-e", "POSTGRES_PASSWORD=throwaway", IMAGE]);
if (started.status !== 0) stop(`Could not start Postgres:\n${started.stderr}`);
// The image starts a temporary server to set itself up, then restarts; wait for the real one.
for (let attempt = 0; ; attempt += 1) {
  const logs = dockerRun(["logs", CONTAINER]);
  if (`${logs.stdout}${logs.stderr}`.includes("PostgreSQL init process complete") && query("select 1") === "1") break;
  if (attempt > 120) stop("Postgres did not start within a minute.");
  sleep(500);
}
console.log(query("select version()"));

// ---------- 2. The migrations ----------

const standIn = psql(readSql(path.join(here, "supabase-stand-in.sql")), ["--single-transaction"]);
if (standIn.status !== 0) stop(`The Supabase stand-in failed:\n${standIn.stdout}`);

const migrationsDir = path.join(root, "supabase", "migrations");
const migrations = fs.readdirSync(migrationsDir).filter((name) => name.endsWith(".sql")).sort();
for (const name of migrations) {
  const result = psql(readSql(path.join(migrationsDir, name)), ["--single-transaction"]);
  if (result.status !== 0) stop(`FAIL ${name}\n${result.stdout.split("\n").filter((line) => !line.startsWith("NOTICE")).join("\n").trim()}`);
  console.log(`ok   ${name}`);
}

// ---------- 3. The app's calls against the functions ----------

const functions = JSON.parse(query(
  "select coalesce(json_agg(json_build_object('name', proname, 'args', proargnames[1:pronargs], 'defaults', pronargdefaults)), '[]') from pg_proc where pronamespace = 'public'::regnamespace and prokind = 'f'",
) ?? "[]");
const versions = new Map();
for (const fn of functions) versions.set(fn.name, [...(versions.get(fn.name) ?? []), fn]);

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

let callProblems = 0;
let callCount = 0;
for (const file of sourceFiles(path.join(root, "src"))) {
  const source = fs.readFileSync(file, "utf8");
  for (const match of source.matchAll(/\.rpc\("([a-z_]+)"\s*(,\s*\{)?/g)) {
    callCount += 1;
    const keys = new Set();
    if (match[2]) {
      // The argument object, up to its matching brace. Conditional ...(x ? { key } : {}) keys count too.
      let depth = 1;
      let index = match.index + match[0].length;
      const start = index;
      while (depth > 0 && index < source.length) {
        if (source[index] === "{") depth += 1;
        else if (source[index] === "}") depth -= 1;
        index += 1;
      }
      const body = source.slice(start, index - 1);
      for (const key of body.matchAll(/\b(target_[a-z_]+)\s*:/g)) keys.add(key[1]);
      for (const key of body.matchAll(/[{,]\s*(target_[a-z_]+)\s*(?=[,}])/g)) keys.add(key[1]);
    }
    const where = `${path.relative(root, file)}:${source.slice(0, match.index).split("\n").length}`;
    const found = versions.get(match[1]) ?? [];
    if (found.length !== 1) {
      callProblems += 1;
      console.log(`FAIL ${where} ${match[1]}: ${found.length} versions of this function in the database`);
      continue;
    }
    const params = found[0].args ?? [];
    const required = params.slice(0, params.length - found[0].defaults);
    const unknown = [...keys].filter((key) => !params.includes(key));
    const missing = required.filter((param) => !keys.has(param));
    if (unknown.length || missing.length) {
      callProblems += 1;
      console.log(`FAIL ${where} ${match[1]}:${unknown.length ? ` sends unknown ${unknown.join(", ")}` : ""}${missing.length ? ` misses ${missing.join(", ")}` : ""}`);
    }
  }
}
if (callProblems) stop(`${callProblems} of ${callCount} app calls do not match the database functions.`);
console.log(`ok   all ${callCount} .rpc() calls in src match their functions`);

// ---------- 4. Behaviour ----------

const tests = psql(readSql(path.join(here, "behaviour-tests.sql")));
let passed = 0;
for (const line of tests.stdout.split("\n")) {
  if (line.startsWith("NOTICE:  ok")) {
    passed += 1;
    console.log(line.slice("NOTICE:  ".length));
  } else if (line.startsWith("== ")) {
    console.log(line);
  } else if (/ERROR|FAIL/.test(line)) {
    console.log(line);
  }
}
if (tests.status !== 0) stop(`Behaviour tests stopped after ${passed} passed checks (see the error above).`);

if (keep) console.log(`\nThe database is still up: docker exec -it ${CONTAINER} psql -U postgres`);
else dockerRun(["rm", "-f", CONTAINER]);
console.log(`\n${migrations.length} migrations applied, ${callCount} app calls match, ${passed} behaviour checks passed.`);
