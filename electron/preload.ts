import { contextBridge, ipcRenderer } from "electron";

type FileEntry = { path: string; name: string; size: number; mtimeMs: number };

const api = {
  pickFolder: (title?: string): Promise<string | null> => ipcRenderer.invoke("dialog:pickFolder", title),
  pickFiles: (kind: "model" | "image"): Promise<string[]> => ipcRenderer.invoke("dialog:pickFiles", kind),
  listModels: (dir: string): Promise<FileEntry[]> => ipcRenderer.invoke("fs:listModels", dir),
  listImages: (dir: string): Promise<FileEntry[]> => ipcRenderer.invoke("fs:listImages", dir),
  readFile: (p: string): Promise<Uint8Array> => ipcRenderer.invoke("fs:readFile", p),
  writeFile: (p: string, data: Uint8Array): Promise<number> => ipcRenderer.invoke("fs:writeFile", p, data),
  exists: (p: string): Promise<boolean> => ipcRenderer.invoke("fs:exists", p),
  isGranted: (p: string): Promise<boolean> => ipcRenderer.invoke("fs:isGranted", p),
  canWrite: (p: string): Promise<boolean> => ipcRenderer.invoke("fs:canWrite", p),
  showInFolder: (p: string) => ipcRenderer.invoke("shell:showInFolder", p),
  openFolder: (p: string) => ipcRenderer.invoke("shell:openFolder", p),
  loadPrefs: () => ipcRenderer.invoke("prefs:load"),
  savePrefs: (data: unknown) => ipcRenderer.invoke("prefs:save", data),
  getJob: (): Promise<import("./cli").Job | null> => ipcRenderer.invoke("job:get"),
  jobDone: (result: import("./cli").JobResult) => ipcRenderer.send("job:done", result),
  setDirty: (dirty: boolean) => ipcRenderer.send("app:dirty", dirty),
  version: (): Promise<string> => ipcRenderer.invoke("app:version"),
  checkForUpdates: () => ipcRenderer.invoke("app:checkForUpdates"),
  installUpdate: () => ipcRenderer.invoke("app:installUpdate"),
  onUpdateStatus: (cb: (s: unknown) => void) => {
    const l = (_e: unknown, s: unknown) => cb(s);
    ipcRenderer.on("update-status", l);
    return () => {
      ipcRenderer.removeListener("update-status", l);
    };
  },
};

export type DesktopApi = typeof api;
contextBridge.exposeInMainWorld("desktop", api);
