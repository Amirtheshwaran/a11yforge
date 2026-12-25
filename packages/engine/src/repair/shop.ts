import { execFile } from "node:child_process";
import { copyFile, cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, sep } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { Browser } from "playwright";
import { REPAIR_CHECKS, type RepairCheck, type RepairCheckId, type RepairProposal, type RepairTry, type Walk } from "@a11yforge/shared";
import { openBrowser } from "../browser.js";
import { findWorkspaceRoot } from "../scanner/workspace.js";
import { readSourceFiles } from "../source/files.js";
import { locateProblems } from "../source/locate.js";
import { applyEdits, RefusedChange } from "./apply.js";
import { countProblems, resultOf, UseError, walkDialog, type DialogWalk } from "./walk.js";

/**
 * The practice shop: a small website that is broken on purpose, so that the
 * changes of a model can be tried on real code. Every change gets a copy of its
 * own, which is built like any website and used in a real browser. The shop
 * itself is never changed.
 */

const ROOT = findWorkspaceRoot();
const SHOP = join(ROOT, "fixtures", "broken-shop");
const PARTS = ["src", "public", "index.html", "package.json", "vite.config.ts", "tsconfig.json"];
const MAX_OUTPUT = 2000;

export interface PracticeShop {
  /** The shop as it is. */
  before: DialogWalk & { url: string; rules: Record<string, number> };
  /** The files that have the dialog in them. */
  code: ReadonlyMap<string, string>;
  tryChange: (proposal: RepairProposal, options?: { picture?: string; onProgress?: (state: RepairTry) => void }) => Promise<RepairTry>;
  close: () => Promise<void>;
}

async function copyShop(to: string): Promise<string> {
  const folder = join(to, "fixtures", "broken-shop");
  await mkdir(folder, { recursive: true });
  await Promise.all([
    ...PARTS.map((part) => cp(join(SHOP, part), join(folder, part), { recursive: true })),
    // The settings of the shop build on those of the whole project, two folders up.
    copyFile(join(ROOT, "tsconfig.base.json"), join(to, "tsconfig.base.json")),
    // On Windows, other kinds of links need special rights.
    symlink(join(SHOP, "node_modules"), join(folder, "node_modules"), "junction"),
  ]);
  return folder;
}

/** Runs one of the shop's own tools. What it says is kept, but not where the files are on this computer. */
function run(folder: string, tool: string, args: string[]): Promise<{ ok: boolean; output: string; ms: number }> {
  const startedAt = Date.now();
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1" };
  for (const secret of ["MODEL_API_KEY", "A11YFORGE_RUN_PASSCODE", "FORCE_COLOR"]) delete env[secret];
  return new Promise((done) => {
    execFile(process.execPath, [join(folder, "node_modules", tool), ...args], { cwd: folder, env, timeout: 120_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      const said = stripVTControlCharacters(`${stdout}\n${stderr}`).split("\n").filter((line) => !/^\s+at /.test(line)).join("\n")
        .replaceAll(`${folder}${sep}`, "").replaceAll(folder, "").replaceAll(`${ROOT}${sep}`, "").trim();
      done({ ok: error === null, output: error?.killed === true ? "It took too long." : said.slice(0, MAX_OUTPUT), ms: Date.now() - startedAt });
    });
  });
}

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" };

/** Serves a built shop, on this computer only. */
async function serve(folder: string): Promise<{ url: string; stop: () => Promise<void> }> {
  const files = new Map<string, { type: string; body: Buffer }>();
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set(path.slice(folder.length).split(sep).join("/"), { type: TYPES[extname(path)] ?? "application/octet-stream", body: await readFile(path) });
  }
  const server = createServer(({ url = "/" }, response) => {
    const file = files.get(url === "/" ? "/index.html" : url.split("?")[0] ?? "");
    response.writeHead(file === undefined ? 404 : 200, { "content-type": file?.type ?? "text/plain" }).end(file?.body);
  });
  await new Promise<void>((done, fail) => { server.once("error", fail).listen(0, "127.0.0.1", done); });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    stop: () => new Promise((done) => { server.close(() => done()); server.closeAllConnections(); }),
  };
}

/** The same scan-to-code matching that A11yForge uses for every website. */
async function codeOf({ dialog, walk }: DialogWalk, url: string): Promise<Map<string, string>> {
  const { files } = await readSourceFiles(SHOP);
  const { problems } = locateProblems(files, [{ problem: "dialog", pageUrl: url, edits: [], elements: [{ html: dialog.html, around: dialog.around }] }]);
  const found = new Set(problems.flatMap(({ places }) => places.filter(({ sure }) => sure).map(({ file }) => file)));
  if (found.size === 0) throw new Error(`The code of ${walk.dialog} was not found.`);
  return new Map([...files].filter(([file]) => found.has(file)));
}

