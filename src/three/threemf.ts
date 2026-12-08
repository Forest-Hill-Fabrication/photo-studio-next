import JSZip from "jszip";
import { DEFAULT_COLOR, ModelData, Part, normalizeHex, paletteIndex } from "./model";

/* -------------------------------------------------------------------------- */
/* Tiny streaming XML tag scanner. 3MF mesh files can hold millions of        */
/* <vertex>/<triangle> tags; a DOM or object-tree parser is far slower and    */
/* uses several times the memory.                                             */
/* -------------------------------------------------------------------------- */
type Tag = { name: string; attrs: string; close: boolean; selfClose: boolean };

function* scanTags(xml: string): Generator<Tag> {
  const re = /<(\/?)([A-Za-z_][\w:.-]*)([^>]*?)(\/?)>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    yield { close: m[1] === "/", name: localName(m[2]), attrs: m[3], selfClose: m[4] === "/" };
  }
}
function localName(n: string) {
  const i = n.indexOf(":");
  return i >= 0 ? n.slice(i + 1) : n;
}
function attrs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([\w:.-]+)\s*=\s*"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) out[localName(m[1])] = m[2];
  return out;
}
/** Fast single-attribute read for hot loops (vertex / triangle tags). */
function attr(s: string, name: string): string | undefined {
  const i = s.indexOf(` ${name}="`);
  if (i < 0) return undefined;
  const start = i + name.length + 3;
  return s.slice(start, s.indexOf('"', start));
}

/* -------------------------------------------------------------------------- */
/* Bambu / Prusa per-triangle paint ("paint_color" / "mmu_segmentation").     */
/* The string is a serialized subdivision tree, read nibble by nibble from    */
/* the end. We take the state covering the largest area of the triangle.      */
/* -------------------------------------------------------------------------- */
export function decodePaintState(code: string): number {
  if (!code) return 0;
  let pos = code.length - 1;
  const nibble = () => {
    if (pos < 0) return 0;
    const v = parseInt(code[pos--], 16);
    return Number.isNaN(v) ? 0 : v;
  };
  const area = new Map<number, number>();
  const visit = (weight: number, depth: number) => {
    if (depth > 24 || pos < 0) return;
    const n = nibble();
    const splits = n & 0b11;
    if (splits === 0) {
      let state = n >> 2;
      if (state === 3) state = nibble() + 3;
      area.set(state, (area.get(state) ?? 0) + weight);
      return;
    }
    const children = splits + 1;
    for (let c = 0; c < children; c++) visit(weight / children, depth + 1);
  };
  visit(1, 0);
  let best = 0;
  let bestArea = -1;
  for (const [s, a] of area) {
    if (a > bestArea) {
      best = s;
      bestArea = a;
    }
  }
  return best;
}

/** Inverse of decodePaintState for a whole (unsplit) triangle. */
export function encodePaintState(state: number): string {
  if (state <= 0) return "";
  if (state < 3) return (state << 2).toString(16).toUpperCase();
  return (state - 3).toString(16).toUpperCase() + "C";
}

/* -------------------------------------------------------------------------- */
type Mat = number[]; // 4x4 column-major, like THREE.Matrix4.elements

const IDENTITY: Mat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** 3MF transform "m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32" (row vectors). */
function parseTransform(t?: string): Mat {
  if (!t) return IDENTITY;
  const v = t.trim().split(/\s+/).map(Number);
  if (v.length !== 12 || v.some((x) => !Number.isFinite(x))) return IDENTITY;
  // p' = p * M  →  column-major elements of the equivalent column-vector matrix
  return [v[0], v[1], v[2], 0, v[3], v[4], v[5], 0, v[6], v[7], v[8], 0, v[9], v[10], v[11], 1];
}
function mul(a: Mat, b: Mat): Mat {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++)
      for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}

type MeshObj = {
  kind: "mesh";
  id: string;
  name?: string;
  pid?: string;
  pindex?: number;
  vertices: Float32Array;
  triangles: Uint32Array;
  triProps: (string | undefined)[]; // "pid:p1" or undefined
  paint: (string | undefined)[];
};
type CompObj = {
  kind: "components";
  id: string;
  name?: string;
  components: { file: string; id: string; transform: Mat }[];
};
type Obj = MeshObj | CompObj;
type ParsedFile = {
  objects: Map<string, Obj>;
  props: Map<string, string[]>; // basematerials / colorgroup id → colors
  build: { id: string; file: string; transform: Mat }[];
  unitScale: number;
};

