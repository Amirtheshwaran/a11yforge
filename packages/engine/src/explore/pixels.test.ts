import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { chromium, type Browser, type Page } from "playwright";
import { areaOf, changedTiles, decodePng, tilesAround, withNeighbors } from "./pixels.js";

/** Reads pictures that the real browser took. */
describe("comparing pictures of the screen", () => {
  let browser: Browser;
  let page: Page;
  before(async () => {
    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: 200, height: 100 } });
  });
  after(() => browser.close());

  it("reads the colors that are on screen", async () => {
    await page.setContent(`<body style="margin:0;background:#123456"><div style="position:absolute;left:50px;top:20px;width:30px;height:10px;background:#fedcba"></div>
      <div style="position:absolute;left:0;top:50px;width:200px;height:50px;background:linear-gradient(90deg, #000, #ff0000 40%, #00ff80)"></div>
      <p style="margin:0">Some text, so every way of packing a row is used.</p></body>`);
    const picture = decodePng(await page.screenshot());
    const at = (x: number, y: number): string => picture.data.subarray(y * picture.stride + x * (picture.stride / picture.width), y * picture.stride + x * (picture.stride / picture.width) + 3).toString("hex");
    assert.deepEqual([picture.width, picture.height], [200, 100]);
    assert.deepEqual([at(10, 45), at(51, 21), at(79, 29), at(80, 30)], ["123456", "fedcba", "fedcba", "123456"]);
    // The canvas in the page reads the same picture the browser's own way.
    const expected = await page.evaluate(async (base64) => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))]));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext("2d");
      context?.drawImage(bitmap, 0, 0);
      return Array.from(context?.getImageData(0, 0, bitmap.width, bitmap.height).data ?? []).filter((_, index) => index % 4 !== 3);
    }, (await page.screenshot()).toString("base64"));
    const channels = picture.stride / picture.width;
    assert.ok(Buffer.from(expected).equals(Buffer.from(picture.data.filter((_, index) => index % channels < 3))));
  });

  it("finds where two pictures differ", async () => {
    const square = (left: number): string => `<body style="margin:0"><div style="position:absolute;left:${left}px;top:40px;width:10px;height:10px;background:#000"></div></body>`;
    await page.setContent(square(20));
    const first = decodePng(await page.screenshot());
    await page.setContent(square(100));
    const second = decodePng(await page.screenshot());
    assert.deepEqual([...changedTiles(first, second)].sort(), ["1,2", "1,3", "6,2", "6,3"]);
    assert.equal(changedTiles(first, first).size, 0);
    assert.deepEqual([...changedTiles(first, second, { x: 160, y: 32 })].sort(), ["11,4", "11,5", "16,4", "16,5"], "pictures of a part of the screen");
  });

  it("knows which squares are around a box", () => {
    assert.deepEqual([...tilesAround({ x: 40, y: 40, width: 10, height: 10 }, 8)].sort(), ["2,2", "2,3", "3,2", "3,3"]);
    assert.equal(withNeighbors(new Set(["5,5"])).size, 9);
    assert.deepEqual(areaOf(new Set(["2,2", "3,3"]), { width: 1280, height: 720 }), { x: 16, y: 16, width: 64, height: 64 });
    assert.deepEqual(areaOf(new Set(["0,44"]), { width: 1280, height: 720 }), { x: 0, y: 688, width: 32, height: 32 });
    assert.equal(areaOf(new Set(["3,60"]), { width: 1280, height: 720 }), null);
    assert.equal(areaOf(new Set(), { width: 1280, height: 720 }), null);
  });

  it("refuses other files", () => {
    assert.throws(() => decodePng(Buffer.from("not a picture")), /not a picture/);
  });
});
