import * as THREE from "three";
import { toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from "three-mesh-bvh";
import type { Finish, Lighting } from "../types";
import type { ModelData, Part } from "./model";

// Fast raycasting for painting on large meshes.
(THREE.BufferGeometry.prototype as any).computeBoundsTree = computeBoundsTree;
(THREE.BufferGeometry.prototype as any).disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

const tmpColor = new THREE.Color();

/** Non-indexed geometry (3 vertices per triangle) so each triangle has its own color. */
export function partGeometry(part: Part, palette: string[]) {
  const triCount = part.triangles.length / 3;
  const pos = new Float32Array(triCount * 9);
  const uv = new Float32Array(triCount * 6);
  const v = part.vertices;
  const t = part.triangles;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const n = new THREE.Vector3();
  for (let i = 0; i < triCount; i++) {
    for (let k = 0; k < 3; k++) {
      const vi = t[i * 3 + k] * 3;
      pos[i * 9 + k * 3] = v[vi];
      pos[i * 9 + k * 3 + 1] = v[vi + 1];
      pos[i * 9 + k * 3 + 2] = v[vi + 2];
    }
    // Box-projected UVs (used by the wood grain finish; STL has no UVs).
    a.fromArray(pos, i * 9);
    b.fromArray(pos, i * 9 + 3);
    c.fromArray(pos, i * 9 + 6);
    n.subVectors(c, b).cross(b.clone().sub(a)).normalize();
    const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
    for (let k = 0; k < 3; k++) {
      const p = [a, b, c][k];
      let u: number, w: number;
      if (az >= ax && az >= ay) [u, w] = [p.x, p.y];
      else if (ay >= ax) [u, w] = [p.x, p.z];
      else [u, w] = [p.y, p.z];
      uv[i * 6 + k * 2] = u / 40;
      uv[i * 6 + k * 2 + 1] = w / 40;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(triCount * 9), 3));
  // smooth shading on curves, crisp edges on corners
  toCreasedNormals(geo, THREE.MathUtils.degToRad(35));
  writeColors(geo, part, palette);
  (geo as any).computeBoundsTree();
  return geo;
}

export function writeColors(geo: THREE.BufferGeometry, part: Part, palette: string[], only?: Iterable<number>) {
  const col = geo.getAttribute("color") as THREE.BufferAttribute;
  const arr = col.array as Float32Array;
  const cache = new Map<number, [number, number, number]>();
  const rgb = (idx: number) => {
    let c = cache.get(idx);
    if (!c) {
      tmpColor.set(palette[idx] ?? "#c8c8c8"); // converts sRGB hex → linear working space
      c = [tmpColor.r, tmpColor.g, tmpColor.b];
      cache.set(idx, c);
    }
    return c;
  };
  const write = (i: number) => {
    const [r, g, b] = rgb(part.triColors[i]);
    for (let k = 0; k < 3; k++) {
      arr[i * 9 + k * 3] = r;
      arr[i * 9 + k * 3 + 1] = g;
      arr[i * 9 + k * 3 + 2] = b;
    }
  };
  if (only) for (const i of only) write(i);
  else for (let i = 0; i < part.triColors.length; i++) write(i);
  col.needsUpdate = true;
}

let woodTexture: THREE.Texture | null = null;
function getWoodTexture() {
  if (woodTexture) return woodTexture;
  const size = 512;
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const ctx = c.getContext("2d")!;
  const img = ctx.createImageData(size, size);
  // Simple procedural grain: wavy rings with fine noise, light enough to tint.
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const noise = Array.from({ length: size }, () => rnd());
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const wave = Math.sin((y / size) * Math.PI * 2 * 3 + Math.sin((x / size) * Math.PI * 2) * 0.6) * 0.5;
      const rings = Math.sin((y + wave * 40 + noise[x] * 6) * 0.22) * 0.5 + 0.5;
      const v = 0.72 + rings * 0.22 + (rnd() - 0.5) * 0.05;
      const i = (y * size + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = Math.min(255, v * 255);
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  woodTexture = new THREE.CanvasTexture(c);
  woodTexture.wrapS = woodTexture.wrapT = THREE.RepeatWrapping;
  woodTexture.colorSpace = THREE.SRGBColorSpace;
  woodTexture.anisotropy = 8;
  return woodTexture;
}

export function makeMaterial(finish: Finish, lighting: Lighting): THREE.Material {
  if (lighting === "flat") {
    return new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
  }
  switch (finish) {
    case "matte":
      return new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0 });
    case "glossy":
      return new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.25, metalness: 0, clearcoat: 0.6, clearcoatRoughness: 0.15 });
    case "silk":
      return new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.32, metalness: 0.45, sheen: 0.4, sheenRoughness: 0.4 });
    case "wood":
      return new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0, map: getWoodTexture() });
    case "satin":
    default:
      return new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0 });
  }
}

export function buildModelGroup(data: ModelData, finish: Finish, lighting: Lighting) {
  const group = new THREE.Group();
  const material = makeMaterial(finish, lighting);
  data.parts.forEach((part, i) => {
    const mesh = new THREE.Mesh(partGeometry(part, data.palette), material);
    mesh.name = part.name;
    mesh.userData.partIndex = i;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  });
  return group;
}

export function disposeGroup(obj: THREE.Object3D) {
  obj.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    (m.geometry as any).disposeBoundsTree?.();
    m.geometry.dispose();
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    mats.forEach((mat) => mat !== undefined && mat.dispose());
  });
}
