# Roadmap

Things worth building, why, and what is still unknown about them. Nothing here
is committed to. An item earns its place by naming a failure it prevents.

---

## Scope

Three tools cover this work and they overlap enough that an item can look
obvious here while already existing somewhere else. The split:

| Tool | Owns |
|---|---|
| **PipeHat** | Understand one message. Editor-side, human-facing. Field names, data types, decoded trigger events, navigation, de-identification. |
| **hl7-bench** | Author and prove one transformation. Spec in, transformed message and engine code out. |
| **hl7-toolkit** | Review artifacts before they leave the machine. Export scanning, leak checking, corpus-scale review. |

### Not here

Proposed, then withdrawn. Recorded so they are not proposed again.

**A message scrubber.** PipeHat already has one: fail-closed, Safe Harbor field
coverage, residual scan. Building a corpus starts by running messages through
it.

**Field semantics in the bench tooltip.** PipeHat hovers tell you what a field
*means*. The bench readout tells you what to *type into a spec row*, which is a
different question and the reason both exist. Data types and required flags in
the bench tooltip would be the first step toward two dictionaries that disagree.

**A corpus profiler.** Per-field population rates and distinct values across a
thousand messages is the single most useful thing missing from this toolchain,
and **PipeHat already has it scoped**: "Field population profiler", P1, listed
as unblocked now that MessageIndex supplies per-message iteration. PipeHat also
already owns the parts that make it work, per-message delimiter scope and batch
envelope handling, and the batch file is open in the editor there anyway.
Putting it here turns the bench into a message browser and gives the toolchain
two profilers that will disagree about what counts as populated.

---

## Open

### XML beyond the bench and BridgeLink

XML runs on the bench, on BridgeLink, in the mapping document and in the GUI
(Settled, below). Still HL7 only: the GUI's Copy segments helper and field
highlighting, `reads.ts` (the empty-read report), and the IRIS emitters,
which refuse an XML spec by name. IRIS has
EnsLib.EDI.XML.Document and an XML DTL; nothing about it has been measured
yet, which is the first unknown. Next format after XML: a new reader in the
same message surface (get, all, seg on the message; get, set, clone on a
record), not a new tool.

### Lookup tables outside the step

The step inlines its tables, so a table change is a channel redeploy. The
code-template idea this entry used to propose is REFUTED, measured on
BridgeLink 26.9.0 (2026-10-24): a step calling a template function returned
v1, the template was changed to v2 through the API, and the next message still
got v1 until the channel was redeployed. A template moves the table to one
shared place and still costs the redeploy. What would not: reading the table at
run time from somewhere the step does not own -- a file or database the
deploy script or a small loader channel puts in the global map, refreshed on a
timer. That is a site decision (where tables live, who edits them), so it waits
for a site that needs it. Unknown: whether a reload under load can race a
message mid-lookup.

---

## Settled

### Double-click launcher, the guide page, per-interface history

Asked for on 2026-12-03 after the first real overlay change: too many
PowerShell steps between "I have their class" and "the page is open", and no
revision control for the classes of each interface.

`Tools/hl7-bench.cmd` + `launch.ts`: first run unpacks the newest
`hl7-bench-*.zip` from the incoming folder with Windows' own tar.exe
(`--adopt` records it); later runs offer newer zips and PortableGit, staged
beside the live copy and swapped by rename, previous kept, restored on
failure. Every path it touches is guarded to `hl7-bench*` / `PortableGit*`
folders. `/guide` (guide.html, guide-routes.ts, setup-core.ts) is the run
book as a page: dropped files, engine and DocType checks, schema XML import
through `EnsLib.HL7.SchemaXML.Import`, and the History panel over `vcs.ts`
(argv-only git, paths kept inside the folder, revisions checked before they
reach git). Proven end to end on Windows 11: first run to page in 18 s, real
PortableGit 2.56.1, revisions with CRLF kept, an IRIS that is not there shown
on the page instead of ending the server.

