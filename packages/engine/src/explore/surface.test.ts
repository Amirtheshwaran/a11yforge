import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { filterNavigableSameOriginLinks } from "./surface.js";

describe("filterNavigableSameOriginLinks", () => {
  const origin = "https://example.com";
  it("keeps same-origin pages, drops everything else", () => {
    const result = filterNavigableSameOriginLinks(
      [
        "https://example.com/about",
        "https://example.com/about#team",
        "https://example.com/about",
        "https://other.com/page",
        "mailto:someone@example.com",
        "tel:+123456789",
        "javascript:void(0)",
        "https://example.com/report.pdf",
        "https://example.com/app.zip",
        "ftp://example.com/file",
      ],
      origin,
    );
    assert.deepEqual(result, ["https://example.com/about"]);
  });

  it("strips fragments and dedupes", () => {
    const result = filterNavigableSameOriginLinks(
      ["https://example.com/a#x", "https://example.com/a#y", "https://example.com/b"],
      origin,
    );
    assert.deepEqual(result, ["https://example.com/a", "https://example.com/b"]);
  });
});
