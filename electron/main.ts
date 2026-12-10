import { app, BrowserWindow, dialog, ipcMain, net, protocol, shell } from "electron";
import { existsSync } from "fs";
import fs from "fs/promises";
import path from "path";
import { pathToFileURL } from "url";
import { initAutoUpdater, checkForUpdatesManually, installDownloadedUpdate } from "./updater";
import { CliError, Job, JobResult, parseArgs } from "./cli";

// Command mode (see cli.ts). Bad arguments exit right away with code 2.
let job: Job | null = null;
try {
  job = parseArgs(process.argv);
} catch (e) {
  if (e instanceof CliError) {
    process.stderr.write(`Photo Studio Next: ${e.message}\n`);
    process.stdout.write(JSON.stringify({ ok: false, files: [], failed: [], message: e.message }) + "\n");
    process.exit(2);
  }
  throw e;
}

if (process.platform === "win32") app.setAppUserModelId("com.photostudionext.app");
// Lets WebGL fall back to software rendering on PCs whose graphics driver is
// blocked or broken. It only matters when the GPU is unavailable, and the app
// only ever shows its own local pages.
app.commandLine.appendSwitch("enable-unsafe-swiftshader");

const MODEL_EXT = new Set([".stl", ".obj", ".3mf", ".glb", ".gltf", ".ply"]);
const IMAGE_EXT = new Set([".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif"]);

