// bun test
//
// Overlay appends: a whole incoming segment, renamed, added to the end of the
// message somebody else's class sends. The pure half: validation and the code
// it writes. The engine half (it compiles inside a real build class and the
// message comes out with the segment last) is proven with `overlay.ts --run`.

import { describe, expect, test } from "bun:test";

import { BEGIN, END, describeAppend, overlayClass, schemaFromKeys, validateOverlay, type Overlay } from "./overlay-core";
import { DEFAULT_STYLE } from "./style";

const schema = schemaFromKeys("Vendor:DFT_P03", ["MSH", "PID", "FT1grp().FT1", "ORCgrp().OBRgrp.OBR", "ORCgrp().OBXgrp().OBX"]);

// A build class: reads pRequest, builds and sends tRequest.
const CLASS = `Class Acme.Process.ToMdm Extends Ens.BusinessProcess [ ClassType = persistent ]
{

Method OnRequest(pRequest As EnsLib.HL7.Message, Output pResponse As Ens.Response) As %Status
{
	Set tSC = $$$OK
	Try {
		Set tRequest = ##class(EnsLib.HL7.Message).%New()
		$$$ThrowOnError(..SendRequestAsync("ToReceiver.MDM.TCP",tRequest,0))
	} Catch e {
		Set tSC = e.AsStatus()
	}
	Quit tSC
}

}`;

const ov = (appends: Overlay["appends"], extra: Partial<Overlay> = {}): Overlay => ({
  base: "Orig.cls", docType: "Vendor:DFT_P03", changes: [], appends, ...extra,
});

describe("validate", () => {
  test("segment ids, and never MSH", () => {
    const p = validateOverlay(ov([{ copy: "obr", as: "OBX" }, { copy: "MSH", as: "OBX" }]), schema).join("\n");
    expect(p).toContain(`copy must be a segment id like OBR, not "obr"`);
    expect(p).toContain("copy is MSH");
  });
  test("the copied segment must exist in the incoming DocType", () => {
    expect(validateOverlay(ov([{ copy: "NTE", as: "OBX" }]), schema).join("\n")).toContain("NTE is not in Vendor:DFT_P03");
    expect(validateOverlay(ov([{ copy: "OBR", as: "OBX" }]), schema)).toEqual([]);
  });
});

describe("the region", () => {
  const r = overlayClass(ov([{ copy: "OBR", as: "OBX", note: "receiver asked" }]), CLASS, schema, { style: DEFAULT_STYLE });
  const region = r.region!.join("\n");

  test("goes above the send, with an append alone counting as a change", () => {
    expect(r.problems).toEqual([]);
    expect(region.startsWith(`\t\t${BEGIN} (1)`)).toBe(true);
    expect(r.region!.at(-1)!.trim()).toBe(END);
    const lines = r.text!.split("\n");
    expect(lines.findIndex((l) => l.includes(END)) + 1).toBe(lines.findIndex((l) => l.includes("SendRequestAsync")));
  });

  test("finds the source by name in the request, renames it and appends to what is sent", () => {
    expect(region).toContain(`pRequest.GetSegmentAt(`);
    expect(region).toContain(`.Name = "OBR"`);
    expect(region).toContain(`ImportFromString("OBX"_$EXTRACT(`);
    expect(region).toContain(`,pRequest.Separators)`);
    expect(region).toContain(`tRequest.GetSegmentAt(`);
    expect(region).toContain(`.Name = "OBX"`);
    expect(region).toMatch(/\$\$\$ThrowOnError\(hb\d+\.SetValueAt\(hb\d+ \+ 1,1\)\)/);
    expect(region).toMatch(/\$\$\$ThrowOnError\(tRequest\.AppendSegment\(hb\d+\)\)/);
    expect(region).toContain("-- receiver asked");
  });

  test("setId false keeps the source's field 1", () => {
    const g = overlayClass(ov([{ copy: "OBR", as: "OBX", setId: false }]), CLASS, schema, { style: DEFAULT_STYLE }).region!.join("\n");
    expect(g).not.toContain("SetValueAt(");
    expect(describeAppend({ copy: "OBR", as: "OBX", setId: false })).toContain("OBX-1 as it came");
  });

  test("an unchecked site style writes Do, not ThrowOnError", () => {
    const g = overlayClass(ov([{ copy: "OBR", as: "OBX" }]), CLASS, schema, { style: { ...DEFAULT_STYLE, writes: "unchecked" } }).region!.join("\n");
    expect(g).toMatch(/Do tRequest\.AppendSegment/);
    expect(g).not.toContain("$$$ThrowOnError");
  });
});
