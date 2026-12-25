import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

/** Everything that the server writes goes in here. */
export const dataDir = (): string => resolve(process.env["A11YFORGE_DATA_DIR"] || process.cwd());

/** One folder for each scan and each repair. */
export const runsDir = (): string => resolve(process.env["A11YFORGE_RUNS_DIR"] || join(dataDir(), ".a11yforge", "runs"));

/** The recorded repair and the example scan. They ship with the app, in a folder above the one that it was started in. */
export function bundledDir(name: "accepted-run" | "scans"): string | null {
  for (let dir = process.cwd(); ; dir = resolve(dir, "..")) {
    const candidate = join(dir, "demo", name);
    if (existsSync(candidate)) return candidate;
    if (resolve(dir, "..") === dir) return null;
  }
}
