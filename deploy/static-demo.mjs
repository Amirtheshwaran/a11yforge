/**
 * Builds the GitHub Pages copy of the site into apps/web/out.
 *
 *   pnpm build && pnpm demo:site
 *
 * It has the finished check of the practice shop and the recorded repair, but no
 * server, so it cannot check a site. What a server would answer is asked from
 * the real one and saved as plain files, so both show the same.
 */
import { spawnSync } from "node:child_process";
import { appendFile, cp, mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const web = join(root, "apps/web");
const out = join(web, "out");
const basePath = process.env["DEMO_BASE_PATH"] ?? "/a11yforge";

// Built from a copy, because this one has to know every address in advance.
const copy = join(root, "apps/web-static");
const skipped = new Set(["node_modules", ".next", "out"]);

await rm(copy, { recursive: true, force: true });
try {
  await cp(web, copy, { recursive: true, filter: (path) => !skipped.has(basename(path)) });
  await appendFile(join(copy, "app/explore/[runId]/page.tsx"), "\nexport const generateStaticParams = () => [{ runId: \"example\" }];\n");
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

// With an empty data folder the API only has what ships in demo/.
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

const copyPicture = async (path) => save(path, (await read(`/${path}`)).rawPayload);

const repair = await read("/runs/demo");
const { id, startedAt, state, before, tries } = repair.json();
await save("runs.json", JSON.stringify({ runs: [{ id, startedAt, state }] }));
for (const name of ["demo", id]) await save(`runs/${name}.json`, repair.body);
for (const walk of [before, ...tries.map((own) => own.walk)]) {
  if (walk?.picture != null) await copyPicture(`runs/${id}/artifacts/${walk.picture.file}`);
}

const scan = await read("/explorations/example");
const { screenshots, findings } = scan.json();
await save("explorations/example.json", scan.body);
await save("explorations/example/source.json", (await read("/explorations/example/source")).body);
for (const name of [...screenshots, ...findings.flatMap(({ fix }) => Object.values(fix?.images ?? {}))]) await copyPicture(`explorations/example/screenshots/${name}`);

await api.close();
await rm(emptyData, { recursive: true, force: true });
console.log(`Static demo ready in ${out}`);
