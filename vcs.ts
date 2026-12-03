/**
 * vcs.ts -- revision history for one interface folder, through plain git.
 *
 * Each interface lives in its own folder (its class exports, its specs, its
 * changes files), and that folder is its own LOCAL git repository. The page
 * drives it: start history, save a revision with a note, list revisions, see
 * what changed, put a file back the way it was. Underneath it is ordinary git,
 * so anyone can open the same folder in any git tool, and it can push to a
 * company server later if one is ever set up. Nothing here adds a remote.
 *
 * WHAT IS KEPT, AND WHAT IS NOT
 *
 * `.gitignore` is written on first use and leaves out:
 *   - the bench itself (`hl7-bench/`, its backups) and `bun.exe`: they are
 *     tools, updated from a zip, not part of the interface;
 *   - `.env`: machine settings for this PC's IRIS;
 *   - `*.hl7`: messages carry patient data, and git keeps every version of a
 *     file forever. Keep real messages out of history; a synthetic sample can
 *     be added on purpose with `git add -f`.
 *
 * Every git call is an argv array with a timeout, never a shell string, and
 * file arguments must be inside the folder.
 */

import { existsSync, writeFileSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { findGit } from "./gitpath";

export const GITIGNORE = [
  "# hl7-bench interface folder. Local history only: never push employer code",
  "# to a personal remote.",
  "",
  "# The bench and its runtime: tools, updated from a zip.",
  "hl7-bench/",
  "hl7-bench.bak-*/",
  "hl7-bench.new-*/",
  "bun.exe",
  "node_modules/",
  "logs/",
  "",
  "# This PC's IRIS settings.",
  ".env",
  "",
  "# Messages carry patient data, and git keeps every version forever.",
  "# Add a synthetic sample on purpose with: git add -f <file>",
  "*.hl7",
  "",
].join("\r\n");

export type Git = (args: string[], opts?: { input?: string }) => { ok: boolean; out: string; err: string };

/** A git runner bound to one folder and one git executable. */
export function gitIn(root: string, exe: string): Git {
  return (args, opts) => {
    const p = Bun.spawnSync([exe, "-c", "core.quotepath=false", "-c", "color.ui=false", ...args], {
      cwd: root,
      stdin: opts?.input !== undefined ? new TextEncoder().encode(opts.input) : "ignore",
      stdout: "pipe",
      stderr: "pipe",
      timeout: 30_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
    });
    return { ok: p.exitCode === 0, out: p.stdout.toString(), err: p.stderr.toString().trim() };
  };
}

/** A path argument, made relative to the folder and refused if it leaves it. */
export function inside(root: string, file: string): string {
  const abs = isAbsolute(file) ? file : resolve(root, file);
  const rel = relative(root, abs);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new Error(`"${file}" is not inside ${root}.`);
  return rel.replace(/\\/g, "/");
}

/** A revision id: a hex hash prefix or HEAD-relative. Nothing else reaches git as a rev. */
export function checkRev(rev: string): string {
  if (!/^(?:[0-9a-f]{4,40}|HEAD(?:~\d{1,4})?)$/i.test(rev)) throw new Error(`"${rev}" is not a revision id.`);
  return rev;
}

export interface Revision { id: string; date: string; author: string; note: string; files?: string[] }
export interface Status { started: boolean; branch?: string; changed: { file: string; state: string }[]; revisions: Revision[] }

const STATES: Record<string, string> = { M: "changed", A: "added", D: "deleted", R: "renamed", "?": "new" };

/** Parse `git status --porcelain=v1 -z`. */
export function parseStatus(z: string): { file: string; state: string }[] {
  const out: { file: string; state: string }[] = [];
  const parts = z.split("\0").filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    const code = p.slice(0, 2);
    const file = p.slice(3);
    const c = code.trim()[0] ?? "M";
    out.push({ file, state: STATES[c] ?? "changed" });
    if (code.startsWith("R")) i++; // the rename's source path follows
  }
  return out;
}

/** Parse `git log --format=%H%x1f%aI%x1f%an%x1f%s%x1e`. */
export function parseLog(raw: string): Revision[] {
  return raw
    .split("\x1e")
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [id, date, author, note] = r.split("\x1f");
      return { id: id!.slice(0, 10), date: date!, author: author!, note: note ?? "" };
    });
}

