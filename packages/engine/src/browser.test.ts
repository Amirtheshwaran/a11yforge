import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("starting the browser", () => {
  it("says how to install it when it is missing, and not where it was looked for", () => {
    const empty = mkdtempSync(join(tmpdir(), "a11yforge-test-"));
    try {
      const script = `import { openBrowser } from ${JSON.stringify(new URL("./browser.js", import.meta.url).href)}; await openBrowser().catch((error) => console.log(error.name + ": " + error.message));`;
      const said = execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: empty } });
      assert.equal(said.trim(), "MissingBrowserError: The browser that A11yForge works with is not installed yet. Run this once in the A11yForge folder, and try again: pnpm --filter @a11yforge/engine exec playwright install chromium");
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});
