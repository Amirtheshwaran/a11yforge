import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { REPAIR_CHECKS, RepairRecordSchema } from "@a11yforge/shared";
import { changedFiles, isBeingChecked, resultOf, roundOf, titleOfTry } from "./lib/repair.ts";
import { repairTourModel } from "./lib/tour-model.ts";

const DIFF = `--- a/src/App.tsx
+++ b/src/App.tsx
@@ -10,3 +10,4 @@
       <div
-        id="old"
+        id="dialog"
+        onKeyDown={keep}
       >
@@ -90,2 +91,1 @@
       <p>
-      gone
`;
const step = (name, { key = "Tab", inside = true, role = "button", x = 500 } = {}) => ({ key, selector: `#${name.toLowerCase()}`, role, name, inside, box: { x, y: 300, width: 100, height: 40 } });
const walk = (file, ...steps) => ({ dialog: "#dialog", steps, picture: { file, width: 1280, height: 720 } });
const LEAVES = walk("before.png", step("Close", { key: null }), step("Continue"), step("Help", { inside: false, role: "link", x: 10 }));
const STAYS = walk("try-2.png", step("Close", { key: null }), step("Continue"), step("Close"), step("Continue"), step("Close"));
const checks = (other = {}) => REPAIR_CHECKS.map((id) => ({ id, result: "passed", detail: `What ${id} measured.`, ...other[id] }));
const FIRST = { summary: "Keep focus in the dialog.", risks: [], diff: DIFF, refused: null, checks: checks({ compiles: { result: "failed", detail: "App.tsx(1,2): error TS1.\nApp.tsx(3,4): error TS2." }, backwards: { result: "not-run", detail: null } }), walk: { ...STAYS, picture: null } };
const SECOND = { ...FIRST, summary: "The same, for the compiler too.", checks: checks(), walk: STAYS };
const record = (overrides = {}) => RepairRecordSchema.parse({
  id: "run-1", startedAt: "2026-10-26T12:00:00.000Z", finishedAt: "2026-10-26T12:00:47.000Z", state: "ACCEPTED", now: null, error: null,
  before: LEAVES, diagnosis: { title: "Focus escapes", cause: "There is no focus trap.", strategy: "Keep Tab in the dialog.", confidence: 0.9 }, code: [{ file: "src/App.tsx", line: 1, text: "code" }],
  tries: [FIRST, SECOND], review: { accepted: true, confidence: 0.8, summary: "It is solved.", concerns: [], risks: [] },
  calls: [{ purpose: "diagnosis", model: "a-model", inputTokens: 1, outputTokens: 2, reasoningTokens: null, ms: 3 }], notes: [], ...overrides,
});
const tour = (overrides) => repairTourModel(record(overrides), (file) => `/pictures/${file}`);
const stop = (name, overrides) => tour(overrides).chapters.find((chapter) => chapter.name === name);

describe("the walk through a repair", () => {
  it("goes from the problem over what the model said and each change to the result", () => {
    const model = tour();
    assert.deepEqual([model.id, model.note], ["run-1", "Recorded on 26 October 2026"]);
    assert.deepEqual(model.chapters.map(({ name }) => name), ["The shop", "Problem", "Diagnosis", "Change 1", "Change 2", "Result"]);
  });

  it("shows where Tab went, with the pictures and places of that run", () => {
    const { imageUrl, markers, focusSteps, body } = stop("Problem");
    assert.equal(imageUrl, "/pictures/before.png");
    assert.deepEqual(markers.map(({ box, number }) => [box.x, box.viewportWidth, box.viewportHeight, box.screenshot, number]), [[10, 1280, 720, "before.png", 0]]);
    assert.deepEqual(focusSteps.map(({ label, failed }) => [label, failed]), [["Close", false], ["Continue", false], ["Help", true]]);
    assert.match(body, /after 2 presses of tab.*link "help"/i);
  });

  it("says one press when it was one", () => {
    const [start, , outside] = LEAVES.steps;
    assert.match(stop("Problem", { before: { ...LEAVES, steps: [start, outside] } }).body, /after 1 press of tab/i);
  });

  it("outlines nothing that was not measured", () => {
    const blind = (own) => ({ ...own, picture: null, steps: own.steps.map((other) => ({ ...other, box: null })) });
    const { chapters } = tour({ before: blind(LEAVES), tries: [{ ...SECOND, walk: blind(STAYS) }] });
    assert.ok(chapters.every(({ imageUrl, markers, focusSteps }) => imageUrl === null && markers.length === 0 && focusSteps.every(({ box }) => box === null)));
  });

  it("puts what the model said in quotes, and names the model", () => {
    const { title, body, facts } = stop("Diagnosis");
    assert.deepEqual([title, body], ["“Focus escapes”", "“There is no focus trap.”"]);
    assert.match(facts.join(" "), /a-model/);
    assert.equal(stop("Change 1").body, "“Keep focus in the dialog.”");
  });

  it("shows each change with its code and what came of every check", () => {
    const [first, second] = [stop("Change 1"), stop("Change 2")];
    assert.deepEqual([first.title, first.outcome, first.imageUrl], ["The first change did not pass.", "rejected", "/pictures/before.png"]);
    assert.deepEqual(first.checks.map(({ result }) => result), ["failed", "passed", "passed", "not-run", "passed"]);
    assert.equal(first.checks[0].detail, "App.tsx(1,2): error TS1.");
    assert.ok(first.checks.slice(1).every(({ detail }) => detail === null), "only a failed check needs its reason here");
    assert.equal(first.source.path, "src/App.tsx");
    assert.deepEqual(first.source.text.split("\n").slice(0, 4), ["  <div", "-   id=\"old\"", "+   id=\"dialog\"", "+   onKeyDown={keep}"]);
    assert.deepEqual([second.title, second.outcome, second.imageUrl], ["The second change passed every check.", "verified", "/pictures/try-2.png"]);
  });

  it("ends with the same keys in the repaired shop, once around", () => {
    const { title, body, facts, imageUrl, focusSteps, outcome } = stop("Result");
    assert.deepEqual(facts, ["Asked for a second opinion, the model agreed."]);
    assert.deepEqual([title, imageUrl, outcome], ["Now Tab stays in the dialog.", "/pictures/try-2.png", "verified"]);
    assert.equal(body, "What keyboard measured. What backwards measured.");
    assert.deepEqual(focusSteps.map(({ label, failed }) => [label, failed]), [["Close", false], ["Continue", false], ["Close", false]]);
  });

  it("never shows a success that there was not", () => {
    const failed = { state: "REJECTED", review: null, tries: [FIRST, { ...FIRST, summary: "Again." }] };
    const turnedDown = { state: "REJECTED", review: { accepted: false, confidence: 0.7, summary: "This hides the page.", concerns: [], risks: [] } };
    for (const [overrides, title, text] of [
      [failed, "Neither change was good enough.", /stays as it was/],
      [{ ...failed, tries: [FIRST] }, "The change was not good enough.", /stays as it was/],
      [turnedDown, "The model turned the change down.", /“This hides the page.”/],
      [{ state: "FAILED", error: "The model did not answer.", tries: [], review: null }, "The repair broke off.", /^The model did not answer\.$/],
    ]) {
      const result = stop("Result", overrides);
      assert.equal(result.title, title);
      assert.match(result.body, text);
      assert.deepEqual([result.outcome, result.imageUrl, result.focusSteps], ["rejected", "/pictures/before.png", []]);
    }
  });

  it("leaves out what never happened", () => {
    assert.deepEqual(tour({ state: "FAILED", error: "The browser is missing.", before: null, diagnosis: null, code: [], tries: [], review: null, calls: [] }).chapters.map(({ name }) => name), ["The shop", "Result"]);
  });
});

