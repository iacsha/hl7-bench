// bun test
//
// The pure parts of launch.ts and gitpath.ts: picking the newest file, deciding
// whether it is already installed, naming and pruning backups, the guard that
// keeps the installer inside hl7-bench* / PortableGit* folders, and argument
// parsing. Temp folders only; no network, no Windows needed.

import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { findGit } from "./gitpath";
import {
  GIT_PATTERN,
  ZIP_PATTERN,
  assertSafeTarget,
  assertSafeToolsTarget,
  backupName,
  decideUpdate,
  forwardArgs,
  incomingDir,
  parseArgs,
  pickNewest,
  planGitInstall,
  planInstall,
  planPrune,
  readRecord,
  shortcutName,
  toolsDir,
  uniqueName,
  verifyExtracted,
  type Args,
} from "./launch";

const made: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "hlb-launch-"));
  made.push(d);
  return d;
}
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

function touch(dir: string, name: string, mtimeSec: number, body = "x"): void {
  const p = join(dir, name);
  writeFileSync(p, body);
  utimesSync(p, mtimeSec, mtimeSec);
}

describe("pickNewest", () => {
  test("picks the zip with the newest mtime", () => {
    const d = tmp();
    touch(d, "hl7-bench-a.zip", 1000);
    touch(d, "hl7-bench-b.zip", 3000);
    touch(d, "hl7-bench-c.zip", 2000);
    expect(pickNewest(d, ZIP_PATTERN)?.name).toBe("hl7-bench-b.zip");
  });

  test("matches names case-insensitively", () => {
    const d = tmp();
    touch(d, "HL7-Bench-Old.ZIP", 1000);
    expect(pickNewest(d, ZIP_PATTERN)?.name).toBe("HL7-Bench-Old.ZIP");
  });

  test("ignores names that do not match and directories that do", () => {
    const d = tmp();
    touch(d, "notes.zip", 5000);
    touch(d, "hl7-bench-1.zip.txt", 5000);
    touch(d, "other-hl7-bench-1.zip", 5000);
    mkdirSync(join(d, "hl7-bench-dir.zip"));
    touch(d, "hl7-bench-real.zip", 1000);
    expect(pickNewest(d, ZIP_PATTERN)?.name).toBe("hl7-bench-real.zip");
  });

  test("breaks an mtime tie by name, descending", () => {
    const d = tmp();
    touch(d, "hl7-bench-a.zip", 1000);
    touch(d, "hl7-bench-c.zip", 1000);
    touch(d, "hl7-bench-b.zip", 1000);
    expect(pickNewest(d, ZIP_PATTERN)?.name).toBe("hl7-bench-c.zip");
  });

  test("returns nothing for an empty folder and for a folder that does not exist", () => {
    const d = tmp();
    expect(pickNewest(d, ZIP_PATTERN)).toBeUndefined();
    expect(pickNewest(join(d, "missing"), ZIP_PATTERN)).toBeUndefined();
  });

  test("finds PortableGit self-extractors by name", () => {
    const d = tmp();
    touch(d, "PortableGit-2.50.0-64-bit.7z.exe", 1000);
    touch(d, "PortableGit-2.50.0-32-bit.7z.exe", 9000);
    touch(d, "PortableGit-notes.txt", 9000);
    expect(pickNewest(d, GIT_PATTERN)?.name).toBe("PortableGit-2.50.0-64-bit.7z.exe");
  });
});

