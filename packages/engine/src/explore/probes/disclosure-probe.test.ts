import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { safetyVerdict, type DisclosureCandidate } from "./disclosure-probe.js";

function candidate(overrides: Partial<DisclosureCandidate> = {}): DisclosureCandidate {
  return { tag: "button", inForm: false, explicitButtonType: true, isSubmitter: false, controlledExists: true, hasPopup: "true", ...overrides };
}

describe("disclosure safetyVerdict", () => {
  it("refuses submitters that could change data", () => {
    const verdict = safetyVerdict(candidate({ isSubmitter: true }));
    assert.equal(verdict.safe, false);
    assert.match(verdict.reason, /submit/);
  });

  it("refuses untyped buttons inside forms (implicit submit)", () => {
    const verdict = safetyVerdict(candidate({ inForm: true, explicitButtonType: false }));
    assert.equal(verdict.safe, false);
  });

  it("refuses controls with no resolvable disclosure relationship", () => {
    const verdict = safetyVerdict(
      candidate({ controlledExists: false, hasPopup: null }),
    );
    assert.equal(verdict.safe, false);
  });

  it("allows popup semantics outside forms", () => {
    const verdict = safetyVerdict(candidate({}));
    assert.equal(verdict.safe, true);
  });

  it("allows explicitly typed buttons inside forms with a controlled target", () => {
    const verdict = safetyVerdict(
      candidate({ inForm: true, explicitButtonType: true, hasPopup: null }),
    );
    assert.equal(verdict.safe, true);
  });
});
