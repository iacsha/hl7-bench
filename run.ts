/**
 * run.ts -- executes a spec against a message. The bench half of `spec.ts`.
 *
 * `runSpec(spec, msg)` rebuilds `msg` in place into the delivered message, so
 * it slots straight into the existing transform contract:
 *
 *     export function transform(msg: Message): void { runSpec(spec, msg); }
 *
 * and everything downstream -- bench.ts, check.ts, gui.ts, the PipeHat
 * provider -- keeps working unchanged.
 *
 * `resolve()` is exported because `trace.ts` needs the SAME resolution the
 * runner uses. If the trace re-derived values on its own you would be back to
 * two authorings of one behaviour, with the document quietly disagreeing with
 * the bench. One code path, two consumers.
 */

import { Message, Segment, type Delims } from "./hl7";
import { XmlMessage, XmlRecord, XmlBuilder, blankRecord, isXmlPath, rootOf } from "./xml";
import { logEvent } from "./log";
import {
  validate, segmentOf, fieldOf, describeSelect, describeFold, seedGuarded, DATALESS,
  inRecord, sourceFormat, targetFormat,
  type Spec, type Source, type Step, type Row, type Block,
  type Repeat, type Select, type Fold, type Engine,
} from "./spec";

// ---------------------------------------------------------------------------

/**
 * A message of either format, and one of its records. The runner uses only
 * the surface both share -- get, all, seg and delims on the message; id, get,
 * set and clone on a record -- so every stage below has one implementation.
 */
export type Doc = Message | XmlMessage;
export type Rec = Segment | XmlRecord;

export interface Ctx {
  msg: Doc;
  /** The target trigger event the gate resolved to. */
  event: string;
  tables: Record<string, Record<string, string>>;
  /** Source segment id being walked, when inside a repeat. */
  repeatOver?: string;
  /** The current source occurrence, when inside a repeat. */
  current?: Rec;
  /**
   * A bundle's companions for the current occurrence, by segment id: the IN2
   * that travels with THIS IN1. A listed id with no entry is a companion this
   * occurrence does not carry, and reads as empty rather than falling through to
   * the message, which would hand coverage 2 the IN2 of coverage 1.
   */
  companions?: { ids: string[]; found: Map<string, Segment> };
  /** 1-based OUTPUT ordinal. Not the source repeat index; see below. */
  ordinal: number;
  /**
   * Every target value written so far in this walk, by target path, for
   * `sameAs`. Shared across the blocks of one walk; `resolve` fills it.
   */
  written?: Map<string, string>;
}

export interface Resolved {
  /** The value before `via` steps. */
  raw: string;
  /** The value written to the target. */
  value: string;
  /** Human labels for the steps that ran, for the trace. */
  steps: string[];
  /** Set when the source was `todo`. */
  todo?: string;
}

