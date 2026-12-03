#!/usr/bin/env bun
/**
 * launch.ts -- the double-click entry point: update if a new zip arrived, then
 * start the home page and open the browser.
 *
 *     bun hl7-bench\launch.ts                run from the workspace folder
 *     bun hl7-bench\launch.ts --yes          install a waiting update without asking
 *     bun hl7-bench\launch.ts --no-update    skip the update check
 *     bun hl7-bench\launch.ts --port 7400
 *     bun hl7-bench\launch.ts --no-browser
 *     bun hl7-bench\launch.ts --shortcut     put a launcher on the Desktop
 *
 * Layout this expects (the work PC has no git and no admin rights):
 *
 *     C:\HL7-Workspace\
 *       incoming\                  new hl7-bench-*.zip and PortableGit-*-64-bit.7z.exe land here
 *       tools\PortableGit\         unpacked by this script, if the exe was dropped in incoming
 *       <Interface>\               the workspace: bun.exe, .env, *.local.ts, hl7-bench.cmd
 *         hl7-bench\               this code, unzipped
 *
 * The workspace is the current folder. The bench code is wherever this file
 * is. An update replaces only the hl7-bench folder: the old one is renamed to
 * hl7-bench.bak-<date>-<time> (the two newest are kept), so a bad update is
 * undone by renaming a folder back. .env and *.local.* files are never touched;
 * assertSafeTarget enforces that before every create, rename and delete.
 *
 * Nothing here uses a shell. Child processes get argv arrays; the two
 * PowerShell calls and `cmd /c start` are fixed strings, and any path goes in
 * through an environment variable, not into the command text.
 */

import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";

import { findGit, portableGitDir, portableGitExe } from "./gitpath";

const BENCH = import.meta.dir;
const IS_WINDOWS = process.platform === "win32";
const DEFAULT_PORT = 7316;

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

export interface Args {
  yes: boolean;
  noUpdate: boolean;
  noBrowser: boolean;
  shortcut: boolean;
  help: boolean;
  /** Record the newest zip in incoming as the installed one (the .cmd just unpacked it). */
  adopt?: boolean;
  port?: number;
}

export type ParsedArgs = { ok: true; args: Args } | { ok: false; error: string };

export const USAGE = `usage: bun hl7-bench\\launch.ts [options]

  --yes          install a waiting update without asking
  --no-update    skip the update check
  --port N       port for the home page (1-65535, default ${DEFAULT_PORT})
  --no-browser   do not open the browser
  --shortcut     put a double-click launcher on the Desktop, then exit
  --adopt        record the newest zip in incoming as installed (first run, after the .cmd unpacked it)
  --help         this text`;

export function parseArgs(argv: string[]): ParsedArgs {
  const args: Args = { yes: false, noUpdate: false, noBrowser: false, shortcut: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--yes") args.yes = true;
    else if (a === "--no-update") args.noUpdate = true;
    else if (a === "--no-browser") args.noBrowser = true;
    else if (a === "--shortcut") args.shortcut = true;
    else if (a === "--adopt") args.adopt = true;
    else if (a === "--help" || a === "-h") args.help = true;
    else if (a === "--port") {
      const v = argv[++i];
      if (v === undefined || !/^\d+$/.test(v) || Number(v) < 1 || Number(v) > 65535) {
        return { ok: false, error: `--port needs a whole number from 1 to 65535, got ${v === undefined ? "nothing" : `"${v}"`}` };
      }
      args.port = Number(v);
    } else {
      return { ok: false, error: `unknown argument "${a}"` };
    }
  }
  return { ok: true, args };
}

/**
 * The arguments the re-launched copy gets after an install: everything that
 * shapes the session, nothing that was about installing.
 */
export function forwardArgs(args: Args): string[] {
  const out: string[] = [];
  if (args.port !== undefined) out.push("--port", String(args.port));
  if (args.noBrowser) out.push("--no-browser");
  return out;
}