const plural = (count: number): string => `${count} ${count === 1 ? "problem" : "problems"}`;

export function compareRules(before: Record<string, number>, now: Record<string, number>): Pick<RepairCheck, "result" | "detail"> {
  const different = [...new Set([...Object.keys(before), ...Object.keys(now)])].sort().filter((rule) => before[rule] !== now[rule]);
  if (different.length > 0) return { result: "failed", detail: different.map((rule) => `${rule}: ${plural(now[rule] ?? 0)} instead of ${before[rule] ?? 0}.`).join("\n") };
  const total = Object.values(now).reduce((sum, count) => sum + count, 0);
  return { result: "passed", detail: total === 0 ? "They find no problems, like before." : `They find the same ${plural(total)} as before: ${Object.keys(now).join(", ")}.` };
}

export const builtIn = (ms: number): string => `Vite built the shop in ${ms} ms.`;
export const COMPILES = "TypeScript found no errors.";

export async function openShop(picture?: string): Promise<PracticeShop> {
  const work = await realpath(await mkdtemp(join(tmpdir(), "a11yforge-shop-")));
  let browser: Browser | null = null;
  const close = async (): Promise<void> => {
    await browser?.close();
    await rm(work, { recursive: true, force: true });
  };
  try {
    const opened = browser = await openBrowser();
    const folder = await copyShop(join(work, "before"));
    const built = await run(folder, "vite/bin/vite.js", ["build"]);
    if (!built.ok) throw new Error(`The practice shop cannot be built. ${built.output}`);
    const site = await serve(join(folder, "dist"));
    const before = await Promise.all([walkDialog(opened, site.url, { key: "Tab", presses: 10, ...(picture === undefined ? {} : { picture }) }), countProblems(opened, site.url)])
      .then(([walked, rules]) => ({ ...walked, rules, url: site.url })).finally(site.stop);
    const code = await codeOf(before, site.url);
    let tried = 0;

    const tryChange: PracticeShop["tryChange"] = async (proposal, options = {}) => {
      const state: RepairTry = { summary: proposal.summary, risks: proposal.risks, diff: null, refused: null, checks: REPAIR_CHECKS.map((id) => ({ id, result: "not-run", detail: null })), walk: null };
      const report = (): void => options.onProgress?.(structuredClone(state));
      const say = (id: RepairCheckId, { result, detail }: Pick<RepairCheck, "result" | "detail">): void => {
        state.checks = state.checks.map((check) => (check.id === id ? { id, result, detail } : check));
        report();
      };
      let changed: ReturnType<typeof applyEdits>;
      try {
        changed = applyEdits(code, proposal.edits);
      } catch (error) {
        if (!(error instanceof RefusedChange)) throw error;
        state.refused = error.message;
        report();
        return state;
      }
      state.diff = changed.diff;
      report();
      tried += 1;
      const copy = await copyShop(join(work, `try-${tried}`));
      for (const [file, text] of changed.files) await writeFile(join(copy, file), text);

      // A change that the compiler refuses is still tried, so that the next one keeps what works.
      const compiled = run(copy, "typescript/bin/tsc", ["--noEmit"]).then(({ ok, output }) => say("compiles", { result: ok ? "passed" : "failed", detail: ok ? COMPILES : output }));
      const { ok, output, ms } = await run(copy, "vite/bin/vite.js", ["build"]);
      say("builds", { result: ok ? "passed" : "failed", detail: ok ? builtIn(ms) : output });
      if (ok) {
        const changedSite = await serve(join(copy, "dist"));
        const walked = async (id: "keyboard" | "backwards", key: string, presses: number, path?: string): Promise<Walk | null> => {
          try {
            const { walk } = await walkDialog(opened, changedSite.url, { key, presses, ...(path === undefined ? {} : { picture: path }) });
            if (id === "keyboard") state.walk = walk;
            say(id, resultOf(walk));
            return walk;
          } catch (error) {
            if (!(error instanceof UseError)) throw error;
            say(id, { result: "failed", detail: error.message });
            return null;
          }
        };
        await Promise.all([
          walked("keyboard", "Tab", 10, options.picture),
          walked("backwards", "Shift+Tab", 3),
          countProblems(opened, changedSite.url).then((now) => say("rules", compareRules(before.rules, now)), (error: unknown) => {
            if (!(error instanceof UseError)) throw error;
            say("rules", { result: "failed", detail: error.message });
          }),
        ]).finally(changedSite.stop);
      }
      await compiled;
      return state;
    };
    return { before, code, tryChange, close };
  } catch (error) {
    await close();
    throw error;
  }
}
