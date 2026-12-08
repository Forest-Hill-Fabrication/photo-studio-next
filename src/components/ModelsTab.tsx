import { useEffect, useMemo, useState } from "react";
import { poseOf, useStore } from "../store";
import {
  addModelFiles, captureBatch, captureView, chooseModelFolder, chooseOutputFolder, redoPaint, refreshModels,
  replaceColor, savePaintedModel, selectModel, stopBatch, undoPaint,
} from "../actions";
import { baseName, desktop, formatBytes } from "../lib/desktop";
import { uid } from "../lib/defaults";
import { Studio } from "../three/Studio";
import { currentViewShot } from "../three/capture";
import { usedColors } from "../three/paint";
import { triangleCount } from "../three/model";
import type { Finish, Floor, Lighting, Overlay, Shot, StudioSettings, ToneMap } from "../types";
import { ExportPanel } from "./ExportPanel";
import { Check, Hint, Row, Section, Segmented, Select, Slider } from "./ui";

export function ModelsTab() {
  return (
    <div className="workspace">
      <ModelList />
      <div className="center">
        <Toolbar />
        <Studio />
        <StatusBar />
      </div>
      <aside className="inspector">
        <CapturePanel />
        <StudioPanel />
        <ShotsPanel />
        <ExportPanel which="export" />
        <OverlaysPanel />
        <PaintPanel />
        <PresetsPanel />
      </aside>
    </div>
  );
}

/* ------------------------------------------------------------- model list */

function ModelList() {
  const folder = useStore((s) => s.prefs.modelFolder);
  const models = useStore((s) => s.models);
  const current = useStore((s) => s.currentModel);
  const [filter, setFilter] = useState("");
  const shown = models.filter((m) => m.name.toLowerCase().includes(filter.toLowerCase()));
  return (
    <aside className="sidebar">
      <div className="sidebar-actions">
        <button className="primary" onClick={chooseModelFolder}>Open folder…</button>
        <button onClick={addModelFiles} title="Open individual model files">Files…</button>
        {folder && <button onClick={refreshModels} title="Reload the folder">↻</button>}
      </div>
      {folder && <div className="folder-path" title={folder}>{folder}</div>}
      {models.length > 6 && <input className="search" placeholder="Filter…" value={filter} onChange={(e) => setFilter(e.target.value)} />}
      <ul className="file-list">
        {shown.map((m) => (
          <li key={m.path} className={m.path === current ? "selected" : ""} onClick={() => selectModel(m.path)} title={m.path}>
            <span className="file-name">{m.name}</span>
            {m.size > 0 && <span className="file-meta">{formatBytes(m.size)}</span>}
          </li>
        ))}
      </ul>
      {!models.length && (
        <div className="empty">
          <p>Open the folder where you keep your product models (3MF, STL, OBJ, GLB, PLY). The app remembers it.</p>
        </div>
      )}
    </aside>
  );
}

/* ---------------------------------------------------------------- toolbar */

function Toolbar() {
  const current = useStore((s) => s.currentModel);
  const tool = useStore((s) => s.tool);
  const model = useStore((s) => s.model);
  const pose = useStore((s) => poseOf(s.prefs, s.currentModel));
  const setPose = useStore((s) => s.setPose);
  const set = useStore((s) => s.set);
  const turn = (axis: "rx" | "ry" | "rz") => current && setPose(current, { [axis]: (pose[axis] + 1) % 4 });
  return (
    <div className="toolbar">
      <Segmented
        value={tool}
        onChange={(t) => set({ tool: t })}
        options={[
          { value: "view", label: "Orbit" },
          { value: "paint", label: "Paint", title: model ? "Left-drag paints, right-drag turns the view" : "Painting works on 3MF, STL, OBJ and PLY" },
        ]}
        disabled={!current}
      />
      <span className="tb-sep" />
      <span className="tb-label">Turn model</span>
      <button disabled={!current} onClick={() => turn("rx")} title="Tip forward 90°">X 90°</button>
      <button disabled={!current} onClick={() => turn("ry")} title="Turn 90°">Y 90°</button>
      <button disabled={!current} onClick={() => turn("rz")} title="Roll 90°">Z 90°</button>
      <input
        className="spin"
        type="range" min={-180} max={180} step={1}
        value={pose.spin}
        disabled={!current}
        title="Spin the model so its front faces the camera's front"
        onChange={(e) => current && setPose(current, { spin: parseInt(e.target.value, 10) })}
      />
      <span className="tb-value">{pose.spin}°</span>
      <button disabled={!current} onClick={() => current && setPose(current, { rx: 0, ry: 0, rz: 0, spin: 0 })}>Reset</button>
      <span className="spacer" />
      <button disabled={!current} onClick={() => set({ fitToken: useStore.getState().fitToken + 1 })} title="Frame the model">Fit view</button>
    </div>
  );
}