const UNIT: Record<string, number> = {
  micron: 0.001,
  millimeter: 1,
  centimeter: 10,
  inch: 25.4,
  foot: 304.8,
  meter: 1000,
};

function parseModelFile(xml: string, file: string): ParsedFile {
  const objects = new Map<string, Obj>();
  const props = new Map<string, string[]>();
  const build: ParsedFile["build"] = [];
  let unitScale = 1;

  let cur: Obj | null = null;
  let verts: number[] = [];
  let tris: number[] = [];
  let triProps: (string | undefined)[] = [];
  let paint: (string | undefined)[] = [];
  let propGroup: string[] | null = null;
  let inBuild = false;

  for (const t of scanTags(xml)) {
    if (t.close) {
      if (t.name === "object" && cur) {
        if (cur.kind === "mesh") {
          cur.vertices = new Float32Array(verts);
          cur.triangles = new Uint32Array(tris);
          cur.triProps = triProps;
          cur.paint = paint;
        }
        objects.set(cur.id, cur);
        cur = null;
      } else if (t.name === "basematerials" || t.name === "colorgroup") {
        propGroup = null;
      } else if (t.name === "build") inBuild = false;
      continue;
    }
    switch (t.name) {
      case "model": {
        const u = attrs(t.attrs).unit;
        if (u && UNIT[u]) unitScale = UNIT[u];
        break;
      }
      case "basematerials":
      case "colorgroup": {
        propGroup = [];
        props.set(attrs(t.attrs).id, propGroup);
        break;
      }
      case "base": {
        const c = normalizeHex(attrs(t.attrs).displaycolor);
        propGroup?.push(c ?? DEFAULT_COLOR);
        break;
      }
      case "color": {
        const c = normalizeHex(attrs(t.attrs).color);
        propGroup?.push(c ?? DEFAULT_COLOR);
        break;
      }
      case "object": {
        const a = attrs(t.attrs);
        verts = [];
        tris = [];
        triProps = [];
        paint = [];
        cur = {
          kind: "mesh",
          id: a.id,
          name: a.name,
          pid: a.pid,
          pindex: a.pindex !== undefined ? Number(a.pindex) : undefined,
          vertices: new Float32Array(),
          triangles: new Uint32Array(),
          triProps: [],
          paint: [],
        };
        if (t.selfClose) {
          objects.set(cur.id, cur);
          cur = null;
        }
        break;
      }
      case "components": {
        if (cur) cur = { kind: "components", id: cur.id, name: cur.name, components: [] };
        break;
      }
      case "component": {
        if (cur?.kind === "components") {
          const a = attrs(t.attrs);
          cur.components.push({ id: a.objectid, file: a.path || file, transform: parseTransform(a.transform) });
        }
        break;
      }
      case "vertex": {
        const s = t.attrs;
        verts.push(Number(attr(s, "x")), Number(attr(s, "y")), Number(attr(s, "z")));
        break;
      }
      case "triangle": {
        const s = t.attrs;
        tris.push(Number(attr(s, "v1")), Number(attr(s, "v2")), Number(attr(s, "v3")));
        const pid = attr(s, "pid");
        const p1 = attr(s, "p1");
        triProps.push(pid !== undefined || p1 !== undefined ? `${pid ?? ""}:${p1 ?? ""}` : undefined);
        paint.push(attr(s, "paint_color") ?? attr(s, "slic3rpe:mmu_segmentation") ?? attr(s, "mmu_segmentation"));
        break;
      }
      case "build":
        inBuild = true;
        break;
      case "item": {
        if (inBuild) {
          const a = attrs(t.attrs);
          build.push({ id: a.objectid, file: a.path || file, transform: parseTransform(a.transform) });
        }
        break;
      }
    }
  }
  return { objects, props, build, unitScale };
}

/** Bambu Studio's per-object / per-part filament (extruder) assignments. */
function parseModelSettings(xml: string) {
  const objectExtruder = new Map<string, number>();
  const partExtruder = new Map<string, number>(); // `${objectId}/${partId}`
  const objectName = new Map<string, string>();
  let obj: string | null = null;
  let part: string | null = null;
  for (const t of scanTags(xml)) {
    if (t.close) {
      if (t.name === "part") part = null;
      else if (t.name === "object") obj = null;
      continue;
    }
    if (t.name === "object") obj = attrs(t.attrs).id;
    else if (t.name === "part" && obj) part = attrs(t.attrs).id;
    else if (t.name === "metadata" && obj) {
      const a = attrs(t.attrs);
      if (a.key === "extruder") {
        const n = Number(a.value);
        if (part) partExtruder.set(`${obj}/${part}`, n);
        else objectExtruder.set(obj, n);
      } else if (a.key === "name" && !part) objectName.set(obj, a.value);
    }
    if (t.name === "plate") break;
  }
  return { objectExtruder, partExtruder, objectName };
}