// ---------------------------------------------------------------------------
// Which file is newest, and is it already installed
// ---------------------------------------------------------------------------

export const ZIP_PATTERN = /^hl7-bench-.*\.zip$/i;
export const GIT_PATTERN = /^PortableGit-.*-64-bit\.7z\.exe$/i;

export interface Candidate {
  name: string;
  path: string;
  size: number;
  mtimeMs: number;
}

/** What an .installed.json says it holds. */
export interface InstalledRecord {
  name: string;
  size: number;
  mtimeMs: number;
}

/**
 * Newest regular file in `dir` whose name matches `pattern`, by mtime. Equal
 * mtimes fall back to the name, descending, so the answer never depends on the
 * order the OS lists a folder. A missing folder is not an error: a workspace
 * with no incoming folder just has nothing to update from.
 */
export function pickNewest(dir: string, pattern: RegExp): Candidate | undefined {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return undefined;
  const found: Candidate[] = [];
  for (const name of readdirSync(dir)) {
    if (!pattern.test(name)) continue;
    const path = join(dir, name);
    let st;
    try {
      st = statSync(path);
    } catch {
      // Removed between the listing and the stat (a download being cleaned up). Not a candidate.
      continue;
    }
    if (st.isFile()) found.push({ name, path, size: st.size, mtimeMs: st.mtimeMs });
  }
  found.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
  return found[0];
}

/**
 * Read an .installed.json. Missing, unreadable, or the wrong shape all mean
 * "no record", which makes the newest file get offered: the safe direction.
 * `key` is the field that holds the file name ("zip" for the bench, "file" for
 * PortableGit).
 */
export function readRecord(path: string, key: string): InstalledRecord | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
  if (typeof raw !== "object" || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  const name = r[key];
  if (typeof name !== "string" || typeof r.size !== "number" || typeof r.mtimeMs !== "number") return undefined;
  return { name, size: r.size, mtimeMs: r.mtimeMs };
}

export type UpdateDecision = "nothing" | "up-to-date" | "offer";

/** Only an identical name, size and mtime counts as already installed. */
export function decideUpdate(newest: Candidate | undefined, installed: InstalledRecord | undefined): UpdateDecision {
  if (!newest) return "nothing";
  if (!installed) return "offer";
  const same = installed.name === newest.name && installed.size === newest.size && installed.mtimeMs === newest.mtimeMs;
  return same ? "up-to-date" : "offer";
}

// ---------------------------------------------------------------------------
// Names, plans, and the guard
// ---------------------------------------------------------------------------

const pad = (n: number, width = 2): string => String(n).padStart(width, "0");

/** Local time as YYYYMMDD-HHMMSS, the stamp inside backup and staging names. */
export function stamp(now: Date): string {
  return (
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  );
}

export function backupName(now: Date): string {
  return `hl7-bench.bak-${stamp(now)}`;
}

/** First name from base, base-2, base-3 ... that `exists` says is free. */
export function uniqueName(base: string, exists: (name: string) => boolean): string {
  if (!exists(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!exists(candidate)) return candidate;
  }
}

const BENCH_NAME = /^hl7-bench(\.bak-\d{8}-\d{6}(-\d+)?|\.new-[\w-]+)?$/i;
const GIT_NAME = /^PortableGit(\.bak-\d{8}-\d{6}(-\d+)?|\.new-[\w-]+)?$/i;

function assertSafeChild(parent: string, path: string, allowed: RegExp, what: string): void {
  const p = resolve(path);
  const base = basename(p);
  if (dirname(p) !== resolve(parent)) throw new Error(`refusing ${p}: not directly inside ${parent}`);
  if (base.toLowerCase() === ".env" || /\.local\./i.test(base)) throw new Error(`refusing ${p}: never touches .env or *.local.* files`);
  if (!allowed.test(base)) throw new Error(`refusing ${p}: only ${what} folders may be created, renamed or deleted here`);
}

