import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExplorationRunSchema, passedAll, RepairProposalSchema, staysInside, type RepairCheck, type RepairProposal, type RepairTry } from "@a11yforge/shared";
import { findWorkspaceRoot } from "../scanner/workspace.js";
import { evidenceOf } from "./evidence.js";
import { openShop, type PracticeShop } from "./shop.js";

/** What the model really proposed in the recorded run. The second one is good. */
const recorded = (name: string): RepairProposal => RepairProposalSchema.parse(JSON.parse(readFileSync(new URL(`../../../../demo/accepted-run/2026-10-26T19-04-29-541Z-27affb/${name}`, import.meta.url), "utf8")));
const FIRST = recorded("repair-proposal.json");
const GOOD = recorded("repair-revision-proposal.json");

const change = (...edits: [originalText: string, replacementText: string][]): RepairProposal =>
  ({ ...GOOD, summary: "A test.", edits: edits.map(([originalText, replacementText]) => ({ filePath: "src/App.tsx", originalText, replacementText, reason: "Test." })) });
const [TRAP] = GOOD.edits.map(({ originalText, replacementText }): [string, string] => [originalText, replacementText]);
assert.ok(TRAP);

const resultsOf = ({ checks }: RepairTry): Record<string, RepairCheck["result"]> => Object.fromEntries(checks.map(({ id, result }) => [id, result]));
const detailOf = ({ checks }: RepairTry, id: RepairCheck["id"]): string => checks.find((check) => check.id === id)?.detail ?? "";
const ALL_PASSED = { compiles: "passed", builds: "passed", keyboard: "passed", backwards: "passed", rules: "passed" };

