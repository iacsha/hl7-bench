/**
 * serialize.ts -- spec object back to the TypeScript that produced it.
 *
 * The GUI edits the spec as data. To make that edit stick it has to become
 * `transform.ts` again, because `transform.ts` on disk is what `bench.ts`,
 * `trace.ts`, `emit.ts` and PipeHat all read. Nothing here is a second
 * authoring: this is a printer for a value, and the value is the authoring.
 *
 * WHAT SURVIVES A GUI SAVE AND WHAT DOES NOT
 *
 * Everything before `export const spec` and everything after the literal's
 * closing brace is copied through byte for byte. The doc comment at the top of
 * your transform, the `transform()` shim at the bottom, any helper you wrote:
 * all untouched.
 *
 * Comments INSIDE the spec literal are not part of the value, so this printer
 * never sees them. `rewriteTransform` carries them: the GUI sends them on the
 * value (speccomments.ts), they come off before printing and go back into the
 * printed text by anchor. `specToSource` alone, called by anything else, prints
 * a literal with no comments in it, exactly as before.
 *
 * The one import statement from "./spec" IS rewritten, because the set of
 * constructors a spec needs changes as you edit it, and a stale import list
 * fails at compile time rather than quietly.
 */

import type { Fold, Row, Select, Source, Spec, Step, Unmapped } from "./spec";
import { collectComments, reinsertComments, stripComments } from "./speccomments";
import {
  SOURCE_KINDS, UNMAPPED_KINDS, STEP_KINDS, SELECT_KINDS, FOLD_KINDS,
} from "./spec";

// ---------------------------------------------------------------------------
// Value printing
// ---------------------------------------------------------------------------

const q = (s: string) => JSON.stringify(s);

/** Bare where legal, quoted where not. `{ A01: "A28" }` reads better. */
const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const key = (k: string) => (IDENT.test(k) ? k : q(k));

/**
 * Constructor names this spec needs, so the import line can be regenerated.
 *
 * This collects KINDS and filters a list of CONSTRUCTOR names, which only works
 * because every constructor in spec.ts is named for the kind it builds. Keep it
 * that way when adding one: a constructor whose name differs from its kind is
 * silently dropped from the import line here, and the transform.ts the GUI
 * writes then fails to compile on a save rather than in a test.
 */
export function constructorsUsed(spec: Spec): string[] {
  const used = new Set<string>();
  for (const block of spec.blocks) {
    // A select or fold is a constructor call in the emitted spec exactly like a
    // source is, so it needs its import too. Missed here, the block serializes
    // to something the file cannot resolve.
    if (block.repeat?.select) used.add(block.repeat.select.kind);
    if (block.repeat?.fold) used.add(block.repeat.fold.kind);
    for (const row of block.rows) {
      used.add(row.from.kind);
      if (row.from.kind === "lookup") used.add(row.from.unmapped.kind);
      for (const s of row.via ?? []) used.add(s.kind);
    }
  }
  // Declared order rather than insertion order: the import line should not
  // churn in a diff because you happened to add a row at the top.
  //
  // Built FROM the exported kind lists, never typed out again. This used to be
  // a hand-written array, and a kind missing from it was dropped silently: the
  // spec serialized with a constructor the import line did not name, so the
  // next load died with "prefix is not defined" -- in a file the GUI had just
  // written, which reads as a corrupt save rather than as a missing import.
  const order = [
    ...SOURCE_KINDS,
    ...UNMAPPED_KINDS,
    ...STEP_KINDS,
    ...SELECT_KINDS,
    ...FOLD_KINDS,
  ] as readonly string[];

  return order.filter((n) => used.has(n));
}

function unmapped(u: Unmapped): string {
  switch (u.kind) {
    case "blank": return "blank()";
    case "passthrough": return "passthrough()";
    case "constant": return `constant(${q(u.value)})`;
  }
}

