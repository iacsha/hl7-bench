/**
 * guide-routes.ts -- the HTTP side of the guide page (guide.html), served by
 * home.ts on the same port.
 *
 * The guide is the run book for "change a class somebody else wrote": each
 * step on the page asks one of these routes whether it is done, and offers the
 * one action that finishes it. Engine and schema checks (setup-core.ts),
 * files dropped onto the page, and the folder's revision history (vcs.ts).
 *
 * Same rules as the rest of home.ts: bound to 127.0.0.1, every POST carries a
 * header a cross-site page cannot send (checked in home.ts before this runs),
 * and no file argument may leave the workspace.
 */

import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, relative } from "node:path";
import { userInfo } from "node:os";

import { engineStatus, importSchemaXml, listCategories, listStructures } from "./setup-core";
import { schemaMapFromEngine } from "./engine-core";
import * as vcs from "./vcs";
import { irisFailuresThrow } from "./iris-session";

// home.ts is a server: an engine that does not answer must come back as an error
// on the page, never as process.exit taking the whole tools page down with it.
irisFailuresThrow();

const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json; charset=utf-8" } });

async function body<T>(req: Request): Promise<T | null> {
  try { return (await req.json()) as T; } catch { return null; }
}

/** Where dropped files land: the workspace's `prod` folder. */
export const DROP_DIR = "prod";
const DROPPABLE = new Set([".cls", ".hl7", ".txt", ".xml", ".json"]);
/** Upload cap. A class export or a message is far below this; a mistake is not. */
const MAX_UPLOAD = 8 * 1024 * 1024;

/** A dropped file's name, reduced to a safe base name, or why it is refused. */
export function dropName(name: string): { name?: string; error?: string } {
  const base = basename(String(name ?? "").replace(/\\/g, "/")).trim();
  if (!base || base.startsWith(".")) return { error: `"${name}" is not a file name.` };
  if (!/^[\w .()\-]+$/.test(base)) return { error: `"${base}": use letters, digits, spaces, dots, dashes and underscores only.` };
  if (!DROPPABLE.has(extname(base).toLowerCase())) return { error: `"${base}": only ${[...DROPPABLE].join(", ")} files can be dropped here.` };
  return { name: base };
}

/** The class and message files the guide offers, workspace-relative, with times. */
function workFiles(root: string): { file: string; kind: string; modified: number }[] {
  const out: { file: string; kind: string; modified: number }[] = [];
  for (const dir of [root, join(root, DROP_DIR)]) {
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { continue; }
    for (const n of names) {
      const ext = extname(n).toLowerCase();
      const kind = ext === ".cls" ? "class" : ext === ".hl7" || ext === ".txt" ? "message" : ext === ".xml" ? "schema" : "";
      if (!kind || n.startsWith(".")) continue;
      const p = join(dir, n);
      let st;
      try { st = statSync(p); } catch { continue; }
      if (!st.isFile()) continue;
      out.push({ file: relative(root, p).replace(/\\/g, "/"), kind, modified: st.mtimeMs });
    }
  }
  return out.sort((a, b) => b.modified - a.modified);
}

function who(): string {
  try { return process.env.USERNAME || process.env.USER || userInfo().username || "hl7-bench"; } catch { return "hl7-bench"; }
}

/** Handle a guide route, or return undefined so home.ts carries on. */
export async function guideRoute(req: Request, url: URL, root: string, bench: string): Promise<Response | undefined> {
  const p = url.pathname;
  const post = req.method === "POST";

  if (p === "/guide") {
    return new Response(Bun.file(join(bench, "guide.html")), { headers: { "content-type": "text/html; charset=utf-8" } });
  }

  // ---- engine and schema -------------------------------------------------
  if (p === "/setup/engine") return json(engineStatus());
  if (p === "/setup/categories") return json(listCategories());
  if (p === "/setup/structures") return json(listStructures(url.searchParams.get("cat") ?? ""));
  if (p === "/setup/doctype") {
    const dt = url.searchParams.get("dt") ?? "";
    const r = schemaMapFromEngine(dt);
    return json({ docType: dt, segments: r.keys.length, error: r.error });
  }
  if (p === "/setup/import-schema" && post) {
    const b = await body<{ xml?: string }>(req);
    if (!b?.xml) return json({ ok: false, error: "No schema file sent." }, 400);
    if (b.xml.length > MAX_UPLOAD) return json({ ok: false, error: "That file is too large to be a schema export." }, 400);
    return json(importSchemaXml(b.xml));
  }

  // ---- files --------------------------------------------------------------
  if (p === "/files") return json({ dropDir: DROP_DIR, files: workFiles(root) });
  if (p === "/upload" && post) {
    const b = await body<{ name?: string; text?: string; overwrite?: boolean }>(req);
    const n = dropName(b?.name ?? "");
    if (n.error) return json({ ok: false, error: n.error }, 400);
    if (typeof b?.text !== "string" || b.text.length === 0) return json({ ok: false, error: "The file is empty." }, 400);
    if (b.text.length > MAX_UPLOAD) return json({ ok: false, error: "The file is larger than 8 MB." }, 400);
    const dir = join(root, DROP_DIR);
    mkdirSync(dir, { recursive: true });
    const target = join(dir, n.name!);
    if (existsSync(target) && !b.overwrite) return json({ ok: false, exists: true, file: `${DROP_DIR}/${n.name}`, error: `${DROP_DIR}/${n.name} already exists.` }, 409);
    writeFileSync(target, b.text, "utf8");
    return json({ ok: true, file: `${DROP_DIR}/${n.name}` });
  }

  // ---- revision history ---------------------------------------------------
  if (p.startsWith("/vcs")) {
    const exe = vcs.resolveGit(root);
    if (!exe) {
      return json({
        git: null, started: false, changed: [], revisions: [],
        error: "git is not installed. Put PortableGit-*-64-bit.7z.exe in the incoming folder and start hl7-bench again; the launcher installs it.",
      });
    }
    const git = vcs.gitIn(root, exe);
    try {
      if (p === "/vcs") return json({ git: exe, ...vcs.status(git, root) });
      if (!post) return json({ error: "POST only." }, 405);
      const b = (await body<{ note?: string; file?: string; from?: string; to?: string; rev?: string }>(req)) ?? {};
      if (p === "/vcs/start") return json(vcs.start(git, root, who()));
      if (p === "/vcs/save") return json(vcs.save(git, b.note ?? ""));
      if (p === "/vcs/diff") return json(vcs.diff(git, root, { file: b.file || undefined, from: b.from || undefined, to: b.to || undefined }));
      if (p === "/vcs/history") return json({ revisions: vcs.history(git, root, b.file ?? "") });
      if (p === "/vcs/restore") return json(vcs.restore(git, root, b.rev ?? "", b.file ?? ""));
    } catch (e) {
      return json({ ok: false, error: e instanceof Error ? e.message : String(e) }, 400);
    }
  }
  return undefined;
}
