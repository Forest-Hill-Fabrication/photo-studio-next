export type Mask = { data: Uint8Array; width: number; height: number };

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void };
let worker: Worker | null = null;
const pending = new Map<number, Pending>();
let nextId = 1;
let progressListener: ((text: string | null) => void) | null = null;

export function onModelProgress(fn: (text: string | null) => void) {
  progressListener = fn;
}

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL("./bgWorker.ts", import.meta.url), { type: "module" });
  const files = new Map<string, { loaded: number; total: number }>();
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === "progress") {
      files.set(m.file, { loaded: m.loaded, total: m.total });
      let loaded = 0, total = 0;
      for (const f of files.values()) { loaded += f.loaded; total += f.total; }
      progressListener?.(`Downloading background remover (one time): ${Math.round(loaded / 1e6)} of ${Math.round(total / 1e6)} MB`);
      return;
    }
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    progressListener?.(null);
    if (m.type === "error") p.reject(new Error(m.message));
    else p.resolve(m);
  };
  worker.onerror = (e) => {
    for (const p of pending.values()) p.reject(new Error(e.message || "Background remover crashed"));
    pending.clear();
    worker = null;
  };
  return worker;
}

function call<T>(msg: Record<string, unknown>, transfer: Transferable[] = []): Promise<T> {
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    getWorker().postMessage({ ...msg, id }, transfer);
  });
}

/** Finds the product in a photo. Returns a 0–255 mask (255 = product). */
export async function computeMask(bitmap: ImageBitmap): Promise<Mask> {
  // The model works at 1024 px; sending more only costs time.
  const scale = Math.min(1, 1024 / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale), h = Math.round(bitmap.height * scale);
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext("2d")!;
  ctx.drawImage(bitmap, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  const r = await call<{ mask: Uint8Array; width: number; height: number }>({ type: "segment", data, width: w, height: h }, [data.buffer]);
  return { data: r.mask, width: r.width, height: r.height };
}