Not yet run against a real IRIS from the page: the DocType picker and schema
import are proven only on their failure path.

### Overlay appends: a whole segment onto the message their class sends

Also 2026-12-03: "copy the entire OBR to the last OBX of the MDM", on a PROD
class a senior engineer edits on promotion, so re-emitting from a spec was
not an option. `appends: [{ copy, as, setId }]` walks the incoming message's
segments by name for the first `copy`, renames it, sets field 1 to the
highest existing `as`-1 plus one, and appends it last. Path-free, so it works
when the class reads one DocType and sends another, which also answers the
"unknown" below for this case. Proven on the IRIS lab against a DFT-to-MDM
build class: output identical to the golden, the OBR's fields past OBX-25
kept. The spec side has the same move as `seedFrom` on a `wholeSegment`
block, for the bench and the inline and build process.

### Change a class somebody else wrote: the overlay

Asked for on 2026-11-04 by the person the bench is for, after an afternoon of
it not fitting: "take an existing class, load it, make modifications in the
GUI, and have the tool spit out the modified message and class changes".
`import-cls.ts` read the real class (clone, utility-class filter, send) as
0 blocks, and `emit.ts` would have replaced it with the bench's own shape.

`overlay.ts` (CLI and `gui` on :7318) leaves the class as written and owns
one marked region above the send. Changes are data
(`<Class>.changes.local.json`) in the spec's source and step vocabulary,
generated through the same `sourceCode`/`stepCode`. Paths are indexed from
the DocType's structure map, read off the engine or a pasted `zw` dump, so a
repeating DG1 reads `DG1(1)` instead of empty. Run compiles base and modified
whole (the hosted path) and lists every field that moved. Proven on the IRIS lab
against a clone-and-patch class: DG1-3 to PV2-3, no PV2, no DG1, pre-admit,
fromFirst past an empty DG1, grouped IN1, steps, lookup. OVERLAY.md.

Not done, on purpose: changes inside their logic (a branch, the filter).
The region goes above the send, which is every "add a field" request seen so
far. Unknown: whether a class that builds a NEW message of a different
DocType before sending reads right with source paths taken off `pRequest`.

### `engine.ts --script`: write failures and "no target message"

Both found on the work PC, 2026-11-04. An unchecked `%Save()` into a missing
IRIS_LAB_DIR surfaced as `ERROR #5012 ... does not exist` under "That is a
compile error"; every scratch write now checks both statuses, a preflight
`DirectoryExists` runs first, and the failure says IRIS_LAB_DIR. And a class
that sends `tRequest` and never sets `tTarget` reported "no target message /
the gate filtered it" when nothing was filtered; such a class now runs whole
(hosted) automatically, in the CLI and the GUI's script tab, and says why.

### `iris` optional

A spec aimed only at BridgeLink leaves the key out. validate() checks it
through a neutral iris that every IRIS rule passes, so it is judged on
everything else, and `validate(spec, "iris")` refuses an IRIS emit without it
(or with an empty DocType) by name. The IRIS emitters only run behind that
check, so none of them changed. The serializer prints the block only when it
says something, and the GUI edits an empty one it never writes back.

### The channel's connectors, proven over MLLP

`bridgelink-check.ts --mllp` deploys the channel with its MLLP listener and
MLLP sender and runs the cases over the wire, to a receiver the harness runs
and ACKs. All 18 conformance cases agree (2026-10-24, BridgeLink 26.9.0). An
HL7 listener ACKs on "Destinations completed", so AA means delivered.

### `bundle` on BridgeLink

Each occurrence finds its companions as following siblings in the HL7 v2 XML,
up to the first segment outside the bundle, which is the bench's walk; reads
of a companion inside the loop mean this occurrence's, null when it has none;
a companion is written right behind its occurrence and only when the sender's
bundle carried one. `conformance/bundle.ts` (with, without, skipped, with)
agrees 2/2 on BridgeLink 26.9.0. Patch and build still refuse by name.

### XML messages, on the bench and in BridgeLink