describe("decideUpdate and readRecord", () => {
  function newest(d: string): ReturnType<typeof pickNewest> {
    touch(d, "hl7-bench-1.zip", 2000, "abc");
    return pickNewest(d, ZIP_PATTERN);
  }
  function record(d: string, over: Record<string, unknown> = {}): string {
    const n = newest(d)!;
    const p = join(d, "installed.json");
    writeFileSync(p, JSON.stringify({ zip: n.name, size: n.size, mtimeMs: n.mtimeMs, installedAt: "x", ...over }));
    return p;
  }

  test("nothing to do when there are no zips", () => {
    expect(decideUpdate(undefined, undefined)).toBe("nothing");
  });

  test("offers the newest zip when there is no installed record", () => {
    const d = tmp();
    expect(decideUpdate(newest(d), readRecord(join(d, "none.json"), "zip"))).toBe("offer");
  });

  test("says up to date when name, size and mtime all match", () => {
    const d = tmp();
    const p = record(d);
    expect(decideUpdate(pickNewest(d, ZIP_PATTERN), readRecord(p, "zip"))).toBe("up-to-date");
  });

  test("offers when the size differs", () => {
    const d = tmp();
    const p = record(d, { size: 999 });
    expect(decideUpdate(pickNewest(d, ZIP_PATTERN), readRecord(p, "zip"))).toBe("offer");
  });

  test("offers when the mtime differs", () => {
    const d = tmp();
    const p = record(d, { mtimeMs: 1 });
    expect(decideUpdate(pickNewest(d, ZIP_PATTERN), readRecord(p, "zip"))).toBe("offer");
  });

  test("offers when the name differs", () => {
    const d = tmp();
    const p = record(d, { zip: "hl7-bench-0.zip" });
    expect(decideUpdate(pickNewest(d, ZIP_PATTERN), readRecord(p, "zip"))).toBe("offer");
  });

  test("treats corrupt json as no record and offers", () => {
    const d = tmp();
    newest(d);
    const p = join(d, "bad.json");
    writeFileSync(p, "{not json");
    expect(readRecord(p, "zip")).toBeUndefined();
    expect(decideUpdate(pickNewest(d, ZIP_PATTERN), readRecord(p, "zip"))).toBe("offer");
  });

  test("treats a record with the wrong field types or key as no record", () => {
    const d = tmp();
    const p = join(d, "r.json");
    writeFileSync(p, JSON.stringify({ zip: "a", size: "1", mtimeMs: 2 }));
    expect(readRecord(p, "zip")).toBeUndefined();
    writeFileSync(p, JSON.stringify({ zip: "a", size: 1, mtimeMs: 2 }));
    expect(readRecord(p, "file")).toBeUndefined();
    expect(readRecord(p, "zip")).toEqual({ name: "a", size: 1, mtimeMs: 2 });
  });
});

describe("backups", () => {
  test("backupName is hl7-bench.bak- plus local YYYYMMDD-HHMMSS", () => {
    expect(backupName(new Date(2026, 0, 2, 3, 4, 5))).toBe("hl7-bench.bak-20260102-030405");
  });

  test("uniqueName appends -2, -3 while the name is taken", () => {
    const taken = new Set(["a", "a-2"]);
    expect(uniqueName("a", (n) => taken.has(n))).toBe("a-3");
    expect(uniqueName("b", (n) => taken.has(n))).toBe("b");
  });

  test("planPrune keeps the 2 newest of 4 backups and ignores unrelated names", () => {
    const names = [
      "hl7-bench.bak-20260101-010101",
      "hl7-bench.bak-20260301-010101",
      "hl7-bench.bak-20260201-010101",
      "hl7-bench.bak-20260401-010101",
      "hl7-bench",
      "notes",
      "x.local.ts",
    ];
    expect(planPrune(names).sort()).toEqual(["hl7-bench.bak-20260101-010101", "hl7-bench.bak-20260201-010101"]);
  });

  test("planPrune ranks a -2 suffix newer than the same stamp without one", () => {
    const names = ["hl7-bench.bak-20260101-010101", "hl7-bench.bak-20260101-010101-2", "hl7-bench.bak-20260101-010101-3"];
    expect(planPrune(names, 2)).toEqual(["hl7-bench.bak-20260101-010101"]);
  });

  test("planPrune with keep 1 deletes all but the newest PortableGit backup", () => {
    const names = ["PortableGit.bak-20260101-010101", "PortableGit.bak-20260102-010101", "PortableGit"];
    expect(planPrune(names, 1)).toEqual(["PortableGit.bak-20260101-010101"]);
  });

  test("planPrune deletes nothing when there are fewer backups than keep", () => {
    expect(planPrune(["hl7-bench.bak-20260101-010101"])).toEqual([]);
  });
});

describe("verifyExtracted", () => {
  test("refuses a folder without hl7-bench/home.ts", () => {
    const d = tmp();
    mkdirSync(join(d, "hl7-bench"));
    writeFileSync(join(d, "hl7-bench", "README.md"), "x");
    const v = verifyExtracted(d);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.problem).toContain("home.ts");
  });

  test("accepts a folder with hl7-bench/home.ts", () => {
    const d = tmp();
    mkdirSync(join(d, "hl7-bench"));
    writeFileSync(join(d, "hl7-bench", "home.ts"), "x");
    expect(verifyExtracted(d).ok).toBe(true);
  });
});