function StatusBar() {
  const status = useStore((s) => s.status);
  const busy = useStore((s) => s.busy);
  const warnings = useStore((s) => s.modelWarnings);
  const lastOutput = useStore((s) => s.lastOutput);
  return (
    <div className="statusbar">
      {busy ? <span className="busy">{busy}</span> : <span>{status}</span>}
      {warnings.length > 0 && <span className="warn" title={warnings.join("\n")}>⚠ {warnings[0]}</span>}
      <span className="spacer" />
      {busy && <button onClick={stopBatch}>Stop</button>}
      {!busy && lastOutput && <button onClick={() => desktop().showInFolder(lastOutput)}>Show pictures</button>}
    </div>
  );
}

/* ---------------------------------------------------------------- capture */

function CapturePanel() {
  const current = useStore((s) => s.currentModel);
  const models = useStore((s) => s.models);
  const out = useStore((s) => s.prefs.outputFolder);
  const shots = useStore((s) => s.prefs.shots.filter((x) => x.enabled).length);
  const busy = useStore((s) => s.busy);
  return (
    <Section title="Take pictures">
      <Row label="Save to">
        <button className="path-button" onClick={chooseOutputFolder} title={out ?? ""}>{out ? baseName(out) : "Choose folder…"}</button>
      </Row>
      <div className="button-grid">
        <button disabled={!current || !!busy} onClick={() => { const v = currentViewShot(); if (v) captureView({ ...v, label: `view_${v.azimuth}_${v.elevation}` }); }}>
          This view
        </button>
        <button className="primary" disabled={!current || !!busy || !shots} onClick={() => captureBatch("current")}>
          {shots} shots of this model
        </button>
        <button disabled={!models.length || !!busy || !shots} onClick={() => captureBatch("all")}>
          {shots} shots × all {models.length} models
        </button>
      </div>
    </Section>
  );
}

/* ----------------------------------------------------------------- studio */

