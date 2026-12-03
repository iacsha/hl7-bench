// bun test
//
// vcs.ts against real git, in throwaway folders. The page is a thin skin over
// these calls, so what is proven here is what the History panel does.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { checkRev, diff, fileAt, gitIn, history, inside, parseStatus, restore, save, start, status } from "./vcs";

const GIT = Bun.which("git");
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function folder() {
  const d = mkdtempSync(join(tmpdir(), "hlb-vcs-"));
  dirs.push(d);
  writeFileSync(join(d, "Acme.Process.cls"), "Class Acme.Process {\r\n}\r\n");
  writeFileSync(join(d, "sample.hl7"), "MSH|^~\\&|A|B\r");
  writeFileSync(join(d, ".env"), "IRIS_NAMESPACE=DEV\n");
  return { d, git: gitIn(d, GIT!) };
}

describe.skipIf(!GIT)("history in a folder", () => {
  test("start writes the ignore file, saves a first revision, and keeps messages and .env out", () => {
    const { d, git } = folder();
    expect(status(git, d).started).toBe(false);
    const r = start(git, d, "tester");
    expect(r.ok).toBe(true);
    const s = status(git, d);
    expect(s.revisions.map((x) => x.note)).toEqual(["Start history for this interface"]);
    expect(s.changed).toEqual([]);
    const tracked = git(["ls-files"]).out.split("\n").filter(Boolean).sort();
    expect(tracked).toEqual([".gitignore", "Acme.Process.cls"]);
    expect(start(git, d, "tester").ok).toBe(false);
  });

  test("CRLF survives byte for byte", () => {
    const { d, git } = folder();
    start(git, d, "tester");
    expect(fileAt(git, d, "HEAD", "Acme.Process.cls").text).toBe("Class Acme.Process {\r\n}\r\n");
  });

  test("save needs a note, says when nothing changed, and records the change", () => {
    const { d, git } = folder();
    start(git, d, "tester");
    expect(save(git, "  ").error).toContain("Write a note");
    expect(save(git, "nothing").error).toContain("Nothing has changed");
    writeFileSync(join(d, "Acme.Process.cls"), "Class Acme.Process {\r\n// OBR as last OBX\r\n}\r\n");
    expect(status(git, d).changed).toEqual([{ file: "Acme.Process.cls", state: "changed" }]);
    expect(diff(git, d, {}).text).toContain("+// OBR as last OBX");
    const r = save(git, "Add OBR as the last OBX");
    expect(r.ok).toBe(true);
    expect(history(git, d, "Acme.Process.cls").map((x) => x.note)).toEqual(["Add OBR as the last OBX", "Start history for this interface"]);
    expect(diff(git, d, { from: r.id! }).text).toContain("+// OBR as last OBX");
  });

  test("restore puts a file back without saving, so it can be looked at first", () => {
    const { d, git } = folder();
    start(git, d, "tester");
    const first = status(git, d).revisions[0]!.id;
    writeFileSync(join(d, "Acme.Process.cls"), "changed\r\n");
    save(git, "change");
    expect(restore(git, d, first, "Acme.Process.cls").ok).toBe(true);
    expect(readFileSync(join(d, "Acme.Process.cls"), "utf8")).toBe("Class Acme.Process {\r\n}\r\n");
    expect(status(git, d).changed.length).toBe(1);
  });
});

describe("inputs that reach git", () => {
  test("paths must stay inside the folder", () => {
    expect(inside("/w/iface", "prod/X.cls")).toBe("prod/X.cls");
    expect(() => inside("/w/iface", "../other/X.cls")).toThrow("not inside");
    expect(() => inside("/w/iface", "/etc/passwd")).toThrow("not inside");
  });
  test("revisions are hashes or HEAD~n, nothing an option could hide in", () => {
    expect(checkRev("a1b2c3d")).toBe("a1b2c3d");
    expect(checkRev("HEAD~2")).toBe("HEAD~2");
    expect(() => checkRev("--output=/tmp/x")).toThrow();
    expect(() => checkRev("main")).toThrow();
  });
  test("porcelain status, renames included", () => {
    expect(parseStatus(" M a.cls\0?? b.json\0R  new.cls\0old.cls\0")).toEqual([
      { file: "a.cls", state: "changed" }, { file: "b.json", state: "new" }, { file: "new.cls", state: "renamed" },
    ]);
  });
});

import { dropName } from "./guide-routes";
describe("files dropped on the guide", () => {
  test("reduced to a base name, known types only", () => {
    expect(dropName("Acme.Process.cls").name).toBe("Acme.Process.cls");
    expect(dropName("..\\..\\evil.cls").name).toBe("evil.cls");
    expect(dropName("a.exe").error).toContain("only");
    expect(dropName(".env").error).toBeDefined();
    expect(dropName("x;rm.cls").error).toContain("letters");
  });
});
