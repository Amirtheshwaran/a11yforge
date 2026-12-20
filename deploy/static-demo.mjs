/**
 * Builds the GitHub Pages copy of the site into apps/web/out.
 *
 *   pnpm build && pnpm demo:site
 *
 * It plays the recorded repair and nothing else. The run is read through the
 * real API and saved as plain files, so the page shows the same data a server
 * would send.
 */
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const web = join(root, "apps/web");
const out = join(web, "out");
const basePath = process.env["DEMO_BASE_PATH"] ?? "/a11yforge";

// Build from a copy, because a static export cannot contain the pages that need the API.
const copy = join(root, "apps/web-static");
const skipped = new Set(["node_modules", ".next", "out"]);
const needApi = ["app/explore", "app/connect"];

await rm(copy, { recursive: true, force: true });
try {
  await cp(web, copy, { recursive: true, filter: (path) => !skipped.has(basename(path)) });
  for (const page of needApi) await rm(join(copy, page), { recursive: true });
  await symlink(join(web, "node_modules"), join(copy, "node_modules"), "junction");
  const build = spawnSync(process.execPath, [join(copy, "node_modules/next/dist/bin/next"), "build"], {
    cwd: copy,
    stdio: "inherit",
    env: {
      ...process.env,
      NEXT_PUBLIC_STATIC_DEMO: "1",
      NEXT_PUBLIC_BASE_PATH: basePath,
      NEXT_PUBLIC_API_URL: `${basePath}/api`,
    },
  });
  if (build.status !== 0) throw new Error("The static build failed.");
  await rm(out, { recursive: true, force: true });
  await rename(join(copy, "out"), out);
} finally {
  await rm(copy, { recursive: true, force: true });
}

// With an empty data folder the API falls back to the run committed in demo/.
const emptyData = await mkdtemp(join(tmpdir(), "a11yforge-demo-"));
process.env["A11YFORGE_DATA_DIR"] = emptyData;
const { buildServer } = await import("../apps/api/dist/index.js");
const api = buildServer({ logger: false });

async function read(path) {
  const response = await api.inject(path);
  if (response.statusCode !== 200) throw new Error(`${path} answered ${response.statusCode}: ${response.body}`);
  return response;
}

async function save(path, content) {
  const file = join(out, "api", path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
}

const runs = await read("/runs");
await save("runs.json", runs.body);
for (const id of ["demo", ...runs.json().runs.map((run) => run.runId)]) {
  const run = await read(`/runs/${id}`);
  await save(`runs/${id}.json`, run.body);
  for (const path of new Set(run.body.match(/\/runs\/[^/"]+\/artifacts\/[^"]+/g))) {
    await save(decodeURIComponent(path), (await read(path)).rawPayload);
  }
}

await api.close();
await rm(emptyData, { recursive: true, force: true });
console.log(`Static demo ready in ${out}`);