export interface RunResult {
  /** The target trigger event. */
  event: string;
  /** Labels of required fields that came out empty. Every one, not the first. */
  missing: string[];
  /** Everything worth saying on stderr: TODOs, unmapped codes, empty tables. */
  notes: string[];
  /** How many target fields were actually assigned. Counted for the log. */
  assigned: number;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/**
 * Read a source path with repeat scoping.
 *
 * Inside a repeat, a path naming the repeated segment reads the CURRENT
 * occurrence. Anything else falls through to the message. This is what makes
 * `IN1-4` inside an IN1 loop mean "this coverage" while `MSH-7` in the same
 * loop still means the header. Without the scoping, coverage two and three
 * would silently be copies of coverage one.
 *
 * Exported for `reads.ts`, which has to read what the RUNNER reads. A report
 * that resolved paths its own way would eventually disagree with the bench, and
 * a disagreeing report is worse than no report: it sends you looking in the
 * wrong file.
 */
export function readPath(ctx: Ctx, path: string): string {
  if (ctx.current && ctx.repeatOver && inRecord(path, ctx.repeatOver)) {
    return ctx.current.get(path);
  }
  if (ctx.companions && !isXmlPath(path) && ctx.companions.ids.includes(segmentOf(path))) {
    return ctx.companions.found.get(segmentOf(path))?.get(path) ?? "";
  }
  return ctx.msg.get(path);
}

/**
 * The segment a path should be read from, honouring repeat scope.
 *
 * Exported alongside `readPath` so the empty-read report can tell "the field is
 * blank" from "the segment is not in this message at all". They look the same
 * in the output and they are completely different problems: the first is a
 * sender question, the second is usually a wrong path or a wrong DocType.
 */
export function segFor(ctx: Ctx, path: string): Rec | undefined {
  if (ctx.current && ctx.repeatOver && inRecord(path, ctx.repeatOver)) return ctx.current;
  if (isXmlPath(path)) return (ctx.msg as XmlMessage).seg(path);
  if (ctx.companions?.ids.includes(segmentOf(path))) return ctx.companions.found.get(segmentOf(path));
  return (ctx.msg as Message).seg(segmentOf(path));
}

/**
 * The companions that follow one occurrence in the source: each bundle id's
 * first segment after it, up to the next segment that is neither the repeat's
 * own nor a bundle member. That run is what the schema calls one group
 * occurrence, IN1grp(k), read off a flat message.
 */
export function companionsOf(msg: Message, current: Segment, ids: string[]): Map<string, Segment> {
  const found = new Map<string, Segment>();
  const at = msg.segments.indexOf(current);
  for (let i = at + 1; i < msg.segments.length; i++) {
    const s = msg.segments[i];
    if (!ids.includes(s.id)) break;
    if (!found.has(s.id)) found.set(s.id, s);
  }
  return found;
}

/** Field number out of a path: 7 from "PV1-7". */
function fieldNumber(path: string): number {
  const n = parseInt(fieldOf(path).split(/[.(]/)[0], 10);
  if (!Number.isFinite(n)) throw new Error(`Cannot read a field number out of "${path}"`);
  return n;
}

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

function resolveSource(ctx: Ctx, from: Source): { raw: string; todo?: string; note?: string } {
  switch (from.kind) {
    case "copy":
      return { raw: readPath(ctx, from.path) };

    case "literal":
      return { raw: from.value };

    case "firstOf": {
      for (let i = 0; i < from.paths.length; i++) {
        const p = from.paths[i];
        const v = readPath(ctx, p);
        if (v === "") continue;
        // Falling past the first path is the interesting case. It means this
        // site does not populate the field the mapping was written against,
        // which is a question for the sending system rather than a shrug.
        const note =
          i === 0 ? undefined : `${from.paths.slice(0, i).join(", ")} empty, fell back to ${p}`;
        return { raw: v, note };
      }
      return { raw: "" };
    }

    case "lookup": {
      // The key either comes from a flat path or through a source that finds
      // the right occurrence first. Same resolver either way, so a nested
      // fromWhere behaves exactly as it does on its own row.
      const key = from.from
        ? resolveSource(ctx, from.from as Source).raw
        : readPath(ctx, from.path ?? "");
      // An empty source is not an unmapped code. Sending the unmapped default
      // for a field the sender simply did not populate invents data.
      if (key === "") return { raw: "" };
      const table = ctx.tables[from.table] ?? {};
      if (key in table) return { raw: table[key] };
      const note = `unmapped ${from.table} code "${key}" from ${from.path}`;
      switch (from.unmapped.kind) {
        case "blank": return { raw: "", note };
        case "passthrough": return { raw: key, note };
        case "constant": return { raw: from.unmapped.value, note };
      }
    }

    case "counter":
      return { raw: String(ctx.ordinal) };

    case "event":
      return { raw: ctx.event };

    case "pickRepeat": {
      // HL7 only: validate() refuses it on an XML source.
      const seg = segFor(ctx, from.path) as Segment | undefined;
      if (!seg) return { raw: "" };
      const id = segmentOf(from.path);
      const f = fieldNumber(from.path);
      const at = (r: number, comp?: number) =>
        seg.get(`${id}-${f}(${r})${comp === undefined ? "" : "." + comp}`);
      for (let r = 1; r <= seg.repCount(f); r++) {
        if (at(r, from.whereComponent) !== from.equals) continue;
        if (from.take === "whole") return { raw: at(r) };
        if (Array.isArray(from.take)) {
          // Joined back together rather than written as one row per component:
          // four rows would put a bare "^^^" on the wire when nothing matches.
          return { raw: from.take.map((c) => at(r, c)).join(ctx.msg.delims.comp) };
        }
        return { raw: at(r, from.take) };
      }
      return { raw: "" };
    }

    case "fromFirst": {
      for (const seg of ctx.msg.all(from.segment)) {
        if (seg.get(from.nonEmpty) === "") continue;
        return { raw: seg.get(from.path) };
      }
      return { raw: "" };
    }

    case "fromWhere": {
      for (const seg of ctx.msg.all(from.segment)) {
        if (seg.get(from.where) !== from.equals) continue;
        return { raw: seg.get(from.read) };
      }
      // Not found is empty, and a `required` row is how you find out. Throwing
      // would refuse a message the interface handles perfectly well when the
      // relative simply is not there.
      return { raw: "" };
    }

    case "sameAs": {
      const w = ctx.written;
      if (!w) return { raw: "" };
      if (w.has(from.target)) return { raw: w.get(from.target)! };
      // Written as components: reassemble in position, empties included, so
      // TXA-5.1/.2/.3 reads back as the composite the target field now holds.
      const parts: string[] = [];
      for (const [k, v] of w) {
        const m = new RegExp(`^${from.target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.(\\d+)$`).exec(k);
        if (m) parts[Number(m[1]) - 1] = v;
      }
      if (parts.length === 0) return { raw: "" };
      return { raw: Array.from(parts, (p) => p ?? "").join(ctx.msg.delims.comp) };
    }

    case "todo":
      return { raw: "", todo: from.why };
  }
}

function applyStep(value: string, step: Step, delims: Delims): { value: string; label: string } {
  switch (step.kind) {
    case "date8":
      return { value: value.slice(0, 8), label: "date8 (YYYYMMDD)" };
    case "truncate":
      return { value: value.slice(0, step.n), label: `truncate ${step.n}` };
    case "upper":
      return { value: value.toUpperCase(), label: "uppercase" };
    case "stripDelims": {
      const bad = [delims.field, delims.comp, delims.rep, delims.esc, delims.sub];
      return {
        value: [...value].filter((c) => !bad.includes(c)).join(""),
        label: "strip delimiters",
      };
    }
    case "stripChars":
      return {
        value: [...value].filter((c) => !step.chars.includes(c)).join(""),
        label: `strip "${step.chars}"`,
      };
    case "defaultTo":
      return {
        value: value === "" ? step.value : value,
        label: `default "${step.value}"`,
      };
    case "prefix":
      return { value: step.text + value, label: `prefix "${step.text}"` };
  }
}

/** Source plus steps. The one place a target value is computed. */
export function resolve(ctx: Ctx, row: Row): Resolved & { note?: string } {
  const { raw, todo, note } = resolveSource(ctx, row.from);
  let value = raw;
  const steps: string[] = [];
  for (const step of row.via ?? []) {
    const applied = applyStep(value, step, ctx.msg.delims);
    value = applied.value;
    steps.push(applied.label);
  }
  const out = { raw, value, steps, todo, note };
  if (!todo) ctx.written?.set(row.target, out.value);
  return out;
}

// ---------------------------------------------------------------------------
// Building the target
// ---------------------------------------------------------------------------

/**
 * An empty segment ready to be assigned into.
 *
 * MSH is special: it needs MSH-2 present from the start, because MSH-1 is the
 * field separator and has no slot, and MSH-2 defines the rest of the
 * delimiters. Building MSH like every other segment produces a header that
 * parses back wrong.
 */
export function blankSegment(id: string, d: Delims): Rec {
  if (isXmlPath(id)) return blankRecord(id);
  return id === "MSH"
    ? new Segment("MSH", ["MSH", d.comp + d.rep + d.esc + d.sub], d)
    : new Segment(id, [id], d);
}

/**
 * The segment a `wholeSegment` block seeds from, or undefined.
 *
 * For a repeat that is the occurrence currently being delivered, so the second
 * NK1 seeds from the second source NK1 and not from the first. For a plain
 * block it is the first source segment with that id.
 *
 * Undefined is a real answer: a spec can seed PV2 from a message that carries
 * no PV2. The caller writes an empty segment in that case, which is what the
 * DTL does too -- `source.{PV2}` on an absent segment is "" and the assign
 * creates the segment anyway.
 */
export function seedSource(ctx: Ctx, block: Block): Rec | undefined {
  return ctx.current ?? ctx.msg.seg(block.seedFrom ?? block.id);
}

/**
 * The target segment a block starts from: a copy of the source when the block
 * seeds, an empty segment otherwise.
 *
 * `clone()` rather than a rebuild through `getField`, because MSH numbers its
 * fields one off from its own array and a rebuild from outside gets MSH wrong.
 */
export function startSegment(ctx: Ctx, block: Block): Rec {
  if (!block.wholeSegment) return blankSegment(block.id, ctx.msg.delims);
  const src = seedSource(ctx, block);
  if (src && block.seedFrom) return (src as Segment).renamed(block.id);
  return src ? src.clone() : blankSegment(block.id, ctx.msg.delims);
}

/** Which source occurrences a repeat block delivers, after skip and max. */
/**
 * Order two source values for `select`. Numeric when both sides are numeric,
 * string otherwise, and empty always lowest.
 *
 * Plain string comparison puts "10" below "9", which is correct for exactly as
 * long as a report has fewer than ten revisions. It is also silent when it
 * stops being correct: the transform keeps delivering, it just delivers the
 * wrong revision, and every field in it is individually right.
 *
 * `emit/iris.ts` has to order the same way. That is why this is a named
 * function and not an inline comparison -- two spellings of one ordering is the
 * bench-disagrees-with-the-engine split in miniature.
 */
const DIGITS = /^\d+$/;

function rank(a: string, b: string): number {
  if (a === b) return 0;
  if (a === "") return -1;
  if (b === "") return 1;
  // Digits only, deliberately narrow. `Number()` also accepts "02", " 2", "2e3"
  // and "0x10", and ObjectScript agrees with it on none of them -- so the wider
  // rule is the one that makes the bench and the engine order differently on a
  // value neither author thought about. `?1.N` is the exact same test on the
  // other side. Anything else compares as text, on both sides.
  if (DIGITS.test(a) && DIGITS.test(b)) return Number(a) - Number(b);
  return a < b ? -1 : 1;
}

/** The occurrences a `select` keeps. */
function selected(segs: Rec[], sel: Select): Rec[] {
  switch (sel.kind) {
    case "equals":
      return segs.filter((s) => s.get(sel.path) === sel.value);
    case "highest": {
      if (segs.length === 0) return segs;
      // Two passes, because the maximum is not known until every occurrence
      // has been read. Inherent, not an implementation choice, and the reason
      // this cannot be a plain <foreach> in the emitted DTL.
      let max = segs[0].get(sel.path);
      for (const s of segs) if (rank(s.get(sel.path), max) > 0) max = s.get(sel.path);
      return segs.filter((s) => s.get(sel.path) === max);
    }
  }
}

/**
 * The occurrences a `fold` leaves, merged.
 *
 * Clones before writing. `walk` is shared with `trace.ts`, which describes a
 * message and must not change it.
 */
function folded(segs: Rec[], f: Fold): Rec[] {
  switch (f.kind) {
    case "continuation": {
      const out: Rec[] = [];
      let held: Rec | undefined;
      for (const s of segs) {
        if (held !== undefined && s.get(f.path).startsWith(" ")) {
          held.set(f.path, held.get(f.path) + f.join + s.get(f.path));
          continue;
        }
        if (held !== undefined) out.push(held);
        held = s.clone();
      }
      if (held !== undefined) out.push(held);
      return out;
    }
  }
}

/** Every intermediate state of a repeat, so both callers read the same numbers. */
interface Stages {
  all: Rec[];
  afterSkip: Rec[];
  afterSelect: Rec[];
  afterFold: Rec[];
  delivered: Rec[];
}

/**
 * The repeat pipeline, in order, with each stage kept.
 *
 * One implementation, two consumers: `occurrences` takes the last stage and the
 * drop notes take the differences between them. Recomputing the pipeline in the
 * note loop would be a second place for the skip rule and the max cap to live,
 * which is the thing `walk`'s header promises does not happen.
 */
function stages(msg: Doc, r: Repeat): Stages {
  const all: Rec[] = msg.all(r.over);
  const placeholders = r.skipValues ?? [];
  const afterSkip = r.skipWhenEmpty
    ? all.filter((s) => {
        const v = s.get(r.skipWhenEmpty!);
        return v !== "" && !placeholders.includes(v);
      })
    : all;
  const afterSelect = r.select ? selected(afterSkip, r.select) : afterSkip;
  const afterFold = r.fold ? folded(afterSelect, r.fold) : afterSelect;
  const delivered = r.max !== undefined ? afterFold.slice(0, r.max) : afterFold;
  return { all, afterSkip, afterSelect, afterFold, delivered };
}

function occurrences(msg: Doc, block: Block): Rec[] {
  return stages(msg, block.repeat!).delivered;
}

function fill(ctx: Ctx, rows: Row[], out: Rec, result: RunResult): void {
  for (const row of rows) {
    const { value, todo, note } = resolve(ctx, row);
    const label = row.label ?? row.target;

    if (todo) {
      result.notes.push(`TODO ${label}: ${todo}`);
      continue; // no assign, so an unfinished field is empty rather than wrong
    }
    if (note) result.notes.push(note);
    if (row.note) result.notes.push(`${label}: ${row.note}`);

    // Assigned even when empty, because that is what `<assign>` does in a DTL:
    // it creates the field. Skipping empties here would make the bench produce
    // a SHORTER segment than the engine does, and a receiver that reads by
    // ordinal position sees a different message than the one you signed off.
    out.set(row.target, value);
    result.assigned++;
    if (row.required && value === "") result.missing.push(label);
  }
}

/** A delivered segment for a note: trailing empty fields dropped, and short. */
function shown(seg: string, field: string): string {
  let s = seg;
  while (s.endsWith(field)) s = s.slice(0, -field.length);
  return s.length > 40 ? `${s.slice(0, 37)}...` : s;
}

/**
 * Apply the gate, or throw.
 *
 * Throwing is deliberate and is what `<name>.reject.hl7` cases in `check.ts`
 * assert: a message this interface does not handle must fail loudly rather
 * than be delivered as something else. In IRIS the same decision belongs in
 * the routing rule, so an unhandled event never reaches the transform at all.
 */
export function gate(spec: Spec, msg: Doc): { trigger: string; event: string } {
  const verdict = explainGate(spec, msg);
  const refused = verdict.clauses.find((c) => !c.ok);
  if (refused) throw new Error(refused.why);
  return { trigger: verdict.trigger, event: verdict.event! };
}

/** One condition of the gate, as it fell for one message. */
export interface GateClause {
  kind: "trigger" | "equals" | "inTable";
  path: string;
  /** What the message holds at `path`. */
  got: string;
  ok: boolean;
  /** The sentence for this clause, pass or fail. A failing one is the refusal text. */
  why: string;
  /** For a table miss: keys that differ from `got` only by case, space or one character. */
  near?: string[];
}

export interface GateVerdict {
  permit: boolean;
  trigger: string;
  /** The event it is delivered as, when the trigger is permitted. */
  event?: string;
  clauses: GateClause[];
}

/**
 * Every clause of the gate against one message, without stopping at the first
 * refusal.
 *
 * `gate()` throws on the first, which is right for a transform and wrong for
 * the question "would this get through": a message refused by its trigger may
 * ALSO carry a facility the table does not list, and finding that out one fix
 * at a time is a round trip per clause through a dev namespace.
 *
 * Key presence uses hasOwn, not `in` or indexing, on the permit table as well:
 * a trigger that happens to be "constructor" is not a permitted event.
 */
export function explainGate(spec: Spec, msg: Doc): GateVerdict {
  const trigger = msg.get(spec.gate.path);
  const permitted = Object.hasOwn(spec.gate.permit, trigger);
  const event = permitted ? spec.gate.permit[trigger] : undefined;
  const handled = Object.keys(spec.gate.permit).join(", ");
  const clauses: GateClause[] = [{
    kind: "trigger",
    path: spec.gate.path,
    got: trigger,
    ok: permitted,
    why: permitted
      ? `${spec.gate.path} is "${trigger}", delivered as ${event}`
      : `${spec.gate.path} is "${trigger}", which this interface does not handle (handles: ${handled})`,
  }];

  for (const req of spec.gate.require ?? []) {
    const got = msg.get(req.path);
    const shown = got || "(empty)";
    if (req.inTable !== undefined) {
      const table = spec.tables?.[req.inTable] ?? {};
      const ok = Object.hasOwn(table, got);
      clauses.push({
        kind: "inTable",
        path: req.path,
        got,
        ok,
        why: ok
          ? `${req.path} is "${got}", a key in table ${req.inTable}`
          : `${req.path} is "${shown}", which is not a key in table ${req.inTable}`,
        ...(ok ? {} : { near: nearKeys(Object.keys(table), got) }),
      });
      continue;
    }
    const ok = got === req.equals;
    clauses.push({
      kind: "equals",
      path: req.path,
      got,
      ok,
      why: ok ? `${req.path} is "${got}"` : `${req.path} is "${shown}", expected "${req.equals}"`,
    });
  }

  return { permit: clauses.every((c) => c.ok), trigger, event, clauses };
}

/**
 * Keys a missed code was probably meant to be: the same apart from case or
 * surrounding space, or one character added, dropped, changed or swapped.
 *
 * The commonest allowlist failure is a code typed slightly wrong, in the table
 * or upstream, and an exact-match miss says nothing about which. Capped, and
 * only for codes of two or more characters, where one edit is still a near
 * miss rather than any other code at all.
 */
export function nearKeys(keys: string[], got: string, cap = 3): string[] {
  const g = got.trim().toUpperCase();
  if (g === "") return [];
  // Case and space first: those are certainly the same code, where one edit
  // away is only probably.
  const same = keys.filter((k) => k.trim().toUpperCase() === g);
  const edits = g.length < 2 ? [] : keys.filter((k) => oneEdit(k.trim().toUpperCase(), g));
  return [...same, ...edits].slice(0, cap);
}

/** Exactly one insert, delete, substitution or adjacent swap apart. */
function oneEdit(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    const diff: number[] = [];
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff.push(i);
    if (diff.length === 1) return true;
    return diff.length === 2 && diff[1] === diff[0] + 1 && a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]];
  }
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  for (let i = 0; i < l.length; i++) {
    if (l.slice(0, i) + l.slice(i + 1) === s) return true;
  }
  return false;
}