/**
 * Called before every create, rename and delete in the workspace. The only
 * things the launcher may touch are hl7-bench, hl7-bench.bak-* and
 * hl7-bench.new-* folders directly inside it.
 */
export function assertSafeTarget(workspace: string, path: string): void {
  assertSafeChild(workspace, path, BENCH_NAME, "hl7-bench");
}

/** Same idea for the tools folder: only PortableGit, PortableGit.bak-* and PortableGit.new-*. */
export function assertSafeToolsTarget(toolsDir: string, path: string): void {
  assertSafeChild(toolsDir, path, GIT_NAME, "PortableGit");
}

export interface InstallPlan {
  tmpDir: string;
  current: string;
  backup: string;
  staged: string;
}

export function planInstall(opts: { workspace: string; zipName: string; now: Date }): InstallPlan {
  const { workspace, now } = opts;
  const tmpDir = join(workspace, `hl7-bench.new-${stamp(now)}`);
  return {
    tmpDir,
    current: join(workspace, "hl7-bench"),
    backup: join(workspace, backupName(now)),
    // The zip's top folder is hl7-bench/, so it unpacks to <tmp>\hl7-bench.
    staged: join(tmpDir, "hl7-bench"),
  };
}

export interface GitInstallPlan {
  stagingDir: string;
  current: string;
  backup: string;
}

export function planGitInstall(opts: { toolsDir: string; now: Date }): GitInstallPlan {
  const { toolsDir, now } = opts;
  return {
    stagingDir: join(toolsDir, `PortableGit.new-${stamp(now)}`),
    current: portableGitDir(toolsDir),
    backup: join(toolsDir, `PortableGit.bak-${stamp(now)}`),
  };
}

const BACKUP_NAME = /\.bak-(\d{8}-\d{6})(?:-(\d+))?$/i;

/**
 * Backups to delete so only the `keep` newest remain. Newest is by the stamp in
 * the name, then by the -2, -3 suffix. Names that are not backups are never
 * returned, so an unrelated folder in the list is safe.
 */
export function planPrune(names: string[], keep = 2): string[] {
  const backups = names
    .map((name) => ({ name, m: BACKUP_NAME.exec(name) }))
    .filter((b): b is { name: string; m: RegExpExecArray } => b.m !== null)
    .map((b) => ({ name: b.name, stamp: b.m[1]!, n: b.m[2] ? Number(b.m[2]) : 1 }))
    .sort((a, b) => (a.stamp === b.stamp ? b.n - a.n : a.stamp < b.stamp ? 1 : -1));
  return backups.slice(keep).map((b) => b.name);
}

/** Does the unpacked tree look like a bench? home.ts is the one file everything hangs off. */
export function verifyExtracted(tmpDir: string): { ok: true } | { ok: false; problem: string } {
  const home = join(tmpDir, "hl7-bench", "home.ts");
  if (!existsSync(home)) return { ok: false, problem: `the zip does not contain hl7-bench/home.ts (looked for ${home})` };
  return { ok: true };
}

/** Desktop shortcut name: the workspace folder name with Windows-forbidden characters replaced. */
export function shortcutName(workspace: string): string {
  const folder = basename(resolve(workspace)).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim();
  return `hl7-bench (${folder || "workspace"})`;
}

// ---------------------------------------------------------------------------
// Prompt
// ---------------------------------------------------------------------------

/** One line from stdin. EOF before a line counts as no answer, not a hang. */
function readLine(question: string): Promise<string | undefined> {
  return new Promise((resolveLine) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    let answered = false;
    rl.on("close", () => {
      if (!answered) resolveLine(undefined);
    });
    rl.question(question, (answer) => {
      answered = true;
      rl.close();
      resolveLine(answer);
    });
  });
}