function source(from: Source): string {
  switch (from.kind) {
    case "copy": return `copy(${q(from.path)})`;
    case "literal": return `literal(${q(from.value)})`;
    case "firstOf": return `firstOf(${from.paths.map(q).join(", ")})`;
    case "lookup":
      return `lookup(${q(from.table)}, ${
        from.from ? source(from.from as Source) : q(from.path ?? "")
      }, ${unmapped(from.unmapped)})`;
    case "counter": return "counter()";
    case "event": return "event()";
    case "pickRepeat": {
      const head = `${q(from.path)}, ${from.whereComponent}, ${q(from.equals)}`;
      // "whole" is the constructor default. Printing it adds an argument that
      // says nothing, and the shorter call is the one people copy.
      if (from.take === "whole") return `pickRepeat(${head})`;
      const take = Array.isArray(from.take) ? `[${from.take.join(", ")}]` : String(from.take);
      return `pickRepeat(${head}, ${take})`;
    }
    case "fromFirst":
      return `fromFirst(${q(from.segment)}, ${q(from.nonEmpty)}, ${q(from.path)})`;
    case "fromWhere":
      return `fromWhere(${q(from.segment)}, ${q(from.where)}, ${q(from.equals)}, ${q(from.read)})`;
    case "sameAs": return `sameAs(${q(from.target)})`;
    case "todo": return `todo(${q(from.why)})`;
  }
}

function select(s: Select): string {
  switch (s.kind) {
    case "highest": return `highest(${q(s.path)})`;
    case "equals": return `equals(${q(s.path)}, ${q(s.value)})`;
  }
}

function fold(f: Fold): string {
  switch (f.kind) {
    // "" is the constructor default, and it is the right default: the leading
    // space on a continuation line IS the separator. Printing it adds an
    // argument that says nothing, same reason pickRepeat omits "whole".
    case "continuation":
      return f.join === ""
        ? `continuation(${q(f.path)})`
        : `continuation(${q(f.path)}, ${q(f.join)})`;
  }
}

function step(s: Step): string {
  switch (s.kind) {
    case "date8": return "date8()";
    case "truncate": return `truncate(${s.n})`;
    case "upper": return "upper()";
    case "stripDelims": return "stripDelims()";
    case "stripChars": return `stripChars(${q(s.chars)})`;
    case "defaultTo": return `defaultTo(${q(s.value)})`;
    case "prefix": return `prefix(${q(s.text)})`;
  }
}

/**
 * One row, one line. A mapping is a table and reads like one; breaking rows
 * across lines to respect a column limit is how a table stops looking like a
 * table.
 */
function row(r: Row): string {
  const parts = [`target: ${q(r.target)}`];
  if (r.label) parts.push(`label: ${q(r.label)}`);
  parts.push(`from: ${source(r.from)}`);
  if (r.via?.length) parts.push(`via: [${r.via.map(step).join(", ")}]`);
  if (r.required) parts.push("required: true");
  if (r.note) parts.push(`note: ${q(r.note)}`);
  return `{ ${parts.join(", ")} }`;
}

function record(rows: Record<string, string>, indent: string, expand = false): string {
  const keys = Object.keys(rows);
  if (keys.length === 0) return "{}";
  const inline = `{ ${keys.map((k) => `${key(k)}: ${q(rows[k])}`).join(", ")} }`;
  // One key per line when any key carries a comment: a line holds one
  // end-of-line comment, and three trailing notes on a one-line permit table
  // would leave two with nowhere to go.
  if (!expand && inline.length + indent.length <= 96) return inline;
  return [
    "{",
    ...keys.map((k) => `${indent}  ${key(k)}: ${q(rows[k])},`),
    `${indent}}`,
  ].join("\n");
}

// ---------------------------------------------------------------------------
// The spec literal
// ---------------------------------------------------------------------------

