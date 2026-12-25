import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findInFolder } from "../source/connect.js";
import { openTestSite, pageOf, type TestPage, type TestSite } from "./test-support.js";

/** All the way round: scan a site, write the fixes into its code, and scan the result. */

const FILES: Record<string, string> = {
  "index.html": pageOf(`
    <p class="hint">Prices include tax.</p>
    <div class="card"><h2>Ceramic mug</h2><img class="photo" src="/mug.svg" width="120" height="90">
      <button type="button" class="quantity-decrease"></button> <span>1</span> <button type="button" class="quantity-increase"></button></div>
    <form><label>Your email</label> <input type="email" name="email">
      <button type="submit" class="send">Send</button></form>`, `<link rel="stylesheet" href="/css/site.css">`),
  "css/site.css": `.hint {\n  color: #aaa;\n}\n\n.quantity-decrease, .quantity-increase { width: 40px; height: 40px; }\n\n.send:focus { outline: none; }\n`,
};
const SVG: TestPage = { html: `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="90"><rect width="120" height="90" fill="teal"/></svg>`, headers: { "content-type": "image/svg+xml" } };
const served = (files: Record<string, string>): Record<string, string | TestPage> => ({
  "/": files["index.html"] ?? "", "/mug.svg": SVG, "/css/site.css": { html: files["css/site.css"] ?? "", headers: { "content-type": "text/css" } },
});

describe("a site whose code is known", () => {
  const sites: TestSite[] = [];
  let root = "";
  const open = async (files: Record<string, string>): Promise<TestSite> => {
    const site = await openTestSite(served(files));
    sites.push(site);
    return site;
  };
  before(async () => {
    root = await mkdtemp(join(tmpdir(), "a11yforge-loop-"));
    await mkdir(join(root, "css"));
    for (const [name, text] of Object.entries(FILES)) await writeFile(join(root, name), text);
  });
  after(async () => {
    await Promise.all(sites.map((site) => site.close()));
    await rm(root, { recursive: true, force: true });
  });

  it("has no problems left once the patch is applied", async () => {
    const run = await (await open(FILES)).scan("/");
    const problems = (found: typeof run): string[] => found.findings.map(({ problem }) => problem).sort();
    assert.deepEqual(problems(run), ["button-name", "color-contrast", "focus-not-visible", "image-alt", "label"]);

    const report = await findInFolder(run, root);
    assert.deepEqual(report.problems.map(({ problem, places, missing }) => [problem, places.filter(({ changed }) => changed !== null).length, missing]).sort(),
      [["button-name", 2, 0], ["color-contrast", 1, 0], ["focus-not-visible", 1, 0], ["image-alt", 1, 0], ["label", 2, 0]]);
    await writeFile(join(root, "fixes.patch"), report.patch);
    execFileSync("git", ["apply", "fixes.patch"], { cwd: root });

    const fixed = Object.fromEntries(await Promise.all(Object.keys(FILES).map(async (name) => [name, await readFile(join(root, name), "utf8")] as const)));
    assert.deepEqual(problems(await (await open(fixed)).scan("/")), []);
  });
});