/** Default yes. Without --yes and without a terminal there is nobody to ask, so skip rather than block. */
async function confirm(question: string, yes: boolean, what: string): Promise<boolean> {
  if (yes) return true;
  if (!process.stdin.isTTY) {
    console.log(`${what}: skipped, there is no terminal to ask. Run with --yes to install it.`);
    return false;
  }
  const answer = await readLine(`${question} [Y/n] `);
  if (answer === undefined) return false;
  const a = answer.trim().toLowerCase();
  return a === "" || a === "y" || a === "yes";
}

// ---------------------------------------------------------------------------
// Process helpers
// ---------------------------------------------------------------------------

function run(cmd: string[], timeoutMs: number, env?: Record<string, string>): SpawnSyncReturns<string> {
  return spawnSync(cmd[0]!, cmd.slice(1), {
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true,
    env: env ? { ...process.env, ...env } : process.env,
  });
}

function failure(what: string, r: SpawnSyncReturns<string>): string {
  if (r.error) return `${what}: ${r.error.message}`;
  const out = `${r.stderr ?? ""}${r.stdout ?? ""}`.trim();
  return `${what} exited ${r.status}${out ? `: ${out}` : ""}`;
}

function tarPath(): string {
  const system = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
  return existsSync(system) ? system : "tar";
}

/** Unblock-File clears the "downloaded from the internet" mark so SmartScreen does not ask about each file. */
function unblock(dir: string): void {
  const r = run(
    ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", "Get-ChildItem -LiteralPath $env:HLB_DIR -Recurse | Unblock-File"],
    60_000,
    { HLB_DIR: dir },
  );
  if (r.error || r.status !== 0) console.log(`warning: ${failure("Unblock-File", r)} (files still work, Windows may ask once)`);
}

function removeDir(guard: (p: string) => void, path: string): void {
  guard(path);
  rmSync(path, { recursive: true, force: true });
}

/**
 * Replace `current` with `staged`, keeping the old one as `backup`. If the
 * second rename fails the first is undone, so a failure leaves the old install
 * in place.
 */
function swapIn(opts: { current: string; backup: string; staged: string; guard: (p: string) => void }): void {
  const { current, backup, staged, guard } = opts;
  guard(current);
  guard(backup);
  const hadCurrent = existsSync(current);
  if (hadCurrent) renameSync(current, backup);
  try {
    renameSync(staged, current);
  } catch (err) {
    if (existsSync(current)) removeDir(guard, current);
    if (hadCurrent) renameSync(backup, current);
    throw err;
  }
}

function prune(parent: string, prefix: string, keep: number, guard: (p: string) => void): void {
  const names = readdirSync(parent).filter((n) => n.toLowerCase().startsWith(`${prefix.toLowerCase()}.bak-`));
  for (const name of planPrune(names, keep)) {
    try {
      removeDir(guard, join(parent, name));
    } catch (err) {
      console.log(`warning: could not delete old backup ${name}: ${(err as Error).message}`);
    }
  }
}

function recordJson(key: string, c: Candidate): string {
  return `${JSON.stringify({ [key]: c.name, size: c.size, mtimeMs: c.mtimeMs, installedAt: new Date().toISOString() }, null, 2)}\n`;
}

// ---------------------------------------------------------------------------
// Where things are
// ---------------------------------------------------------------------------

export function incomingDir(workspace: string, env: Record<string, string | undefined>): string {
  return env.HL7_BENCH_INCOMING ? resolve(env.HL7_BENCH_INCOMING) : resolve(workspace, "..", "incoming");
}

/** Folder that holds PortableGit: HL7_BENCH_GIT_HOME if set, else tools\ beside incoming\. */
export function toolsDir(incoming: string, env: Record<string, string | undefined>): string {
  return env.HL7_BENCH_GIT_HOME ? resolve(env.HL7_BENCH_GIT_HOME) : resolve(incoming, "..", "tools");
}

// ---------------------------------------------------------------------------
// Install the bench from a zip
// ---------------------------------------------------------------------------

