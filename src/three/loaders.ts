import * as THREE from "three";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { MTLLoader } from "three/examples/jsm/loaders/MTLLoader.js";
import { PLYLoader } from "three/examples/jsm/loaders/PLYLoader.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { DEFAULT_COLOR, ModelData, Part, paletteIndex, weld } from "./model";
import { parse3MF } from "./threemf";

export type LoadedModel =
  | { kind: "editable"; data: ModelData }
  | { kind: "scene"; object: THREE.Object3D; zUp: false; warnings: string[] };

export function extOf(path: string) {
  const m = /\.([^.\\/]+)$/.exec(path);
  return m ? m[1].toLowerCase() : "";
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** Converts a three.js geometry into an editable Part with one color per triangle. */
function geometryToPart(geo: THREE.BufferGeometry, name: string, palette: string[], fallback: string, matrix?: THREE.Matrix4): Part {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  if (matrix) g.applyMatrix4(matrix);
  const pos = g.getAttribute("position") as THREE.BufferAttribute;
  const colAttr = g.getAttribute("color") as THREE.BufferAttribute | undefined;
  const { vertices, triangles } = weld(new Float32Array(pos.array as ArrayLike<number>));
  const triCount = triangles.length / 3;
  const triColors = new Uint16Array(triCount);
  const def = paletteIndex(palette, fallback);
  const c = new THREE.Color();
  for (let t = 0; t < triCount; t++) {
    if (colAttr) {
      // Average the three vertex colors, quantized so a vertex-colored scan
      // doesn't produce thousands of palette entries.
      let r = 0, gg = 0, b = 0;
      for (let k = 0; k < 3; k++) {
        r += colAttr.getX(t * 3 + k);
        gg += colAttr.getY(t * 3 + k);
        b += colAttr.getZ(t * 3 + k);
      }
      const q = (v: number) => Math.round((v / 3) * 15) / 15;
      c.setRGB(q(r), q(gg), q(b), THREE.LinearSRGBColorSpace);
      triColors[t] = paletteIndex(palette, "#" + c.getHexString(THREE.SRGBColorSpace));
    } else {
      triColors[t] = def;
    }
  }
  g.dispose();
  return { name, vertices, triangles, triColors };
}

async function loadOBJ(bytes: Uint8Array, path: string, readSibling: (p: string) => Promise<Uint8Array | null>): Promise<ModelData> {
  const text = new TextDecoder().decode(bytes);
  const loader = new OBJLoader();
  const warnings: string[] = [];
  const mtlName = /^mtllib\s+(.+)$/m.exec(text)?.[1]?.trim();
  if (mtlName) {
    const dir = path.replace(/[\\/][^\\/]*$/, "");
    const sep = path.includes("\\") ? "\\" : "/";
    const mtlBytes = await readSibling(dir + sep + mtlName).catch(() => null);
    if (mtlBytes) {
      const mtl = new MTLLoader().parse(new TextDecoder().decode(mtlBytes), "");
      mtl.preload();
      loader.setMaterials(mtl);
    } else warnings.push(`Material file ${mtlName} was not found next to the OBJ; using default colors.`);
  }
  const group = loader.parse(text);
  group.updateMatrixWorld(true);
  const palette: string[] = [];
  const parts: Part[] = [];
  group.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const geo = mesh.geometry as THREE.BufferGeometry;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const colorOf = (m: THREE.Material | undefined) => {
      const col = (m as THREE.MeshPhongMaterial | undefined)?.color;
      return col ? "#" + col.getHexString() : DEFAULT_COLOR;
    };
    if (geo.groups.length > 1 && mats.length > 1) {
      // split by material group
      for (const grp of geo.groups) {
        const sub = new THREE.BufferGeometry();
        const pos = geo.getAttribute("position");
        const arr = (pos.array as Float32Array).slice(grp.start * 3, (grp.start + grp.count) * 3);
        sub.setAttribute("position", new THREE.BufferAttribute(arr, 3));
        parts.push(geometryToPart(sub, mesh.name || `Part ${parts.length + 1}`, palette, colorOf(mats[grp.materialIndex ?? 0]), mesh.matrixWorld));
      }
    } else {
      parts.push(geometryToPart(geo, mesh.name || `Part ${parts.length + 1}`, palette, colorOf(mats[0]), mesh.matrixWorld));
    }
  });
  if (parts.length === 0) throw new Error("No mesh geometry was found in this OBJ.");
  return { parts, palette, zUp: false, source: "obj", warnings };
}

export async function loadModel(
  path: string,
  bytes: Uint8Array,
  readSibling: (p: string) => Promise<Uint8Array | null>,
): Promise<LoadedModel> {
  const ext = extOf(path);
  const name = path.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, "");
  switch (ext) {
    case "3mf":
      return { kind: "editable", data: await parse3MF(bytes) };
    case "stl": {
      const geo = new STLLoader().parse(toArrayBuffer(bytes));
      const palette: string[] = [];
      const part = geometryToPart(geo, name, palette, DEFAULT_COLOR);
      geo.dispose();
      return { kind: "editable", data: { parts: [part], palette, zUp: true, source: "stl", warnings: [] } };
    }
    case "ply": {
      const geo = new PLYLoader().parse(toArrayBuffer(bytes));
      const palette: string[] = [];
      const part = geometryToPart(geo, name, palette, DEFAULT_COLOR);
      geo.dispose();
      return { kind: "editable", data: { parts: [part], palette, zUp: true, source: "ply", warnings: [] } };
    }
    case "obj":
      return { kind: "editable", data: await loadOBJ(bytes, path, readSibling) };
    case "glb":
    case "gltf": {
      const loader = new GLTFLoader();
      const gltf = await loader.parseAsync(toArrayBuffer(bytes), "");
      return {
        kind: "scene",
        object: gltf.scene,
        zUp: false,
        warnings: ["GLB/GLTF files keep their own textures and materials. Painting is not available for them."],
      };
    }
    default:
      throw new Error(`Unsupported file type: .${ext}`);
  }
}