function StudioPanel() {
  const s = useStore((st) => st.prefs.studio);
  const setPrefs = useStore((st) => st.setPrefs);
  const up = (patch: Partial<StudioSettings>) => setPrefs((p) => ({ studio: { ...p.studio, ...patch } }));
  return (
    <Section title="Lighting & look">
      <Row label="Lighting">
        <Select<Lighting>
          value={s.lighting}
          onChange={(lighting) => up({ lighting })}
          options={[
            { value: "soft", label: "Soft studio" },
            { value: "bright", label: "Bright & airy" },
            { value: "dramatic", label: "Dramatic" },
            { value: "flat", label: "Flat (true colors, no lighting)" },
          ]}
        />
      </Row>
      <Row label="Finish">
        <Select<Finish>
          value={s.finish}
          onChange={(finish) => up({ finish })}
          disabled={s.lighting === "flat"}
          options={[
            { value: "matte", label: "Matte PLA" },
            { value: "satin", label: "Satin" },
            { value: "glossy", label: "Glossy / PETG" },
            { value: "silk", label: "Silk PLA" },
            { value: "wood", label: "Wood fill" },
          ]}
        />
      </Row>
      <Row label="Brightness">
        <Slider value={s.exposure} min={0.4} max={2} step={0.05} onChange={(exposure) => up({ exposure })} format={(v) => v.toFixed(2)} />
      </Row>
      <Row label="Floor">
        <Segmented<Floor>
          value={s.floor}
          onChange={(floor) => up({ floor })}
          options={[
            { value: "shadow", label: "Shadow" },
            { value: "reflection", label: "Shadow + reflection" },
            { value: "none", label: "None" },
          ]}
        />
      </Row>
      {s.floor !== "none" && (
        <>
          <Row label="Shadow">
            <Slider value={s.shadowOpacity} min={0} max={1} step={0.05} onChange={(shadowOpacity) => up({ shadowOpacity })} format={(v) => `${Math.round(v * 100)}%`} />
          </Row>
          <Row label="Softness">
            <Slider value={s.shadowSoftness} min={0} max={1} step={0.05} onChange={(shadowSoftness) => up({ shadowSoftness })} format={(v) => `${Math.round(v * 100)}%`} />
          </Row>
        </>
      )}
      <Section title="More" defaultOpen={false}>
        <Row label="Tone">
          <Select<ToneMap>
            value={s.toneMapping}
            onChange={(toneMapping) => up({ toneMapping })}
            options={[
              { value: "neutral", label: "Neutral (accurate color)" },
              { value: "aces", label: "Filmic (more contrast)" },
              { value: "none", label: "Off" },
            ]}
          />
        </Row>
        <Check checked={s.modelShadows} onChange={(modelShadows) => up({ modelShadows })}>Shadows on the model itself</Check>
        <Check checked={s.lightsFollowCamera} onChange={(lightsFollowCamera) => up({ lightsFollowCamera })}>
          Lights move with the camera (every angle lit the same way)
        </Check>
      </Section>
    </Section>
  );
}

/* ------------------------------------------------------------------ shots */

