import { after, before, describe, it } from "node:test";
import { createServer } from "node:http";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openTestSite, pageOf, type TestSite } from "./explore/test-support.js";

const PAGE = pageOf(`<h2>Ceramic mug</h2> <button type="button" class="add-to-cart" style="width: 40px; height: 40px"></button>`);

const ADVICE = (next: string): string => `<!doctype html><html lang="en"><head><title>Shop</title></head><body><h1>Shop</h1><a href="${next}">Next</a></body></html>`;

describe("the command line", () => {
  let site: TestSite;
  let folder = "";
  const run = (...args: string[]): Promise<{ code: number; output: string }> => new Promise((done) => {
    execFile(process.execPath, [fileURLToPath(new URL("./explore-cli.js", import.meta.url)), ...args], { env: { ...process.env, INIT_CWD: folder, A11YFORGE_RUNS_DIR: join(folder, "runs") }, timeout: 60_000 }, (error, stdout, stderr) => {
      done({ code: error === null ? 0 : Number(error.code ?? 1), output: `${stdout}${stderr}` });
    });
  });
  before(async () => {
    site = await openTestSite({
      "/": PAGE,
      "/first": pageOf('<a href="/second">Second</a> <a href="/gone">Gone</a>'),
      "/advice": ADVICE("/more"),
      "/more": ADVICE("/advice"),
      "/second": pageOf('<button type="button">Buy now</button>'),
    });
    folder = await mkdtemp(join(tmpdir(), "a11yforge-cli-"));
    await mkdir(join(folder, "shop"));
    await writeFile(join(folder, "shop", "index.html"), PAGE);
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
    // pnpm runs this somewhere else, and says in INIT_CWD where it was started.
    const { code, output } = await run("--url", `${site.origin}/`, "--allow-private", "--source", "./shop");
    assert.equal(code, 0, output);
    assert.match(output, /1 page checked\. 1 problem, and a fix that works\.\n/);
    assert.match(output, /1\. A button has no name\n +Fix tested\. It works\.\n/);
    assert.match(output, /index\.html:\d+/);
    assert.match(output, /"Add to cart"/, "a guess is shown, so it can be checked");
    const [runId = ""] = await readdir(join(folder, "runs"));
    const patch = join(folder, "runs", runId, "fixes.patch");
    assert.ok(output.includes(patch), "says where the patch is");
    assert.match(await readFile(patch, "utf8"), /aria-label="Add to cart"/);
  });

  it("says the same as the app: advice is no failure, and what is on two pages is one thing", async () => {
    const { code, output } = await run("--url", `${site.origin}/advice`, "--allow-private", "--strict");
    assert.equal(code, 0, "advice does not stop a build");
    assert.match(output, /\n2 pages checked\. No WCAG failures found\. 2 things could be better\.\n/);
    assert.match(output, new RegExp(`2 pages or embedded parts do not mark their main part \\(good practice, not required by WCAG\\)\\n.*\\n +${site.origin}/advice\\n +${site.origin}/more\\n`));
  });

  it("can fail a build", async () => {
    // Typed without http://, the way people write an address.
    const { code, output } = await run("--url", site.origin.replace("http://", ""), "--allow-private", "--strict");
    assert.match(output, /1 problem, and a fix that works/);
    assert.equal(code, 1);
  });

  it("ends with an error when nothing could be checked, and says why once", async () => {
    const unused = createServer();
    await new Promise<void>((resolve) => unused.listen(0, "127.0.0.1", resolve));
    const { port } = unused.address() as { port: number };
    await new Promise((resolve) => unused.close(resolve));
    const { code, output } = await run("--url", `http://127.0.0.1:${port}/`, "--allow-private");
    assert.equal(code, 1, "a build must not go on as if all was well");
    assert.equal(output.split("Nothing answers at").length - 1, 1, output);
    assert.match(output, /This site could not be checked\./);
    assert.doesNotMatch(output, /0 pages|What this cannot tell you/);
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
    for (const source of [join(folder, "nothing-here"), "code/nothing-here"]) {
      const { code, output } = await run("--url", `${site.origin}/`, "--allow-private", "--source", source);
      assert.equal(code, 2);
      assert.match(output, /nothing-here is not a folder/);
      assert.doesNotMatch(output, /Opening/, "found out before the scan");
    }
  });
});