Asked for 2026-10-24: the BridgeLink side's interfaces are HL7 and XML. An XML
path is absolute and starts with `/`, which no HL7 path does, so the gate path
says what a spec reads and the block ids say what it writes. No new spec key,
so nothing can disagree with it. `xml.ts` is the reader, printer, paths and
records, behind the same surface `run.ts` already used on `hl7.ts`, so select,
fold, skip, max, seeds and continued numbering each have one implementation for
both formats. `runText` handles any format pair; `runSpec` keeps its in-place
HL7 contract.

Proven on BridgeLink 26.9.0 with namespaces compared strictly: XML to XML 5/5,
HL7 to XML 3/3, XML to HL7 3/3, and every HL7 spec re-run unchanged. The engine
showed three things about namespaces: Strip Namespaces leaves orphaned prefixes
and the document stops parsing; with namespaces kept, `child()` misses them and
built elements inherit the inbound default; and a copied seed carries its
`xmlns`. The step matches local names, resets the default namespace, and
rebuilds seeds.

### The BridgeLink step, proven in an engine

`bridgelink-check.ts` deploys a scratch channel over the REST API, sends every
case, and diffs the engine against the bench. `conformance/spec.ts` is the
whole vocabulary on synthetic messages. On BridgeLink 26.9.0 (2026-10-24):
conformance 5/5, six site specs 9/9, the emitted channel imported and deployed
in both connector forms. Before this, eight of twelve specs crashed the
emitter, and `wholeSegment` was emitted and silently ignored.

Three things only the engine showed: the parser nests every field in `.1`, so
the gate's bare `toString()` compared markup and filtered everything; the
multi-line filter leaked out of the step's header comment as code ("invalid
return" at deploy); and a composite written whole then patched by component
landed two places right until writes were split on the separators.

### `HL7_BENCH_TRANSFORM`

Done. `specpath.ts` resolves the variable, `specfile.ts` loads it, and every
reader follows: bench, check, emit, navcheck, schema-sync, trace, reads, and the
GUI, which also saves there. Unset, the spec is `transform.ts` and nothing
changed.

The shape is `*.local.ts` **in this folder**, not a sibling folder. That was wrong
on the first try and a dry run on the work-PC drop caught it: a spec imports
`./spec` and `./run`, which resolve against the spec file, so a file one directory
over dies with `Cannot find module './run'` and reads like a broken install.
Gitignored and absent from the zip removes both original failures anyway.

It fails closed, which was the part worth getting right. A path with a typo, or a
module with no `spec` export, stops the run. Falling back to the demo spec would
exit 0 and produce a message that looks like work.

The third failure, the one that made it urgent rather than tidy: a tracked
`transform.ts` holding a real interface put a customer's name, their vendor and
two accession numbers one `git push` from being public. `hooks/pre-push` now
refuses a push whose `transform.ts` has lost its SYNTHETIC-DEMO-SPEC marker, one
that adds a `.hl7` other than `sample.hl7` or any `.cls`, and one whose added
lines match a pattern in the gitignored `.publish-denylist`.

Leak checking at corpus scale is still hl7-toolkit's. This is a git hook on one
repo, not a scanner.

### The business process class, as a template

`emit/process.ts`, reached as `bun emit.ts process`. `iris.process` is optional
and carries the one fact the mapping cannot supply: `sendTo`, the config item
name as the production spells it. `validate()` refuses a reserved package, an
illegal name, the same name as the DTL, and an empty `sendTo`.

The header says TEMPLATE and says why: nothing in it has been executed, because
`OnRequest` needs a production. It also names which shop's pattern it models
rather than implying it is the pattern.

The gate is now emitted twice, as the routing rule condition and as a filter at
the top of `OnRequest`. Both headers say so. A gate in neither place is the
failure that matters and it is silent, so two is the safe side of that trade.

