// Generates small sample models for manual and automated testing.
// Usage: node scripts/make-fixtures.mjs <outDir>
import fs from "node:fs";
import path from "node:path";
import * as THREE from "three";
import JSZip from "jszip";

const out = process.argv[2] ?? "fixtures";
fs.mkdirSync(out, { recursive: true });

function binarySTL(geo) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const pos = g.getAttribute("position");
  const tris = pos.count / 3;
  const buf = Buffer.alloc(84 + tris * 50);
  buf.writeUInt32LE(tris, 80);
  let o = 84;
  for (let i = 0; i < tris; i++) {
    o += 12; // normal (0s; loaders recompute)
    for (let k = 0; k < 3; k++) {
      buf.writeFloatLE(pos.getX(i * 3 + k), o);
      buf.writeFloatLE(pos.getY(i * 3 + k), o + 4);
      buf.writeFloatLE(pos.getZ(i * 3 + k), o + 8);
      o += 12;
    }
    o += 2;
  }
  return buf;
}

// Torus knot standing on Z=0 (Z up, like a slicer export)
const knot = new THREE.TorusKnotGeometry(20, 6, 220, 32);
knot.computeBoundingBox();
knot.translate(0, 0, -knot.boundingBox.min.z);
fs.writeFileSync(path.join(out, "Knot.stl"), binarySTL(knot));

// Bambu-style 3MF: a rounded "plaque" box, top face painted filament 2
const box = new THREE.BoxGeometry(80, 50, 10, 8, 5, 1);
box.translate(0, 0, 5);
const g = box.toNonIndexed();
const pos = g.getAttribute("position");
const verts = [];
const tris = [];
const map = new Map();
for (let i = 0; i < pos.count; i++) {
  const key = [pos.getX(i), pos.getY(i), pos.getZ(i)].map((v) => v.toFixed(4)).join(",");
  if (!map.has(key)) {
    map.set(key, verts.length);
    verts.push([pos.getX(i), pos.getY(i), pos.getZ(i)]);
  }
}
for (let t = 0; t < pos.count / 3; t++) {
  const idx = [0, 1, 2].map((k) => map.get([pos.getX(t * 3 + k), pos.getY(t * 3 + k), pos.getZ(t * 3 + k)].map((v) => v.toFixed(4)).join(",")));
  const top = [0, 1, 2].every((k) => pos.getZ(t * 3 + k) > 9.99);
  const stripe = top && Math.abs(pos.getX(t * 3) ) < 20;
  tris.push(`<triangle v1="${idx[0]}" v2="${idx[1]}" v3="${idx[2]}"${top ? ` paint_color="${stripe ? "0C" : "8"}"` : ""}/>`);
}
const objectModel = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="1" type="model"><mesh><vertices>${verts
  .map((v) => `<vertex x="${v[0]}" y="${v[1]}" z="${v[2]}"/>`)
  .join("")}</vertices><triangles>${tris.join("")}</triangles></mesh></object></resources></model>`;
const zip = new JSZip();
zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`);
zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`);
zip.file("3D/3dmodel.model", `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06"><resources><object id="2" type="model"><components><component p:path="/3D/Objects/object_1.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/></components></object></resources><build><item objectid="2" transform="1 0 0 0 1 0 0 0 1 128 128 0" printable="1"/></build></model>`);
zip.file("3D/Objects/object_1.model", objectModel);
zip.file("Metadata/project_settings.config", JSON.stringify({ filament_colour: ["#1F2A44", "#E8E2D0", "#C8102E"] }));
zip.file("Metadata/model_settings.config", `<?xml version="1.0" encoding="UTF-8"?><config><object id="2"><metadata key="name" value="Patch Plaque"/><metadata key="extruder" value="1"/><part id="1" subtype="normal_part"><metadata key="name" value="Plaque"/></part></object></config>`);
fs.writeFileSync(path.join(out, "Patch Plaque.3mf"), await zip.generateAsync({ type: "nodebuffer" }));
console.log("wrote fixtures to", out);