// Serve the renderer from a privileged custom scheme instead of file://.
// This gives the page a secure origin, so the Cache API works (the background
// removal model is cached there after the first download).
protocol.registerSchemesAsPrivileged([
  {
    scheme: "app",
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
]);

// ---------------------------------------------------------------------------
// File access is limited to folders and files the user picked in a dialog
// (and remembered from earlier sessions). The old app let the window read,
// write and delete any path on the PC.
// ---------------------------------------------------------------------------
const grantsFile = () => path.join(app.getPath("userData"), "granted-paths.json");
let grantedRoots: string[] = [];

async function loadGrants() {
  try {
    grantedRoots = JSON.parse(await fs.readFile(grantsFile(), "utf8"));
  } catch {
    grantedRoots = [];
  }
}
async function grant(p: string) {
  const resolved = path.resolve(p);
  if (!grantedRoots.includes(resolved)) {
    grantedRoots.push(resolved);
    await fs.mkdir(path.dirname(grantsFile()), { recursive: true });
    await fs.writeFile(grantsFile(), JSON.stringify(grantedRoots, null, 2));
  }
}
/** Access for this run only (command mode), not remembered. */
function grantForThisRun(p: string) {
  const resolved = path.resolve(p);
  if (!grantedRoots.includes(resolved)) grantedRoots.push(resolved);
}
function isAllowed(p: string) {
  const resolved = path.resolve(p);
  return grantedRoots.some((root) => {
    const rel = path.relative(root, resolved);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  });
}
function assertAllowed(p: string) {
  if (typeof p !== "string" || !isAllowed(p)) {
    throw new Error(`Access to ${p} was not granted. Choose the folder in the app first.`);
  }
}

async function listByExt(dir: string, exts: Set<string>) {
  assertAllowed(dir);
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const out: { path: string; name: string; size: number; mtimeMs: number }[] = [];
  for (const e of entries) {
    if (!e.isFile()) continue;
    if (!exts.has(path.extname(e.name).toLowerCase())) continue;
    const full = path.join(dir, e.name);
    const st = await fs.stat(full);
    out.push({ path: full, name: e.name, size: st.size, mtimeMs: st.mtimeMs });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

// Only the app's own code runs; network access is limited to HTTPS (used to
// download the background-removal model once).
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval' blob:",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self' https: data: blob:",
  "object-src 'none'",
].join("; ");

let unsavedPaint = false;

const prefsFile = () => path.join(app.getPath("userData"), "prefs.json");

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1100,
    minHeight: 720,
    show: false,
    paintWhenInitiallyHidden: true,
    backgroundColor: "#16171a",
    title: "Photo Studio Next",
    icon: existsSync(path.join(__dirname, "../dist/icon.png")) ? path.join(__dirname, "../dist/icon.png") : undefined,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // command mode runs in a hidden window; keep it rendering at full speed
      backgroundThrottling: !job,
    },
  });
  if (!job) win.once("ready-to-show", () => win.show());
  // Ask before closing with unsaved paint changes; otherwise close right away.
  win.on("close", (e) => {
    if (!unsavedPaint) return;
    const choice = dialog.showMessageBoxSync(win, {
      type: "warning",
      buttons: ["Close without saving", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      title: "Unsaved paint changes",
      message: "You have unsaved paint changes on the current model.",
      detail: "Close anyway and lose them?",
    });
    if (choice === 1) e.preventDefault();
    else unsavedPaint = false;
  });
  // Never let page code block closing the window.
  win.webContents.on("will-prevent-unload", (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("did-fail-load", (_e, code, desc) => {
    dialog.showErrorBox("Photo Studio Next", `The app window failed to load (${code}: ${desc}).`);
  });
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl && !app.isPackaged) {
    win.loadURL(devUrl);
  } else {
    win.loadURL("app://bundle/index.html");
  }
}

app.whenReady().then(async () => {
  await loadGrants();

  const distDir = path.join(__dirname, "../dist");
  protocol.handle("app", async (request) => {
    const { pathname } = new URL(request.url);
    const target = path.normalize(path.join(distDir, decodeURIComponent(pathname)));
    if (!target.startsWith(distDir)) return new Response("Not found", { status: 404 });
    const res = await net.fetch(pathToFileURL(target).toString());
    const headers = new Headers(res.headers);
    if (target.endsWith(".html")) headers.set("Content-Security-Policy", CSP);
    return new Response(res.body, { status: res.status, headers });
  });

  // ---- dialogs (each pick grants access to what was picked) ----
  ipcMain.handle("dialog:pickFolder", async (_e, title?: string) => {
    const r = await dialog.showOpenDialog({ title, properties: ["openDirectory", "createDirectory"] });
    if (r.canceled || !r.filePaths[0]) return null;
    await grant(r.filePaths[0]);
    return r.filePaths[0];
  });
  ipcMain.handle("dialog:pickFiles", async (_e, kind: "model" | "image") => {
    const filters =
      kind === "model"
        ? [{ name: "3D models", extensions: ["3mf", "stl", "obj", "glb", "gltf", "ply"] }]
        : [{ name: "Images", extensions: ["jpg", "jpeg", "png", "webp", "bmp", "gif"] }];
    const r = await dialog.showOpenDialog({ properties: ["openFile", "multiSelections"], filters });
    if (r.canceled) return [];
    for (const f of r.filePaths) await grant(f);
    return r.filePaths;
  });

  // ---- scoped file system ----
  ipcMain.handle("fs:listModels", (_e, dir: string) => listByExt(dir, MODEL_EXT));
  ipcMain.handle("fs:listImages", (_e, dir: string) => listByExt(dir, IMAGE_EXT));
  ipcMain.handle("fs:readFile", async (_e, p: string) => {
    assertAllowed(p);
    return fs.readFile(p);
  });
  ipcMain.handle("fs:writeFile", async (_e, p: string, data: Uint8Array) => {
    assertAllowed(p);
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, Buffer.from(data));
    return (await fs.stat(p)).size;
  });
  ipcMain.handle("fs:exists", async (_e, p: string) => {
    if (!isAllowed(p)) return false;
    return existsSync(p);
  });
  ipcMain.handle("fs:isGranted", (_e, p: string) => isAllowed(p) && existsSync(p));
  // Output folders may not exist yet; they're created on first write.
  ipcMain.handle("fs:canWrite", (_e, p: string) => isAllowed(p));
  ipcMain.handle("shell:showInFolder", (_e, p: string) => {
    assertAllowed(p);
    shell.showItemInFolder(p);
  });
  ipcMain.handle("shell:openFolder", (_e, p: string) => {
    assertAllowed(p);
    return shell.openPath(p);
  });

  // ---- preferences live in a JSON file in the user data folder ----
  ipcMain.handle("prefs:load", async () => {
    try {
      return JSON.parse(await fs.readFile(prefsFile(), "utf8"));
    } catch {
      return null;
    }
  });
  ipcMain.handle("prefs:save", async (_e, data: unknown) => {
    await fs.mkdir(path.dirname(prefsFile()), { recursive: true });
    const tmp = prefsFile() + ".tmp";
    await fs.writeFile(tmp, JSON.stringify(data, null, 2));
    await fs.rename(tmp, prefsFile());
  });

  if (!job) ipcMain.handle("job:get", () => null);
  ipcMain.on("app:dirty", (_e, dirty: boolean) => {
    unsavedPaint = !!dirty;
  });
  ipcMain.handle("app:version", () => app.getVersion());
  ipcMain.handle("app:checkForUpdates", () => checkForUpdatesManually());
  ipcMain.handle("app:installUpdate", () => installDownloadedUpdate());

  if (job) {
    await startJob(job);
    return;
  }
  createWindow();
  initAutoUpdater();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

async function expandInputs(j: Job) {
  const exts = j.kind === "render" ? MODEL_EXT : IMAGE_EXT;
  const files: string[] = [];
  for (const input of j.inputs) {
    const p = path.resolve(input);
    const st = await fs.stat(p).catch(() => null);
    if (!st) throw new CliError(`Not found: ${input}`);
    grantForThisRun(p);
    if (st.isDirectory()) files.push(...(await listByExt(p, exts)).map((f) => f.path));
    else if (exts.has(path.extname(p).toLowerCase())) files.push(p);
    else throw new CliError(`Not a supported ${j.kind === "render" ? "3D model" : "image"} file: ${input}`);
  }
  if (!files.length) throw new CliError("No supported files found in the given folders.");
  return files;
}

async function startJob(j: Job) {
  const finish = async (result: JobResult, code: number) => {
    const text = JSON.stringify(result, null, 2);
    process.stdout.write(text + "\n");
    if (j.out) await fs.writeFile(path.join(j.out, "photo-studio-result.json"), text).catch(() => {});
    app.exit(code);
  };
  try {
    if (j.kind !== "list") {
      j.inputs = await expandInputs(j);
      j.out = path.resolve(j.out!);
      await fs.mkdir(j.out, { recursive: true });
      grantForThisRun(j.out);
    }
  } catch (e) {
    return finish({ ok: false, files: [], failed: [], message: (e as Error).message }, 2);
  }
  ipcMain.handle("job:get", () => j);
  ipcMain.once("job:done", (_e, result: JobResult) => finish(result, result.ok ? 0 : 1));
  // A stuck render should not hang a script forever: 2 minutes per file.
  const limit = Math.max(1, j.inputs.length) * 120_000 + 60_000;
  setTimeout(() => finish({ ok: false, files: [], failed: [], message: "Timed out." }, 1), limit).unref();
  createWindow();
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
