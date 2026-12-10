/**
 * Command mode, so scripts (or Claude running on this PC) can drive the app:
 *
 *   "Photo Studio Next.exe" --render <model file or folder>... --out <folder>
 *       [--look "<saved look>"] [--shots hero,front] [--all-shots]
 *       [--format jpeg|webp|png] [--size 2500] [--aspect 1:1]
 *       [--background white|transparent|#rrggbb]
 *
 *   "Photo Studio Next.exe" --photos <image file or folder>... --out <folder>
 *       [--keep-background] [--format ...] [--size ...] [--aspect ...]
 *       [--background ...]
 *
 *   "Photo Studio Next.exe" --list     (saved looks and shot names, as JSON)
 *
 * The window stays hidden. When done, a JSON summary is printed to stdout and
 * written to <out>/photo-studio-result.json, and the exit code is 0 when
 * everything worked, 1 when some files failed, 2 for bad arguments.
 */

export type Job = {
  kind: "render" | "photos" | "list";
  inputs: string[];
  out: string | null;
  look?: string;
  shots?: string[];
  allShots?: boolean;
  format?: "jpeg" | "webp" | "png";
  size?: number;
  aspect?: string;
  background?: string;
  keepBackground?: boolean;
};

export type JobResult = {
  ok: boolean;
  files: { file: string; bytes: number }[];
  failed: string[];
  message: string;
  looks?: string[];
  shots?: { name: string; enabled: boolean }[];
};

export class CliError extends Error {}

const ASPECTS = ["1:1", "4:5", "3:4", "2:3", "3:2", "16:9", "original"];

/** Returns null when the app was started normally (no command). */
export function parseArgs(argv: string[]): Job | null {
  // argv[0] is the exe; when run unpackaged, argv[1] is the app folder.
  const args = argv.slice(1).filter((a) => !a.startsWith("--no-sandbox") && !a.startsWith("--user-data-dir"));
  const kindFlag = args.find((a) => a === "--render" || a === "--photos" || a === "--list");
  if (!kindFlag) return null;
  const job: Job = { kind: kindFlag.slice(2) as Job["kind"], inputs: [], out: null };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const next = () => {
      const v = args[++i];
      if (v === undefined || v.startsWith("--")) throw new CliError(`${a} needs a value`);
      return v;
    };
    switch (a) {
      case "--render":
      case "--photos":
      case "--list":
        while (args[i + 1] !== undefined && !args[i + 1].startsWith("--")) job.inputs.push(args[++i]);
        break;
      case "--out": job.out = next(); break;
      case "--look": job.look = next(); break;
      case "--shots": job.shots = next().split(",").map((s) => s.trim()).filter(Boolean); break;
      case "--all-shots": job.allShots = true; break;
      case "--keep-background": job.keepBackground = true; break;
      case "--format": {
        const f = next().toLowerCase().replace("jpg", "jpeg");
        if (f !== "jpeg" && f !== "webp" && f !== "png") throw new CliError("--format must be jpeg, webp or png");
        job.format = f;
        break;
      }
      case "--size": {
        const n = parseInt(next(), 10);
        if (!(n >= 256 && n <= 8192)) throw new CliError("--size must be between 256 and 8192");
        job.size = n;
        break;
      }
      case "--aspect": {
        const v = next();
        if (!ASPECTS.includes(v)) throw new CliError(`--aspect must be one of ${ASPECTS.join(", ")}`);
        job.aspect = v;
        break;
      }
      case "--background": {
        const v = next().toLowerCase();
        if (!/^(white|transparent|#[0-9a-f]{6})$/.test(v)) throw new CliError("--background must be white, transparent or #rrggbb");
        job.background = v;
        break;
      }
      default:
        // ignore Chromium/Electron switches and the app path
        if (a.startsWith("--")) throw new CliError(`Unknown option ${a}`);
    }
  }
  if (job.kind !== "list") {
    if (!job.inputs.length) throw new CliError(`--${job.kind} needs at least one file or folder`);
    if (!job.out) throw new CliError("--out <folder> is required");
  }
  return job;
}