function rootModelPath(relsXml: string | null): string {
  if (relsXml) {
    for (const t of scanTags(relsXml)) {
      if (t.name !== "Relationship") continue;
      const a = attrs(t.attrs);
      if (/3dmodel/i.test(a.Type ?? "") && a.Target) return a.Target.replace(/^\//, "");
    }
  }
  return "3D/3dmodel.model";
}

export async function parse3MF(data: ArrayBuffer | Uint8Array): Promise<ModelData> {
  const zip = await JSZip.loadAsync(data);
  const text = async (p: string) => {
    const f = zip.file(p.replace(/^\//, "")) ?? zip.file(new RegExp("^" + escapeRe(p.replace(/^\//, "")) + "$", "i"))[0];
    return f ? f.async("string") : null;
  };
  const warnings: string[] = [];
  const rootPath = rootModelPath(await text("_rels/.rels"));
  const rootXml = await text(rootPath);
  if (!rootXml) throw new Error("Invalid 3MF: the main 3D model file is missing.");

  const files = new Map<string, ParsedFile>();
  const getFile = async (p: string) => {
    const key = p.replace(/^\//, "");
    let f = files.get(key);
    if (!f) {
      const xml = key === rootPath ? rootXml : await text(key);
      if (!xml) throw new Error(`Invalid 3MF: missing ${key}`);
      f = parseModelFile(xml, key);
      files.set(key, f);
    }
    return f;
  };
  const root = await getFile(rootPath);

  // Bambu filament colors
  let filamentColors: string[] = [];
  const project = await text("Metadata/project_settings.config");
  if (project) {
    try {
      const cfg = JSON.parse(project);
      const list: unknown = cfg.filament_colour ?? cfg.filament_color;
      if (Array.isArray(list)) filamentColors = list.map((c) => normalizeHex(String(c)) ?? DEFAULT_COLOR);
    } catch {
      warnings.push("Could not read Bambu project settings; using default colors.");
    }
  }
  const settingsXml = await text("Metadata/model_settings.config");
  const settings = settingsXml ? parseModelSettings(settingsXml) : null;
  const isBambu = filamentColors.length > 0 || !!settings;

  const palette: string[] = [];
  // Palette slots 0..n-1 mirror the filament slots so exports round-trip.
  for (const c of filamentColors) palette.push(c);
  const filamentIndex = (extruder: number) => {
    const i = Math.max(1, extruder) - 1;
    if (i < filamentColors.length) return i;
    return paletteIndex(palette, DEFAULT_COLOR);
  };

  const parts: Part[] = [];
  const addMesh = (
    f: ParsedFile,
    o: MeshObj,
    transform: Mat,
    name: string,
    extruder: number | undefined,
  ) => {
    const n = o.vertices.length / 3;
    const out = new Float32Array(o.vertices.length);
    const s = f.unitScale;
    const e = transform;
    for (let i = 0; i < n; i++) {
      const x = o.vertices[i * 3] * s, y = o.vertices[i * 3 + 1] * s, z = o.vertices[i * 3 + 2] * s;
      out[i * 3] = e[0] * x + e[4] * y + e[8] * z + e[12];
      out[i * 3 + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
      out[i * 3 + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
    }
    const triCount = o.triangles.length / 3;
    const triColors = new Uint16Array(triCount);

    const objectDefault = (() => {
      if (isBambu) return filamentIndex(extruder ?? 1);
      if (o.pid !== undefined) {
        const grp = f.props.get(o.pid);
        const c = grp?.[o.pindex ?? 0];
        if (c) return paletteIndex(palette, c);
      }
      return paletteIndex(palette, DEFAULT_COLOR);
    })();

    for (let t = 0; t < triCount; t++) {
      let idx = objectDefault;
      const paint = o.paint[t];
      if (paint) {
        const state = decodePaintState(paint);
        if (state > 0) idx = filamentIndex(state);
      } else if (!isBambu && o.triProps[t]) {
        const [pid, p1] = o.triProps[t]!.split(":");
        const grp = f.props.get(pid || o.pid || "");
        const c = grp?.[p1 ? Number(p1) : (o.pindex ?? 0)];
        if (c) idx = paletteIndex(palette, c);
      }
      triColors[t] = idx;
    }
    parts.push({ name, vertices: out, triangles: o.triangles, triColors });
  };

  const walk = async (
    file: string,
    id: string,
    transform: Mat,
    topId: string,
    depth: number,
    extruder: number | undefined,
  ) => {
    if (depth > 16) return;
    const f = await getFile(file);
    const o = f.objects.get(id);
    if (!o) {
      warnings.push(`Object ${id} referenced in ${file} was not found.`);
      return;
    }
    if (o.kind === "mesh") {
      const partExtruder = settings?.partExtruder.get(`${topId}/${id}`);
      const name = o.name || settings?.objectName.get(topId) || `Part ${parts.length + 1}`;
      addMesh(f, o, transform, name, partExtruder ?? extruder);
      return;
    }
    for (const c of o.components) {
      await walk(c.file, c.id, mul(transform, c.transform), topId, depth + 1, extruder);
    }
  };

  const items = root.build.length > 0 ? root.build : [...root.objects.keys()].map((id) => ({ id, file: rootPath, transform: IDENTITY }));
  for (const item of items) {
    const ext = settings?.objectExtruder.get(item.id);
    await walk(item.file, item.id, item.transform, item.id, 0, ext);
  }

  if (parts.length === 0) throw new Error("No mesh geometry was found in this 3MF.");
  return { parts, palette, zUp: true, source: isBambu ? "3mf-bambu" : "3mf", warnings };
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/* -------------------------------------------------------------------------- */
/* Export painted model as 3MF.                                               */
/* Writes standard 3MF colors (basematerials, read by most tools) and Bambu   */
/* paint_color codes plus a project filament list, so Bambu Studio opens it   */
/* with one filament slot per palette color.                                  */
/* -------------------------------------------------------------------------- */
export async function export3MF(model: ModelData): Promise<Uint8Array> {
  // Only include colors actually used, in palette order.
  const used = new Set<number>();
  for (const p of model.parts) for (const c of p.triColors) used.add(c);
  const order = [...used].sort((a, b) => a - b);
  const slot = new Map(order.map((c, i) => [c, i]));
  const colors = order.map((c) => model.palette[c] ?? DEFAULT_COLOR);
  if (colors.length > 16) {
    throw new Error(`This model uses ${colors.length} colors. Bambu Studio supports up to 16 filaments, so merge some colors first.`);
  }

  const out: string[] = [];
  out.push('<?xml version="1.0" encoding="UTF-8"?>');
  out.push(
    '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021">',
  );
  out.push('<metadata name="Application">Photo Studio Next</metadata>');
  out.push("<resources>");
  out.push('<basematerials id="1">');
  colors.forEach((c, i) => out.push(`<base name="Color ${i + 1}" displaycolor="${c.toUpperCase()}FF"/>`));
  out.push("</basematerials>");

  const fmt = (n: number) => (Math.round(n * 1e5) / 1e5).toString();
  model.parts.forEach((p, pi) => {
    const id = pi + 2;
    const name = escapeXml(p.name);
    const firstSlot = slot.get(p.triColors[0] ?? 0) ?? 0;
    out.push(`<object id="${id}" name="${name}" type="model" pid="1" pindex="${firstSlot}"><mesh><vertices>`);
    const v = p.vertices;
    const chunk: string[] = [];
    for (let i = 0; i < v.length; i += 3) chunk.push(`<vertex x="${fmt(v[i])}" y="${fmt(v[i + 1])}" z="${fmt(v[i + 2])}"/>`);
    out.push(chunk.join(""));
    out.push("</vertices><triangles>");
    const t = p.triangles;
    const tc: string[] = [];
    for (let i = 0; i < t.length / 3; i++) {
      const s = slot.get(p.triColors[i]) ?? 0;
      const paint = s === 0 ? "" : ` paint_color="${encodePaintState(s + 1)}"`;
      tc.push(`<triangle v1="${t[i * 3]}" v2="${t[i * 3 + 1]}" v3="${t[i * 3 + 2]}" pid="1" p1="${s}"${paint}/>`);
    }
    out.push(tc.join(""));
    out.push("</triangles></mesh></object>");
  });
  out.push("</resources><build>");
  model.parts.forEach((_, pi) => out.push(`<item objectid="${pi + 2}" printable="1"/>`));
  out.push("</build></model>");

  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/><Default Extension="config" ContentType="text/xml"/></Types>',
  );
  zip.file(
    "_rels/.rels",
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>',
  );
  zip.file("3D/3dmodel.model", out.join("\n"));
  zip.file(
    "Metadata/project_settings.config",
    JSON.stringify({ filament_colour: colors.map((c) => c.toUpperCase()) }, null, 4),
  );
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 6 } });
}

function escapeXml(s: string) {
  return s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!);
}
