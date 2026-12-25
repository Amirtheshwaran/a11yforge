import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openBrowser } from "../browser.js";
import { filterNavigableSameSiteLinks, isSamePage, snapshotAbsoluteLinks } from "./surface.js";

describe("the links that lead to other pages of a site", () => {
  const site = "https://www.example.com/start";
  it("are followed, everything else is not", () => {
    const result = filterNavigableSameSiteLinks(
      [
        "https://www.example.com/about",
        "https://www.example.com/about#team",
        "https://www.example.com/about",
        "https://other.com/page",
        "https://blog.example.com/",
        "https://www.example.com:8443/",
        "mailto:someone@example.com",
        "tel:+123456789",
        "javascript:void(0)",
        "https://www.example.com/report.pdf",
        "https://www.example.com/app.zip",
        "ftp://www.example.com/file",
        "not an address",
      ],
      site,
    );
    assert.deepEqual(result, ["https://www.example.com/about"]);
  });

  it("are listed once, without the part after #", () => {
    assert.deepEqual(filterNavigableSameSiteLinks(["https://www.example.com/a#x", "https://www.example.com/a#y", "https://www.example.com/b"], site), ["https://www.example.com/a", "https://www.example.com/b"]);
  });

  it("may be written with or without www, and with the old http", () => {
    const links = ["https://example.com/a", "http://www.example.com/b"];
    assert.deepEqual(filterNavigableSameSiteLinks(links, site), links);
  });
});

describe("the links on a page", () => {
  it("start with the menu and the content, not with cookies or other languages", async () => {
    const browser = await openBrowser();
    try {
      const page = await browser.newPage();
      await page.setContent(`<html lang="en-GB"><head><base href="https://site.test/"></head><body>
        <div>We use cookies. <a href="/cookies">Choose your cookies</a></div>
        <header><a href="/ja/" hreflang="ja">日本語</a> <a href="/en/" hreflang="en">English</a><nav><a href="/shop">Shop</a> <a href="#top">Top</a></nav></header>
        <main><a href="/sale">Sale</a> <a href="/shop">Shop</a></main><footer><a href="/imprint">Imprint</a></footer></body></html>`);
      assert.deepEqual((await page.evaluate(snapshotAbsoluteLinks)).map((link) => new URL(link).pathname), ["/en/", "/shop", "/sale", "/cookies", "/imprint", "/ja/"]);
    } finally {
      await browser.close();
    }
  });
});

describe("two addresses", () => {
  it("are the same page when only www, http, the last slash or the part after # differ", () => {
    for (const other of ["https://www.example.com/a", "http://example.com/a", "https://example.com/a/", "https://example.com/a#b"]) assert.ok(isSamePage("https://example.com/a", other), other);
    for (const other of ["https://example.com/", "https://example.com/a?page=2", "https://example.org/a", "https://example.com:8080/a"]) assert.ok(!isSamePage("https://example.com/a", other), other);
  });
});