export function status(git: Git, root: string, limit = 30): Status {
  if (!existsSync(join(root, ".git"))) return { started: false, changed: [], revisions: [] };
  const b = git(["rev-parse", "--abbrev-ref", "HEAD"]);
  const s = git(["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  const l = git(["log", `-n${limit}`, "--format=%H%x1f%aI%x1f%an%x1f%s%x1e"]);
  return {
    started: true,
    branch: b.ok ? b.out.trim() : undefined,
    changed: s.ok ? parseStatus(s.out) : [],
    revisions: l.ok ? parseLog(l.out) : [], // a fresh repo has no HEAD yet: no revisions
  };
}

/**
 * Start history in this folder: `git init`, the folder's own identity, a
 * `.gitignore` (kept if one exists), and a first revision of what is here.
 */
export function start(git: Git, root: string, who: string): { ok: boolean; error?: string; id?: string } {
  if (existsSync(join(root, ".git"))) return { ok: false, error: "History is already started in this folder." };
  const steps: string[][] = [
    ["init", "-q"],
    ["config", "user.name", who],
    ["config", "user.email", `${who.replace(/[^\w.\-]/g, "")}@localhost`],
    // IRIS exports CRLF; keep files byte for byte as exported.
    ["config", "core.autocrlf", "false"],
  ];
  for (const s of steps) {
    const r = git(s);
    if (!r.ok) return { ok: false, error: `git ${s[0]} failed: ${r.err}` };
  }
  if (!existsSync(join(root, ".gitignore"))) writeFileSync(join(root, ".gitignore"), GITIGNORE, "utf8");
  return save(git, "Start history for this interface");
}

/** Save a revision of everything changed, with a note. */
export function save(git: Git, note: string): { ok: boolean; error?: string; id?: string } {
  const text = note.trim();
  if (!text) return { ok: false, error: "Write a note: what changed and why. It is the only thing a reader of the history sees." };
  const a = git(["add", "-A"]);
  if (!a.ok) return { ok: false, error: `git add failed: ${a.err}` };
  const c = git(["commit", "-q", "-F", "-"], { input: text });
  if (!c.ok) return { ok: false, error: /nothing to commit/.test(c.err + c.out) ? "Nothing has changed since the last revision." : `git commit failed: ${c.err || c.out}` };
  const h = git(["rev-parse", "--short=10", "HEAD"]);
  return { ok: true, id: h.out.trim() };
}

/** Revisions that touched one file. */
export function history(git: Git, root: string, file: string, limit = 50): Revision[] {
  const r = git(["log", `-n${limit}`, "--follow", "--format=%H%x1f%aI%x1f%an%x1f%s%x1e", "--", inside(root, file)]);
  return r.ok ? parseLog(r.out) : [];
}

/**
 * What changed. With no revisions: the working folder against the last saved
 * revision. With one: that revision's own change. With two: between them.
 */
export function diff(git: Git, root: string, opts: { file?: string; from?: string; to?: string }): { ok: boolean; text: string; error?: string } {
  const path = opts.file ? ["--", inside(root, opts.file)] : [];
  const args = opts.from && opts.to
    ? ["diff", checkRev(opts.from), checkRev(opts.to), ...path]
    : opts.from
      ? ["show", "--format=%h  %an  %aI%n%n    %s%n", checkRev(opts.from), ...path]
      : ["diff", "HEAD", ...path];
  const r = git(args);
  return r.ok ? { ok: true, text: r.out } : { ok: false, text: "", error: r.err };
}

/** A file's text at one revision. */
export function fileAt(git: Git, root: string, rev: string, file: string): { ok: boolean; text: string; error?: string } {
  const r = git(["show", `${checkRev(rev)}:${inside(root, file)}`]);
  return r.ok ? { ok: true, text: r.out } : { ok: false, text: "", error: r.err };
}

/**
 * Put one file back the way it was at a revision. The working copy changes;
 * nothing is saved until the next revision, so it shows as changed and can be
 * looked at first.
 */
export function restore(git: Git, root: string, rev: string, file: string): { ok: boolean; error?: string } {
  const r = git(["checkout", checkRev(rev), "--", inside(root, file)]);
  return r.ok ? { ok: true } : { ok: false, error: r.err };
}

/** The git to use: HL7_BENCH_GIT, the portable copy beside the workspaces, or PATH. */
// Same lookup the launcher uses (gitpath.ts), with the same tools folder
// (HL7_BENCH_GIT_HOME, else tools\ beside the workspaces), so the page and the
// launcher never disagree about which git is installed.
export function resolveGit(root: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const toolsDir = env.HL7_BENCH_GIT_HOME ? resolve(env.HL7_BENCH_GIT_HOME) : resolve(root, "..", "tools");
  return findGit({ env, toolsDir });
}

/** Read a small text file, for tests and for the page's "what is ignored" note. */
export const readIgnore = (root: string) => (existsSync(join(root, ".gitignore")) ? readFileSync(join(root, ".gitignore"), "utf8") : "");
