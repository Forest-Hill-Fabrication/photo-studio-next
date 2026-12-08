import * as THREE from "three";
import type { ModelData, Part } from "./model";
import { paletteIndex } from "./model";

type Cache = { centroids: Float32Array; normals: Float32Array; neighbors?: Int32Array[] };
const caches = new WeakMap<Part, Cache>();

function cacheOf(part: Part): Cache {
  let c = caches.get(part);
  if (c) return c;
  const n = part.triangles.length / 3;
  const centroids = new Float32Array(n * 3);
  const normals = new Float32Array(n * 3);
  const v = part.vertices, t = part.triangles;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), d = new THREE.Vector3();
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    a.fromArray(v, t[i * 3] * 3);
    b.fromArray(v, t[i * 3 + 1] * 3);
    d.fromArray(v, t[i * 3 + 2] * 3);
    centroids[i * 3] = (a.x + b.x + d.x) / 3;
    centroids[i * 3 + 1] = (a.y + b.y + d.y) / 3;
    centroids[i * 3 + 2] = (a.z + b.z + d.z) / 3;
    e1.subVectors(b, a);
    e2.subVectors(d, a);
    e1.cross(e2).normalize();
    normals[i * 3] = e1.x;
    normals[i * 3 + 1] = e1.y;
    normals[i * 3 + 2] = e1.z;
  }
  c = { centroids, normals };
  caches.set(part, c);
  return c;
}

function neighborsOf(part: Part): Int32Array[] {
  const c = cacheOf(part);
  if (c.neighbors) return c.neighbors;
  const n = part.triangles.length / 3;
  const edges = new Map<number, number[]>();
  const vCount = part.vertices.length / 3;
  const key = (x: number, y: number) => (x < y ? x * vCount + y : y * vCount + x);
  const t = part.triangles;
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) {
      const kk = key(t[i * 3 + k], t[i * 3 + ((k + 1) % 3)]);
      let list = edges.get(kk);
      if (!list) edges.set(kk, (list = []));
      list.push(i);
    }
  }
  const nb: number[][] = Array.from({ length: n }, () => []);
  for (const list of edges.values()) {
    for (const x of list) for (const y of list) if (x !== y) nb[x].push(y);
  }
  c.neighbors = nb.map((l) => Int32Array.from(l));
  return c.neighbors;
}

/** Triangles whose centre is within `radius` of a point (model space). */
export function brushTriangles(part: Part, point: THREE.Vector3, radius: number): number[] {
  const { centroids } = cacheOf(part);
  const r2 = radius * radius;
  const out: number[] = [];
  for (let i = 0; i < centroids.length / 3; i++) {
    const dx = centroids[i * 3] - point.x, dy = centroids[i * 3 + 1] - point.y, dz = centroids[i * 3 + 2] - point.z;
    if (dx * dx + dy * dy + dz * dz <= r2) out.push(i);
  }
  return out;
}

/**
 * Flood fill across shared edges.
 * "connected": stops where neighbouring faces bend more than `angle` degrees.
 * "flat": only faces within `angle` degrees of the clicked face's direction.
 */
export function floodTriangles(part: Part, seed: number, angle: number, mode: "connected" | "flat"): number[] {
  const { normals } = cacheOf(part);
  const nb = neighborsOf(part);
  const cos = Math.cos((angle * Math.PI) / 180);
  const seen = new Uint8Array(normals.length / 3);
  const out: number[] = [seed];
  seen[seed] = 1;
  const dot = (i: number, j: number) =>
    normals[i * 3] * normals[j * 3] + normals[i * 3 + 1] * normals[j * 3 + 1] + normals[i * 3 + 2] * normals[j * 3 + 2];
  for (let q = 0; q < out.length; q++) {
    const cur = out[q];
    for (const nx of nb[cur]) {
      if (seen[nx]) continue;
      const ok = mode === "flat" ? dot(seed, nx) >= cos : dot(cur, nx) >= cos;
      if (ok) {
        seen[nx] = 1;
        out.push(nx);
      }
    }
  }
  return out;
}

/** Applies a color to triangles; returns an undo record of what changed. */
export function applyColor(model: ModelData, partIndex: number, tris: Iterable<number>, hex: string) {
  const part = model.parts[partIndex];
  const idx = paletteIndex(model.palette, hex);
  const changed: number[] = [];
  const prev: number[] = [];
  for (const t of tris) {
    if (part.triColors[t] === idx) continue;
    changed.push(t);
    prev.push(part.triColors[t]);
    part.triColors[t] = idx;
  }
  return { tris: changed, prev };
}

/** The most-used palette colors in the model, for the swatch strip. */
export function usedColors(model: ModelData) {
  const counts = new Map<number, number>();
  for (const p of model.parts) for (const c of p.triColors) counts.set(c, (counts.get(c) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([i, n]) => ({ index: i, hex: model.palette[i], count: n }));
}