describe("the words about a change", () => {
  it("say what became of it", () => {
    const title = (own, index = 0) => titleOfTry(record({ tries: [...Array(index).fill(FIRST), { ...SECOND, ...own }] }), index);
    assert.equal(title({}), "The first change passed every check.");
    assert.equal(title({ refused: "It changes a file that the model was not shown.", checks: [] }, 1), "The second change could not be made.");
    assert.equal(title({ checks: checks().slice(0, 2) }), "The first change was not checked to the end.");
  });

  it("do not say that something was left out while it may still come", () => {
    const later = { result: "not-run", detail: null };
    const running = (own) => record({ state: "RUNNING", review: null, tries: [{ ...SECOND, ...own }] });
    const open = running({ checks: checks({ keyboard: later, backwards: later, rules: later }) });
    assert.deepEqual([isBeingChecked(open, 0), titleOfTry(open, 0)], [true, "The first change is being checked."]);
    const failed = running({ checks: checks({ builds: { result: "failed" }, keyboard: later, backwards: later, rules: later }) });
    assert.deepEqual([isBeingChecked(failed, 0), titleOfTry(failed, 0)], [false, "The first change did not pass."]);
    assert.equal(isBeingChecked(running({}), 0), false);
    assert.equal(isBeingChecked(record({ state: "FAILED", tries: open.tries }), 0), false);
  });

  it("come with the result of the whole repair", () => {
    assert.equal(resultOf(record()).title, "Now Tab stays in the dialog.");
  });
});

describe("the way focus goes around", () => {
  it("is shown until it is back at the start", () => {
    assert.deepEqual(roundOf(STAYS).map(({ name }) => name), ["Close", "Continue", "Close"]);
    assert.deepEqual(roundOf(LEAVES).map(({ name }) => name), ["Close", "Continue", "Help"]);
  });
});

describe("reading a change", () => {
  it("gives the lines of each file, without the space that all of them start with", () => {
    assert.deepEqual(changedFiles(`${DIFF}--- a/src/styles.css\n+++ b/src/styles.css\n@@ -1,1 +1,2 @@\n .a {}\n+.b {}\n\\ No newline at end of file\n`), [
      { file: "src/App.tsx", runs: [
        { kind: "same", text: "<div" }, { kind: "removed", text: "  id=\"old\"" }, { kind: "added", text: "  id=\"dialog\"\n  onKeyDown={keep}" }, { kind: "same", text: ">" },
        { kind: "cut", text: "" }, { kind: "same", text: "<p>" }, { kind: "removed", text: "gone" },
      ] },
      { file: "src/styles.css", runs: [{ kind: "same", text: ".a {}" }, { kind: "added", text: ".b {}" }] },
    ]);
  });

  it("keeps empty lines, and lines that look like the start of a file", () => {
    assert.deepEqual(changedFiles("--- a/a.sql\n+++ b/a.sql\n@@ -1,3 +1,3 @@\n a\n \n--- note\n+++ note\n"), [
      { file: "a.sql", runs: [{ kind: "same", text: "a\n" }, { kind: "removed", text: "-- note" }, { kind: "added", text: "++ note" }] },
    ]);
  });
});
