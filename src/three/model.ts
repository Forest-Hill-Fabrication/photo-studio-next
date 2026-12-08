/**
 * Format-neutral model data. Every loader (3MF, STL, OBJ, PLY) produces this,
 * and painting edits it directly. It is the source of truth for the 3MF export.
 */
export type Part = {
  name: string;
  /** xyz triples, in millimetres, already in model (build) space, Z up. */
  vertices: Float32Array;
  /** vertex index triples */
  triangles: Uint32Array;
  /** palette index per triangle */
  triColors: Uint16Array;
};

export type ModelData = {
  parts: Part[];
  /** hex colors like "#a1b2c3" */
  palette: string[];
  /** true when the file stores Z as "up" (3MF, STL, most slicer exports) */
  zUp: boolean;
  /** formats whose colours came from a slicer's filament slots */
  source: "3mf-bambu" | "3mf" | "stl" | "obj" | "ply";
  warnings: string[];
};

export const DEFAULT_COLOR = "#c8c8c8";

export function normalizeHex(input: string | undefined | null): string | null {
  if (!input) return null;
  let s = input.trim();
  if (!s.startsWith("#")) s = "#" + s;
  if (/^#[0-9a-f]{3}$/i.test(s)) s = "#" + [...s.slice(1)].map((c) => c + c).join("");
  if (/^#[0-9a-f]{8}$/i.test(s)) s = s.slice(0, 7); // drop alpha
  if (!/^#[0-9a-f]{6}$/i.test(s)) return null;
  return s.toLowerCase();
}

export function paletteIndex(palette: string[], hex: string): number {
  const h = normalizeHex(hex) ?? DEFAULT_COLOR;
  let i = palette.indexOf(h);
  if (i < 0) {
    palette.push(h);
    i = palette.length - 1;
  }
  return i;
}

/**
 * Merge duplicate vertices (STL and some loaders give every triangle its own
 * three vertices). Shared vertices let "connected faces" painting find
 * neighbouring triangles.
 */
export function weld(vertices: Float32Array, triangles?: Uint32Array, precision = 1e4) {
  const map = new Map<string, number>();
  const out: number[] = [];
  const count = vertices.length / 3;
  const remap = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const x = vertices[i * 3], y = vertices[i * 3 + 1], z = vertices[i * 3 + 2];
    const key = `${Math.round(x * precision)},${Math.round(y * precision)},${Math.round(z * precision)}`;
    let idx = map.get(key);
    if (idx === undefined) {
      idx = out.length / 3;
      out.push(x, y, z);
      map.set(key, idx);
    }
    remap[i] = idx;
  }
  const src = triangles ?? Uint32Array.from({ length: count }, (_, i) => i);
  const tris = new Uint32Array(src.length);
  for (let i = 0; i < src.length; i++) tris[i] = remap[src[i]];
  return { vertices: new Float32Array(out), triangles: tris };
}

export function triangleCount(model: ModelData) {
  return model.parts.reduce((n, p) => n + p.triangles.length / 3, 0);
}

export function bounds(model: ModelData) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const p of model.parts) {
    const v = p.vertices;
    for (let i = 0; i < v.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        if (v[i + k] < min[k]) min[k] = v[i + k];
        if (v[i + k] > max[k]) max[k] = v[i + k];
      }
    }
  }
  return { min, max };
}