describe("planInstall and assertSafeTarget", () => {
  const ws = join(tmpdir(), "hlb-plan-ws");
  const now = new Date(2026, 5, 7, 8, 9, 10);

  test("every path in the plan is a direct child of the workspace and passes the guard", () => {
    const p = planInstall({ workspace: ws, zipName: "hl7-bench-1.zip", now });
    for (const path of [p.tmpDir, p.current, p.backup]) expect(() => assertSafeTarget(ws, path)).not.toThrow();
    expect(p.current).toBe(join(ws, "hl7-bench"));
    expect(p.backup).toBe(join(ws, "hl7-bench.bak-20260607-080910"));
    expect(p.tmpDir).toBe(join(ws, "hl7-bench.new-20260607-080910"));
    expect(p.staged).toBe(join(p.tmpDir, "hl7-bench"));
  });

  test("no planned path is .env or a *.local.* file", () => {
    const p = planInstall({ workspace: ws, zipName: "hl7-bench-1.zip", now });
    for (const path of [p.tmpDir, p.current, p.backup, p.staged]) {
      expect(path.endsWith(".env")).toBe(false);
      expect(path).not.toContain(".local.");
    }
  });

  test("the guard refuses .env", () => {
    expect(() => assertSafeTarget(ws, join(ws, ".env"))).toThrow();
  });

  test("the guard refuses a *.local.* file", () => {
    expect(() => assertSafeTarget(ws, join(ws, "x.local.ts"))).toThrow();
    expect(() => assertSafeTarget(ws, join(ws, "hl7-bench.local.ts"))).toThrow();
  });

  test("the guard refuses a path outside the workspace", () => {
    expect(() => assertSafeTarget(ws, join(tmpdir(), "hl7-bench"))).toThrow();
    expect(() => assertSafeTarget(ws, join(ws, "..", "hl7-bench"))).toThrow();
    expect(() => assertSafeTarget(ws, join(ws, "..\\hl7-bench"))).toThrow();
  });

  test("the guard refuses a nested path inside hl7-bench", () => {
    expect(() => assertSafeTarget(ws, join(ws, "hl7-bench", "home.ts"))).toThrow();
    expect(() => assertSafeTarget(ws, join(ws, "hl7-bench", ".env"))).toThrow();
  });

  test("the guard refuses folders that merely start like hl7-bench", () => {
    expect(() => assertSafeTarget(ws, join(ws, "hl7-bench-old"))).toThrow();
    expect(() => assertSafeTarget(ws, join(ws, "hl7-bench.bak-2026"))).toThrow();
    expect(() => assertSafeTarget(ws, join(ws, "incoming"))).toThrow();
  });

  test("the guard accepts hl7-bench, a backup with a suffix, and a staging folder", () => {
    for (const n of ["hl7-bench", "hl7-bench.bak-20260607-080910", "hl7-bench.bak-20260607-080910-2", "hl7-bench.new-20260607-080910"]) {
      expect(() => assertSafeTarget(ws, join(ws, n))).not.toThrow();
    }
  });
});

describe("PortableGit plan and guard", () => {
  const tools = join(tmpdir(), "hlb-plan-tools");
  const now = new Date(2026, 5, 7, 8, 9, 10);

  test("planGitInstall paths are PortableGit, .bak- and .new- directly in the tools folder", () => {
    const p = planGitInstall({ toolsDir: tools, now });
    expect(p.current).toBe(join(tools, "PortableGit"));
    expect(p.backup).toBe(join(tools, "PortableGit.bak-20260607-080910"));
    expect(p.stagingDir).toBe(join(tools, "PortableGit.new-20260607-080910"));
    for (const path of [p.current, p.backup, p.stagingDir]) expect(() => assertSafeToolsTarget(tools, path)).not.toThrow();
  });

  test("the tools guard refuses everything else, including bench folders and nested paths", () => {
    expect(() => assertSafeToolsTarget(tools, tools)).toThrow();
    expect(() => assertSafeToolsTarget(tools, join(tools, "hl7-bench"))).toThrow();
    expect(() => assertSafeToolsTarget(tools, join(tools, "other"))).toThrow();
    expect(() => assertSafeToolsTarget(tools, join(tools, "PortableGit", "cmd"))).toThrow();
    expect(() => assertSafeToolsTarget(tools, join(tmpdir(), "PortableGit"))).toThrow();
    expect(() => assertSafeToolsTarget(tools, join(tools, ".env"))).toThrow();
  });

  test("the bench guard refuses PortableGit folders", () => {
    expect(() => assertSafeTarget(tools, join(tools, "PortableGit"))).toThrow();
  });
});

