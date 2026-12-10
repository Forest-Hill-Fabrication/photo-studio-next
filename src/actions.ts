import { useStore } from "./store";
import { desktop, formatBytes, joinPath, safeFileName, stem } from "./lib/desktop";
import { EXT, encodeCanvas } from "./lib/imageExport";
import { loadModel } from "./three/loaders";
import { export3MF } from "./three/threemf";
import { triangleCount } from "./three/model";
import { nextFrame, renderShot, studioApi } from "./three/capture";
import { writeColors } from "./three/build";
import type * as THREE from "three";
import type { Shot } from "./types";

const st = () => useStore.getState();
const status = (s: string) => useStore.setState({ status: s });

export async function chooseModelFolder() {
  const dir = await desktop().pickFolder("Choose your models folder");
  if (!dir) return;
  st().setPrefs(() => ({ modelFolder: dir }));
  await refreshModels();
}

export async function refreshModels() {
  const dir = st().prefs.modelFolder;
  if (!dir) return;
  if (!(await desktop().isGranted(dir))) {
    status("Your models folder is missing or moved. Choose it again.");
    useStore.setState({ models: [] });
    return;
  }
  const models = await desktop().listModels(dir);
  useStore.setState({ models });
  status(models.length ? `${models.length} models in folder` : "No 3D models in this folder");
}

export async function addModelFiles() {
  const files = await desktop().pickFiles("model");
  if (!files.length) return;
  const extra = files.map((p) => ({ path: p, name: p.split(/[\\/]/).pop()!, size: 0, mtimeMs: 0 }));
  const existing = new Set(st().models.map((m) => m.path));
  useStore.setState({ models: [...st().models, ...extra.filter((e) => !existing.has(e.path))] });
  await selectModel(files[0]);
}

export function confirmDiscard() {
  return !st().dirty || window.confirm("You have unsaved paint changes on this model. Discard them?");
}

export async function selectModel(path: string, opts: { force?: boolean } = {}) {
  if (path === st().currentModel && !opts.force) return;
  if (!opts.force && !confirmDiscard()) return;
  useStore.setState({ loading: true, status: `Loading ${path.split(/[\\/]/).pop()}…`, readyPath: null });
  try {
    const bytes = await desktop().readFile(path);
    const loaded = await loadModel(path, bytes, (p) => desktop().readFile(p).catch(() => null));
    if (loaded.kind === "editable") {
      useStore.setState({
        currentModel: path,
        model: loaded.data,
        sceneObject: null,
        modelWarnings: loaded.data.warnings,
        undo: [],
        redo: [],
        dirty: false,
        status: `Loaded ${triangleCount(loaded.data).toLocaleString()} triangles`,
      });
    } else {
      useStore.setState({
        currentModel: path,
        model: null,
        sceneObject: loaded.object,
        modelWarnings: loaded.warnings,
        undo: [],
        redo: [],
        dirty: false,
        tool: "view",
        status: "Loaded",
      });
    }
  } catch (e) {
    useStore.setState({ status: `Could not open this model: ${(e as Error).message}` });
  } finally {
    useStore.setState({ loading: false });
  }
}

async function waitForModel(path: string, timeoutMs = 60000) {
  const start = performance.now();
  while (st().readyPath !== path) {
    if (performance.now() - start > timeoutMs) throw new Error("Timed out waiting for the model to display.");
    await new Promise((r) => setTimeout(r, 50));
  }
  // let shadows and the reflection render a couple of frames
  await nextFrame();
  await nextFrame();
}

/* ------------------------------------------------------------------ paint */

function applyEdits(direction: "undo" | "redo") {
  const s = st();
  const from = direction === "undo" ? s.undo : s.redo;
  const entry = from[from.length - 1];
  if (!entry || !s.model) return;
  const inverse = entry.map((e) => {
    const part = s.model!.parts[e.part];
    const cur = new Uint16Array(e.tris.length);
    e.tris.forEach((t, i) => {
      cur[i] = part.triColors[t];
      part.triColors[t] = e.prev[i];
    });
    return { part: e.part, tris: e.tris, prev: cur };
  });
  refreshColors(entry.map((e) => e.part));
  useStore.setState({
    [direction]: from.slice(0, -1),
    [direction === "undo" ? "redo" : "undo"]: [...(direction === "undo" ? s.redo : s.undo), inverse],
    dirty: true,
    paintVersion: s.paintVersion + 1,
  } as any);
}
export const undoPaint = () => applyEdits("undo");
export const redoPaint = () => applyEdits("redo");

/** Rewrites vertex colors from the model data (after undo, palette edits…). */
export function refreshColors(parts?: number[]) {
  const model = st().model;
  const group = studioApi.modelGroup;
  if (!model || !group) return;
  group.traverse((o) => {
    const mesh = o as THREE.Mesh;
    const i = mesh.userData?.partIndex;
    if (i === undefined || (parts && !parts.includes(i))) return;
    writeColors(mesh.geometry, model.parts[i], model.palette);
  });
  studioApi.invalidate();
}

