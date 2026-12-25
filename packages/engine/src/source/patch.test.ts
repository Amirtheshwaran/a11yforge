import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unifiedDiff } from "./patch.js";

describe("a patch", () => {
  it("works in the folder of the site, also when that is a part of a bigger repository", async () => {
    const top = await mkdtemp(join(tmpdir(), "a11yforge-patch-"));
    try {
      execFileSync("git", ["init", "--quiet", top]);
      const site = join(top, "apps", "site");
      await mkdir(join(site, "pages"), { recursive: true });
      const files = ["index.html", "pages/über uns.html"];
      const before = "<p>one</p>\n<p>two</p>\n<p>three</p>\n";
      for (const file of files) await writeFile(join(site, file), before);
      const start = before.indexOf("two");
      const patch = files.map((file) => unifiedDiff(file, before, [{ start, end: start + 3, text: "2" }])).join("");
      execFileSync("git", ["apply", "-"], { cwd: site, input: patch });
      for (const file of files) assert.equal(await readFile(join(site, file), "utf8"), before.replace("two", "2"), file);
    } finally {
      await rm(top, { recursive: true, force: true });
    }
  });
});
