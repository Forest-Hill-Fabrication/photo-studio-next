import type { ExportSettings, ImageFormat, Overlay } from "../types";

const MIME: Record<ImageFormat, string> = { jpeg: "image/jpeg", webp: "image/webp", png: "image/png" };
export const EXT: Record<ImageFormat, string> = { jpeg: "jpg", webp: "webp", png: "png" };

export function canBeTransparent(format: ImageFormat) {
  return format !== "jpeg";
}

export function backgroundFill(s: Pick<ExportSettings, "background" | "backgroundColor" | "format">): string | null {
  if (s.background === "white") return "#ffffff";
  if (s.background === "color") return s.backgroundColor;
  // transparent requested: JPEG has no alpha, so fall back to white
  return canBeTransparent(s.format) ? null : "#ffffff";
}

const imageCache = new Map<string, Promise<HTMLImageElement>>();
export function loadImage(src: string) {
  let p = imageCache.get(src);
  if (!p) {
    p = new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Could not load image"));
      img.src = src;
    });
    imageCache.set(src, p);
  }
  return p;
}

export async function drawOverlays(ctx: CanvasRenderingContext2D, w: number, h: number, overlays: Overlay[]) {
  for (const o of overlays) {
    if (!o.enabled) continue;
    const img = await loadImage(o.dataUrl);
    const ow = (w * o.sizePct) / 100;
    const oh = (ow * img.naturalHeight) / img.naturalWidth;
    const m = (Math.min(w, h) * o.marginPct) / 100;
    let x = (w - ow) / 2;
    let y = (h - oh) / 2;
    if (o.corner.includes("l")) x = m;
    if (o.corner.includes("r")) x = w - ow - m;
    if (o.corner.startsWith("t")) y = m;
    if (o.corner.startsWith("b")) y = h - oh - m;
    ctx.save();
    ctx.globalAlpha = o.opacity;
    ctx.drawImage(img, x, y, ow, oh);
    ctx.restore();
  }
}

export async function encodeCanvas(canvas: HTMLCanvasElement, format: ImageFormat, quality: number): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, MIME[format], format === "png" ? undefined : Math.min(1, Math.max(0.01, quality / 100))),
  );
  if (!blob) throw new Error("The image could not be encoded.");
  return new Uint8Array(await blob.arrayBuffer());
}

export function makeCanvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}
