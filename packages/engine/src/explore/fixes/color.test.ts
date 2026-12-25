import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { contrastRatio, nearestPassingColor } from "./color.js";

describe("nearestPassingColor", () => {
  it("measures contrast the way WCAG does", () => {
    assert.equal(contrastRatio("#000000", "#ffffff"), 21);
    assert.equal(contrastRatio("#777777", "#ffffff").toFixed(2), "4.48");
  });

  it("darkens on light backgrounds, lightens on dark ones, and only just passes", () => {
    for (const [text, background, needed] of [["#999999", "#ffffff", 4.5], ["#ff7a59", "#ffffff", 4.5], ["#0b4f9c", "#101418", 4.5], ["#8a8a8a", "#f6f6ef", 3]] as const) {
      const color = nearestPassingColor(text, [background], needed);
      const ratio = contrastRatio(color, background);
      assert.ok(ratio >= needed && ratio < needed + 0.35, `${text} on ${background} became ${color}, ${ratio}`);
    }
  });

  it("keeps the hue", () => {
    const color = nearestPassingColor("#ff7a59", ["#ffffff"], 4.5);
    const [red, green, blue] = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16)) as [number, number, number];
    assert.ok(red > green + 60 && green > blue - 20, color);
  });

  it("finds one color for several backgrounds", () => {
    const color = nearestPassingColor("#999999", ["#ffffff", "#eeeeee"], 4.5);
    assert.ok(contrastRatio(color, "#eeeeee") >= 4.5 && contrastRatio(color, "#ffffff") >= 4.5, color);
  });

  it("leaves a color that already passes alone", () => {
    assert.equal(nearestPassingColor("#333333", ["#ffffff"], 4.5), "#333333");
  });
});
