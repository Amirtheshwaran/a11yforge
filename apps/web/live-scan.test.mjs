import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ExplorationEventSchema } from "@a11yforge/shared";
import { addEvent, liveView } from "./lib/live-scan.ts";

/** The waiting screen shows what the scanner reports, and nothing it did not. */

const events = (...list) => list.map(([page, stage, status, message, extra = {}], sequence) => ExplorationEventSchema.parse({
  eventId: `e-${sequence}`, runId: "scan", sequence, timestamp: "2026-12-25T00:00:00.000Z", page, stage, status, message, ...extra,
}));
const step = { step: true };
const rowsOf = (view) => Object.fromEntries(view.rows.map(({ id, state, message }) => [id, [state, message]]));

const START = [
  [0, "opening", "running", "Opening shop.test in a real browser."],
  [1, "opening", "running", "Opening https://shop.test/."],
  [1, "opening", "running", "Opened https://shop.test/.", { ...step, screenshot: "one.png" }],
  [1, "opening", "passed", "The website is open."],
  [1, "exploring", "passed", "The page has 8 stops for the Tab key and 4 buttons."],
];
const CHECKS = [
  [1, "scanning", "running", "Running the automated rules."],
  [1, "interacting", "running", "Pressing Tab through the page."],
  [1, "scanning", "running", "Looking at button \"Buy\".", step],
  [1, "interacting", "running", "Pressed Tab: focus moved to link \"Home\".", { ...step, screenshot: "two.png" }],
];

describe("the live view of a scan", () => {
  it("waits before the first event", () => {
    const view = liveView([]);
    assert.deepEqual(view.rows.map(({ id, state }) => [id, state]), [["open", "waiting"], ["rules", "waiting"], ["keyboard", "waiting"], ["fixes", "waiting"]]);
    assert.deepEqual([view.page, view.picture, view.status], [1, null, ""]);
  });

  it("shows what each check is doing, side by side", () => {
    const view = liveView(events(...START, ...CHECKS));
    assert.deepEqual(rowsOf(view), {
      open: ["done", ""], rules: ["running", "Looking at button \"Buy\"."],
      keyboard: ["running", "Pressed Tab: focus moved to link \"Home\"."], fixes: ["waiting", ""],
    });
    assert.equal(view.picture, "two.png");
    assert.equal(view.caption, "Pressed Tab: focus moved to link \"Home\".", "the caption belongs to the picture");
  });

  it("marks a check as done as soon as it is, while the other goes on", () => {
    const view = liveView(events(...START, ...CHECKS, [1, "scanning", "passed", "Finished the automated rules."]));
    assert.equal(view.rows[1].state, "done");
    assert.equal(view.rows[2].state, "running");
  });

  it("starts over for the next page, and keeps the last picture until there is a new one", () => {
    const view = liveView(events(...START, ...CHECKS, [1, "scanning", "passed", "x"], [1, "interacting", "passed", "x"], [1, "fixing", "passed", "x"], [2, "exploring", "running", "Opening https://shop.test/new."]));
    assert.equal(view.page, 2);
    assert.deepEqual(view.rows.map(({ state }) => state), ["running", "waiting", "waiting", "waiting"]);
    assert.equal(view.picture, "two.png");
  });

  it("tells screen readers about each check, not about every key press", () => {
    assert.equal(liveView(events(...START, ...CHECKS)).status, "Pressing Tab through the page.");
  });

  it("says so when a page does not open", () => {
    const view = liveView(events(...START, [2, "exploring", "running", "Opening https://shop.test/b."], [2, "exploring", "failed", "https://shop.test/b did not open."]));
    assert.deepEqual(rowsOf(view).open, ["failed", "https://shop.test/b did not open."]);
  });

  it("reads out why pages were skipped, even when the next one follows at once", () => {
    const gone = (name) => [[2, "exploring", "running", `Opening https://shop.test/${name}.`], [2, "exploring", "failed", `There is no page at https://shop.test/${name} (error 404).`]];
    const pages = [...START, ...gone("a"), ...gone("b"), [2, "exploring", "running", "Opening https://shop.test/c."]];
    assert.equal(liveView(events(...pages)).status, "There is no page at https://shop.test/b (error 404). Opening https://shop.test/c.");
    assert.equal(liveView(events(...pages.slice(0, -1))).status, "There is no page at https://shop.test/b (error 404).");
  });

  it("does not wait for fixes that were not needed", () => {
    const view = liveView(events(...START, ...CHECKS, [1, "scanning", "passed", "x"], [1, "interacting", "passed", "x"], [1, "reviewing", "running", "Saving the result."]));
    assert.deepEqual(view.rows.map(({ state }) => state), ["done", "done", "done", "skipped"]);
  });

  it("counts every event once when the connection was lost and everything comes again", () => {
    const all = events(...START);
    const twice = [...all, ...all].reduce(addEvent, []);
    assert.deepEqual(twice, all);
    assert.equal(addEvent(all, all[2]), all, "nothing new, so nothing to draw again");
  });
});
