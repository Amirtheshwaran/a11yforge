import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { whyUnavailable } from "./unavailable.js";

const PAGE = "https://shop.test/sale";

describe("a page that answers with an error", () => {
  it("is explained by what the error means for the visitor", () => {
    assert.equal(whyUnavailable(404, PAGE), "There is no page at https://shop.test/sale (error 404).");
    assert.equal(whyUnavailable(410, PAGE), "There is no page at https://shop.test/sale (error 410).");
    assert.equal(whyUnavailable(401, PAGE), "https://shop.test/sale asks for a user name and password, and this check does not sign in.");
    assert.equal(whyUnavailable(403, PAGE), "The site did not let our browser open https://shop.test/sale (error 403). Some sites turn away automated browsers.");
    assert.equal(whyUnavailable(429, PAGE), "The site gets too many visits from here to show https://shop.test/sale (error 429). Try again later.");
    assert.equal(whyUnavailable(503, PAGE), "The site has a problem of its own: https://shop.test/sale answers with error 503. Try again later.");
    assert.equal(whyUnavailable(451, PAGE), "https://shop.test/sale answers with error 451, so there was nothing to check.");
  });
});
