import { Component, ReactNode, useEffect, useState } from "react";
import { useStore } from "./store";
import { refreshModels, selectModel } from "./actions";
import { desktop } from "./lib/desktop";
import { ModelsTab } from "./components/ModelsTab";
import { PhotosTab } from "./components/PhotosTab";

type UpdateStatus = { state: string; message: string };

export function App() {
  const tab = useStore((s) => s.tab);
  const loaded = useStore((s) => s.prefsLoaded);
  const [version, setVersion] = useState("");
  const [update, setUpdate] = useState<UpdateStatus | null>(null);
  const [help, setHelp] = useState(false);

  useEffect(() => {
    (async () => {
      const job = await desktop().getJob();
      if (job) useStore.setState({ jobMode: true });
      await useStore.getState().loadPrefs();
      if (job) {
        const { runJob } = await import("./job");
        await new Promise((r) => setTimeout(r, 300)); // let the 3D view mount
        return runJob(job);
      }
      await refreshModels();
      const first = useStore.getState().models[0];
      if (first) selectModel(first.path);
    })();
    desktop().version().then(setVersion);
    let hide: ReturnType<typeof setTimeout> | undefined;
    return desktop().onUpdateStatus((s) => {
      const st = s as UpdateStatus;
      setUpdate(st);
      clearTimeout(hide);
      if (st.state === "not-available") hide = setTimeout(() => setUpdate(null), 6000);
    });
  }, []);

  // Tell the main process about unsaved paint so closing the window can ask
  // first. (A "beforeunload" handler silently blocks closing in Electron.)
  useEffect(() => useStore.subscribe((s, prev) => {
    if (s.dirty !== prev.dirty) desktop().setDirty(s.dirty);
  }), []);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">Photo Studio <span>Next</span></div>
        <nav className="tabs">
          <button className={tab === "models" ? "active" : ""} onClick={() => useStore.setState({ tab: "models" })}>3D models</button>
          <button className={tab === "photos" ? "active" : ""} onClick={() => useStore.setState({ tab: "photos" })}>Photos</button>
        </nav>
        <span className="spacer" />
        {update && (
          <span className={"update " + update.state} title={update.message}>
            {update.message}
            {update.state === "downloaded" && <button className="small" onClick={() => desktop().installUpdate()}>Restart</button>}
          </span>
        )}
        <button className="small ghost" onClick={() => desktop().checkForUpdates()} title="Check for updates">v{version} · Check for updates</button>
        <button className="small ghost" onClick={() => setHelp(true)}>Help</button>
      </header>
      <ErrorBoundary>
        {!loaded ? <div className="empty big">Loading…</div> : tab === "models" ? <ModelsTab /> : <PhotosTab />}
      </ErrorBoundary>
      {help && <Help onClose={() => setHelp(false)} />}
    </div>
  );
}

function Help({ onClose }: { onClose: () => void }) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <header><h2>How it works</h2><button className="icon" onClick={onClose}>✕</button></header>
        <h3>3D models</h3>
        <ol>
          <li>Open your models folder. Pick a model on the left.</li>
          <li>Turn the model so its front faces you (Turn model buttons and the spin slider). This is remembered per model.</li>
          <li>Choose lighting, finish and floor. Pick which shots you want in the Shot list, or orbit to a nice angle and press <b>+ Add this view</b>.</li>
          <li>Choose a save folder and press <b>shots of this model</b>, or render every model at once.</li>
        </ol>
        <h3>Photos</h3>
        <ol>
          <li>Open a folder of product photos. Your originals are never changed.</li>
          <li>The background is removed on your PC. The first time, the app downloads the background remover (about 115 MB).</li>
          <li>Press <b>Auto fix</b> for color, adjust framing, then save one photo or all of them.</li>
        </ol>
        <h3>Shortcuts</h3>
        <table className="keys"><tbody>
          <tr><td>Orbit / pan / zoom</td><td>Left drag / right drag / wheel</td></tr>
          <tr><td>While painting</td><td>Left drag paints, right drag turns the view</td></tr>
          <tr><td>Undo / redo paint</td><td>Ctrl+Z / Ctrl+Y</td></tr>
        </tbody></table>
      </div>
    </div>
  );
}

class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (this.state.error) {
      return (
        <div className="empty big">
          <p>Something went wrong: {this.state.error.message}</p>
          <button onClick={() => this.setState({ error: null })}>Try again</button>
        </div>
      );
    }
    return this.props.children;
  }
}
