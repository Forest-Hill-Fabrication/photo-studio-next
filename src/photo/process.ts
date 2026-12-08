import { ASPECTS, frameSize } from "../lib/defaults";
import { backgroundFill, makeCanvas } from "../lib/imageExport";
import type { ExportSettings, PhotoSettings } from "../types";
import type { Mask } from "./bgremove";

const MAX_WORK = 4000; // px, long edge of the working copy

export function workingSize(w: number, h: number) {
  const s = Math.min(1, MAX_WORK / Math.max(w, h));
  return { width: Math.round(w * s), height: Math.round(h * s) };
}

/* ---------------------------------------------------------------- color */

function gains(s: PhotoSettings) {
  const ev = Math.pow(2, s.exposure);
  return {
    r: ev * (1 + 0.25 * s.temperature),
    g: ev * (1 - 0.2 * s.tint),
    b: ev * (1 - 0.25 * s.temperature),
  };
}

/** Exposure, white balance, contrast and saturation, in place. */
export function adjustColors(img: ImageData, s: PhotoSettings) {
  if (!s.exposure && !s.temperature && !s.tint && !s.contrast && !s.saturation) return;
  const g = gains(s);
  const contrast = 1 + s.contrast;
  const sat = 1 + s.saturation;
  // Lookup tables: gain applied in linear light, contrast around mid-grey.
  const lut = (gain: number) => {
    const t = new Uint8ClampedArray(256);
    for (let i = 0; i < 256; i++) {
      const lin = Math.pow(i / 255, 2.2) * gain;
      let v = Math.pow(Math.min(1, lin), 1 / 2.2);
      v = (v - 0.5) * contrast + 0.5;
      t[i] = Math.round(v * 255);
    }
    return t;
  };
  const lr = lut(g.r), lg = lut(g.g), lb = lut(g.b);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    let r = lr[d[i]], gg = lg[d[i + 1]], b = lb[d[i + 2]];
    if (sat !== 1) {
      const y = 0.2126 * r + 0.7152 * gg + 0.0722 * b;
      r = y + (r - y) * sat;
      gg = y + (gg - y) * sat;
      b = y + (b - y) * sat;
    }
    d[i] = r; d[i + 1] = gg; d[i + 2] = b;
  }
}

/**
 * Suggests white balance and exposure. Uses the brightest background pixels
 * (usually the backdrop, which should be neutral) for color, and the product
 * itself for brightness.
 */
export function autoFix(bitmap: ImageBitmap, mask: Mask | null): Pick<PhotoSettings, "exposure" | "temperature" | "tint"> {
  const w = Math.min(400, bitmap.width);
  const h = Math.round((bitmap.height / bitmap.width) * w);
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext("2d")!;
  ctx.drawImage(bitmap, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  const maskAt = (x: number, y: number) => {
    if (!mask) return -1;
    const mx = Math.min(mask.width - 1, Math.floor((x / w) * mask.width));
    const my = Math.min(mask.height - 1, Math.floor((y / h) * mask.height));
    return mask.data[my * mask.width + mx];
  };
  const bg: number[][] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const m = maskAt(x, y);
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      if (m < 0 || m < 40) bg.push([r, g, b, l]);
    }
  }
  const pool = bg;
  pool.sort((a, b) => b[3] - a[3]);
  const top = pool.slice(0, Math.max(20, Math.floor(pool.length * 0.15))).filter((p) => p[3] < 254);
  let R = 0, G = 0, B = 0;
  for (const p of top) { R += p[0]; G += p[1]; B += p[2]; }
  const n = Math.max(1, top.length);
  R /= n; G /= n; B /= n;
  const lin = (v: number) => Math.pow(Math.max(1, v) / 255, 2.2);
  const [Rl, Gl, Bl] = [lin(R), lin(G), lin(B)];
  let temperature = (4 * (Bl - Rl)) / (Rl + Bl);
  temperature = Math.max(-1, Math.min(1, temperature));
  const rg = 1 + 0.25 * temperature, bgain = 1 - 0.25 * temperature;
  const target = (Rl * rg + Bl * bgain) / 2;
  let tint = (1 - target / Gl) / 0.2;
  tint = Math.max(-1, Math.min(1, tint));

  // Exposure: bring the brightest backdrop area up to near-white. Using the
  // backdrop (not the product) keeps dark products from being over-brightened.
  const backdropLin = 0.2126 * Rl + 0.7152 * Gl + 0.0722 * Bl;
  let exposure = Math.log2(Math.pow(0.96, 2.2) / Math.max(0.02, backdropLin));
  exposure = Math.max(-1, Math.min(1.5, exposure));
  const round = (v: number) => Math.round(v * 100) / 100;
  return { exposure: round(exposure), temperature: round(temperature), tint: round(tint) };
}

/* -------------------------------------------------------------- compose */

function maskCanvas(mask: Mask, w: number, h: number, soften: number) {
  const small = new OffscreenCanvas(mask.width, mask.height);
  const sctx = small.getContext("2d")!;
  const img = sctx.createImageData(mask.width, mask.height);
  for (let i = 0; i < mask.data.length; i++) img.data[i * 4 + 3] = mask.data[i];
  sctx.putImageData(img, 0, 0);
  const big = makeCanvas(w, h);
  const ctx = big.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  if (soften > 0) ctx.filter = `blur(${soften * (w / 1000)}px)`;
  ctx.drawImage(small, 0, 0, w, h);
  return big;
}

