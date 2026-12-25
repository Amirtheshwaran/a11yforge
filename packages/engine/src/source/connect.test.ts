import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ExplorationRunSchema, SourceReportSchema, type ExplorationRun } from "@a11yforge/shared";
import { compare, findInFolder, reportOn, wantedFrom } from "./connect.js";
import { repositoryAt } from "./repository.js";

const PAGE = "https://shop.test/";
const TIME = "2026-12-25T10:00:00.000Z";
const around = { text: "", before: "Quantity", after: "1", inside: [] };
const MINUS = `<button type="button" class="less">`;

/** A finished scan that found these problems. */
function runWith(findings: { problem: string; probeId?: string; fix?: object }[], probeResults: { probeId?: string; pageUrl?: string; evidence: { kind: string; data: object }[] }[] = []): ExplorationRun {
  return ExplorationRunSchema.parse({
    runId: "scan-1", target: { targetId: "t", entryUrl: PAGE, normalizedUrl: PAGE, origin: PAGE, createdAt: TIME, policy: {} }, state: "COMPLETED", stages: [], startedAt: TIME,
    findings: findings.map(({ fix, ...finding }, index) => ({
      findingId: `f${index}`, category: "automated-finding", title: "Title", whatHappened: "What", whyItMatters: "Why", pageUrl: PAGE, probeId: "page-axe-scan", ...finding,
      ...(fix === undefined ? {} : { fix: { status: "proven", summary: "Do this.", fixed: 1, total: 1, proof: ["The check passes now."], ...fix } }),
    })),
    probeResults: probeResults.map(({ evidence, ...result }) => ({
      probeId: "page-axe-scan", pageUrl: PAGE, targetId: "t", status: "failed", title: "Title", humanSummary: "Summary", startedAt: TIME, completedAt: TIME, ...result,
      evidence: evidence.map((each) => ({ summary: "Summary", ...each })),
    })),
  });
}
const named = { edits: [{ selector: "button", before: MINUS, after: `${MINUS.slice(0, -1)} aria-label="Less">`, around, words: { text: "Less", from: "its class name in the code (less)", guessed: true }, heard: null }] };

async function inFolder(entries: Record<string, string>, check: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "a11yforge-connect-"));
  try {
    for (const [name, text] of Object.entries(entries)) {
      await mkdir(dirname(join(root, name)), { recursive: true });
      await writeFile(join(root, name), text);
    }
    await check(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe("what is looked for in the source", () => {
  it("is every problem of the scan, with its tested changes and its elements on that page", () => {
    const evidence = [{ kind: "axe-violation", data: { ruleId: "button-name", html: MINUS, around } }, { kind: "axe-violation", data: { ruleId: "image-alt", html: "<img>", around } }];
    const run = runWith([{ problem: "button-name", fix: named }, { problem: "" }], [{ evidence }, { pageUrl: `${PAGE}other`, evidence }]);
    assert.deepEqual(wantedFrom(run).map(({ problem, pageUrl, edits, elements }) => [problem, pageUrl, edits.length, elements]), [["button-name", PAGE, 1, [{ html: MINUS, around }]]]);
  });

  it("is the dialog itself when that is where the problem is", () => {
    const dialog = { html: `<div role="dialog" class="cart">`, around };
    const run = runWith([{ problem: "focus-leaves", probeId: "dialog" }], [{ probeId: "dialog", evidence: [{ kind: "focus-leaves", data: { html: "<a href=\"/\">", dialog } }, { kind: "something-else", data: { html: "<p>" } }] }]);
    assert.deepEqual(wantedFrom(run)[0]?.elements, [dialog]);
  });
});

describe("what a scan and its source say together", () => {
  const code = { "src/Cart.jsx": `<b>Quantity</b>\n<button type="button" className="less"></button>1` };

  it("is where every problem is, and a patch that says which words are guesses", async () => {
    await inFolder(code, async (root) => {
      const report = SourceReportSchema.parse(await findInFolder(runWith([{ problem: "button-name", fix: named }, { problem: "blink" }]), root));
      assert.deepEqual([report.revision, report.files, report.complete], [null, 1, true]);
      assert.deepEqual(report.problems.map(({ problem, places, missing }) => [problem, places.map(({ file, line, url }) => [file, line, url]), missing]), [["button-name", [["src/Cart.jsx", 2, null]], 0], ["blink", [], 1]]);
      const [introduction = "", diff = ""] = report.patch.split(/(?=--- a\/)/);
      assert.match(introduction, /https:\/\/shop\.test\//);
      assert.match(introduction, /src\/Cart\.jsx, line 2: "Less"/);
      assert.match(diff, /\+<button type="button" className="less" aria-label="Less">/);
    });
  });

  it("links to the exact lines on the repository's own site", async () => {
    const { name, lineUrl } = repositoryAt("github.com/owner/shop");
    const report = await reportOn(runWith([{ problem: "button-name", fix: named }]), { name, revision: "abc", files: new Map(Object.entries(code)), complete: true, lineUrl: (file, line) => lineUrl("abc", file, line) });
    assert.equal(report.repository, "owner/shop");
    assert.equal(report.problems[0]?.places[0]?.url, "https://github.com/owner/shop/blob/abc/src/Cart.jsx#L2");
  });

  it("has no patch when nothing can be changed", async () => {
    await inFolder({ "a.html": "<p>Nothing</p>" }, async (root) => {
      const report = await findInFolder(runWith([{ problem: "button-name", fix: named }]), root);
      assert.equal(report.patch, "");
    });
  });
});

describe("comparing", () => {
  it("stops when it takes too long, and says so", async () => {
    const files = new Map(Array.from({ length: 200 }, (_, index) => [`${index}.html`, "<p class=\"a b c\">x</p>".repeat(5000)] as const));
    await assert.rejects(compare(files, wantedFrom(runWith([{ problem: "button-name", fix: named }])), 50), /took too long/);
  });
});