/** Print `export const spec: Spec = { ... };` for this spec. */
export function specToSource(spec: Spec, expand: Set<string> = new Set()): string {
  const out: string[] = ["export const spec: Spec = {"];
  out.push(`  name: ${q(spec.name)},`);
  if (spec.description) out.push(`  description: ${q(spec.description)},`);

  out.push("", "  gate: {");
  out.push(`    path: ${q(spec.gate.path)},`);
  out.push(`    permit: ${record(spec.gate.permit, "    ", expand.has("gate.permit"))},`);
  if (spec.gate.require?.length) {
    out.push("    require: [");
    for (const r of spec.gate.require) {
      // Whichever one the row has. Writing equals for an inTable row would save
      // a gate that compares against "undefined" and refuses everything.
      out.push(
        r.inTable !== undefined
          ? `      { path: ${q(r.path)}, inTable: ${q(r.inTable)} },`
          : `      { path: ${q(r.path)}, equals: ${q(r.equals)} },`,
      );
    }
    out.push("    ],");
  }
  out.push("  },");

  // BridgeLink target facts. Missing from this printer when the second engine
  // arrived, so every GUI save deleted the channel name without a word.
  if (spec.bridgelink) {
    const bl = spec.bridgelink;
    out.push("", "  bridgelink: {");
    out.push(`    channelName: ${q(bl.channelName)},`);
    if (bl.log) out.push(`    log: ${q(bl.log)},`);
    if (bl.note) out.push(`    note: ${q(bl.note)},`);
    if (bl.listenPort !== undefined) out.push(`    listenPort: ${bl.listenPort},`);
    if (bl.sendTo) out.push(`    sendTo: { host: ${q(bl.sendTo.host)}, port: ${bl.sendTo.port} },`);
    out.push("  },");
  }

  // A BridgeLink-only spec has no iris key, and a GUI save must not grow one:
  // the block is printed only when it says something.
  const iris = spec.iris ?? { sourceDocType: "", targetDocType: "" };
  const irisAt = out.length;
  out.push("", "  iris: {");
  if (iris.className) out.push(`    className: ${q(iris.className)},`);
  out.push(`    sourceDocType: ${q(iris.sourceDocType)},`);
  out.push(`    targetDocType: ${q(iris.targetDocType)},`);
  if (iris.create) out.push(`    create: ${q(iris.create)},`);
  if (iris.log) out.push(`    log: ${q(iris.log)},`);
  // Written back or a GUI save silently puts every presence guard back.
  if (iris.alwaysPresent?.length) {
    out.push(`    alwaysPresent: [${iris.alwaysPresent.map(q).join(", ")}],`);
  }

  // The schema category, one structure per line because the definitions are
  // long and a diff on one of them should show which structure moved.
  const sch = iris.schema;
  if (sch) {
    out.push("    schema: {");
    out.push(`      category: ${q(sch.category)},`);
    out.push(`      base: ${q(sch.base)},`);
    if (sch.description) out.push(`      description: ${q(sch.description)},`);
    out.push("      structures: [");
    for (const st of sch.structures) {
      const parts = [`name: ${q(st.name)}`, `definition: ${q(st.definition)}`];
      if (st.note) parts.push(`note: ${q(st.note)}`);
      out.push(`        { ${parts.join(", ")} },`);
    }
    out.push("      ],");
    out.push("    },");
  }

  // externalSchemas, sourceGroups and process. Every one of these was MISSING,
  // and each disappeared the same way: the GUI rewrites the whole spec literal
  // on save, so a key this function does not write is a key the file no longer
  // has. Nothing errors. The three failures that follow are:
  //
  //   sourceGroups   every grouped read resolves to empty in the DTL and
  //                  reports nothing -- the exact silence the header of
  //                  `Block.group` exists to warn about
  //   process        `bun emit.ts process` loses the class name and the
  //                  sendTo, which is the one fact in a spec that cannot be
  //                  derived from the mapping
  //   externalSchemas a declared dependency stops being declared
  const ext = iris.externalSchemas;
  if (ext?.length) {
    out.push("    externalSchemas: [");
    for (const e of ext) out.push(`      { category: ${q(e.category)}, note: ${q(e.note)} },`);
    out.push("    ],");
  }

  const groups = Object.entries(iris.sourceGroups ?? {});
  if (groups.length) {
    out.push(`    sourceGroups: { ${groups.map(([k, v]) => `${key(k)}: ${q(v)}`).join(", ")} },`);
  }

  const proc = iris.process;
  if (proc) {
    out.push("    process: {");
    out.push(`      className: ${q(proc.className)},`);
    out.push(`      sendTo: ${q(proc.sendTo)},`);
    if (proc.comment) out.push(`      comment: ${q(proc.comment)},`);
    // Written back for the same reason the three keys above are. A dropped
    // `transform` silently reverts an inline interface to one that calls a DTL
    // the receiving team refused to deploy -- the class still compiles, and it
    // dies at run time naming a transform nobody agreed to ship. "dtl" is the
    // default, so only the non-default is worth a line in the file.
    if (proc.transform && proc.transform !== "dtl") {
      out.push(`      transform: ${q(proc.transform)},`);
    }
    if (proc.stamp?.length) {
      out.push("      stamp: [");
      for (const st of proc.stamp) {
        out.push(`        { path: ${q(st.path)}, value: ${q(st.value)}, why: ${q(st.why)} },`);
      }
      out.push("      ],");
    }
    out.push("    },");
  }

  out.push("  },");
  const irisSaysNothing = Object.values(iris).every(
    (v) => v === undefined || v === "" || (Array.isArray(v) && v.length === 0),
  );
  if (irisSaysNothing) out.splice(irisAt);

  const tables = Object.keys(spec.tables ?? {});
  if (tables.length) {
    out.push("", "  tables: {");
    for (const name of tables) {
      out.push(`    ${key(name)}: ${record(spec.tables![name], "    ", expand.has(`tables.${name}`))},`);
    }
    out.push("  },");
  }

  out.push("", "  blocks: [");
  for (const block of spec.blocks) {
    out.push("    {");
    out.push(`      id: ${q(block.id)},`);
    if (block.group) out.push(`      group: ${q(block.group)},`);
    // Without this a GUI save turns a bundled block's IN2 rows into validate()
    // failures, and the second coverage's IN2 is unreachable again.
    if (block.bundle?.length) out.push(`      bundle: [${block.bundle.map(q).join(", ")}],`);
    if (block.continuesNumbering) out.push(`      continuesNumbering: true,`);
    // Written back or a GUI save silently un-seeds the block: the form round
    // trip would drop the flag, the emitted class would stop copying the
    // segment, and every field nobody enumerated would quietly stop flowing.
    if (block.wholeSegment) out.push(`      wholeSegment: true,`);
    if (block.seedFrom) out.push(`      seedFrom: ${q(block.seedFrom)},`);
    if (block.note) out.push(`      note: ${q(block.note)},`);
    if (block.repeat) {
      const r = block.repeat;
      // Printed in pipeline order -- skipWhenEmpty, select, fold, max -- because
      // that is the order they run in and the order decides the result.
      const parts = [`over: ${q(r.over)}`];
      if (r.skipWhenEmpty) parts.push(`skipWhenEmpty: ${q(r.skipWhenEmpty)}`);
      if (r.skipValues?.length) parts.push(`skipValues: [${r.skipValues.map(q).join(", ")}]`);
      if (r.select) parts.push(`select: ${select(r.select)}`);
      if (r.fold) parts.push(`fold: ${fold(r.fold)}`);
      if (r.max !== undefined) parts.push(`max: ${r.max}`);
      out.push(`      repeat: { ${parts.join(", ")} },`);
    }
    out.push("      rows: [");
    for (const r of block.rows) out.push(`        ${row(r)},`);
    out.push("      ],");
    out.push("    },");
  }
  out.push("  ],");

  if (spec.sourceInventory?.length) {
    out.push("", "  sourceInventory: [");
    for (const item of spec.sourceInventory) {
      const parts = [`path: ${q(item.path)}`, `label: ${q(item.label)}`];
      if (item.required) parts.push("required: true");
      if (item.note) parts.push(`note: ${q(item.note)}`);
      out.push(`    { ${parts.join(", ")} },`);
    }
    out.push("  ],");
  }

  if (spec.outOfScope?.length) {
    out.push("", "  outOfScope: [");
    for (const s of spec.outOfScope) out.push(`    ${q(s)},`);
    out.push("  ],");
  }

  out.push("};");
  return out.join("\n");
}

