import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { dateOf, daysOf, timeOf } from "./lib/dates.ts";

const [EARLY, NOON, NEXT] = ["2026-12-25T10:00:00.000Z", "2026-12-25T12:00:00.000Z", "2026-12-26T12:00:00.000Z"];

describe("dates", () => {
  it("are written the way people say them", () => {
    assert.equal(dateOf(NOON), "25 December 2026");
    assert.match(timeOf(NOON), /^25 December 2026 at \d\d:\d\d$/);
  });

  it("say the first and the last day when there were several", () => {
    assert.equal(daysOf([NOON, EARLY]), "on 25 December 2026");
    assert.equal(daysOf([NEXT, NOON, EARLY]), "between 25 December 2026 and 26 December 2026");
  });
});