/**
 * Walk the delivered target, one call to `visit` per delivered segment.
 *
 * `runSpec` and `trace.ts` both go through here, so the document cannot
 * describe a different set of segments than the bench produces. Occurrence
 * counting, skip rules, and the max cap have exactly one implementation.
 */
export function walk(
  spec: Spec,
  msg: Doc,
  event: string,
  visit: (block: Block, ctx: Ctx) => void,
): void {
  const tables = spec.tables ?? {};
  const written = new Map<string, string>();
  // How many of each target segment have been delivered so far, so a block with
  // continuesNumbering picks up where the last one left off rather than at 1.
  const delivered = new Map<string, number>();

  for (const block of spec.blocks) {
    const start = block.continuesNumbering ? (delivered.get(block.id) ?? 0) : 0;

    if (!block.repeat) {
      const ordinal = start + 1;
      visit(block, { msg, event, tables, ordinal, written });
      delivered.set(block.id, ordinal);
      continue;
    }
    let ordinal = start;
    const ids = block.bundle ?? [];
    for (const current of occurrences(msg, block)) {
      ordinal++;
      const companions = ids.length
        ? { ids, found: companionsOf(msg as Message, current as Segment, ids) }
        : undefined;
      visit(block, { msg, event, tables, ordinal, repeatOver: block.repeat.over, current, companions, written });
    }
    delivered.set(block.id, ordinal);
  }
}

