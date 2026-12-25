import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { RepairRecordSchema } from "@a11yforge/shared";
import { decodePng } from "../explore/pixels.js";
import { recordedRepair } from "./recorded.js";

const DEMO = new URL("../../../../demo/accepted-run/", import.meta.url).pathname;
const { runId, sha256 } = JSON.parse(readFileSync(join(DEMO, "manifest.json"), "utf8")) as { runId: string; sha256: Record<string, string> };
const RUN = join(DEMO, runId);
const read = (name: string): Buffer => readFileSync(join(RUN, name));

describe("the recorded run", () => {
  it("is still what was recorded, and holds nothing private", () => {
    const names = readdirSync(RUN).sort();
    assert.deepEqual(names, Object.keys(sha256).sort());
    for (const name of names) {
      assert.equal(createHash("sha256").update(read(name)).digest("hex"), sha256[name], name);
      if (!name.endsWith(".png")) assert.doesNotMatch(read(name).toString(), /[A-Z]:\\\\|\/home\/|\/Users\/|\/tmp\/|sk-[A-Za-z0-9]{8}|Bearer |authorization/i, name);
    }
  });

  it("is shown as it happened, from its own files", async () => {
    const record = RepairRecordSchema.parse(await recordedRepair(RUN));
    assert.deepEqual([record.id, record.state, record.startedAt, record.finishedAt], [runId, "ACCEPTED", "2026-10-26T19:04:30.056Z", "2026-10-26T19:05:16.883Z"]);
    assert.deepEqual([record.now, record.error], [null, null]);
    assert.deepEqual(record.before?.steps.map(({ key, role, name, inside }) => [key, role, name, inside]), [
      [null, "button", "Close", true], ["Tab", "field", "Email for receipt", true], ["Tab", "button", "Continue", true], ["Tab", "link", "Shipping info", false],
    ]);
    assert.deepEqual(record.before.picture, { file: "focus-escaped.png", width: 1280, height: 720 });
    assert.equal(record.diagnosis?.title, "Keyboard focus escapes checkout modal on Tab");
    assert.deepEqual(record.code.map(({ file, line, text }) => [file, line, text.split("\n").length]), [["src/App.tsx", 117, 71], ["src/styles.css", 108, 38]]);

    assert.deepEqual(record.tries.map(({ refused, checks }) => [refused, ...checks.map(({ id, result, detail }) => [id, result, detail])]), [
      [null,
        ["compiles", "failed", "src/App.tsx(152,21): error TS18048: 'last' is possibly 'undefined'.\nsrc/App.tsx(155,21): error TS18048: 'first' is possibly 'undefined'."],
        ["builds", "passed", "Vite built the shop in 512 ms."],
        ["keyboard", "passed", "Tab was pressed 10 times, and focus stayed in the dialog."],
        ["backwards", "not-run", null],
        ["rules", "passed", "They find the same 4 problems as before: button-name, color-contrast, image-alt, label."]],
      [null,
        ["compiles", "passed", "TypeScript found no errors."],
        ["builds", "passed", "Vite built the shop in 490 ms."],
        ["keyboard", "passed", "Tab was pressed 10 times, and focus stayed in the dialog."],
        ["backwards", "passed", "Shift+Tab was pressed 3 times, and focus stayed in the dialog."],
        ["rules", "passed", "They find the same 4 problems as before: button-name, color-contrast, image-alt, label."]],
    ]);
    assert.deepEqual(record.tries.map(({ diff }) => diff), [read("repair-diff.patch").toString(), read("repair-revision-diff.patch").toString()]);
    // There is no picture of the first try, so there are no positions either.
    assert.deepEqual([record.tries[0]?.walk?.picture, record.tries[0]?.walk?.steps.some(({ box }) => box !== null)], [null, false]);
    assert.equal(record.tries[1]?.walk?.picture?.file, "focus-contained-after-revision.png");

    assert.deepEqual([record.review?.accepted, record.review?.confidence, record.review?.risks.length], [true, 0.86, 2]);
    assert.deepEqual(record.calls.map(({ purpose, inputTokens, outputTokens, reasoningTokens, ms }) => [purpose, inputTokens, outputTokens, reasoningTokens, ms]), [
      ["diagnosis", 952, 880, 601, 8042], ["change", 1738, 1565, 919, 12449], ["second change", 3163, 1406, 727, 9712], ["review", 1078, 1055, 916, 10710],
    ]);
  });

  it("tells what a reader could not know: that the code named the problem", async () => {
    const { code, notes } = await recordedRepair(RUN);
    assert.ok(code.some(({ text }) => text.includes("NO focus trap")));
    assert.ok(notes.some((note) => /comments in it that named the problem/.test(note)));
  });

  it("has outlines that lie exactly on its pictures", async () => {
    const { before, tries } = await recordedRepair(RUN);
    let checked = 0;
    for (const walk of [before, tries[1]?.walk]) {
      assert.ok(walk?.picture);
      const { data, width, height, stride } = decodePng(read(walk.picture.file));
      assert.deepEqual([width, height], [walk.picture.width, walk.picture.height]);
      const colour = (x: number, y: number): string => { const at = y * stride + x * (stride / width); return data.subarray(at, at + 3).toString("hex"); };
      for (const { box, role, selector } of walk.steps) {
        assert.ok(box, selector);
        // A link has no edges of its own, but the browser draws a ring around it at a distance of 2.
        const gap = role === "link" ? 2 : 0;
        const [left, top, right, bottom] = [box.x - gap, box.y - gap, box.x + box.width + gap - 1, box.y + box.height + gap - 1];
        const [middle, centre] = [Math.round((left + right) / 2), Math.round((top + bottom) / 2)];
        for (const [[x, y], [outX, outY]] of [[[left, centre], [left - 1, centre]], [[right, centre], [right + 1, centre]], [[middle, top], [middle, top - 1]], [[middle, bottom], [middle, bottom + 1]]] as const) {
          assert.notEqual(colour(x, y), colour(outX, outY), `${selector} at ${x},${y}`);
          checked += 1;
        }
      }
    }
    assert.equal(checked, (4 + 11) * 4);
  });
});
