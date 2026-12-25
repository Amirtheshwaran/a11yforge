import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spokenOf } from "./lib/spoken.ts";

/** Close to what common screen readers say. They differ in small ways. */
describe("what a screen reader says", () => {
  it("is the name first, then what kind of thing it is", () => {
    assert.equal(spokenOf({ role: "button", name: "Decrease quantity" }), "Decrease quantity, button");
    assert.equal(spokenOf({ role: "textbox", name: "Email" }), "Email, text field");
    assert.equal(spokenOf({ role: "combobox", name: "Traveler" }), "Traveler, drop-down list");
    assert.equal(spokenOf({ role: "Iframe", name: "Facebook" }), "Facebook, frame");
  });

  it("is only the kind when there is no name", () => {
    assert.equal(spokenOf({ role: "button", name: "" }), "button");
    assert.equal(spokenOf({ role: "image", name: "" }), "image");
  });

  it("is nothing for what is skipped", () => {
    assert.equal(spokenOf({ role: "", name: "" }), "");
    assert.equal(spokenOf({ role: "generic", name: "" }), "");
  });

  it("leaves out kinds that nobody would recognize", () => {
    assert.equal(spokenOf({ role: "LayoutTable", name: "Prices" }), "Prices");
  });
});