`iris.process.stamp` writes fixed values onto the target between the transform
and the dispatch. It exists for the value that depends on the destination rather
than on the message -- one DTL, two receivers, two sending facility codes --
and everything else still belongs in a block as `literal()`. Each stamp carries
a required `why`, which lands in the class as a comment and in the header as a
list, because the delivered trace does not account for stamped fields.

The generated block always sets `IsMutable` first. That is the reason this is a
generator feature and not two lines you type: a transformed or saved message
refuses `SetValueAt` at run time, per message, and the class compiles without
it. `validate()` refuses an empty `why`, two stamps on one path, and a stamp on
a path a block row already assigns.

Still open: the GUI tab, which does not yet edit stamps.

### Empty-read report

`reads.ts`. Runs the spec through the same `walk` and `resolve` the runner uses,
so it cannot describe a read the bench does not perform.

Two headlines, deliberately separate. **AT RISK** is the shape that produces no
segment: every path the block reads belongs to a segment that is not in the
message. **DELIVERS EMPTY** is a segment that gets created with nothing in it,
which is a different defect. One resolvable assign is the whole difference.

`--strict` exits 1 on at-risk, opt-in, because a legitimately absent optional
segment must not fail a shell by default.

Its own blind spot is printed on every run including the clean ones: groups are
not checked, the bench model being flat, and a wrong `block.group` reads
perfectly here and writes nowhere in IRIS.

### Spec fingerprint in the class header

`fingerprint.ts`. Twelve hex characters of a SHA-256 over a stable stringify of
the whole spec, in both emitted class headers and on `emit.ts` stderr.

Covers everything including labels and notes, so a cosmetic edit moves it. That
is the deliberate side of the trade: a fingerprint that holds still through a
real change is worse than none, and one that drifts on a rewritten label costs a
second look. It describes the spec, not the file, and the header says a
hand-edit makes it a lie.

### `IGNOREMISSINGSOURCE`, stated in the header

A `///` block above the parameter: 1 skips, 0 throws and names the path, 0 is
the fastest diagnosis in the file, and shipping at 0 is an outage because a
self-pay patient with no IN1 becomes a failed message. What 1 costs is a segment
that is never created, and the header points at `bun reads.ts` for that.

### Lookup tables as loadable XML

`emit/lookup.ts`, reached as `bun emit.ts tables [--table NAME]`. Empty keys and
control characters are refused outright, since a document that imports cleanly
with the wrong rows in it is the failure the artifact exists to prevent. An
empty value warns and is written, because that is sometimes meant and always
worth saying.

`tables.ts` is the other half: a spreadsheet becomes a `spec.tables` entry, with
quoted fields, embedded delimiters, CRLF and a BOM handled, trims counted and
reported, and a duplicate key with two different values refused rather than
resolved. It writes TypeScript, not XML, on purpose: straight to XML would put
the rows where the bench cannot read them, and the bench and IRIS would disagree
exactly where you were relying on them to agree.

**Verified against a real export.** The document is the portal's own Export
shape, one `<Document name="<Table>.LUT">` per table, checked by exporting a
probe table off IRIS for Health 2026.1 and diffing (see the header of
`emit/lookup.ts`). Confirmed end to end on 2026-10-02: a 62-row allowlist built
with `tables.ts`, emitted with `emit.ts tables --table`, imported with the
Import button (not Import Legacy), and used by a live router filter that passed
a listed code and refused an unlisted one.

### Gate on membership in a lookup table

`gate.require` takes `{ path, inTable }` beside `{ path, equals }`. The bench
refuses a code that is not a key in the table and names the table. IRIS gets
`Exists("T",HL7.{...})` in the rule and `##class(Ens.Util.FunctionSet).Exists`
in the process and patch classes; a channel filter carries the keys inline,
since a filter script has no tables.

`Exists`, not `Lookup(...) != ""`: membership is key presence, so a blank
value still admits its code and there is no default-on-a-miss argument to get
backwards and fail open. That removed both traps the open entry listed rather
than guarding them, so the "refuse a blank value in a gate table" rule it
proposed was not needed. An undeclared gate table is a validate() refusal, and
an empty one is on the class header's go-live list, because both refuse every
message.