/** Returns true if the new code is in place. A false return leaves the old code running. */
export function installZip(workspace: string, zip: Candidate, now: Date): boolean {
  const plan = planInstall({ workspace, zipName: zip.name, now });
  const guard = (p: string): void => assertSafeTarget(workspace, p);
  let swapped = false;
  try {
    guard(plan.tmpDir);
    mkdirSync(plan.tmpDir);

    const r = run([tarPath(), "-xf", zip.path, "-C", plan.tmpDir], 120_000);
    if (r.error || r.status !== 0) throw new Error(failure("extracting the zip", r));

    const v = verifyExtracted(plan.tmpDir);
    if (!v.ok) throw new Error(v.problem);

    // Written and unblocked while still in staging, so the swap is two renames
    // and a failure before them has nothing to undo.
    writeFileSync(join(plan.staged, ".installed.json"), recordJson("zip", zip));
    if (IS_WINDOWS) unblock(plan.staged);

    const backup = join(workspace, uniqueName(basename(plan.backup), (n) => existsSync(join(workspace, n))));
    swapIn({ current: plan.current, backup, staged: plan.staged, guard });
    swapped = true;
    console.log(`Installed ${zip.name}. Previous version kept as ${basename(backup)} (rename it back to roll back).`);
  } catch (err) {
    console.log(`\nUPDATE FAILED: ${(err as Error).message}`);
    console.log("The existing hl7-bench was left in place. Starting it.\n");
  } finally {
    try {
      if (existsSync(plan.tmpDir)) removeDir(guard, plan.tmpDir);
    } catch (err) {
      console.log(`warning: could not remove ${plan.tmpDir}: ${(err as Error).message}`);
    }
  }
  if (swapped) {
    try {
      prune(workspace, "hl7-bench", 2, guard);
    } catch (err) {
      console.log(`warning: could not prune old backups: ${(err as Error).message}`);
    }
  }
  return swapped;
}

// ---------------------------------------------------------------------------
// Install PortableGit from its self-extractor
// ---------------------------------------------------------------------------

/** Returns true if PortableGit is now in place. */
export function installGit(tools: string, exe: Candidate, now: Date): boolean {
  const plan = planGitInstall({ toolsDir: tools, now });
  const guard = (p: string): void => assertSafeToolsTarget(tools, p);
  let swapped = false;
  try {
    mkdirSync(tools, { recursive: true });
    guard(plan.stagingDir);

    // The 7-Zip self-extractor: -o is the output folder (no space after it), -y
    // answers yes to everything. argv array, so no quoting is involved; keep the
    // tools path free of spaces, as the extractor parses its own command line.
    const r = run([exe.path, `-o${plan.stagingDir}`, "-y"], 300_000);
    if (r.error || r.status !== 0) throw new Error(failure("running the PortableGit extractor", r));

    if (!existsSync(portableGitExe(plan.stagingDir))) {
      throw new Error(`the extractor finished but ${portableGitExe(plan.stagingDir)} does not exist`);
    }
    writeFileSync(join(plan.stagingDir, ".installed.json"), recordJson("file", exe));

    const backup = join(tools, uniqueName(basename(plan.backup), (n) => existsSync(join(tools, n))));
    swapIn({ current: plan.current, backup, staged: plan.stagingDir, guard });
    swapped = true;
    console.log(`Installed ${exe.name} into ${plan.current}.`);
  } catch (err) {
    console.log(`\nPORTABLE GIT INSTALL FAILED: ${(err as Error).message}\n`);
  } finally {
    try {
      if (existsSync(plan.stagingDir)) removeDir(guard, plan.stagingDir);
    } catch (err) {
      console.log(`warning: could not remove ${plan.stagingDir}: ${(err as Error).message}`);
    }
  }
  if (swapped) {
    try {
      prune(tools, "PortableGit", 1, guard);
    } catch (err) {
      console.log(`warning: could not prune old PortableGit backups: ${(err as Error).message}`);
    }
  }
  return swapped;
}

// ---------------------------------------------------------------------------
// Update checks
// ---------------------------------------------------------------------------