describe("trying a change on the practice shop", () => {
  let shop: PracticeShop;
  let pictures: string;
  before(async () => {
    pictures = mkdtempSync(join(tmpdir(), "a11yforge-test-"));
    shop = await openShop(join(pictures, "before.png"));
  });
  after(async () => {
    await shop.close();
    rmSync(pictures, { recursive: true, force: true });
  });

  it("starts from a shop that is broken in exactly the ways its description says", () => {
    const { dialog, steps, picture } = shop.before.walk;
    assert.equal(dialog, "#checkout-modal");
    assert.deepEqual(steps.map(({ key, role, name, inside }) => [key, role, name, inside]), [
      [null, "button", "Close", true], ["Tab", "field", "Email for receipt", true], ["Tab", "button", "Continue", true], ["Tab", "link", "Shipping info", false],
    ]);
    assert.deepEqual(shop.before.rules, { "button-name": 1, "color-contrast": 1, "image-alt": 1, label: 1 });
    assert.deepEqual(picture, { file: "before.png", width: 1280, height: 720 });
    assert.ok(existsSync(join(pictures, "before.png")));
    for (const { box } of steps) assert.ok(box !== null && box.x >= 0 && box.y >= 0 && box.x + box.width <= 1280 && box.y + box.height <= 720);
  });

  it("is described the way a scan finds it", () => {
    const read = (file: string): string => readFileSync(new URL(`../../../../${file}`, import.meta.url), "utf8");
    const described = read("fixtures/broken-shop/README.md").split("\n").flatMap((line) => /\| `([a-z-]+)` \|$/.exec(line)?.[1] ?? []);
    const { findings } = ExplorationRunSchema.parse(JSON.parse(read("demo/scans/example/exploration.json")));
    assert.deepEqual(described.sort(), findings.map(({ problem }) => problem).sort());
    for (const rule of Object.keys(shop.before.rules)) assert.ok(described.includes(rule), rule);
  });

  it("tells the model what was measured, and nothing about the code", () => {
    const evidence = evidenceOf(shop.before, "test");
    assert.deepEqual([evidence.expectedRegion, evidence.failedStep, evidence.failingKey, evidence.actualFocus], ["#checkout-modal", 3, "Tab", "#background-control"]);
    // The answers of the recorded run refer to these.
    assert.deepEqual(evidence.items.map(({ id, summary }) => [id, summary]), [
      ["ev-modal-open", "Modal #checkout-modal opened with focus on #checkout-modal-close."],
      ["ev-focus-step-1", "After pressing Tab, focus moved to #checkout-modal-email inside #checkout-modal."],
      ["ev-focus-step-2", "After pressing Tab, focus moved to #checkout-modal-continue inside #checkout-modal."],
      ["ev-focus-escape", "After pressing Tab, focus moved to #background-control while #checkout-modal remained open."],
      ["ev-assertion-failed", "Assertion focus-contained-in-modal failed at step 3: expected focus inside #checkout-modal, observed #background-control."],
    ]);
    assert.equal(evidence.items[3]?.html, '<a id="background-control" href="#shipping-info">');
    const { walk } = shop.before;
    assert.throws(() => evidenceOf({ ...shop.before, walk: { ...walk, steps: walk.steps.slice(0, 3) } }, "test"), /nothing to repair/);
  });

  it("finds the dialog in the code of the shop", () => {
    assert.deepEqual([...shop.code.keys()], ["src/App.tsx"]);
    assert.ok(shop.code.get("src/App.tsx")?.includes(TRAP[0]));
    // The model has to find the fault by itself.
    for (const text of shop.code.values()) assert.doesNotMatch(text, /defect|focus trap|do not fix|broken on purpose|deliberate/i);
  });

  it("accepts a change that works: the recorded second one", async () => {
    const seen: RepairTry[] = [];
    const result = await shop.tryChange(GOOD, { picture: join(pictures, "good.png"), onProgress: (state) => seen.push(state) });
    assert.deepEqual(resultsOf(result), ALL_PASSED);
    assert.equal(passedAll(result), true);
    assert.equal(result.summary, GOOD.summary);
    assert.deepEqual(result.risks, GOOD.risks);
    assert.match(result.diff ?? "", /^--- a\/src\/App\.tsx\n\+\+\+ b\/src\/App\.tsx\n@@ .*\n[^]*\n\+ +if \(first === undefined \|\| last === undefined\) \{\n/);
    assert.ok(result.walk && staysInside(result.walk));
    assert.equal(result.walk.steps.length, 11);
    assert.deepEqual(result.walk.picture, { file: "good.png", width: 1280, height: 720 });
    assert.ok(existsSync(join(pictures, "good.png")));
    assert.equal(detailOf(result, "compiles"), "TypeScript found no errors.");
    assert.match(detailOf(result, "builds"), /^Vite built the shop in \d+ ms\.$/);
    assert.equal(detailOf(result, "keyboard"), "Tab was pressed 10 times, and focus stayed in the dialog.");
    assert.equal(detailOf(result, "backwards"), "Shift+Tab was pressed 3 times, and focus stayed in the dialog.");
    assert.equal(detailOf(result, "rules"), "They find the same 4 problems as before: button-name, color-contrast, image-alt, label.");
    // Each check is reported when it ends, not when all have.
    assert.deepEqual(seen.map(({ checks }) => checks.filter((check) => check.result !== "not-run").length), [0, 1, 2, 3, 4, 5]);
  });

  it("refuses one that TypeScript finds errors in, and still tries it: the recorded first one", async () => {
    const result = await shop.tryChange(FIRST);
    assert.deepEqual(resultsOf(result), { ...ALL_PASSED, compiles: "failed" });
    assert.equal(passedAll(result), false);
    assert.match(detailOf(result, "compiles"), /^src\/App\.tsx\(\d+,\d+\): error TS18048: 'last' is possibly 'undefined'\.\nsrc\/App\.tsx\(\d+,\d+\): error TS18048: 'first' is possibly 'undefined'\.$/);
    assert.equal(result.walk?.picture, null);
  });

  it("refuses one that only works in one direction", async () => {
    const result = await shop.tryChange(change([TRAP[0], TRAP[1].replace('if (e.key !== "Tab") return;', 'if (e.key !== "Tab" || e.shiftKey) return;')]));
    assert.deepEqual(resultsOf(result), { ...ALL_PASSED, backwards: "failed" });
    assert.equal(detailOf(result, "backwards"), "After Shift+Tab was pressed once, focus was on the button \"Proceed to checkout\", outside the dialog.");
  });

  it("refuses one that does not solve the problem", async () => {
    const result = await shop.tryChange(change([TRAP[0], TRAP[0].replace("<div", "<div\n                tabIndex={-1}")]));
    assert.equal(resultsOf(result)["keyboard"], "failed");
    assert.equal(detailOf(result, "keyboard"), "After Tab was pressed 3 times, focus was on the link \"Shipping info\", outside the dialog.");
  });

  it("refuses one that breaks something else, or changes what it was not asked to", async () => {
    const added = await shop.tryChange(change([TRAP[0], TRAP[1]], ['<p className="price">$18.00</p>', '<p className="price">$18.00</p>\n        <a href="#empty" aria-label=""></a>']));
    assert.deepEqual(resultsOf(added), { ...ALL_PASSED, rules: "failed" });
    assert.equal(detailOf(added, "rules"), "link-name: 1 problem instead of 0.");
    const solved = await shop.tryChange(change([TRAP[0], TRAP[1]], ['src="/product.svg" />', 'src="/product.svg" alt="Ceramic mug" />']));
    assert.deepEqual(resultsOf(solved), { ...ALL_PASSED, rules: "failed" });
    assert.equal(detailOf(solved, "rules"), "image-alt: 0 problems instead of 1.");
  });

  it("does not try to use a shop that cannot be built", async () => {
    const result = await shop.tryChange(change(["<h1>Everyday Ceramic Mug</h1>", "<h1>Everyday Ceramic Mug"]));
    assert.deepEqual(resultsOf(result), { compiles: "failed", builds: "failed", keyboard: "not-run", backwards: "not-run", rules: "not-run" });
    assert.match(detailOf(result, "compiles"), /src\/App\.tsx\(\d+,\d+\): error TS\d+/);
    assert.match(detailOf(result, "builds"), /App\.tsx/);
    // Where the copy is on this computer is nobody's business.
    for (const place of [tmpdir(), findWorkspaceRoot()]) assert.ok(!JSON.stringify(result).includes(place), detailOf(result, "builds"));
  });

  it("says what happens when the dialog does not open or stay open", async () => {
    const closed = await shop.tryChange(change([TRAP[0], TRAP[0].replace("<div", "<div\n                onKeyDown={() => setModalOpen(false)}")]));
    assert.equal(detailOf(closed, "keyboard"), "The dialog closed after Tab was pressed once.");
    const never = await shop.tryChange(change(["{modalOpen && (", "{modalOpen && quantity > 99 && ("]));
    assert.equal(detailOf(never, "keyboard"), "The dialog did not open.");
    assert.deepEqual(resultsOf(never), { ...ALL_PASSED, keyboard: "failed", backwards: "failed" });
    assert.equal(never.walk, null);
  });

  it("does not make a change to text that is not there", async () => {
    const result = await shop.tryChange(change(["/* not in the shop */", "/* new */"]));
    assert.equal(result.refused, "The text to replace is not in src/App.tsx.");
    assert.equal(result.diff, null);
    assert.ok(result.checks.length === 5 && result.checks.every((check) => check.result === "not-run" && check.detail === null));
  });
});
