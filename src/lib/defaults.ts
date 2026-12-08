import type { ExportSettings, PhotoSettings, Prefs, Shot, StudioSettings } from "../types";

export const DEFAULT_STUDIO: StudioSettings = {
  lighting: "soft",
  exposure: 1,
  toneMapping: "neutral",
  finish: "satin",
  floor: "shadow",
  shadowOpacity: 0.55,
  shadowSoftness: 0.5,
  lightsFollowCamera: true,
  modelShadows: true,
};

// Squarespace shows product images up to about 2500 px wide; JPEG at quality
// 85 keeps a 2500 px square well under 1 MB for most products.
export const DEFAULT_EXPORT: ExportSettings = {
  format: "jpeg",
  quality: 85,
  longEdge: 2500,
  aspect: "1:1",
  background: "white",
  backgroundColor: "#f2f2f2",
  marginPct: 8,
  subfolderPerModel: false,
};

let n = 0;
export const uid = () => `${Date.now().toString(36)}${(n++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export const DEFAULT_SHOTS: Shot[] = [
  { id: "hero", label: "hero", kind: "perspective", azimuth: 35, elevation: 22, enabled: true },
  { id: "front", label: "front", kind: "perspective", azimuth: 0, elevation: 12, enabled: true },
  { id: "side", label: "side", kind: "perspective", azimuth: 90, elevation: 12, enabled: true },
  { id: "back", label: "back", kind: "perspective", azimuth: 180, elevation: 12, enabled: true },
  { id: "hero-back", label: "hero-back", kind: "perspective", azimuth: -145, elevation: 22, enabled: false },
  { id: "top", label: "top", kind: "ortho", azimuth: 0, elevation: 90, enabled: false },
  { id: "front-flat", label: "front-flat", kind: "ortho", azimuth: 0, elevation: 0, enabled: false },
  { id: "bottom", label: "bottom", kind: "ortho", azimuth: 0, elevation: -90, enabled: false },
];

export const DEFAULT_PHOTO: PhotoSettings = {
  removeBackground: true,
  background: "white",
  backgroundColor: "#f2f2f2",
  shadow: "floor",
  shadowStrength: 0.5,
  crop: "subject",
  aspect: "1:1",
  paddingPct: 10,
  rotate: 0,
  exposure: 0,
  contrast: 0,
  saturation: 0,
  temperature: 0,
  tint: 0,
  edgeSoftness: 0.5,
};

export const DEFAULT_PREFS: Prefs = {
  version: 1,
  modelFolder: null,
  outputFolder: null,
  photoFolder: null,
  photoOutputFolder: null,
  studio: DEFAULT_STUDIO,
  export: DEFAULT_EXPORT,
  photoExport: DEFAULT_EXPORT,
  shots: DEFAULT_SHOTS,
  overlays: [],
  presets: [],
  poses: {},
  photoDefaults: DEFAULT_PHOTO,
};

/** Fill in any fields missing from older saved prefs. */
export function mergePrefs(saved: Partial<Prefs> | null): Prefs {
  if (!saved || typeof saved !== "object") return structuredClone(DEFAULT_PREFS);
  return {
    ...structuredClone(DEFAULT_PREFS),
    ...saved,
    studio: { ...DEFAULT_STUDIO, ...saved.studio },
    export: { ...DEFAULT_EXPORT, ...saved.export },
    photoExport: { ...DEFAULT_EXPORT, ...saved.photoExport },
    photoDefaults: { ...DEFAULT_PHOTO, ...saved.photoDefaults },
    shots: Array.isArray(saved.shots) && saved.shots.length ? saved.shots : DEFAULT_SHOTS,
    overlays: Array.isArray(saved.overlays) ? saved.overlays : [],
    presets: Array.isArray(saved.presets) ? saved.presets : [],
    poses: saved.poses ?? {},
  };
}

export const ASPECTS: Record<string, number> = {
  "1:1": 1,
  "4:5": 4 / 5,
  "3:4": 3 / 4,
  "2:3": 2 / 3,
  "3:2": 3 / 2,
  "16:9": 16 / 9,
};

/** Width and height in px for a long-edge size and aspect (width / height). */
export function frameSize(longEdge: number, aspect: number) {
  return aspect >= 1
    ? { width: longEdge, height: Math.round(longEdge / aspect) }
    : { width: Math.round(longEdge * aspect), height: longEdge };
}
