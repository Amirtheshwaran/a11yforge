import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readSourceFiles } from "./files.js";

describe("reading the source of a website", () => {
  let root = "";
  const write = async (entries: Record<string, string>): Promise<void> => {
    for (const [name, text] of Object.entries(entries)) {
      await mkdir(dirname(join(root, name)), { recursive: true });
      await writeFile(join(root, name), text);
    }
  };
  const names = async (limits = {}): Promise<string[]> => [...(await readSourceFiles(root, limits)).files.keys()].sort();

  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "a11yforge-files-")); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it("reads what a page is made of, and nothing else", async () => {
    await write({
      "index.html": "<p>", "src/App.tsx": "<p>", "src/app.css": "p {}", "views/home.erb": "<p>", "site/_layouts/default.html": "<p>",
      "posts/first.md": "text", "README.md": "text", "package.json": "{}", ".env": "KEY=1", "src/App.test.tsx": "<p>", "data.json": "{}", "logo.svg": "<svg>", "src/types.d.ts": "x", "src/app.min.css": "p {}",
    });
    assert.deepEqual(await names(), ["index.html", "posts/first.md", "site/_layouts/default.html", "src/App.test.tsx", "src/App.tsx", "src/app.css", "views/home.erb"]);
  });

  it("leaves out what was installed or built", async () => {
    await write({ "node_modules/a/index.js": "<p>", "dist/index.html": "<p>", ".next/a.js": "<p>", "vendor/a.css": "p {}", ".git/a.html": "<p>", "app/a.min.js": "<p>", "app/a.html": "<p>" });
    assert.deepEqual(await names(), ["app/a.html"]);
  });

  it("leaves out names that could pass for more than one line in a patch", async () => {
    await write({ "a.html": "<p>", "b\n+++ c.html": "<p>", "d\te.html": "<p>", "f g.html": "<p>" });
    assert.deepEqual(await names(), ["a.html", "f g.html"]);
  });

  it("never follows a link out of the folder", async () => {
    const outside = await mkdtemp(join(tmpdir(), "a11yforge-outside-"));
    try {
      await writeFile(join(outside, "secret.html"), "<p>secret");
      await symlink(join(outside, "secret.html"), join(root, "linked.html"));
      await symlink(outside, join(root, "folder"));
      await write({ "index.html": "<p>" });
      assert.deepEqual(await names(), ["index.html"]);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("stops at its limits, and says that it did", async () => {
    await write({ "a.html": "<p>".repeat(10), "b.html": "<p>".repeat(1000), "c.html": "<p>".repeat(10) });
    const { files, complete } = await readSourceFiles(root, { fileBytes: 100 });
    assert.deepEqual([[...files.keys()], complete], [["a.html", "c.html"], false]);
    assert.equal((await readSourceFiles(root, { totalBytes: 50 })).complete, false);
    assert.equal((await readSourceFiles(root, { files: 1 })).files.size, 1);
    assert.equal((await readSourceFiles(root)).complete, true);
  });
});
