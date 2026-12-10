// Runs a command-mode job (see electron/cli.ts) inside the hidden window.
import type { Job, JobResult } from "../electron/cli";
import { useStore } from "./store";
import { captureBatch } from "./actions";
import { desktop } from "./lib/desktop";
import type { Aspect, ExportSettings } from "./types";

function exportOverrides(job: Job, base: ExportSettings): ExportSettings {
  const e = { ...base };
  if (job.format) e.format = job.format;
  if (job.size) e.longEdge = job.size;
  if (job.aspect && job.aspect !== "original") e.aspect = job.aspect as Aspect;
  if (job.background === "white") e.background = "white";
  else if (job.background === "transparent") e.background = "transparent";
  else if (job.background) {
    e.background = "color";
    e.backgroundColor = job.background;
  }
  return e;
}

async function run(job: Job): Promise<JobResult> {
  const st = useStore.getState();
  const prefs = st.prefs;

  if (job.kind === "list") {
    return {
      ok: true,
      files: [],
      failed: [],
      message: "Saved looks and shots",
      looks: prefs.presets.map((p) => p.name),
      shots: prefs.shots.map((s) => ({ name: s.label, enabled: s.enabled })),
    };
  }

  let studio = prefs.studio;
  let exp = prefs.export;
  let shots = prefs.shots;
  if (job.look) {
    const look = prefs.presets.find((p) => p.name.toLowerCase() === job.look!.toLowerCase());
    if (!look) {
      const names = prefs.presets.map((p) => `"${p.name}"`).join(", ") || "none saved yet";
      return { ok: false, files: [], failed: [], message: `No saved look called "${job.look}". Saved looks: ${names}.` };
    }
    ({ studio, export: exp, shots } = look);
  }
  if (job.shots) {
    const wanted = job.shots.map((s) => s.toLowerCase());
    const unknown = wanted.filter((w) => !shots.some((s) => s.label.toLowerCase() === w));
    if (unknown.length) {
      return { ok: false, files: [], failed: [], message: `Unknown shot names: ${unknown.join(", ")}. Available: ${shots.map((s) => s.label).join(", ")}.` };
    }
    shots = shots.map((s) => ({ ...s, enabled: wanted.includes(s.label.toLowerCase()) }));
  } else if (job.allShots) {
    shots = shots.map((s) => ({ ...s, enabled: true }));
  }

  if (job.kind === "render") {
    st.setPrefs(() => ({ studio, export: exportOverrides(job, exp), shots, outputFolder: job.out }));
    useStore.setState({
      tab: "models",
      models: job.inputs.map((p) => ({ path: p, name: p.split(/[\\/]/).pop()!, size: 0, mtimeMs: 0 })),
    });
    const r = await captureBatch("all", { quiet: true });
    if (!r) return { ok: false, files: [], failed: [], message: useStore.getState().status };
    return { ok: r.failed.length === 0, ...r, message: useStore.getState().status };
  }

  // photos
  const defaults = { ...prefs.photoDefaults };
  defaults.removeBackground = !job.keepBackground;
  if (job.keepBackground) defaults.background = "original";
  else if (job.background === "white" || job.background === "transparent") defaults.background = job.background;
  else if (job.background) {
    defaults.background = "color";
    defaults.backgroundColor = job.background;
  }
  if (job.aspect) defaults.aspect = job.aspect as typeof defaults.aspect;
  st.setPrefs(() => ({ photoDefaults: defaults, photoExport: exportOverrides(job, prefs.photoExport), photoOutputFolder: job.out }));
  useStore.setState({ tab: "photos" });
  const { saveMany } = await import("./components/PhotosTab");
  const r = await saveMany(job.inputs);
  if (!r) return { ok: false, files: [], failed: [], message: useStore.getState().status };
  return { ok: r.failed.length === 0, ...r, message: useStore.getState().status };
}

export async function runJob(job: Job) {
  let result: JobResult;
  try {
    result = await run(job);
  } catch (e) {
    result = { ok: false, files: [], failed: [], message: (e as Error).message };
  }
  desktop().jobDone(result);
}
