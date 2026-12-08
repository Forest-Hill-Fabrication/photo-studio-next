/// <reference lib="webworker" />
// Runs the background-removal model off the main thread so the window stays
// responsive. Model: BiRefNet-lite (MIT license), downloaded once on first use
// and cached by the app.
import { env, pipeline, RawImage } from "@huggingface/transformers";
// Ship the ONNX runtime with the app instead of fetching it from a CDN.
import ortWasm from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";
import ortMjs from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url";

const MODEL = "onnx-community/BiRefNet_lite-ONNX";
env.allowLocalModels = false;
if (env.backends.onnx.wasm) env.backends.onnx.wasm.wasmPaths = { wasm: new URL(ortWasm, self.location.href).href, mjs: new URL(ortMjs, self.location.href).href };

type Seg = (img: RawImage) => Promise<{ mask: RawImage }[]>;
let segPromise: Promise<{ seg: Seg; device: string }> | null = null;

function post(msg: unknown, transfer: Transferable[] = []) {
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(msg, transfer);
}

async function load(): Promise<{ seg: Seg; device: string }> {
  const progress_callback = (p: any) => {
    if (p.status === "progress" && p.total) post({ type: "progress", file: p.file, loaded: p.loaded, total: p.total });
  };
  const hasGpu = !!(self as any).navigator?.gpu && !!(await (self as any).navigator.gpu.requestAdapter().catch(() => null));
  const attempts: { device: "webgpu" | "wasm"; dtype: "fp16" | "fp32" }[] = hasGpu
    ? [{ device: "webgpu", dtype: "fp16" }, { device: "wasm", dtype: "fp32" }]
    : [{ device: "wasm", dtype: "fp32" }];
  let lastError: unknown;
  for (const a of attempts) {
    try {
      const seg = (await pipeline("image-segmentation", MODEL, { device: a.device, dtype: a.dtype, progress_callback })) as unknown as Seg;
      return { seg, device: a.device };
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError;
}

self.onmessage = async (e: MessageEvent) => {
  const { id, type } = e.data;
  try {
    if (!segPromise) segPromise = load();
    const { seg, device } = await segPromise;
    if (type === "warmup") return post({ id, type: "ready", device });
    if (type === "segment") {
      const { data, width, height } = e.data as { data: Uint8ClampedArray; width: number; height: number };
      const img = new RawImage(data, width, height, 4);
      const [out] = await seg(img);
      const mask = out.mask;
      const m = mask.channels === 1 ? mask.data : mask.grayscale().data;
      const copy = new Uint8Array(m as Uint8Array);
      post({ id, type: "mask", mask: copy, width: mask.width, height: mask.height, device }, [copy.buffer]);
    }
  } catch (err) {
    segPromise = null;
    post({ id, type: "error", message: err instanceof Error ? err.message : String(err) });
  }
};