**The filter expression.** `emit.ts` prints the gate as one ObjectScript
boolean over `pRequest`, for a router that stores its filter as text and
evaluates it per message. `checkExpression` reads it back for closed strings
and balanced parens before it is printed. Every comparison is parenthesised,
because ObjectScript has no operator precedence. A site's wrapper (`eval =
{expr}`) is `filterWrap` in the style file, so the tracked repo names no
site's routing convention. When the gate reads a table, the deploy order is
printed with it. Built 2026-10-02 after a hand-typed filter one `)` short
passed its UPDATE and failed on the host.

Paths are symbolic, so the expression assumes a DocType by the time the filter
runs. A numeric `1:6.1` form for a router that sees untyped messages is not
built; nobody has needed it yet.

### Run the gate on the bench

`bun gate.ts` prints PERMIT or REFUSE for each message in a file, one per MSH,
with every clause of the gate under it: the trigger, each equality, each table
lookup. `explainGate()` in `run.ts` evaluates all of them rather than stopping
at the first, and `gate()` is now that plus a throw, so the refusal text the
golden cases assert did not change.

A table miss lists near keys (`nearKeys()`): the same code apart from case or
space first, then one character added, dropped, changed or swapped, for codes
of two characters or more. That is the "facility code typed slightly wrong"
failure the entry was written for.

Fixed on the way: the permit table was indexed directly, so a trigger of
`constructor` read an inherited property and passed. Key presence now uses
`hasOwn` there as well as on gate tables.

### The process class has a GUI tab

A **Process class** tab beside ObjectScript shows `emitProcess` output from the
same preview as every other pane, so the copy button copies it like the rest.
When the spec has no `iris.process` the pane says what to set instead of
showing the CLI's throw. The ObjectScript pane now carries the filter
expression under the routing rule condition. Checked in a real browser
(Interceptor on a lab container, 2026-10-02): the tab renders, selects, and
shows the class.

### Golden-file regression

Already there under another name. `check.ts` is the input and expected-output
pair runner: `<name>.in.hl7` beside `<name>.want.hl7`, plus `.reject.hl7` for
messages that must be refused, re-run with one command after any spec change,
and a failure prints the segments that differ. `engine.ts --check` runs the
compiled class in a real namespace against the same files, which is the check
the original trigger needed after a package rename, a class rename and a config
item rebuild. The entry was written before either existed and is closed rather
than rebuilt.

**Field-level detail, added 2026-10-02.** A failing case now prints the moved
fields above the differing lines, one per field (`fieldReport()` in
`compare.ts`, the same diff core the corpus compare uses), narrowed to the
component when only one moved: `PID-5.3 got "Q" want "R"`. A repeating field,
or one with several components moved, stays whole so nothing is hidden. A
segment present a different number of times is a count line, not a run of
ghost fields. The raw lines stay below, for a segment out of order.

### Promotion checklist, not a promotion diff

The entry asked for what differs between environments, assuming class names and
config items change from DEV to QA to PROD. They do not: the same class is
promoted unchanged. What differs is what does not travel with a class. So
`bun emit.ts promote` writes a per-namespace Markdown checklist from the spec:
classes to compile (the DTL only when a process calls it or no process
exists), the fingerprint to compare, lookup tables with empties called out,
schema categories to import or confirm, the routing rule and filter expression
(with the site wrapper from the style file), gate-table order, the restart,
and a send-one-of-each check.

**MSH-11 is the one value that must differ, and it is not configured.** A
byte-identical class writes the same constant everywhere, so a processing id
literal, `defaultTo` fallback or stamp sends production-flagged messages from
a test system; a shipped interface fell back to `"P"` in every namespace. The
rule chosen (2026-10-02): copy from the source, never default, mark the row
required so an empty one is logged. `processingId()` classifies a spec against
it, the checklist carries the verdict, and `bun emit.ts` warns on every run.
The demo spec had the fallback itself and was fixed.

### Thin-segment warning

Two layers. In the spec (`thinSegmentRisks()`, printed by `bun emit.ts` as THIN
SEGMENTS): a block whose every row is a counter, literal or event, and a
`counter()` in field 1 of a segment whose field 1 is not a Set ID. The second
names the field it actually lands in: `IN2-1 is written by counter(), but IN2
has no Set ID: field 1 is Insured's Employee ID`. The list of such segments is
short and checked against the standard on purpose, because a wrong entry would
warn on a correct mapping. On the bench, per message: a delivered segment whose
only filled fields came from counters or literals, because every source field
it reads was empty in this message. Run over eleven real site specs with no
warnings, so no false positives on what exists.