function rotateCover(src: HTMLCanvasElement, deg: number, cover: boolean) {
  if (!deg) return src;
  const rad = (deg * Math.PI) / 180;
  const w = src.width, h = src.height;
  const out = makeCanvas(w, h);
  const ctx = out.getContext("2d")!;
  const c = Math.abs(Math.cos(rad)), s = Math.abs(Math.sin(rad));
  // scale up just enough that no empty corners show
  const scale = cover ? Math.max((w * c + h * s) / w, (w * s + h * c) / h) : 1;
  ctx.translate(w / 2, h / 2);
  ctx.rotate(rad);
  ctx.scale(scale, scale);
  ctx.drawImage(src, -w / 2, -h / 2);
  return out;
}

function alphaBounds(c: HTMLCanvasElement) {
  const scale = Math.min(1, 600 / Math.max(c.width, c.height));
  const w = Math.max(1, Math.round(c.width * scale)), h = Math.max(1, Math.round(c.height * scale));
  const small = new OffscreenCanvas(w, h);
  const ctx = small.getContext("2d")!;
  ctx.drawImage(c, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (d[(y * w + x) * 4 + 3] > 40) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  return { x: minX / scale, y: minY / scale, w: (maxX - minX + 1) / scale, h: (maxY - minY + 1) / scale };
}

export type RenderOptions = { longEdge: number; exp: Pick<ExportSettings, "background" | "backgroundColor" | "format"> };

/** Produces the finished product picture. */
export function renderPhoto(bitmap: ImageBitmap, mask: Mask | null, s: PhotoSettings, opt: RenderOptions): HTMLCanvasElement {
  const { width: W, height: H } = workingSize(bitmap.width, bitmap.height);

  // 1. color
  const base = makeCanvas(W, H);
  const bctx = base.getContext("2d", { willReadFrequently: true })!;
  bctx.drawImage(bitmap, 0, 0, W, H);
  const img = bctx.getImageData(0, 0, W, H);
  adjustColors(img, s);
  bctx.putImageData(img, 0, 0);

  const cutout = s.removeBackground && !!mask && s.background !== "original";

  // 2. cut out the product
  let subject = base;
  if (cutout) {
    const m = maskCanvas(mask!, W, H, s.edgeSoftness);
    const cctx = base.getContext("2d")!;
    cctx.globalCompositeOperation = "destination-in";
    cctx.drawImage(m, 0, 0);
    cctx.globalCompositeOperation = "source-over";
  }

  // 3. straighten
  subject = rotateCover(subject, s.rotate, !cutout);

  // 4. where is the product?
  let bounds: { x: number; y: number; w: number; h: number } | null = null;
  if (s.crop === "subject" && mask) {
    if (cutout) bounds = alphaBounds(subject);
    else bounds = alphaBounds(rotateCover(maskCanvas(mask, W, H, 0), s.rotate, false));
  }

  // 5. frame
  const aspect = s.aspect === "original" ? W / H : ASPECTS[s.aspect] ?? 1;
  const { width: OW, height: OH } = frameSize(opt.longEdge, aspect);
  const out = makeCanvas(OW, OH);
  const ctx = out.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";

  const fill = s.background === "original" ? null : backgroundFill({ ...opt.exp, background: s.background as ExportSettings["background"], backgroundColor: s.backgroundColor });
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, OW, OH);
  }

  let dx: number, dy: number, dw: number, dh: number;
  if (bounds) {
    const pad = s.paddingPct / 100;
    const availW = OW * (1 - pad * 2), availH = OH * (1 - pad * 2);
    const scale = Math.min(availW / bounds.w, availH / bounds.h);
    dw = W * scale;
    dh = H * scale;
    dx = OW / 2 - (bounds.x + bounds.w / 2) * scale;
    dy = OH / 2 - (bounds.y + bounds.h / 2) * scale;
  } else {
    const cover = s.crop !== "none" || !cutout && s.background === "original";
    const scale = cover ? Math.max(OW / W, OH / H) : Math.min(OW / W, OH / H);
    dw = W * scale;
    dh = H * scale;
    dx = (OW - dw) / 2;
    dy = (OH - dh) / 2;
  }

  // 6. shadow under a cut-out product
  if (cutout && s.shadow !== "none") {
    const b = bounds ?? alphaBounds(subject);
    if (b) {
      const k = dw / W;
      const bx = dx + b.x * k, by = dy + b.y * k, bw = b.w * k, bh = b.h * k;
      if (s.shadow === "floor") {
        const cx = bx + bw / 2, cy = by + bh;
        const rx = bw * 0.55, ry = Math.max(4, bw * 0.06);
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(1, ry / rx);
        const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
        grad.addColorStop(0, `rgba(0,0,0,${0.55 * s.shadowStrength})`);
        grad.addColorStop(0.5, `rgba(0,0,0,${0.25 * s.shadowStrength})`);
        grad.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(0, 0, rx, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else {
        ctx.save();
        ctx.shadowColor = `rgba(0,0,0,${0.45 * s.shadowStrength})`;
        ctx.shadowBlur = Math.max(OW, OH) * 0.025;
        ctx.shadowOffsetY = Math.max(OW, OH) * 0.012;
        ctx.drawImage(subject, dx, dy, dw, dh);
        ctx.restore();
        return out;
      }
    }
  }

  ctx.drawImage(subject, dx, dy, dw, dh);
  return out;
}