/** Swap one color for another everywhere on the model (great for colorways). */
export function replaceColor(paletteIdx: number, hex: string) {
  const s = st();
  if (!s.model) return;
  const edits = s.model.parts.map((p, part) => {
    const tris: number[] = [];
    p.triColors.forEach((c, t) => c === paletteIdx && tris.push(t));
    return { part, tris: Uint32Array.from(tris), prev: new Uint16Array(tris.length).fill(paletteIdx) };
  });
  let target = s.model.palette.indexOf(hex.toLowerCase());
  if (target < 0) {
    s.model.palette.push(hex.toLowerCase());
    target = s.model.palette.length - 1;
  }
  for (const e of edits) for (const t of e.tris) s.model.parts[e.part].triColors[t] = target;
  refreshColors();
  useStore.setState({ undo: [...s.undo, edits.filter((e) => e.tris.length)], redo: [], dirty: true, paintVersion: s.paintVersion + 1 });
}

export async function savePaintedModel(saveAs: boolean) {
  const s = st();
  if (!s.model || !s.currentModel) return;
  const copy = s.currentModel.replace(/\.[^.]+$/, "") + "_painted.3mf";
  let target = copy;
  if (!saveAs && s.currentModel.toLowerCase().endsWith(".3mf")) {
    if (window.confirm("Overwrite the original 3MF with the painted version?\n\nChoose Cancel to save a _painted copy instead.")) {
      target = s.currentModel;
    }
  }
  try {
    status("Saving painted 3MF…");
    const bytes = await export3MF(s.model);
    await desktop().writeFile(target, bytes);
    useStore.setState({ dirty: false, status: `Saved ${target.split(/[\\/]/).pop()}` });
    if (st().prefs.modelFolder) await refreshModels();
  } catch (e) {
    status(`Save failed: ${(e as Error).message}`);
  }
}

/* ---------------------------------------------------------------- capture */

export async function chooseOutputFolder() {
  const dir = await desktop().pickFolder("Choose where to save pictures");
  if (dir) st().setPrefs(() => ({ outputFolder: dir }));
  return dir;
}

async function ensureOutput() {
  const s = st();
  if (s.prefs.outputFolder && (await desktop().canWrite(s.prefs.outputFolder))) return s.prefs.outputFolder;
  return chooseOutputFolder();
}

async function writeShot(modelPath: string, shot: Pick<Shot, "kind" | "azimuth" | "elevation" | "label">, outDir: string) {
  const { prefs } = st();
  const canvas = await renderShot(shot, prefs.export, prefs.studio, prefs.overlays);
  const bytes = await encodeCanvas(canvas, prefs.export.format, prefs.export.quality);
  const model = safeFileName(stem(modelPath));
  const dir = prefs.export.subfolderPerModel ? joinPath(outDir, model) : outDir;
  const file = joinPath(dir, `${model}_${safeFileName(shot.label)}.${EXT[prefs.export.format]}`);
  const size = await desktop().writeFile(file, bytes);
  return { file, size };
}

export async function captureView(shot: Pick<Shot, "kind" | "azimuth" | "elevation" | "label">) {
  const s = st();
  if (!s.currentModel) return;
  const out = await ensureOutput();
  if (!out) return;
  try {
    useStore.setState({ busy: "Rendering…" });
    const { file, size } = await writeShot(s.currentModel, shot, out);
    useStore.setState({ status: `Saved ${file.split(/[\\/]/).pop()} (${formatBytes(size)})`, lastOutput: file });
  } catch (e) {
    status(`Capture failed: ${(e as Error).message}`);
  } finally {
    useStore.setState({ busy: null });
  }
}

let cancelBatch = false;
export const stopBatch = () => (cancelBatch = true);

export type BatchResult = { files: { file: string; bytes: number }[]; failed: string[] };

export async function captureBatch(scope: "current" | "all", opts: { quiet?: boolean } = {}): Promise<BatchResult | undefined> {
  const s = st();
  const shots = s.prefs.shots.filter((x) => x.enabled);
  if (!shots.length) return void status("Turn on at least one shot first.");
  const out = await ensureOutput();
  if (!out) return;
  const paths = scope === "current" ? (s.currentModel ? [s.currentModel] : []) : s.models.map((m) => m.path);
  if (!paths.length) return void status("Open a model first.");
  if (scope === "all" && !opts.quiet && !confirmDiscard()) return;
  const files: BatchResult["files"] = [];
  cancelBatch = false;
  let done = 0, bytes = 0;
  const failed: string[] = [];
  const total = paths.length * shots.length;
  for (const path of paths) {
    if (cancelBatch) break;
    try {
      if (st().currentModel !== path) await selectModel(path, { force: true });
      await waitForModel(path);
      for (const shot of shots) {
        if (cancelBatch) break;
        useStore.setState({ busy: `Rendering ${done + 1} of ${total}…` });
        const r = await writeShot(path, shot, out);
        files.push({ file: r.file, bytes: r.size });
        bytes += r.size;
        done++;
        await nextFrame();
      }
    } catch (e) {
      failed.push(`${path.split(/[\\/]/).pop()}: ${(e as Error).message}`);
    }
  }
  useStore.setState({
    busy: null,
    status:
      `${cancelBatch ? "Stopped. " : ""}Saved ${done} pictures (${formatBytes(bytes)} total)` +
      (failed.length ? `. ${failed.length} failed: ${failed.join("; ")}` : ""),
    lastOutput: out,
  });
  return { files, failed };
}