### Vendor mapping document

Already there: `bun trace.ts --xlsx` writes the mapping as a workbook (Overview,
one Mapping sheet per message, About), every cell a string so Excel does not
turn `01` into `1`, from the same spec the class is emitted from, so it cannot
drift from the DTL. `--csv` for anything that is not Excel. Closed without new
code.

### Recover a spec from an emitted class

Mostly there: `import-cls.ts` reads a business process into a spec, once, for
the class that survived when the spec did not. Tried on an emitted patch class
(2026-10-02): every row came back, but the gate did not. The emitted gate is a
`$CASE`, which the importer does not parse, so the recovered spec fails
validate() with an empty permit table and has to be filled in by hand. A DTL
class is not read at all. Left as is: the entry rated this rescue-only, and the
validate() failure says exactly what is missing.

### Skip a repetition when a field equals a given value

`repeat.skipValues` beside `skipWhenEmpty`, read from the same field: an
occurrence is skipped when that field is empty or exactly one of the listed
placeholders. Exact and case-sensitive on purpose, so the bench, ObjectScript
`=` and JavaScript `===` cannot disagree; a sender with two spellings gets
both listed. Emitted in the DTL, inline, patch and BridgeLink forms, saved by
the GUI and editable there as a comma list. Run in IRIS for Health 2026.1 on a
message carrying a real contact, `UNKNOWN`, an empty one, `unknown` and two
more under a cap of 3: IRIS delivered the same three NK1 the bench does.

**Found on the way: repeat guards were ignored in IRIS.** ObjectScript has no
operator precedence, so the emitted `$LENGTH(x)>0 && n<3` read as
`(($LENGTH(x)>0)&&n)<3`, true for an empty x and for n=5. Any DTL or inline
repeat with two guards (skip and max, select and max) delivered everything. The
demo DTL sent all five NK1 against the bench's three. Every guard is now
parenthesised and `guards.test.ts` pins it; patch and build processes use their
own loops and were not affected. The bench could never have caught this, since
it evaluates in JavaScript. Only running the compiled class did.

### More than one occurrence of a grouped bundle

`bundle: ["IN2"]` on a repeat block lets its rows target the companion segment
as well as the block's own. On the bench each occurrence carries the companions
that follow it up to the next segment outside the bundle, which is the schema
group read off a flat message, and a companion path read inside the loop means
this occurrence's, empty when it has none rather than the first in the message.
A companion is delivered right behind its occurrence and only when the sender's
bundle carried one, the seed rule again. The DTL and inline forms read and write
it inside the group occurrence (`IN1grp(k1).IN2` to `IN1grp(n1).IN2`) behind a
presence check, since assigning into an absent IN2 would create it.

Proven in IRIS for Health 2026.1 against the bench on four coverages (with IN2,
without, skipped, with): DTL and inline process both delivered the bench's
output line for line, and the 2.5 ADT_A01 group name was read off the schema map
(`IN1grp`), not assumed.

Not built: a bundle on a `wholeSegment` block, and the patch, build and
BridgeLink forms. Each refuses by name rather than dropping IN2.

### Comments survive a GUI save