const stampText = (c: Candidate): string => new Date(c.mtimeMs).toLocaleString();

/** Offer PortableGit if one is waiting and the installed one is missing or older. */
async function checkGit(incoming: string, tools: string, args: Args): Promise<void> {
  const newest = pickNewest(incoming, GIT_PATTERN);
  const gitDir = portableGitDir(tools);
  const have = existsSync(portableGitExe(gitDir));
  const decision = have ? decideUpdate(newest, readRecord(join(gitDir, ".installed.json"), "file")) : newest ? "offer" : "nothing";
  if (decision !== "offer" || !newest) return;
  if (!IS_WINDOWS) {
    console.log("PortableGit install is Windows-only here; skipping.");
    return;
  }
  if (await confirm(`Install portable git ${newest.name}?`, args.yes, "PortableGit")) installGit(tools, newest, new Date());
}

/** Offer a newer bench zip. Returns true when it was installed and this process should hand over. */
async function checkBench(workspace: string, incoming: string, args: Args): Promise<boolean> {
  const newest = pickNewest(incoming, ZIP_PATTERN);
  const installed = readRecord(join(BENCH, ".installed.json"), "zip");
  if (decideUpdate(newest, installed) !== "offer" || !newest) return false;
  if (!IS_WINDOWS) {
    console.log("Update from zip is Windows-only here; skipping.");
    return false;
  }
  if (!(await confirm(`New hl7-bench in incoming: ${newest.name} (${stampText(newest)}). Install it?`, args.yes, "Update"))) return false;
  return installZip(workspace, newest, new Date());
}

// ---------------------------------------------------------------------------
// Start the home page
// ---------------------------------------------------------------------------

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** "Already running" means a 200 whose body names hl7-bench, not just any listener on the port. */
async function benchAnswers(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1500) });
    return res.status === 200 && (await res.text()).includes("hl7-bench");
  } catch {
    // Connection refused or timed out: nothing (of ours) is listening.
    return false;
  }
}

function openBrowser(url: string): void {
  if (process.platform === "win32") {
    // The empty "" is start's window-title argument; without it a quoted URL is taken as the title.
    run(["cmd.exe", "/c", "start", "", url], 10_000);
  } else if (process.platform === "darwin") {
    run(["open", url], 10_000);
  } else if (Bun.which("xdg-open")) {
    run(["xdg-open", url], 10_000);
  } else {
    console.log(`Open ${url} in a browser.`);
  }
}

function printGitLine(incoming: string, tools: string): void {
  const git = findGit({ env: process.env, toolsDir: tools });
  console.log(git ? `git: ${git}` : `git: not installed (put PortableGit-*-64-bit.7z.exe in ${incoming})`);
}

async function startHome(workspace: string, args: Args): Promise<number> {
  const port = args.port ?? DEFAULT_PORT;
  const url = `http://127.0.0.1:${port}/`;

  if (await benchAnswers(port)) {
    console.log(`hl7-bench is already running at ${url}`);
    if (!args.noBrowser) openBrowser(url);
    return 0;
  }

  // The child is the session, so waiting on it is deliberately unbounded.
  const child = Bun.spawn([process.execPath, join(BENCH, "home.ts"), ...(args.port === undefined ? [] : ["--port", String(port)])], {
    cwd: workspace,
    stdio: ["inherit", "inherit", "inherit"],
  });
  let exitCode: number | undefined;
  void child.exited.then((c) => {
    exitCode = c;
  });

  // Ctrl+C reaches the child directly (same console). This only makes sure we
  // wait for it instead of dying first, and gives up after a few seconds.
  let stopping = false;
  const stop = (): void => {
    stopping = true;
    child.kill();
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (exitCode !== undefined) {
      console.log(`\nThe home page stopped before it answered (exit code ${exitCode}). Read the message above.`);
      return stopping ? 0 : exitCode;
    }
    if (await benchAnswers(port)) {
      console.log(`hl7-bench is running at ${url}  (close this window or press Ctrl+C to stop)`);
      if (!args.noBrowser) openBrowser(url);
      const code = await child.exited;
      return stopping ? 0 : code;
    }
    await sleep(300);
  }
  console.log(`\nThe home page did not answer on ${url} within 20 seconds.`);
  console.log("Another program may be using that port: read the output above, or try --port 7400.");
  child.kill();
  return 1;
}