/** Structural problems, or throw. Called by every backend before it works. */
export function assertRunnable(spec: Spec, engine?: Engine): void {
  const problems = validate(spec, engine);
  if (problems.length > 0) {
    throw new Error(`Spec "${spec.name}" is not runnable:\n  ` + problems.join("\n  "));
  }
}

/**
 * Run a spec against a message, replacing its segments with the delivered ones.
 *
 * The two `logEvent` calls are the only impure thing in this file, and they do
 * nothing at all unless HL7_BENCH_LOG is set. They live here rather than in
 * `bench.ts` because this is the single place that holds the gate decision,
 * the missing list and the notes together: `bench.ts` and `check.ts` both go
 * through `transform()`, which returns nothing.
 */
/** The whole run, either format in and out: the delivered records, in order. */
function runCore(spec: Spec, msg: Doc): { result: RunResult; out: Rec[] } {
  assertRunnable(spec);

  let event: string;
  try {
    event = gate(spec, msg).event;
  } catch (e) {
    // A refusal is the interesting line in the log, not the boring one, so it
    // gets recorded before the throw carries it away. The gate PATH is logged
    // and the message is not, because a `require` rule can read any path --
    // including PID-3 -- and the refusal text quotes the value it found. That
    // text is a note, and notes only land on disk at `full`.
    logEvent("run", { spec: spec.name, gate: spec.gate.path, result: "refused" }, [
      (e as Error).message,
    ]);
    throw e;
  }

  const result: RunResult = { event, missing: [], notes: [], assigned: 0 };
  const out: Rec[] = [];

  walk(spec, msg, event, (block, ctx) => {
    // A wholeSegment block whose seed finds nothing delivers NO segment.
    //
    // Measured on both backends rather than reasoned about. The bench used to
    // deliver a bare "PV2" and IRIS, given the same spec, delivered a segment
    // with no id at all -- `SetValueAt("", "PV2")` creates one, and it prints
    // as a blank line in the message. Neither is right, and they were not even
    // wrong in the same way, which is worse: the golden gate would have called
    // it agreement.
    //
    // The sender did not send it, so neither do we. The rows go with it: they
    // exist to overwrite fields on top of a copy, and there is no copy.
    //
    // Only the plain block needs this. A repeat already does it by
    // construction -- no source occurrence means no iteration and no segment.
    if (seedGuarded(spec, block) && !seedSource(ctx, block)) {
      result.notes.push(`${block.id}: source carries no ${block.seedFrom ?? block.id}, segment not delivered`);
      return;
    }
    // An unguarded seed (MSH, or `alwaysPresent`) is a claim that the segment
    // is always there. When it is not, IRIS writes the empty seed and delivers
    // a segment with no id, silently. The bench delivers its bare segment as
    // before -- the two differ only when the claim is false -- and says so,
    // because this line is the only place that failure is visible.
    if (block.wholeSegment && !block.repeat && !seedSource(ctx, block)) {
      result.notes.push(
        `${block.seedFrom ?? block.id}: listed in iris.alwaysPresent, but source carries no ${block.seedFrom ?? block.id}. ` +
          `IRIS would deliver a segment with no id here.`,
      );
    }
    const seg = startSegment(ctx, block);
    const own = block.rows.filter((r) => inRecord(r.target, block.id));
    fill(ctx, own, seg, result);
    // Per message: every source-reading row came out empty, so what is left
    // is a set id or a constant. The spec-level check cannot see this, since
    // the block does map source fields; this sender just did not fill them.
    if (block.id !== "MSH" && !block.wholeSegment && !isXmlPath(block.id)) {
      const sourced = own.filter((r) => !DATALESS.has(r.from.kind));
      const filled = own.filter((r) => seg.get(r.target) !== "");
      if (sourced.length > 0 && filled.length > 0 && filled.every((r) => DATALESS.has(r.from.kind))) {
        result.notes.push(
          `${block.id}: delivered as "${shown(seg.toString(), msg.delims.field)}", nothing from the source in it ` +
            `(only ${filled.map((r) => r.target).join(", ")}). A segment carrying only a set id is ` +
            `usually one the receiver should not get.`,
        );
      }
    }
    out.push(seg);
    // Each companion right behind its own occurrence, and only when the
    // sender's bundle carried one. The engines write it under the same group
    // occurrence, so the order matches what IRIS delivers.
    for (const id of ctx.companions?.ids ?? []) {
      if (!ctx.companions!.found.has(id)) continue;
      const comp = blankSegment(id, ctx.msg.delims);
      fill(ctx, block.rows.filter((r) => segmentOf(r.target) === id), comp, result);
      out.push(comp);
    }
  });

  // What a repeat left behind. Both of these are silent by construction: the
  // delivered message looks correct and simply has fewer segments in it than
  // the sender sent, which nobody notices until a coverage is missing.
  for (const block of spec.blocks) {
    if (!block.repeat) continue;
    const r = block.repeat;
    const st = stages(msg, r);

    if (st.all.length - st.afterSkip.length > 0) {
      result.notes.push(
        `${st.all.length - st.afterSkip.length} ${r.over} segment(s) skipped: ` +
          `${r.skipWhenEmpty} empty${r.skipValues?.length ? ` or ${r.skipValues.map((v) => JSON.stringify(v)).join(", ")}` : ""}`,
      );
    }
    // The largest silent drop this bench can perform. On a radiology addendum
    // `select` discards two thirds of the OBX segments, and the message it
    // leaves is a correct one -- nothing downstream can tell it was a choice.
    if (r.select && st.afterSkip.length - st.afterSelect.length > 0) {
      result.notes.push(
        `${st.afterSkip.length - st.afterSelect.length} of ${st.afterSkip.length} ${r.over} ` +
          `segment(s) dropped by select (${describeSelect(r.select)})`,
      );
    }
    if (r.fold && st.afterSelect.length - st.afterFold.length > 0) {
      result.notes.push(
        `${st.afterSelect.length} ${r.over} segment(s) folded into ${st.afterFold.length} ` +
          `(${describeFold(r.fold)})`,
      );
    }
    if (r.max !== undefined && st.afterFold.length > r.max) {
      result.notes.push(
        `${st.afterFold.length} ${r.over} segment(s) qualify but this interface delivers at most ` +
          `${r.max}; dropping ${st.afterFold.length - r.max}`,
      );
    }
  }

  for (const [name, rows] of Object.entries(spec.tables ?? {})) {
    if (Object.keys(rows).length === 0) {
      result.notes.push(`table ${name} is empty, so every lookup against it takes the unmapped branch`);
    }
  }
  if (result.missing.length > 0) {
    result.notes.push(`MISSING REQUIRED: ${result.missing.join(", ")}`);
  }

  // The same note raised by three rows reading the same fallback is one
  // finding, not three. Repeated verbatim it stops being read at all.
  result.notes = [...new Set(result.notes)];
  return { result, out };
}

