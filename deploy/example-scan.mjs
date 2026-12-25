/**
 * Saves a real scan of the practice shop as the example that ships with the
 * app, and where its problems are in the public repository of this project.
 *
 *   pnpm build && pnpm shop   (in another terminal)
 *   pnpm demo:scan
 *
 * After a change to the shop, push it first. While it is on a branch, set
 * EXAMPLE_SOURCE to the address of that branch.
 */
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findInRepository, runExploration } from "../packages/engine/dist/index.js";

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

// The shop on GitHub has to be the one that was scanned, or the lines would be wrong.
const source = await findInRepository(run, process.env["EXAMPLE_SOURCE"] ?? "https://github.com/Amirtheshwaran/a11yforge");
const lost = source.problems.filter(({ places, missing }) => places.length === 0 || missing > 0 || places.some(({ file, sure }) => !sure || !file.startsWith("fixtures/broken-shop/")));
if (lost.length > 0) throw new Error(`Not found in the code of the practice shop: ${lost.map(({ problem }) => problem).join(", ")}`);
await writeFile(join(scans, "example", "source.json"), `${JSON.stringify(source, null, 2)}\n`);
console.log(`Found all of them in ${source.repository} at ${source.revision}`);
