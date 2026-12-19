import { deepStrictEqual, equal } from "node:assert/strict";
import { test } from "node:test";
import { checkShopBaseline } from "./shop-baseline.js";

const baseline = ["image-alt", "label", "button-name", "color-contrast"];

test("accepts the four shop findings in any order", () => {
  equal(checkShopBaseline(baseline).matched, true);
  equal(checkShopBaseline([...baseline].reverse()).matched, true);
});

test("reports a changed rule even when the count stays the same", () => {
  const result = checkShopBaseline([...baseline.slice(1), "link-name"]);
  deepStrictEqual(result.missing, ["image-alt"]);
  deepStrictEqual(result.unexpected, ["link-name"]);
  equal(result.matched, false);
});

test("rejects empty scans and duplicate findings", () => {
  equal(checkShopBaseline([]).matched, false);
  equal(checkShopBaseline([...baseline, "label"]).matched, false);
  equal(checkShopBaseline([...baseline.slice(1), "label"]).matched, false);
});
