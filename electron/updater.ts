import { app, BrowserWindow, dialog } from "electron";
import { autoUpdater } from "electron-updater";

export type UpdateStatus = {
  state: "idle" | "checking" | "available" | "not-available" | "downloading" | "downloaded" | "error";
  message: string;
  version?: string;
  percent?: number;
};

function send(status: UpdateStatus) {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send("update-status", status);
}

// Unlike the old app, errors are reported as errors. A missing or private
// release feed shows up as "Update check failed" instead of "you're up to date".
function reportError(err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  const short = /404|not found|releases\.atom|no published versions/i.test(msg)
    ? "Update check failed: no published release was found on the update feed."
    : `Update check failed: ${msg.split("\n")[0]}`;
  send({ state: "error", message: short });
}

export function initAutoUpdater() {
  if (!app.isPackaged) return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = null;

  autoUpdater.on("checking-for-update", () => send({ state: "checking", message: "Checking for updates…" }));
  autoUpdater.on("update-available", (i) =>
    send({ state: "available", version: i.version, message: `Version ${i.version} found, downloading…` }),
  );
  autoUpdater.on("update-not-available", () => send({ state: "not-available", message: "You're on the latest version." }));
  autoUpdater.on("download-progress", (p) =>
    send({ state: "downloading", percent: p.percent, message: `Downloading update… ${Math.round(p.percent)}%` }),
  );
  autoUpdater.on("update-downloaded", async (i) => {
    send({ state: "downloaded", version: i.version, message: `Version ${i.version} is ready. Restart to install.` });
    const r = await dialog.showMessageBox({
      type: "info",
      title: "Update ready",
      message: `Photo Studio Next ${i.version} has been downloaded.`,
      buttons: ["Restart now", "Later"],
      defaultId: 0,
      cancelId: 1,
    });
    if (r.response === 0) autoUpdater.quitAndInstall(false, true);
  });
  autoUpdater.on("error", reportError);

  const check = () => autoUpdater.checkForUpdates().catch(reportError);
  setTimeout(check, 10_000);
  setInterval(check, 6 * 60 * 60 * 1000);
}

export function checkForUpdatesManually() {
  if (!app.isPackaged) {
    send({ state: "not-available", message: "Updates only apply to the installed app." });
    return;
  }
  autoUpdater.checkForUpdates().catch(reportError);
}

export function installDownloadedUpdate() {
  if (app.isPackaged) autoUpdater.quitAndInstall(false, true);
}