// ---------------------------------------------------------------------------
// Shortcut
// ---------------------------------------------------------------------------

function makeShortcut(workspace: string): number {
  if (!IS_WINDOWS) {
    console.log("--shortcut makes a Windows Desktop shortcut; nothing to do on this system.");
    return 1;
  }
  const target = join(workspace, "hl7-bench.cmd");
  try {
    if (!existsSync(target)) copyFileSync(join(BENCH, "Tools", "hl7-bench.cmd"), target);
  } catch (err) {
    console.log(`Could not copy hl7-bench.cmd into ${workspace}: ${(err as Error).message}`);
    return 1;
  }
  // Paths travel in environment variables so no quoting of the folder name can break the script.
  const script =
    "$d = [Environment]::GetFolderPath('Desktop'); " +
    "$s = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $d ($env:HLB_NAME + '.lnk'))); " +
    "$s.TargetPath = $env:HLB_TARGET; $s.WorkingDirectory = $env:HLB_WS; " +
    "$s.Description = 'Start hl7-bench for this workspace'; $s.Save(); Write-Output $s.FullName";
  const r = run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script], 30_000, {
    HLB_TARGET: target,
    HLB_WS: workspace,
    HLB_NAME: shortcutName(workspace),
  });
  if (r.error || r.status !== 0) {
    console.log(failure("creating the shortcut", r));
    return 1;
  }
  console.log(`Shortcut created: ${r.stdout.trim()}`);
  return 0;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    console.error(`${parsed.error}\n\n${USAGE}`);
    return 2;
  }
  const args = parsed.args;
  if (args.help) {
    console.log(USAGE);
    return 0;
  }
  const workspace = process.cwd();
  if (args.shortcut) return makeShortcut(workspace);

  const incoming = incomingDir(workspace, process.env);
  const tools = toolsDir(incoming, process.env);

  if (args.adopt) {
    // First run: hl7-bench.cmd unpacked the newest zip itself because there was no
    // launch.ts yet. Record it, so the update check does not offer the same zip again.
    const newest = pickNewest(incoming, ZIP_PATTERN);
    if (newest && !readRecord(join(BENCH, ".installed.json"), "zip")) {
      writeFileSync(join(BENCH, ".installed.json"), recordJson("zip", newest));
      console.log(`Installed ${newest.name} (first run).`);
    }
  }

  if (!args.noUpdate) {
    // A failed check must not stop the bench from starting; say what went wrong and carry on.
    try {
      await checkGit(incoming, tools, args);
      if (await checkBench(workspace, incoming, args)) {
        // This file was just replaced on disk. Hand over to the new copy and stop running old code.
        const child = Bun.spawn(
          [process.execPath, join(workspace, "hl7-bench", "launch.ts"), "--no-update", ...forwardArgs(args)],
          { cwd: workspace, stdio: ["inherit", "inherit", "inherit"] },
        );
        // Ctrl+C reaches the child on the shared console; ignore it here so we wait for it.
        process.on("SIGINT", () => {});
        process.on("SIGTERM", () => child.kill());
        return await child.exited;
      }
    } catch (err) {
      console.log(`Update check failed: ${(err as Error).message}`);
    }
  }

  if (IS_WINDOWS && !existsSync(join(workspace, "hl7-bench.cmd"))) {
    console.log("Tip: bun hl7-bench\\launch.ts --shortcut puts a double-click launcher on your Desktop.");
  }
  printGitLine(incoming, tools);
  return startHome(workspace, args);
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}
