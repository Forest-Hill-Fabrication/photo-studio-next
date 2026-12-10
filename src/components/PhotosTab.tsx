import { useCallback, useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { useStore } from "../store";
import { baseName, desktop, formatBytes, joinPath, safeFileName, stem } from "../lib/desktop";
import { EXT, encodeCanvas } from "../lib/imageExport";
import { computeMask, Mask, onModelProgress } from "../photo/bgremove";
import { autoFix, renderPhoto } from "../photo/process";
import type { Aspect, FileEntry, PhotoSettings } from "../types";
import { ExportPanel } from "./ExportPanel";
import { Check, Hint, Row, Section, Segmented, Select, Slider } from "./ui";

/* ------------------------------------------------------- session state */

type PhotoState = {
  photos: FileEntry[];
  selected: string | null;
  overrides: Record<string, PhotoSettings>; // per-photo settings
  maskState: Record<string, "working" | "done" | "error">;
  busy: string | null;
  modelStatus: string | null;
  before: boolean;
  maskError: string | null;
};
const usePhotos = create<PhotoState>(() => ({
  photos: [],
  selected: null,
  overrides: {},
  maskState: {},
  busy: null,
  modelStatus: null,
  before: false,
  maskError: null,
}));

const bitmaps = new Map<string, Promise<ImageBitmap>>();
const masks = new Map<string, Promise<Mask>>();

function getBitmap(path: string) {
  let p = bitmaps.get(path);
  if (!p) {
    p = desktop()
      .readFile(path)
      .then((bytes) => createImageBitmap(new Blob([bytes as BlobPart]), { imageOrientation: "from-image" }));
    bitmaps.set(path, p);
    // keep memory in check: only the most recent 12 photos stay decoded
    if (bitmaps.size > 12) {
      const oldest = bitmaps.keys().next().value!;
      bitmaps.get(oldest)!.then((b) => b.close()).catch(() => {});
      bitmaps.delete(oldest);
    }
  }
  return p;
}

function getMask(path: string) {
  let p = masks.get(path);
  if (!p) {
    usePhotos.setState((s) => ({ maskState: { ...s.maskState, [path]: "working" } }));
    p = getBitmap(path).then(computeMask);
    masks.set(path, p);
    // A failure stays cached (no automatic retry loop); "Try again" clears it.
    p.then(
      () => usePhotos.setState((s) => ({ maskState: { ...s.maskState, [path]: "done" } })),
      (e: Error) => usePhotos.setState((s) => ({ maskState: { ...s.maskState, [path]: "error" }, maskError: friendlyError(e) })),
    );
  }
  return p;
}

function friendlyError(e: Error) {
  const m = e.message || String(e);
  if (/fetch|network|Failed to load|ERR_|403|404/i.test(m)) {
    return "The background remover couldn't be downloaded. Check your internet connection, then try again. (It's a one-time 115 MB download.)";
  }
  return `The background remover failed: ${m}`;
}

function retryMasks() {
  for (const [path, state] of Object.entries(usePhotos.getState().maskState)) {
    if (state === "error") masks.delete(path);
  }
  usePhotos.setState((s) => ({
    maskError: null,
    maskState: Object.fromEntries(Object.entries(s.maskState).filter(([, v]) => v !== "error")),
  }));
}

const settingsFor = (path: string | null): PhotoSettings =>
  (path && usePhotos.getState().overrides[path]) || useStore.getState().prefs.photoDefaults;

// handy for debugging from the dev tools console
(window as any).__photo = { renderPhoto, autoFix };

onModelProgress((text) => usePhotos.setState({ modelStatus: text }));

/* --------------------------------------------------------------- actions */

async function openPhotoFolder() {
  const dir = await desktop().pickFolder("Choose a folder of product photos");
  if (!dir) return;
  useStore.getState().setPrefs(() => ({ photoFolder: dir }));
  await refreshPhotos();
}

async function refreshPhotos() {
  const dir = useStore.getState().prefs.photoFolder;
  if (!dir || !(await desktop().isGranted(dir))) return;
  const photos = await desktop().listImages(dir);
  usePhotos.setState((s) => ({ photos, selected: s.selected && photos.some((p) => p.path === s.selected) ? s.selected : photos[0]?.path ?? null }));
}

async function addPhotoFiles() {
  const files = await desktop().pickFiles("image");
  if (!files.length) return;
  const have = new Set(usePhotos.getState().photos.map((p) => p.path));
  const extra = files.filter((f) => !have.has(f)).map((f) => ({ path: f, name: baseName(f), size: 0, mtimeMs: 0 }));
  usePhotos.setState((s) => ({ photos: [...s.photos, ...extra], selected: files[0] }));
}

async function outputDir() {
  const prefs = useStore.getState().prefs;
  if (prefs.photoOutputFolder && (await desktop().canWrite(prefs.photoOutputFolder))) return prefs.photoOutputFolder;
  const dir = await desktop().pickFolder("Choose where to save cleaned-up photos");
  if (dir) useStore.getState().setPrefs(() => ({ photoOutputFolder: dir }));
  return dir;
}

async function finishPhoto(path: string, outDir: string) {
  const s = settingsFor(path);
  const exp = useStore.getState().prefs.photoExport;
  const bitmap = await getBitmap(path);
  let mask: Mask | null = null;
  if (s.removeBackground && s.background !== "original") mask = await getMask(path);
  else if (s.crop === "subject") mask = await getMask(path).catch(() => null); // falls back to a centered crop
  const canvas = renderPhoto(bitmap, mask, s, { longEdge: exp.longEdge, exp });
  const bytes = await encodeCanvas(canvas, exp.format, exp.quality);
  const file = joinPath(outDir, `${safeFileName(stem(path))}.${EXT[exp.format]}`);
  if (file.toLowerCase() === path.toLowerCase()) throw new Error("Output would overwrite the original photo. Pick a different output folder.");
  const size = await desktop().writeFile(file, bytes);
  return { file, size };
}

let stop = false;
export async function saveMany(paths: string[]) {
  const out = await outputDir();
  if (!out) return;
  stop = false;
  let done = 0, bytes = 0;
  const failed: string[] = [];
  const files: { file: string; bytes: number }[] = [];
  for (const p of paths) {
    if (stop) break;
    usePhotos.setState({ busy: `Finishing photo ${done + 1} of ${paths.length}…` });
    try {
      const r = await finishPhoto(p, out);
      files.push({ file: r.file, bytes: r.size });
      bytes += r.size;
      done++;
    } catch (e) {
      failed.push(`${baseName(p)}: ${(e as Error).message}`);
    }
  }
  usePhotos.setState({ busy: null });
  useStore.setState({
    status: `${stop ? "Stopped. " : ""}Saved ${done} photo${done === 1 ? "" : "s"} (${formatBytes(bytes)})${failed.length ? `. ${failed.length} failed: ${failed.join("; ")}` : ""}`,
    lastOutput: out,
  });
  return { files, failed };
}

/* ----------------------------------------------------------------- views */

export function PhotosTab() {
  const folder = useStore((s) => s.prefs.photoFolder);
  const loaded = useStore((s) => s.prefsLoaded);
  useEffect(() => {
    if (loaded && folder) refreshPhotos();
  }, [loaded, folder]);
  return (
    <div className="workspace">
      <PhotoList />
      <div className="center">
        <PhotoToolbar />
        <Preview />
        <PhotoStatus />
      </div>
      <aside className="inspector">
        <PhotoSaveBox />
        <CleanupPanel />
        <ColorPanel />
        <ExportPanel which="photoExport" showMargin={false} showSubfolder={false} />
      </aside>
    </div>
  );
}

function Thumb({ path }: { path: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let alive = true;
    let objectUrl: string | null = null;
    const io = new IntersectionObserver(async ([e]) => {
      if (!e.isIntersecting) return;
      io.disconnect();
      try {
        const bytes = await desktop().readFile(path);
        const bmp = await createImageBitmap(new Blob([bytes as BlobPart]), { resizeWidth: 96, resizeQuality: "medium", imageOrientation: "from-image" });
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        c.getContext("2d")!.drawImage(bmp, 0, 0);
        bmp.close();
        const blob = await c.convertToBlob({ type: "image/jpeg", quality: 0.7 });
        objectUrl = URL.createObjectURL(blob);
        if (alive) setUrl(objectUrl);
      } catch {
        /* unreadable image: leave blank */
      }
    });
    if (ref.current) io.observe(ref.current);
    return () => {
      alive = false;
      io.disconnect();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path]);
  return <span ref={ref} className="thumb" style={url ? { backgroundImage: `url(${url})` } : undefined} />;
}

function PhotoList() {
  const photos = usePhotos((s) => s.photos);
  const selected = usePhotos((s) => s.selected);
  const overrides = usePhotos((s) => s.overrides);
  const maskState = usePhotos((s) => s.maskState);
  const folder = useStore((s) => s.prefs.photoFolder);
  return (
    <aside className="sidebar">
      <div className="sidebar-actions">
        <button className="primary" onClick={openPhotoFolder}>Open folder…</button>
        <button onClick={addPhotoFiles}>Files…</button>
        {folder && <button onClick={refreshPhotos} title="Reload the folder">↻</button>}
      </div>
      {folder && <div className="folder-path" title={folder}>{folder}</div>}
      <ul className="file-list photos">
        {photos.map((p) => (
          <li key={p.path} className={p.path === selected ? "selected" : ""} onClick={() => usePhotos.setState({ selected: p.path, before: false })} title={p.path}>
            <Thumb path={p.path} />
            <span className="file-name">{p.name}</span>
            <span className="file-meta">
              {overrides[p.path] ? "edited" : ""}
              {maskState[p.path] === "working" ? " …" : maskState[p.path] === "error" ? " ⚠" : ""}
            </span>
          </li>
        ))}
      </ul>
      {!photos.length && (
        <div className="empty">
          <p>Open a folder of product photos. You'll get a cleaned-up copy of each one; your originals are never changed.</p>
        </div>
      )}
    </aside>
  );
}

function useSettings() {
  const selected = usePhotos((s) => s.selected);
  const override = usePhotos((s) => (s.selected ? s.overrides[s.selected] : undefined));
  const defaults = useStore((s) => s.prefs.photoDefaults);
  const settings = override ?? defaults;
  const update = useCallback(
    (patch: Partial<PhotoSettings>) => {
      if (!selected) {
        useStore.getState().setPrefs((p) => ({ photoDefaults: { ...p.photoDefaults, ...patch } }));
        return;
      }
      usePhotos.setState((s) => ({ overrides: { ...s.overrides, [selected]: { ...settingsFor(selected), ...patch } } }));
    },
    [selected],
  );
  return { selected, settings, update, isOverride: !!override };
}

function PhotoToolbar() {
  const before = usePhotos((s) => s.before);
  const { selected, isOverride } = useSettings();
  const applyToAll = () => {
    if (!selected) return;
    const s = settingsFor(selected);
    // rotation and color are usually photo-specific; the rest becomes the default
    useStore.getState().setPrefs(() => ({ photoDefaults: { ...s, rotate: 0 } }));
    usePhotos.setState({ overrides: {} });
  };
  return (
    <div className="toolbar">
      <Segmented
        value={before ? "before" : "after"}
        onChange={(v) => usePhotos.setState({ before: v === "before" })}
        options={[{ value: "before", label: "Original" }, { value: "after", label: "Cleaned up" }]}
        disabled={!selected}
      />
      <span className="spacer" />
      {isOverride && (
        <>
          <button onClick={() => selected && usePhotos.setState((s) => { const o = { ...s.overrides }; delete o[selected]; return { overrides: o }; })}>
            Reset this photo
          </button>
          <button onClick={applyToAll} title="Use this photo's settings (except straightening) for every photo">Use for all photos</button>
        </>
      )}
    </div>
  );
}

function Preview() {
  const { selected, settings } = useSettings();
  const before = usePhotos((s) => s.before);
  const maskState = usePhotos((s) => (s.selected ? s.maskState[s.selected] : undefined));
  const exp = useStore((s) => s.prefs.photoExport);
  const box = useRef<HTMLDivElement>(null);
  const [img, setImg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  useEffect(() => {
    if (!selected) {
      setImg(null);
      return;
    }
    let alive = true;
    setError(null);
    const t = setTimeout(async () => {
      try {
        setWorking(true);
        const bitmap = await getBitmap(selected);
        let canvas: HTMLCanvasElement;
        if (before) {
          canvas = document.createElement("canvas");
          const s = Math.min(1, 1400 / Math.max(bitmap.width, bitmap.height));
          canvas.width = Math.round(bitmap.width * s);
          canvas.height = Math.round(bitmap.height * s);
          canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        } else {
          const needMask = settings.removeBackground || settings.crop === "subject";
          const mask = needMask ? await getMask(selected).catch(() => null) : null;
          if (!alive) return;
          canvas = renderPhoto(bitmap, mask, settings, { longEdge: 1400, exp });
        }
        if (!alive) return;
        setImg(canvas.toDataURL("image/png"));
      } catch (e) {
        if (alive) setError((e as Error).message);
      } finally {
        if (alive) setWorking(false);
      }
    }, 120);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [selected, settings, before, exp.background, exp.backgroundColor, exp.format, maskState]);

  const transparent = !before && img && (settings.background === "transparent" && exp.format !== "jpeg");
  return (
    <div ref={box} className={"viewport photo-preview" + (transparent ? " checker" : "")}>
      {img && <img src={img} alt="" className={working ? "stale" : ""} />}
      {!selected && <div className="empty big">Open a folder of photos to start.</div>}
      {selected && working && maskState === "working" && <div className="overlay-note">Finding the product…</div>}
      {error && <div className="overlay-note error">{error}</div>}
      {!error && maskState === "error" && <MaskErrorNote />}
    </div>
  );
}

function MaskErrorNote() {
  const msg = usePhotos((s) => s.maskError);
  return (
    <div className="overlay-note error">
      {msg ?? "The background remover failed."} <button className="small" onClick={retryMasks}>Try again</button>
    </div>
  );
}

function PhotoStatus() {
  const busy = usePhotos((s) => s.busy);
  const model = usePhotos((s) => s.modelStatus);
  const status = useStore((s) => s.status);
  const lastOutput = useStore((s) => s.lastOutput);
  return (
    <div className="statusbar">
      <span className={busy || model ? "busy" : ""}>{model ?? busy ?? status}</span>
      <span className="spacer" />
      {busy && <button onClick={() => (stop = true)}>Stop</button>}
      {!busy && lastOutput && <button onClick={() => desktop().openFolder(lastOutput)}>Open output folder</button>}
    </div>
  );
}

function PhotoSaveBox() {
  const photos = usePhotos((s) => s.photos);
  const selected = usePhotos((s) => s.selected);
  const busy = usePhotos((s) => s.busy);
  const out = useStore((s) => s.prefs.photoOutputFolder);
  return (
    <Section title="Save cleaned-up photos">
      <Row label="Save to">
        <button
          className="path-button"
          title={out ?? ""}
          onClick={async () => {
            const d = await desktop().pickFolder("Choose where to save cleaned-up photos");
            if (d) useStore.getState().setPrefs(() => ({ photoOutputFolder: d }));
          }}
        >
          {out ? baseName(out) : "Choose folder…"}
        </button>
      </Row>
      <div className="button-grid">
        <button disabled={!selected || !!busy} onClick={() => selected && saveMany([selected])}>This photo</button>
        <button className="primary" disabled={!photos.length || !!busy} onClick={() => saveMany(photos.map((p) => p.path))}>
          All {photos.length} photos
        </button>
      </div>
    </Section>
  );
}

function CleanupPanel() {
  const { selected, settings: s, update } = useSettings();
  return (
    <Section title="Background & framing">
      <Check checked={s.removeBackground} onChange={(removeBackground) => update({ removeBackground })}>
        Remove background (runs on this PC)
      </Check>
      <Row label="New background">
        <div className="inline">
          <Segmented
            value={s.background}
            onChange={(background) => update({ background })}
            options={[
              { value: "white", label: "White" },
              { value: "color", label: "Color" },
              { value: "transparent", label: "None" },
              { value: "original", label: "Keep" },
            ]}
          />
          {s.background === "color" && <input type="color" value={s.backgroundColor} onChange={(e) => update({ backgroundColor: e.target.value })} />}
        </div>
      </Row>
      {s.removeBackground && s.background !== "original" && (
        <>
          <Row label="Shadow">
            <Segmented
              value={s.shadow}
              onChange={(shadow) => update({ shadow })}
              options={[{ value: "floor", label: "Floor" }, { value: "drop", label: "Drop" }, { value: "none", label: "None" }]}
            />
          </Row>
          {s.shadow !== "none" && (
            <Row label="Strength"><Slider value={s.shadowStrength} min={0.1} max={1} step={0.05} onChange={(shadowStrength) => update({ shadowStrength })} format={(v) => `${Math.round(v * 100)}%`} /></Row>
          )}
          <Row label="Edge"><Slider value={s.edgeSoftness} min={0} max={6} step={0.5} onChange={(edgeSoftness) => update({ edgeSoftness })} format={(v) => (v ? `soft ${v}` : "sharp")} /></Row>
        </>
      )}
      <Row label="Crop">
        <Select
          value={s.crop}
          onChange={(crop) => update({ crop })}
          options={[
            { value: "subject", label: "Center on the product" },
            { value: "center", label: "Fill the frame" },
            { value: "none", label: "Fit whole photo" },
          ]}
        />
      </Row>
      <Row label="Shape">
        <Select<Aspect | "original">
          value={s.aspect}
          onChange={(aspect) => update({ aspect })}
          options={[
            { value: "1:1", label: "Square 1:1" },
            { value: "4:5", label: "Portrait 4:5" },
            { value: "3:4", label: "Portrait 3:4" },
            { value: "2:3", label: "Portrait 2:3" },
            { value: "3:2", label: "Landscape 3:2" },
            { value: "16:9", label: "Banner 16:9" },
            { value: "original", label: "Same as photo" },
          ]}
        />
      </Row>
      {s.crop === "subject" && (
        <Row label="Space around"><Slider value={s.paddingPct} min={0} max={30} step={1} onChange={(paddingPct) => update({ paddingPct })} format={(v) => `${v}%`} /></Row>
      )}
      <Row label="Straighten"><Slider value={s.rotate} min={-15} max={15} step={0.25} onChange={(rotate) => update({ rotate })} format={(v) => `${v}°`} /></Row>
      {!selected && <Hint>Settings here become the default for every photo.</Hint>}
    </Section>
  );
}

function ColorPanel() {
  const { selected, settings: s, update } = useSettings();
  const [working, setWorking] = useState(false);
  const auto = async () => {
    if (!selected) return;
    setWorking(true);
    try {
      const bmp = await getBitmap(selected);
      const mask = await getMask(selected).catch(() => null);
      update(autoFix(bmp, mask));
    } finally {
      setWorking(false);
    }
  };
  const pct = (v: number) => `${v > 0 ? "+" : ""}${Math.round(v * 100)}`;
  return (
    <Section
      title="Color & light"
      right={<button className="small" disabled={!selected || working} onClick={auto}>{working ? "…" : "Auto fix"}</button>}
    >
      <Row label="Brightness"><Slider value={s.exposure} min={-2} max={2} step={0.05} onChange={(exposure) => update({ exposure })} format={(v) => `${v > 0 ? "+" : ""}${v.toFixed(2)}`} /></Row>
      <Row label="Warmth"><Slider value={s.temperature} min={-1} max={1} step={0.01} onChange={(temperature) => update({ temperature })} format={pct} /></Row>
      <Row label="Tint"><Slider value={s.tint} min={-1} max={1} step={0.01} onChange={(tint) => update({ tint })} format={pct} /></Row>
      <Row label="Contrast"><Slider value={s.contrast} min={-0.5} max={0.5} step={0.01} onChange={(contrast) => update({ contrast })} format={pct} /></Row>
      <Row label="Saturation"><Slider value={s.saturation} min={-1} max={1} step={0.01} onChange={(saturation) => update({ saturation })} format={pct} /></Row>
      <Hint>Auto fix makes the backdrop neutral white and brightens the product. Fine-tune with the sliders.</Hint>
    </Section>
  );
}
