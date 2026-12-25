import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { highlightToPlane, isDrawableHighlight, poseFor, toPercentBox } from "./lib/overlay.ts";

/**
 * Overlay geometry: percentages keep boxes aligned at any display size;
 * validity rules keep degenerate, offscreen, and page-level boxes out of
 * the viewer (those findings use the honest unlocatable fallback).
 */

describe("overlay geometry", () => {
  it("converts boxes to percentages of the native shot", () => {
    assert.deepEqual(
      toPercentBox({ x: 160, y: 360, width: 320, height: 180, viewportWidth: 1280, viewportHeight: 720 }),
      { left: 12.5, top: 50, width: 25, height: 25 },
    );
    assert.deepEqual(
      toPercentBox({ x: 0, y: 0, width: 0, height: 0, viewportWidth: 0, viewportHeight: 0 }),
      { left: 0, top: 0, width: 0, height: 0 },
    );
  });

  it("accepts normal boxes and rejects degenerate ones", () => {
    const good = { x: 10, y: 20, width: 100, height: 30, viewportWidth: 1280, viewportHeight: 720 };
    assert.equal(isDrawableHighlight(good), true);
    assert.equal(isDrawableHighlight({ ...good, width: 1, height: 1 }), false);
    assert.equal(isDrawableHighlight({ ...good, width: 0, height: 5 }), false);
  });

  it("rejects boxes fully outside the captured viewport", () => {
    const base = { width: 300, height: 150, viewportWidth: 1280, viewportHeight: 720 };
    assert.equal(isDrawableHighlight({ ...base, x: 0, y: -10000 }), false);
    assert.equal(isDrawableHighlight({ ...base, x: 2000, y: 100 }), false);
    assert.equal(isDrawableHighlight({ ...base, x: -300, y: 100 }), false);
    assert.equal(isDrawableHighlight({ ...base, x: -290, y: 100 }), true);
    assert.equal(isDrawableHighlight({ ...base, x: 1200, y: 100 }), true);
  });

  it("rejects page-level boxes that would outline the whole shot", () => {
    assert.equal(
      isDrawableHighlight({ x: 0, y: 0, width: 1280, height: 1877, viewportWidth: 1280, viewportHeight: 720 }),
      false,
    );
    assert.equal(
      isDrawableHighlight({ x: 0, y: 0, width: 1280, height: 720, viewportWidth: 1280, viewportHeight: 720 }),
      false,
    );
    assert.equal(
      isDrawableHighlight({ x: 32, y: 64, width: 1216, height: 600, viewportWidth: 1280, viewportHeight: 720 }),
      true,
    );
  });
});

describe("moving a picture to the marked places", () => {
  const at = (x, y, width, height) => ({ x, y, width, height, viewportWidth: 1000, viewportHeight: 500 });

  it("leaves the picture alone when nothing is marked, or when the marks are all over it", () => {
    assert.deepEqual(poseFor([]), { x: 0, y: 0, scale: 1 });
    assert.deepEqual(poseFor([at(10, 10, 50, 20), at(900, 450, 50, 20)]), { x: 0, y: 0, scale: 1 });
  });

  it("puts a small element in the middle, larger", () => {
    assert.deepEqual(poseFor([at(480, 240, 40, 20)], 2), { x: 0, y: 0, scale: 2 });
    assert.deepEqual(poseFor([at(580, 240, 40, 20)], 2), { x: -20, y: 0, scale: 2 });
  });

  it("never moves the picture so far that its edge shows", () => {
    assert.deepEqual(poseFor([at(0, 0, 40, 20)], 2), { x: 50, y: 50, scale: 2 });
    assert.deepEqual(poseFor([at(960, 480, 40, 20)], 2), { x: -50, y: -50, scale: 2 });
  });

  it("keeps every marked place in view", () => {
    const { scale } = poseFor([at(100, 100, 40, 20), at(400, 200, 40, 20)], 4);
    assert.ok(340 * scale <= 1000 && 120 * scale <= 500 && scale > 1, String(scale));
  });
});

describe("boxes in the 3D view", () => {
  const plane = { width: 10, height: 5 };
  const at = (x, y, width, height) => ({ x, y, width, height, viewportWidth: 1000, viewportHeight: 500 });
  const rounded = ({ center, rect }) => [center.x, center.y, rect.x, rect.y, rect.width, rect.height].map((value) => Math.round(value * 1000) / 1000);

  it("have their middle at 0 and grow upwards", () => {
    assert.deepEqual(rounded(highlightToPlane(at(0, 0, 1000, 500), plane)), [0, 0, -5, -2.5, 10, 5]);
    assert.deepEqual(rounded(highlightToPlane(at(0, 0, 100, 50), plane)), [-4.5, 2.25, -5, 2, 1, 0.5]);
    assert.deepEqual(rounded(highlightToPlane(at(900, 450, 100, 50), plane)), [4.5, -2.25, 4, -2.5, 1, 0.5]);
  });

  it("are nowhere when the size of the picture is not known", () => {
    assert.deepEqual(rounded(highlightToPlane({ ...at(5, 5, 10, 10), viewportWidth: 0, viewportHeight: 0 }, plane)), [-5, 2.5, -5, 2.5, 0, 0]);
  });
});
