import * as THREE from "three";
import { ASPECTS, frameSize } from "../lib/defaults";
import { backgroundFill, drawOverlays, makeCanvas } from "../lib/imageExport";
import type { ExportSettings, Overlay, Shot, StudioSettings } from "../types";
import { anglesOf, fitCamera } from "./camera";

/** Live handles into the 3D view, filled in by the Studio components. */
export const studioApi: {
  gl: THREE.WebGLRenderer | null;
  scene: THREE.Scene | null;
  viewCamera: THREE.PerspectiveCamera | null;
  controls: any;
  rig: THREE.Group | null;
  floor: THREE.Group | null;
  box: THREE.Box3 | null;
  modelGroup: THREE.Object3D | null;
  capturing: boolean;
  invalidate: () => void;
} = {
  gl: null,
  scene: null,
  viewCamera: null,
  controls: null,
  rig: null,
  floor: null,
  box: null,
  modelGroup: null,
  capturing: false,
  invalidate: () => {},
};

// handy for debugging from the dev tools console
(window as any).__studio = studioApi;

/** Renders one shot at full export resolution and composites background + overlays. */
export async function renderShot(
  shot: Pick<Shot, "kind" | "azimuth" | "elevation">,
  exp: ExportSettings,
  studio: StudioSettings,
  overlays: Overlay[],
): Promise<HTMLCanvasElement> {
  const { gl, scene, box, rig, floor } = studioApi;
  if (!gl || !scene || !box || box.isEmpty()) throw new Error("The model isn't ready yet. Wait a moment and try again.");
  const aspect = ASPECTS[exp.aspect] ?? 1;
  const { width, height } = frameSize(exp.longEdge, aspect);
  const max = gl.capabilities.maxTextureSize;
  if (width > max || height > max) throw new Error(`Your graphics card can render up to ${max}px. Choose a smaller size.`);

  const camera = shot.kind === "ortho" ? new THREE.OrthographicCamera() : new THREE.PerspectiveCamera();
  fitCamera(camera, box, shot.azimuth, shot.elevation, aspect, exp.marginPct / 100);

  const prevSize = gl.getSize(new THREE.Vector2());
  const prevRatio = gl.getPixelRatio();
  const prevRig = rig?.rotation.y ?? 0;
  const prevFloor = floor?.visible ?? true;
  studioApi.capturing = true;
  try {
    if (rig) rig.rotation.y = studio.lightsFollowCamera ? THREE.MathUtils.degToRad(shot.azimuth) : 0;
    if (floor) floor.visible = shot.elevation > -1;
    gl.setPixelRatio(1);
    gl.setSize(width, height, false);
    gl.setClearColor(0x000000, 0);
    gl.render(scene, camera);

    const out = makeCanvas(width, height);
    const ctx = out.getContext("2d")!;
    const fill = backgroundFill(exp);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, width, height);
    }
    ctx.drawImage(gl.domElement, 0, 0, width, height);
    await drawOverlays(ctx, width, height, overlays);
    return out;
  } finally {
    gl.setPixelRatio(prevRatio);
    gl.setSize(prevSize.x, prevSize.y, false);
    if (rig) rig.rotation.y = prevRig;
    if (floor) floor.visible = prevFloor;
    studioApi.capturing = false;
    studioApi.invalidate();
  }
}

/** The current orbit view as a shot definition. */
export function currentViewShot(): Pick<Shot, "kind" | "azimuth" | "elevation"> | null {
  const { viewCamera, controls } = studioApi;
  if (!viewCamera || !controls) return null;
  const { azimuth, elevation } = anglesOf(viewCamera, controls.target);
  return { kind: "perspective", azimuth: Math.round(azimuth), elevation: Math.round(elevation) };
}

export function nextFrame() {
  studioApi.invalidate();
  return new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
}
