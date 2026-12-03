// bun test
//
// `seedFrom`: a whole-segment seed taken from ANOTHER source segment and
// renamed. The case it exists for is an order's OBR carried as one more OBX at
// the end of an MDM, every field at its own number -- including the ones past
// OBX-25, which an enumerated mapping would drop without a word.

import { expect, test, describe } from "bun:test";

import { Message } from "./hl7";
import { runSpec } from "./run";
import { specToSource } from "./serialize";
import { emitIris } from "./emit/iris";
import { emitProcess } from "./emit/process";
import { trace } from "./trace";
import { validate, copy, literal, counter, type Spec, type Block } from "./spec";

// OBR-32 (after OBX-25's end) and components in OBR-4, OBR-16 and OBR-32, so a
// copy that stops at the OBX schema or flattens components shows up.
const OBR =
  "OBR|1|PLC0001|FIL0002|ABDPORT^AP Abdomen XR 1 view^^^^^DX^ABDOMEN^|||20260101|||||||||" +
  "DOE^JANE^^SMITH^JOHN||||||||DX|F||||||nausea|900001^TEST^RAD^^^1234567890|||";

const IN =
  "MSH|^~\\&|RIS|FAC|DOCS|FAC|20260101120000||DFT^P03|MSG0001|P|2.5\r" +
  "PID|1||MRN123^^^RIS||DOE^JANE||19800102|F\r" +
  "FT1|1|||20260101||CG|71045\r" +
  OBR + "\r" +
  "OBX|1|TX|71045||First line of the report.||||||F|||20260101\r" +
  "OBX|2|TX|71045||Second line.||||||F|||20260101\r";

const obrAsObx: Block = {
  id: "OBX",
  continuesNumbering: true,
  wholeSegment: true,
  seedFrom: "OBR",
  rows: [{ target: "OBX-1", from: counter() }],
};

const spec = (extra: Block[] = [obrAsObx], over: Partial<Spec> = {}): Spec => ({
  name: "SeedFrom Test",
  gate: { path: "MSH-9.2", permit: { P03: "T02" } },
  iris: {
    className: "SeedFrom.Test.Dtl",
    sourceDocType: "2.5:DFT_P03",
    targetDocType: "2.5:MDM_T02",
    process: { className: "SeedFrom.Test.Process", sendTo: "ToTarget.MDM.TCP", transform: "build" },
  },
  blocks: [
    { id: "MSH", wholeSegment: true, rows: [] },
    {
      id: "OBX",
      repeat: { over: "OBX" },
      rows: [
        { target: "OBX-1", from: counter() },
        { target: "OBX-5", from: copy("OBX-5") },
      ],
    },
    {
      id: "OBX",
      continuesNumbering: true,
      rows: [
        { target: "OBX-1", from: counter() },
        { target: "OBX-3", from: literal("CPT") },
      ],
    },
    ...extra,
  ],
  ...over,
});

const run = (s: Spec, raw = IN) => {
  const msg = new Message(raw);
  const result = runSpec(s, msg);
  return { lines: msg.toString().split("\r\n").filter(Boolean), result };
};

describe("the runner", () => {
  test("delivers the OBR as the last OBX, renamed and renumbered, every field kept", () => {
    const { lines } = run(spec());
    expect(lines.at(-1)).toBe("OBX|4" + OBR.slice("OBR|1".length));
    expect(lines.filter((l) => l.startsWith("OBX|")).length).toBe(4);
    expect(lines.some((l) => l.startsWith("OBR|"))).toBe(false);
  });

  test("a message with no OBR delivers no extra OBX, and says why", () => {
    const { lines, result } = run(spec(), IN.replace(OBR + "\r", ""));
    expect(lines.filter((l) => l.startsWith("OBX|")).length).toBe(3);
    expect(result.notes.join("\n")).toContain("source carries no OBR");
  });
});

describe("validate", () => {
  const problems = (b: Partial<Block>) => validate(spec([{ ...obrAsObx, ...b } as Block])).join("\n");

  test("the intended block is valid, continuesNumbering included", () => {
    expect(validate(spec())).toEqual([]);
  });
  test("seedFrom needs wholeSegment", () => {
    expect(problems({ wholeSegment: undefined })).toContain("seedFrom \"OBR\" without wholeSegment");
  });
  test("seedFrom refuses the block's own id, MSH, a non-id and a repeat", () => {
    expect(problems({ seedFrom: "OBX" })).toContain("is the block's own id");
    expect(problems({ seedFrom: "MSH" })).toContain("MSH on either side");
    expect(problems({ seedFrom: "obr" })).toContain("is not a segment id");
    expect(problems({ continuesNumbering: undefined, repeat: { over: "OBX" } })).toContain("seedFrom with repeat");
  });
});

describe("the backends", () => {
  test("build reads the OBR, swaps the id and writes the next OBX", () => {
    const cls = emitProcess(spec());
    expect(cls).toContain(`"OBX"_$EXTRACT(`);
    expect(cls).toMatch(/GetValueAt\("[^"]*OBR"\)/);
    expect(cls).toContain("the source OBR, copied whole and renamed OBX");
  });

  test("DTL, patch and BridgeLink refuse it rather than copy the wrong segment", () => {
    expect(() => emitIris(spec())).toThrow("seedFrom is not built for the DTL backend");
    const patch = spec([obrAsObx], {});
    patch.iris.process!.transform = "patch";
    expect(() => emitProcess(patch)).toThrow("seedFrom is not built for the patch backend");
  });

  test("a GUI save keeps it, and the trace names the source", () => {
    expect(specToSource(spec())).toContain(`seedFrom: "OBR",`);
    expect(trace(spec(), new Message(IN))).toContain("OBR copied whole as OBX");
  });
});