A GUI save regenerates the spec literal from the value, and a value has no
comments, so every save deleted the reasoning written next to rows. Now
`speccomments.ts` reads them on load and pins each to what it sits above or
ends: a property path (`gate`, `iris.sourceGroups`, `tables.DocStatus`) or an
element named by its `id` or `target` (`blocks[NK1].rows[NK1-2]`, `#2` for a
repeated id), never by position. Row and block comments ride on the object, so
a renamed target or a reordered row keeps its comment; section comments sit on
`spec["//"]`. The save prints the clean literal and the same scanner finds each
anchor in it. A record with a commented key prints one key per line, so each
end-of-line comment has a line. An orphan goes to the top, labelled.

Measured on eleven real site specs and the demo: every comment back, the same
fingerprint, and a second save byte-identical to the first. In the page, a `//`
toggle per row and segment and a Comments panel, checked in a real browser and
end to end: a comment edited in the page landed above its row in the saved file.

Found on the way: the serializer printed no `bridgelink` key, so every GUI save
since the BridgeLink port deleted the channel name and log level. Fixed.

### Spreadsheet to import file, the settled half

The rough edges found on 2026-10-02, all fixed:

- **An unknown `--table` names the spec it read** and why that file
  (`specSource()` in `specpath.ts`: `.env.local`, `.env`, the shell, or the
  default), and names any sibling `transform*.ts` that does declare the table
  (`specsDeclaring()` in `emit/lookup.ts`, a text search, so a spec that does
  not compile can still be found).
- **`tables.ts` says the spec is unchanged**, names the active spec, and prints
  the `emit.ts tables --table` that follows.
- **`--table` as PowerShell completes it.** A leading `.\` or `./` is dropped;
  a `.csv`, `.txt`, `.tsv` or `.xlsx` is refused with the name it probably
  meant, not stripped, since file and table names only usually match
  (`tableArg()`).
- **`--module` with a dotted name** exports an identifier (`identName()`) and
  wires it in under the real name: `tables: { "A.B.C": ABC }`. It used to write
  `export const "A.B.C"`, which does not parse, for every IRIS-style name.
- **A one-column file is an allowlist** (`oneColumn()`): each code maps to
  itself, said on stderr. `--value-literal <v>` stores a fixed value instead.
  A one-column file whose cells hold another delimiter is `"suspect"`, not an
  allowlist, because that is the wrong `--delim` gluing columns together, and
  the likely delimiter is named. The active delimiter is exempt: if it survived
  into a cell it was quoted on purpose.
- **`tables.ts --into-spec`** writes the table into the active spec through
  `rewriteTransform`, the GUI save's path, with the spec's comments read first
  and put back (`intoSpec()`). A `.bak` of the file before it every time. It
  refuses an existing table without `--replace`, a spec whose tables are
  imported from modules (the rewrite would inline them and orphan the module),
  a result that does not validate, and `--module` beside it. Possible only once
  comments survived a rewrite.
- **Same-value repeats collapse into one warning** with a count and the first
  ten keys. A repeat with a different value is still refused, one line per key.

### Source-side group paths and DocType

Asked whether reading a grouped segment needs the inbound message to carry a
DocType, and whether a shared business service would have to have its Message
Schema Category changed to provide one. Both answered on a live interface.

**A grouped source path resolves.** `source.{IN1group(1).IN1:2}` reads correctly
when the inbound message arrives with a DocType, and `IN1group` is the right
group name for IRIS's 2.3 ADT_A01 schema. No stamp on the clone was needed and
the shared service's schema category was never touched.

**The original failure was not a path problem at all.** It was a stale compiled
DTL. The paths had been correct through the entire investigation.

**Still untested:** whether a flat `source.{IN1:2}` also resolves against a
grouped schema. Never tried, because the grouped form worked. Anyone tempted to
flatten source paths as an optimisation should measure first.

The diagnostic that settled it: set `IGNOREMISSINGSOURCE = 0`, resend, and read
the error. Running clean at 0 proves every source path resolves, because at 0 an
unresolvable path throws. Revert to 1 before the change leaves dev.
