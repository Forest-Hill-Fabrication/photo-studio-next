import type { DesktopApi } from "../../electron/preload";

declare global {
  interface Window {
    desktop?: DesktopApi;
  }
}

export function desktop(): DesktopApi {
  if (!window.desktop) throw new Error("This page must run inside the Photo Studio Next desktop app.");
  return window.desktop;
}

export const sepOf = (p: string) => (p.includes("\\") ? "\\" : "/");
export const joinPath = (dir: string, ...parts: string[]) => {
  const sep = sepOf(dir);
  return [dir.replace(/[\\/]+$/, ""), ...parts].join(sep);
};
export const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;
export const stem = (p: string) => baseName(p).replace(/\.[^.]+$/, "");
export const safeFileName = (s: string) => s.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "_").replace(/\s+/g, " ").trim() || "untitled";

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
