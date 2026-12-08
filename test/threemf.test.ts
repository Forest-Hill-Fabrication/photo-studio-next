import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { decodePaintState, encodePaintState, export3MF, parse3MF } from "../src/three/threemf";

describe("paint codes", () => {
  it("round-trips whole-triangle states", () => {
    for (let s = 1; s <= 18; s++) expect(decodePaintState(encodePaintState(s))).toBe(s);
    expect(decodePaintState("4")).toBe(1);
    expect(decodePaintState("8")).toBe(2);
    expect(decodePaintState("0C")).toBe(3);
    expect(decodePaintState("1C")).toBe(4);
  });
  it("picks the majority state of a split triangle", () => {
    // 4 children (split nibble 3): states 2,2,2,1  → read from the end
    // nibbles from end: "3" (split into 4), then children "8","8","8","4"
    expect(decodePaintState("4888" + "3")).toBe(2);
  });
});

async function bambuFixture() {
  const zip = new JSZip();
  zip.file("_rels/.rels", `<Relationships><Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`);
  zip.file(
    "3D/3dmodel.model",
    `<?xml version="1.0"?><model unit="millimeter" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06"><resources>
      <object id="2" type="model"><components><component p:path="/3D/Objects/object_1.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/></components></object>
    </resources><build><item objectid="2" transform="1 0 0 0 1 0 0 0 1 100 50 0" printable="1"/></build></model>`,
  );
  zip.file(
    "3D/Objects/object_1.model",
    `<model unit="millimeter"><resources><object id="1" type="model"><mesh><vertices>
      <vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/><vertex x="0" y="0" z="10"/>
    </vertices><triangles>
      <triangle v1="0" v2="2" v3="1"/>
      <triangle v1="0" v2="1" v3="3" paint_color="8"/>
      <triangle v1="1" v2="2" v3="3" paint_color="0C"/>
      <triangle v1="0" v2="3" v3="2"/>
    </triangles></mesh></object></resources></model>`,
  );
  zip.file("Metadata/project_settings.config", JSON.stringify({ filament_colour: ["#FF0000", "#00FF00", "#0000FF"] }));
  zip.file(
    "Metadata/model_settings.config",
    `<config><object id="2"><metadata key="name" value="Widget"/><metadata key="extruder" value="1"/><part id="1" subtype="normal_part"><metadata key="extruder" value="2"/></part></object></config>`,
  );
  return zip.generateAsync({ type: "uint8array" });
}

describe("parse3MF", () => {
  it("reads Bambu components, transforms, filament colors and paint", async () => {
    const m = await parse3MF(await bambuFixture());
    expect(m.source).toBe("3mf-bambu");
    expect(m.parts).toHaveLength(1);
    const p = m.parts[0];
    expect(p.name).toBe("Widget");
    expect(Array.from(p.vertices.slice(0, 3))).toEqual([100, 50, 0]);
    // part extruder 2 → green for unpainted; painted 2 → green; painted 3 → blue
    expect(Array.from(p.triColors).map((i) => m.palette[i])).toEqual(["#00ff00", "#00ff00", "#0000ff", "#00ff00"]);
  });

  it("round-trips through export", async () => {
    const m = await parse3MF(await bambuFixture());
    m.parts[0].triColors[0] = 0; // paint red
    const bytes = await export3MF(m);
    const again = await parse3MF(bytes);
    expect(Array.from(again.parts[0].triColors).map((i) => again.palette[i])).toEqual(["#ff0000", "#00ff00", "#0000ff", "#00ff00"]);
  });

  it("reads plain 3MF basematerials colors", async () => {
    const zip = new JSZip();
    zip.file(
      "3D/3dmodel.model",
      `<model unit="centimeter"><resources><basematerials id="5"><base name="a" displaycolor="#112233FF"/><base name="b" displaycolor="#445566"/></basematerials>
      <object id="1" type="model" pid="5" pindex="0"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices>
      <triangles><triangle v1="0" v2="1" v3="2" pid="5" p1="1"/><triangle v1="0" v2="2" v3="1"/></triangles></mesh></object></resources><build><item objectid="1"/></build></model>`,
    );
    const m = await parse3MF(await zip.generateAsync({ type: "uint8array" }));
    expect(m.source).toBe("3mf");
    expect(m.parts[0].vertices[3]).toBe(10); // cm → mm
    expect(Array.from(m.parts[0].triColors).map((i) => m.palette[i])).toEqual(["#445566", "#112233"]);
  });
});
