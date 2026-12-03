/**
 * setup-core.ts -- what the guide page asks the engine before any change starts.
 *
 * Three questions, each one a thing that has cost an afternoon when nobody
 * asked it first:
 *
 *   1. Does the engine answer at all, and in which namespace?
 *   2. Which DocTypes does that namespace know? (A category that is missing
 *      makes every path read empty, silently.)
 *   3. Can a schema exported from DEV be loaded here, without the Management
 *      Portal? (EnsLib.HL7.SchemaXML.Import, the same call the Portal makes.)
 *
 * Everything goes through the same session the rest of the bench uses
 * (`runIris`), so a page that says "engine OK" means the overlay will run.
 */

import { NAMESPACE, REMOTE, runIris, engineLabel } from "./iris-session";
import { labDirCheck, osLiteral, writeThrough, writeFailedText, WRITE_FAILED } from "./engine-core";

/** One tagged line out of a session transcript: `TAG|value`. */
function tagged(out: string, tag: string): string[] {
  return out
    .split(/\r?\n/)
    .map((l) => l.replace(/\r+$/, ""))
    .filter((l) => l.startsWith(`${tag}|`))
    .map((l) => l.slice(tag.length + 1));
}

function session(name: string, lines: string[]): { out: string; error?: string } {
  try {
    const r = runIris(name, [`zn ${osLiteral(NAMESPACE)}`, ...lines, `write "DONE|",!`, `halt`].join("\n"), (o) => /DONE\|/.test(o));
    const failed = tagged(r.out, WRITE_FAILED)[0];
    if (failed !== undefined) return { out: r.out, error: writeFailedText(failed) };
    if (!/DONE\|/.test(r.out)) return { out: r.out, error: `The engine did not finish. Last output:\n${r.out.slice(-400)}` };
    return { out: r.out };
  } catch (e) {
    return { out: "", error: e instanceof Error ? e.message : String(e) };
  }
}

export interface EngineStatus {
  ok: boolean;
  label: string;
  namespace: string;
  version?: string;
  interop?: boolean;
  error?: string;
}

/** Does the engine answer, and is the namespace one that can run HL7 classes? */
export function engineStatus(): EngineStatus {
  const r = session("setup", [
    `write "VER|",$ZVERSION,!`,
    `write "INTEROP|",##class(%Dictionary.CompiledClass).%ExistsId("EnsLib.HL7.Message"),!`,
  ]);
  const base = { label: engineLabel(), namespace: NAMESPACE };
  if (r.error) return { ...base, ok: false, error: r.error };
  const interop = tagged(r.out, "INTEROP")[0] === "1";
  return {
    ...base,
    ok: interop,
    version: tagged(r.out, "VER")[0],
    interop,
    error: interop ? undefined : `Namespace ${NAMESPACE} has no EnsLib.HL7.Message: it is not interoperability-enabled. Point IRIS_NAMESPACE at one that is.`,
  };
}

/** Stock HL7 versions ("2.3", "2.5.1") rather than a site's own category. */
export const isStock = (cat: string) => /^\d+(\.\d+)+$/.test(cat);

/** Every schema category the namespace holds, custom ones first. */
export function listCategories(): { categories: { name: string; stock: boolean }[]; error?: string } {
  const r = session("setup", [`set c="" for { set c=$ORDER(^EnsHL7.Schema(c)) quit:c=""  write "CAT|",c,! }`]);
  if (r.error) return { categories: [], error: r.error };
  const names = tagged(r.out, "CAT");
  const categories = names
    .map((name) => ({ name, stock: isStock(name) }))
    .sort((a, b) => Number(a.stock) - Number(b.stock) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  return { categories };
}

/** The message structures (DFT_P03, ADT_A01, ...) one category defines. */
export function listStructures(category: string): { structures: string[]; error?: string } {
  if (!/^[\w.\-]+$/.test(category)) return { structures: [], error: `"${category}" is not a schema category name.` };
  const r = session("setup", [
    `set s="" for { set s=$ORDER(^EnsHL7.Schema(${osLiteral(category)},"MS",s)) quit:s=""  write "MS|",s,! }`,
  ]);
  if (r.error) return { structures: [], error: r.error };
  return { structures: tagged(r.out, "MS") };
}

/**
 * Load a schema category exported from another namespace (the Portal's Export
 * on the HL7 schema page, or `EnsLib.HL7.SchemaXML.Export`). Written into the
 * engine's lab folder first, because IRIS reads its own filesystem.
 */
export function importSchemaXml(xml: string): { ok: boolean; categories: string[]; error?: string } {
  if (!/<Category\b/i.test(xml)) {
    return { ok: false, categories: [], error: `That file has no <Category> element, so it is not an HL7 schema export.` };
  }
  const remote = `${REMOTE}/HL7Bench.SchemaImport.xml`;
  const r = session("setup", [
    labDirCheck(),
    ...writeThrough(remote, xml, "f"),
    `set sc=##class(EnsLib.HL7.SchemaXML).Import(${osLiteral(remote)},.cat)`,
    `write "IMPORT|",$select($system.Status.IsOK(sc):"OK",1:$system.Status.GetErrorText(sc)),!`,
    `if $data(cat)#2 { write "CATS|",cat,! } else { set k="" for { set k=$ORDER(cat(k)) quit:k=""  write "CATS|",k,! } }`,
    `do ##class(%File).Delete(${osLiteral(remote)})`,
  ]);
  if (r.error) return { ok: false, categories: [], error: r.error };
  const status = tagged(r.out, "IMPORT")[0] ?? "no answer";
  const categories = tagged(r.out, "CATS").flatMap((c) => c.split(",")).map((c) => c.trim()).filter(Boolean);
  if (status !== "OK") return { ok: false, categories, error: `Import failed: ${status}` };
  return { ok: true, categories };
}
