import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openTestSite, pageOf, type TestSite } from "./explore/test-support.js";

const PAGE = pageOf(`<h2>Ceramic mug</h2> <button type="button" class="add-to-cart" style="width: 40px; height: 40px"></button>`);

describe("the command line", () => {
  let site: TestSite;
  let folder = "";
  const run = (...args: string[]): Promise<{ code: number; output: string }> => new Promise((done) => {
    execFile(process.execPath, [fileURLToPath(new URL("./explore-cli.js", import.meta.url)), ...args], { env: { ...process.env, A11YFORGE_RUNS_DIR: join(folder, "runs") }, timeout: 60_000 }, (error, stdout, stderr) => {
      done({ code: error === null ? 0 : Number(error.code ?? 1), output: `${stdout}${stderr}` });
    });
  });
  before(async () => {
    site = await openTestSite({
      "/": PAGE,
      "/first": pageOf('<a href="/second">Second</a> <a href="/gone">Gone</a>'),
      "/second": pageOf('<button type="button">Buy now</button>'),
    });
    folder = await mkdtemp(join(tmpdir(), "a11yforge-cli-"));
    await writeFile(join(folder, "index.html"), PAGE);
  });
  after(async () => {
    await site.close();
    await rm(folder, { recursive: true, force: true });
  });

  it("says how to use it", async () => {
    const { code, output } = await run();
    assert.equal(code, 2);
    assert.match(output, /--url https:\/\/example\.com/);
    assert.match(output, /--source/);
  });

  it("lists the problems, where they are in the code, and writes the patch", async () => {
    const { code, output } = await run("--url", `${site.origin}/`, "--allow-private", "--source", folder);
    assert.equal(code, 0, output);
    assert.match(output, /A button has no name.*fix tested, it works/i);
    assert.match(output, /index\.html:\d+/);
    assert.match(output, /"Add to cart"/, "a guess is shown, so it can be checked");
    const [runId = ""] = await readdir(join(folder, "runs"));
    const patch = join(folder, "runs", runId, "fixes.patch");
    assert.ok(output.includes(patch), "says where the patch is");
    assert.match(await readFile(patch, "utf8"), /aria-label="Add to cart"/);
  });

  it("can fail a build", async () => {
    assert.equal((await run("--url", `${site.origin}/`, "--allow-private", "--strict")).code, 1);
  });

  it("says which page something could not be checked on, and nothing twice", async () => {
    const { output } = await run("--url", `${site.origin}/first`, "--allow-private");
    assert.match(output, new RegExp(`- 1 button was not pressed, because it may do something for real: "Buy now".*\\n +${site.origin}/second\\n`), output);
    assert.match(output, new RegExp(`- There is no page at ${site.origin}/gone \\(error 404\\)\\.\\n(?! +http)`), output);
  });

  it("says how to check a site on this computer", async () => {
    const { code, output } = await run("--url", `${site.origin}/`);
    assert.equal(code, 1);
    assert.match(output, /127\.0\.0\.1 is not on the public internet/);
    assert.match(output, /--allow-private/);
    assert.equal(output.match(/not on the public internet/g)?.length, 1, output);
  });

  it("says when there is no code to read", async () => {
    const { code, output } = await run("--url", `${site.origin}/`, "--allow-private", "--source", join(folder, "nothing-here"));
    assert.equal(code, 2);
    assert.match(output, /nothing-here is not a folder/);
    assert.doesNotMatch(output, /Opening/, "found out before the scan");
  });
});
