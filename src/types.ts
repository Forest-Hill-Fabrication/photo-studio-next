export type Lighting = "soft" | "bright" | "dramatic" | "flat";
export type Finish = "matte" | "satin" | "glossy" | "silk" | "wood";
export type Floor = "shadow" | "reflection" | "none";
export type ToneMap = "neutral" | "aces" | "none";

export type StudioSettings = {
  lighting: Lighting;
  exposure: number; // 0.3 – 2
  toneMapping: ToneMap;
  finish: Finish;
  floor: Floor;
  shadowOpacity: number; // 0 – 1
  shadowSoftness: number; // 0 – 1
  lightsFollowCamera: boolean;
  modelShadows: boolean;
};

export type ImageFormat = "jpeg" | "webp" | "png";
export type Aspect = "1:1" | "4:5" | "3:4" | "2:3" | "3:2" | "16:9";
export type Background = "white" | "transparent" | "color";

export type ExportSettings = {
  format: ImageFormat;
  quality: number; // 1 – 100
  longEdge: number; // px
  aspect: Aspect;
  background: Background;
  backgroundColor: string;
  marginPct: number; // empty space around the product, % of frame
  subfolderPerModel: boolean;
};

export type Shot = {
  id: string;
  label: string;
  kind: "perspective" | "ortho";
  azimuth: number; // degrees, 0 = front
  elevation: number; // degrees, 90 = top, -90 = bottom
  enabled: boolean;
};

export type Overlay = {
  id: string;
  name: string;
  dataUrl: string;
  corner: "tl" | "tr" | "bl" | "br" | "center";
  sizePct: number; // width as % of frame width
  marginPct: number;
  opacity: number;
  enabled: boolean;
};

/** Per-model orientation: quarter turns around X, Y, Z and a free spin. */
export type ModelPose = { rx: number; ry: number; rz: number; spin: number };

export type Preset = {
  name: string;
  studio: StudioSettings;
  export: ExportSettings;
  shots: Shot[];
};

export type PhotoSettings = {
  removeBackground: boolean;
  background: Background | "original";
  backgroundColor: string;
  shadow: "none" | "floor" | "drop";
  shadowStrength: number; // 0 – 1
  crop: "subject" | "center" | "none";
  aspect: Aspect | "original";
  paddingPct: number;
  rotate: number; // degrees
  exposure: number; // stops, -2 – 2
  contrast: number; // -1 – 1
  saturation: number; // -1 – 1
  temperature: number; // -1 – 1 (blue ↔ yellow)
  tint: number; // -1 – 1 (green ↔ magenta)
  edgeSoftness: number; // px blur on the cutout edge
};

export type Prefs = {
  version: 1;
  modelFolder: string | null;
  outputFolder: string | null;
  photoFolder: string | null;
  photoOutputFolder: string | null;
  studio: StudioSettings;
  export: ExportSettings;
  photoExport: ExportSettings;
  shots: Shot[];
  overlays: Overlay[];
  presets: Preset[];
  poses: Record<string, ModelPose>;
  photoDefaults: PhotoSettings;
};

export type FileEntry = { path: string; name: string; size: number; mtimeMs: number };