describe("findGit", () => {
  function fakeExe(path: string): void {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, "#!/bin/sh\n");
    chmodSync(path, 0o755);
  }

  test("an existing HL7_BENCH_GIT wins over the portable copy and PATH", () => {
    const d = tmp();
    const explicit = join(d, "mine", "git.exe");
    fakeExe(explicit);
    fakeExe(join(d, "tools", "PortableGit", "cmd", "git.exe"));
    fakeExe(join(d, "bin", "git"));
    expect(findGit({ env: { HL7_BENCH_GIT: explicit, PATH: join(d, "bin") }, toolsDir: join(d, "tools") })).toBe(explicit);
  });

  test("a missing HL7_BENCH_GIT falls through to the portable copy", () => {
    const d = tmp();
    const portable = join(d, "tools", "PortableGit", "cmd", "git.exe");
    fakeExe(portable);
    expect(findGit({ env: { HL7_BENCH_GIT: join(d, "nope.exe"), PATH: "" }, toolsDir: join(d, "tools") })).toBe(portable);
  });

  test("the portable copy wins over git on PATH", () => {
    const d = tmp();
    const portable = join(d, "tools", "PortableGit", "cmd", "git.exe");
    fakeExe(portable);
    fakeExe(join(d, "bin", "git"));
    expect(findGit({ env: { PATH: join(d, "bin") }, toolsDir: join(d, "tools") })).toBe(portable);
  });

  test("git on PATH is used when nothing else exists", () => {
    const d = tmp();
    fakeExe(join(d, "bin", "git"));
    expect(findGit({ env: { PATH: join(d, "bin") }, toolsDir: join(d, "tools") })).toBe(join(d, "bin", "git"));
  });

  test("returns undefined when there is no git anywhere", () => {
    const d = tmp();
    expect(findGit({ env: { PATH: join(d, "empty") }, toolsDir: join(d, "tools") })).toBeUndefined();
    expect(findGit({ env: {}, toolsDir: join(d, "tools") })).toBeUndefined();
  });
});

describe("parseArgs", () => {
  function ok(argv: string[]): Args {
    const r = parseArgs(argv);
    if (!r.ok) throw new Error(r.error);
    return r.args;
  }

  test("no arguments gives all flags off and no port", () => {
    expect(ok([])).toEqual({ yes: false, noUpdate: false, noBrowser: false, shortcut: false, help: false });
  });

  test("reads every flag", () => {
    const a = ok(["--yes", "--no-update", "--no-browser", "--shortcut", "--help", "--port", "7400"]);
    expect(a).toEqual({ yes: true, noUpdate: true, noBrowser: true, shortcut: true, help: true, port: 7400 });
  });

  test("accepts the port limits 1 and 65535", () => {
    expect(ok(["--port", "1"]).port).toBe(1);
    expect(ok(["--port", "65535"]).port).toBe(65535);
  });

  test("rejects ports that are zero, too big, fractional, negative, not a number, or missing", () => {
    for (const bad of [["--port", "0"], ["--port", "65536"], ["--port", "7.5"], ["--port", "-1"], ["--port", "abc"], ["--port"]]) {
      expect(parseArgs(bad).ok).toBe(false);
    }
  });

  test("rejects an unknown argument and names it", () => {
    const r = parseArgs(["--nope"]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("--nope");
  });

  test("forwardArgs keeps port and no-browser and drops yes, no-update, shortcut", () => {
    expect(forwardArgs(ok(["--yes", "--no-update", "--shortcut", "--port", "7400", "--no-browser"]))).toEqual(["--port", "7400", "--no-browser"]);
    expect(forwardArgs(ok(["--yes"]))).toEqual([]);
  });
});

describe("folders and names", () => {
  test("incoming is HL7_BENCH_INCOMING if set, else incoming beside the workspace", () => {
    const ws = join(tmpdir(), "root", "Iface");
    expect(incomingDir(ws, {})).toBe(join(tmpdir(), "root", "incoming"));
    expect(incomingDir(ws, { HL7_BENCH_INCOMING: join(tmpdir(), "drop") })).toBe(join(tmpdir(), "drop"));
  });

  test("tools is beside incoming unless HL7_BENCH_GIT_HOME is set", () => {
    const inc = join(tmpdir(), "root", "incoming");
    expect(toolsDir(inc, {})).toBe(join(tmpdir(), "root", "tools"));
    expect(toolsDir(inc, { HL7_BENCH_GIT_HOME: join(tmpdir(), "t") })).toBe(join(tmpdir(), "t"));
  });

  test("shortcutName replaces characters Windows forbids in file names", () => {
    expect(shortcutName(join(tmpdir(), "Lab Orders"))).toBe("hl7-bench (Lab Orders)");
    expect(shortcutName(join(tmpdir(), 'a:b*c?"d'))).toBe("hl7-bench (a_b_c__d)");
  });
});
