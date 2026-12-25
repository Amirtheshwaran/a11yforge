/**
 * Saves a real scan of the test shop as the example that ships with the app.
 *
 *   pnpm build && pnpm fixture:dev   (in another terminal)
 *   pnpm demo:scan
 */
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runExploration } from "../packages/engine/dist/index.js";

const scans = fileURLToPath(new URL("../demo/scans", import.meta.url));
await rm(join(scans, "example"), { recursive: true, force: true });
const run = await runExploration({
  runId: "example",
  entryUrl: process.env["EXAMPLE_URL"] ?? "http://127.0.0.1:3002/",
  policy: { maxPages: 1 },
  runsDir: scans,
  allowPrivate: true,
  emit: ({ message }) => console.log(message),
});
if (run.state !== "COMPLETED") throw new Error(run.error ?? `The scan ended as ${run.state}.`);
console.log(`\nSaved ${run.findings.length} findings and ${run.screenshots.length} pictures in ${join(scans, "example")}`);