/** The `import { ... } from "./spec";` statement this spec needs. */
export function importLine(spec: Spec, from = "./spec"): string {
  const names = [...constructorsUsed(spec), "type Spec"];
  const single = `import { ${names.join(", ")} } from ${q(from)};`;
  if (single.length <= 88) return single;

  // Wrapped by hand rather than by a formatter, because the bench ships no
  // formatter and a file that reformats itself on save is a diff nobody reads.
  const lines: string[] = ["import {"];
  let line = " ";
  for (const n of names) {
    if (line.length + n.length + 2 > 76) {
      lines.push(line.trimEnd());
      line = " ";
    }
    line += ` ${n},`;
  }
  if (line.trim() !== "") lines.push(line.trimEnd());
  lines.push(`} from ${q(from)};`);
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Splicing the literal back into an existing transform.ts
// ---------------------------------------------------------------------------

/** Walk past a quoted string starting at `i`, returning the index after it. */
function skipString(src: string, i: number): number {
  const quote = src[i];
  i++;
  while (i < src.length) {
    if (src[i] === "\\") { i += 2; continue; }
    if (src[i] === quote) return i + 1;
    i++;
  }
  return -1;
}

/**
 * Index of the `}` matching the `{` at `open`, ignoring braces inside strings
 * and comments.
 *
 * Known limit: a backtick inside a `${}` interpolation would end the scan
 * early. No spec literal has one, and a spec literal that needs one is telling
 * you the value should have been a plain string.
 */
export function endOfObject(src: string, open: number): number {
  let depth = 0;
  let i = open;
  while (i < src.length) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") {
      i = src.indexOf("\n", i);
      if (i === -1) return -1;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      if (end === -1) return -1;
      i = end + 2;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      i = skipString(src, i);
      if (i === -1) return -1;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

// The brace body is `[^{}]*` and not `[\s\S]*?` on purpose. A lazy any-char
// body starts matching at the FIRST `import {` in the file and then stretches
// across the intervening statements to reach the closest `} from "./spec"`,
// which silently deletes every named import declared above this one. An import
// specifier list never contains a brace, so refusing to cross one keeps the
// match anchored to the statement it belongs to.
const SPEC_IMPORT = /import\s*\{[^{}]*\}\s*from\s*["']\.\/spec["'];?/;

/**
 * Replace the spec literal and the "./spec" import inside `file`, leaving every
 * other byte alone.
 *
 * Throws with a readable message rather than returning something it is not sure
 * about, because the caller overwrites `transform.ts` with the result.
 */
export function rewriteTransform(file: string, spec: Spec): string {
  const decl = file.indexOf("export const spec");
  if (decl === -1) {
    throw new Error(
      'Could not find "export const spec" in transform.ts, so there is nothing to replace.',
    );
  }
  const open = file.indexOf("{", decl);
  if (open === -1) throw new Error("Found the spec declaration but no opening brace after it.");
  const close = endOfObject(file, open);
  if (close === -1) throw new Error("The spec literal has no matching closing brace.");

  // Swallow a trailing semicolon so the generated one does not double up.
  let after = close + 1;
  while (after < file.length && /[ \t]/.test(file[after])) after++;
  if (file[after] === ";") after++;
  else after = close + 1;

  const head = file.slice(0, decl);
  const tail = file.slice(after);

  if (!SPEC_IMPORT.test(head)) {
    throw new Error('Could not find an import from "./spec" to update.');
  }
  // Comments ride on the value the GUI sends (see speccomments.ts). They come
  // off before printing and go back into the printed text by anchor, so a
  // save keeps them and nothing that prints or imports ever sees one.
  const comments = collectComments(spec);
  const clean = stripComments(spec);
  const expand = new Set(Object.keys(comments).map((p) => p.slice(0, Math.max(0, p.lastIndexOf(".")))));
  return head.replace(SPEC_IMPORT, importLine(clean)) + reinsertComments(specToSource(clean, expand), comments) + tail;
}
