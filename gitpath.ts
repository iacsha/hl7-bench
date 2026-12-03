/**
 * gitpath.ts -- which git.exe the bench should use.
 *
 * The work PC has no system git and no admin rights, so a PortableGit that the
 * launcher unpacks next to the workspace is the usual answer. This module is
 * the one place that knows where to look, so launch.ts (which installs it) and
 * home.ts (which will run it) cannot disagree.
 *
 * Order, first hit wins:
 *   1. HL7_BENCH_GIT         an explicit path to a git executable
 *   2. <tools>\PortableGit\cmd\git.exe
 *   3. `git` on PATH
 *
 * It only looks. It never runs git and never changes anything.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";

export type GitEnv = Record<string, string | undefined>;

/** Where a PortableGit install lives inside the tools folder. */
export function portableGitDir(toolsDir: string): string {
  return join(toolsDir, "PortableGit");
}

/** The git.exe inside a PortableGit folder. cmd\git.exe is the one that is safe to put on PATH. */
export function portableGitExe(gitDir: string): string {
  return join(gitDir, "cmd", "git.exe");
}

/** Pure apart from file-exists checks and the PATH lookup, both driven by the arguments. */
export function findGit(opts: { env: GitEnv; toolsDir: string }): string | undefined {
  const explicit = opts.env.HL7_BENCH_GIT;
  if (explicit && existsSync(explicit)) return explicit;

  const portable = portableGitExe(portableGitDir(opts.toolsDir));
  if (existsSync(portable)) return portable;

  // The PATH used is the one in `env`, not the process's, so a test can prove
  // the lookup without touching the machine it runs on.
  return Bun.which("git", { PATH: opts.env.PATH ?? "" }) ?? undefined;
}
