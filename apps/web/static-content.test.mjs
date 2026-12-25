import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Static-content regression scan (data-integration contract).
 *
 * Live production routes must never ship hardcoded product values: every
 * finding, count, URL, status, screenshot, diff, and token on a live page
 * comes from the backend. This scan fails on literals that can only be
 * static placeholders. The only exception are input `placeholder="..."`
 * attributes (UX hints, never rendered data).
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SCAN_TARGETS = ["app", "components", "lib"];

const FORBIDDEN = [
  /example\.com/,
  /github\.com\/owner/,
  /abc1234/,
  /sk-ant-/,
  /lorem/i,
  /src\/components\/Dialog/,
  /\/settings/,
  /\b\d+ (issues found|pages tested)\b/,
  /\bTODO\b/,
  /\bFIXME\b/,
  /ATELIER NOIR|FORM & FIELD|Precision Forms & Monoliths/,
  /createPreview\s*\(/,
  /illustrative website|simulated webpage/i,
  /Confidence Score:|AST Search Terms:/,
];

async function collect(path, out) {
  const info = await stat(path);
  if (!info.isDirectory()) {
    out.push(path);
    return;
  }
  for (const entry of await readdir(path)) {
    const full = join(path, entry);
    if (full.endsWith(".tsx") || full.endsWith(".ts")) {
      const child = await stat(full);
      if (child.isDirectory()) await collect(full, out);
      else out.push(full);
    } else {
      const child = await stat(full).catch(() => null);
      if (child !== null && child.isDirectory()) await collect(full, out);
    }
  }
}

describe("static content scan", () => {
  it("no hardcoded product values in live frontend sources", async () => {
    const files = [];
    for (const target of SCAN_TARGETS) {
      await collect(join(HERE, target), files);
    }
    assert.ok(files.length > 0, "expected frontend sources to scan");
    const hits = [];
    for (const file of files) {
      const raw = await readFile(file, "utf8");
      // Input hints are UX copy, not rendered data — exclude them.
      const scrubbed = raw.replace(/placeholder="[^"]*"/g, 'placeholder=""');
      for (const pattern of FORBIDDEN) {
        if (pattern.test(scrubbed)) hits.push(`${file}: ${pattern}`);
      }
    }
    assert.deepEqual(hits, [], `static placeholders in live UI:\n${hits.join("\n")}`);
  });
});

describe("names for screen readers", () => {
  it("are only given to elements that can have one", async () => {
    const files = [];
    for (const target of SCAN_TARGETS) await collect(join(HERE, target), files);
    const wrong = [];
    for (const file of files) {
      const source = await readFile(file, "utf8");
      // Without a role, a name on one of these is often not read out.
      for (const [tag] of source.matchAll(/<(?:pre|div|span|p)\s(?:=>|[^>])*>/g)) if (/\saria-label(?:ledby)?=/.test(tag) && !/\srole=/.test(tag)) wrong.push(`${file}: ${tag}`);
    }
    assert.deepEqual(wrong, []);
  });
});

describe("buttons", () => {
  it("keep the keyboard focus while they are busy", async () => {
    const files = [];
    for (const target of SCAN_TARGETS) await collect(join(HERE, target), files);
    const wrong = [];
    // A button that is disabled while it has the focus drops the reader back to the top of the page.
    for (const file of files) if (/\sdisabled=/.test(await readFile(file, "utf8"))) wrong.push(file);
    assert.deepEqual(wrong, [], "use aria-disabled, and do nothing when it is pressed");
  });
});