function ShotsPanel() {
  const shots = useStore((s) => s.prefs.shots);
  const setPrefs = useStore((s) => s.setPrefs);
  const current = useStore((s) => s.currentModel);
  const update = (id: string, patch: Partial<Shot>) =>
    setPrefs((p) => ({ shots: p.shots.map((x) => (x.id === id ? { ...x, ...patch } : x)) }));
  const remove = (id: string) => setPrefs((p) => ({ shots: p.shots.filter((x) => x.id !== id) }));
  const addCurrent = () => {
    const v = currentViewShot();
    if (!v) return;
    const label = window.prompt("Name this shot (used in the file name):", `angle-${shots.length + 1}`);
    if (!label) return;
    setPrefs((p) => ({ shots: [...p.shots, { id: uid(), label, enabled: true, ...v }] }));
  };
  return (
    <Section title="Shot list" right={<button className="small" disabled={!current} onClick={addCurrent}>+ Add this view</button>}>
      <table className="shots">
        <thead>
          <tr><th /><th>Name</th><th>Turn</th><th>Height</th><th>Lens</th><th /></tr>
        </thead>
        <tbody>
          {shots.map((s) => (
            <tr key={s.id} className={s.enabled ? "" : "off"}>
              <td><input type="checkbox" checked={s.enabled} onChange={(e) => update(s.id, { enabled: e.target.checked })} /></td>
              <td><input className="name" value={s.label} onChange={(e) => update(s.id, { label: e.target.value })} /></td>
              <td><input className="num" type="number" value={s.azimuth} step={5} onChange={(e) => update(s.id, { azimuth: Number(e.target.value) })} />°</td>
              <td><input className="num" type="number" value={s.elevation} min={-90} max={90} step={5} onChange={(e) => update(s.id, { elevation: Number(e.target.value) })} />°</td>
              <td>
                <select value={s.kind} onChange={(e) => update(s.id, { kind: e.target.value as Shot["kind"] })}>
                  <option value="perspective">Photo</option>
                  <option value="ortho">Flat</option>
                </select>
              </td>
              <td>
                <button className="icon" title="Preview this angle" disabled={!current} onClick={() => captureView({ ...s, label: s.label })}>⤓</button>
                <button className="icon" title="Remove" onClick={() => remove(s.id)}>✕</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Hint>Turn 0° is the model's front. "Flat" shots have no perspective, which suits front and top views.</Hint>
    </Section>
  );
}

/* --------------------------------------------------------------- overlays */

function OverlaysPanel() {
  const overlays = useStore((s) => s.prefs.overlays);
  const setPrefs = useStore((s) => s.setPrefs);
  const update = (id: string, patch: Partial<Overlay>) =>
    setPrefs((p) => ({ overlays: p.overlays.map((o) => (o.id === id ? { ...o, ...patch } : o)) }));
  const add = async () => {
    const files = await desktop().pickFiles("image");
    for (const f of files) {
      const bytes = await desktop().readFile(f);
      const type = /\.png$/i.test(f) ? "image/png" : /\.webp$/i.test(f) ? "image/webp" : "image/jpeg";
      const dataUrl = await new Promise<string>((res) => {
        const r = new FileReader();
        r.onload = () => res(r.result as string);
        r.readAsDataURL(new Blob([bytes as BlobPart], { type }));
      });
      const o: Overlay = { id: uid(), name: baseName(f), dataUrl, corner: "br", sizePct: 18, marginPct: 4, opacity: 0.9, enabled: true };
      setPrefs((p) => ({ overlays: [...p.overlays, o] }));
    }
  };
  return (
    <Section title="Logo / watermark" defaultOpen={false} right={<button className="small" onClick={add}>+ Add image</button>}>
      {!overlays.length && <Hint>Add a logo (PNG with a transparent background works best) to stamp on every picture.</Hint>}
      {overlays.map((o) => (
        <div key={o.id} className="overlay-card">
          <div className="overlay-head">
            <img src={o.dataUrl} alt="" />
            <Check checked={o.enabled} onChange={(enabled) => update(o.id, { enabled })}>{o.name}</Check>
            <span className="spacer" />
            <button className="icon" onClick={() => setPrefs((p) => ({ overlays: p.overlays.filter((x) => x.id !== o.id) }))}>✕</button>
          </div>
          <Row label="Place">
            <Select
              value={o.corner}
              onChange={(corner) => update(o.id, { corner })}
              options={[
                { value: "tl", label: "Top left" }, { value: "tr", label: "Top right" },
                { value: "bl", label: "Bottom left" }, { value: "br", label: "Bottom right" },
                { value: "center", label: "Center" },
              ]}
            />
          </Row>
          <Row label="Size"><Slider value={o.sizePct} min={4} max={60} step={1} onChange={(sizePct) => update(o.id, { sizePct })} format={(v) => `${v}%`} /></Row>
          <Row label="Opacity"><Slider value={o.opacity} min={0.1} max={1} step={0.05} onChange={(opacity) => update(o.id, { opacity })} format={(v) => `${Math.round(v * 100)}%`} /></Row>
        </div>
      ))}
    </Section>
  );
}

/* ------------------------------------------------------------------ paint */

function PaintPanel() {
  const model = useStore((s) => s.model);
  const tool = useStore((s) => s.tool);
  const mode = useStore((s) => s.paintMode);
  const color = useStore((s) => s.paintColor);
  const brush = useStore((s) => s.brushSize);
  const angle = useStore((s) => s.angleLimit);
  const undo = useStore((s) => s.undo.length);
  const redo = useStore((s) => s.redo.length);
  const dirty = useStore((s) => s.dirty);
  const version = useStore((s) => s.paintVersion);
  const set = useStore((s) => s.set);
  const colors = useMemo(() => (model ? usedColors(model) : []), [model, version]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT") return;
      if (e.ctrlKey && e.key.toLowerCase() === "z") { e.preventDefault(); undoPaint(); }
      if (e.ctrlKey && e.key.toLowerCase() === "y") { e.preventDefault(); redoPaint(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!model) return null;
  const tris = triangleCount(model);
  return (
    <Section key={tool} title="Paint & colors" defaultOpen={tool === "paint"} right={dirty ? <span className="badge">unsaved</span> : undefined}>
      <Row label="Colors used">
        <div className="swatches">
          {colors.map((c) => (
            <span key={c.index} className="swatch-wrap" title={`${c.hex} · ${Math.round((c.count / tris) * 100)}% of the model. Click to paint with it, or change it to recolor everywhere.`}>
              <button className={"swatch" + (c.hex === color ? " active" : "")} style={{ background: c.hex }} onClick={() => set({ paintColor: c.hex })} />
              <input type="color" value={c.hex} onChange={(e) => replaceColor(c.index, e.target.value)} />
            </span>
          ))}
        </div>
      </Row>
      <Hint>Change a swatch's color to recolor that part everywhere. It's a quick way to render the same product in other colorways.</Hint>
      <Row label="Brush color">
        <input type="color" value={color} onChange={(e) => set({ paintColor: e.target.value })} />
        <button className={tool === "paint" ? "active" : ""} onClick={() => set({ tool: tool === "paint" ? "view" : "paint" })}>
          {tool === "paint" ? "Painting (click to stop)" : "Start painting"}
        </button>
      </Row>
      <Row label="Paint">
        <Segmented
          value={mode}
          onChange={(paintMode) => set({ paintMode })}
          options={[
            { value: "brush", label: "Brush" },
            { value: "connected", label: "Area", title: "Fills connected faces until the surface bends sharply" },
            { value: "flat", label: "Flat face", title: "Fills faces pointing the same way as the one you click" },
            { value: "part", label: "Whole part" },
          ]}
        />
      </Row>
      {mode === "brush" && (
        <Row label="Brush size"><Slider value={brush} min={0.5} max={20} step={0.5} onChange={(brushSize) => set({ brushSize })} format={(v) => `${v}%`} /></Row>
      )}
      {(mode === "connected" || mode === "flat") && (
        <Row label="Angle"><Slider value={angle} min={1} max={90} step={1} onChange={(angleLimit) => set({ angleLimit })} format={(v) => `${v}°`} /></Row>
      )}
      <div className="button-row">
        <button disabled={!undo} onClick={undoPaint}>Undo</button>
        <button disabled={!redo} onClick={redoPaint}>Redo</button>
        <span className="spacer" />
        <button disabled={!dirty} onClick={() => savePaintedModel(false)}>Save 3MF</button>
        <button onClick={() => savePaintedModel(true)}>Save as copy</button>
      </div>
      <Hint>Saved 3MF files keep each color as its own filament slot, so they open painted in Bambu Studio.</Hint>
    </Section>
  );
}

/* ---------------------------------------------------------------- presets */

function PresetsPanel() {
  const presets = useStore((s) => s.prefs.presets);
  const setPrefs = useStore((s) => s.setPrefs);
  const save = () => {
    const name = window.prompt("Name this look (lighting, picture output and shot list):");
    if (!name) return;
    setPrefs((p) => ({
      presets: [...p.presets.filter((x) => x.name !== name), { name, studio: p.studio, export: p.export, shots: p.shots }],
    }));
  };
  return (
    <Section title="Saved looks" defaultOpen={false} right={<button className="small" onClick={save}>+ Save current</button>}>
      {!presets.length && <Hint>Save your lighting, output and shot list as a look so every product photo matches.</Hint>}
      {presets.map((p) => (
        <div key={p.name} className="preset">
          <span>{p.name}</span>
          <span className="spacer" />
          <button className="small" onClick={() => setPrefs(() => ({ studio: p.studio, export: p.export, shots: p.shots }))}>Use</button>
          <button className="icon" onClick={() => setPrefs((x) => ({ presets: x.presets.filter((y) => y.name !== p.name) }))}>✕</button>
        </div>
      ))}
    </Section>
  );
}

export type { StudioSettings };
