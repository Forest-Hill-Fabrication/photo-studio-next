import { create } from "zustand";
import type * as THREE from "three";
import { DEFAULT_PREFS, mergePrefs } from "./lib/defaults";
import { desktop } from "./lib/desktop";
import type { FileEntry, ModelPose, Prefs } from "./types";
import type { ModelData } from "./three/model";

export type Tab = "models" | "photos";
export type Tool = "view" | "paint";
export type PaintMode = "brush" | "connected" | "flat" | "part";

export type PaintEdit = { part: number; tris: Uint32Array; prev: Uint16Array };

type State = {
  prefs: Prefs;
  prefsLoaded: boolean;
  jobMode: boolean; // command mode: never save settings
  tab: Tab;
  status: string;
  busy: string | null;

  models: FileEntry[];
  currentModel: string | null;
  model: ModelData | null;
  sceneObject: THREE.Object3D | null; // GLB/GLTF
  modelWarnings: string[];
  loading: boolean;
  dirty: boolean; // unsaved paint changes
  paintVersion: number;

  tool: Tool;
  paintMode: PaintMode;
  paintColor: string;
  brushSize: number; // % of model size
  angleLimit: number; // degrees
  undo: PaintEdit[][];
  redo: PaintEdit[][];
  readyPath: string | null;
  lastOutput: string | null;
  fitToken: number;

  setPrefs: (fn: (p: Prefs) => Partial<Prefs>) => void;
  set: (patch: Partial<State>) => void;
  setPose: (path: string, pose: Partial<ModelPose>) => void;
  loadPrefs: () => Promise<void>;
};

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleSave(p: Prefs) {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    desktop().savePrefs(p).catch((e) => console.error("Saving settings failed", e));
  }, 400);
}

export const useStore = create<State>((set, get) => ({
  prefs: DEFAULT_PREFS,
  prefsLoaded: false,
  jobMode: false,
  tab: "models",
  status: "Ready",
  busy: null,

  models: [],
  currentModel: null,
  model: null,
  sceneObject: null,
  modelWarnings: [],
  loading: false,
  dirty: false,
  paintVersion: 0,

  tool: "view",
  paintMode: "brush",
  paintColor: "#d62828",
  brushSize: 4,
  angleLimit: 25,
  undo: [],
  redo: [],
  readyPath: null,
  lastOutput: null,
  fitToken: 0,

  set: (patch) => set(patch),
  setPrefs: (fn) => {
    const prefs = { ...get().prefs, ...fn(get().prefs) };
    set({ prefs });
    if (get().prefsLoaded && !get().jobMode) scheduleSave(prefs);
  },
  setPose: (path, pose) => {
    get().setPrefs((p) => ({
      poses: { ...p.poses, [path]: { ...poseOf(p, path), ...pose } },
    }));
  },
  loadPrefs: async () => {
    const saved = await desktop().loadPrefs().catch(() => null);
    set({ prefs: mergePrefs(saved), prefsLoaded: true });
  },
}));

const NO_POSE: ModelPose = Object.freeze({ rx: 0, ry: 0, rz: 0, spin: 0 });
export const poseOf = (prefs: Prefs, path: string | null): ModelPose => (path && prefs.poses[path]) || NO_POSE;

// handy for debugging from the dev tools console
(globalThis as any).__store = useStore;