function logRun(spec: Spec, result: RunResult, delivered: number): void {
  logEvent(
    "run",
    {
      spec: spec.name,
      event: result.event,
      segments: delivered,
      fields: result.assigned,
      missing: result.missing.length,
      result: result.missing.length > 0 ? "missing-required" : "ok",
    },
    result.notes,
  );
}

/**
 * Run a spec against an HL7 message, replacing its segments with the delivered
 * ones. The bench contract every HL7 caller already uses, unchanged.
 *
 * HL7 to HL7 only: a message cannot become another format in place. A spec
 * that reads or writes XML runs through `runText`, and saying so here beats a
 * TypeError three frames down.
 */
export function runSpec(spec: Spec, msg: Message): RunResult {
  if (sourceFormat(spec) !== "hl7v2" || targetFormat(spec) !== "hl7v2") {
    throw new Error(`Spec "${spec.name}" reads or writes XML; run it with runText(spec, raw).`);
  }
  const { result, out } = runCore(spec, msg);
  // Swap the delivered segments in. Same move the imperative transform made,
  // and the reason `create='new'` is the DTL default: block order above IS the
  // output segment order, stated rather than implied.
  msg.segments.splice(0, msg.segments.length, ...(out as Segment[]));
  logRun(spec, result, out.length);
  return result;
}

/** The input parsed as the format the spec reads. */
export function parseFor(spec: Spec, raw: string): Doc {
  return sourceFormat(spec) === "xml" ? XmlMessage.parse(raw) : new Message(raw);
}

/**
 * Any format in, any format out, as text. What the bench, check.ts and the
 * engine harness run when a spec is not HL7 on both sides.
 *
 * The delivered records become the output in block order: segments joined for
 * HL7, records placed under their parent elements for XML, each parent made
 * once, the first time a record needs it.
 */
export function runText(spec: Spec, raw: string): { text: string; doc: Doc; result: RunResult } {
  const src = parseFor(spec, raw);
  const { result, out } = runCore(spec, src);
  let doc: Doc;
  if (targetFormat(spec) === "xml") {
    const b = new XmlBuilder(rootOf(spec.blocks.map((x) => x.id)));
    for (const rec of out) b.place(rec as XmlRecord);
    doc = b.message();
  } else {
    doc = Message.of(out as Segment[], src.delims);
  }
  logRun(spec, result, out.length);
  return { text: doc.toString(), doc, result };
}
