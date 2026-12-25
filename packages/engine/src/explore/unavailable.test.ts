import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { refusalIn, whyNotOpened, whyUnavailable } from "./unavailable.js";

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

  it("is told apart from one that does not open at all", () => {
    const why = (reason: string): string => whyNotOpened(new Error(`page.goto: ${reason}`), PAGE);
    assert.equal(why("net::ERR_CONNECTION_REFUSED at https://shop.test/sale"), "Nothing answers at https://shop.test/sale. Check the address, and whether the site is running.");
    assert.equal(why("net::ERR_CERT_DATE_INVALID at https://shop.test/sale"), "Browsers do not trust the security certificate of shop.test, so https://shop.test/sale was not opened. Try again when the certificate is valid.");
    assert.equal(why("net::ERR_TOO_MANY_REDIRECTS at https://shop.test/sale"), "https://shop.test/sale keeps sending the browser somewhere else, so no page opened.");
    assert.equal(why("Download is starting"), "https://shop.test/sale is a file to download, not a web page.");
    assert.equal(why("net::ERR_EMPTY_RESPONSE at https://shop.test/sale"), "https://shop.test/sale did not open. The site may be down, or it may turn away automated browsers.");
  });
});

describe("a page that turns automated browsers away, but answers as if all was well", () => {
  const read = (text: string, more: { title?: string; fields?: number } = {}): string | null => refusalIn({ title: "", fields: 0, text, ...more });

  it("is recognized by what it says", () => {
    for (const [text, said] of [
      ["You've been blocked by network security.\n\nIf you think you've been blocked by mistake, file a ticket below.\nFile a ticket", "You've been blocked by network security."],
      ["Access Denied\nYou don't have permission to access this page on this server.\nReference #18.4f1", "Access Denied"],
      ["shop.test\nVerifying you are human. This may take a few seconds.\nPerformance & security", "Verifying you are human."],
      ["Before we continue...\nPress & Hold to confirm you are a human (and not a bot).", "Press & Hold to confirm you are a human (and not a bot)."],
      ["Enter the characters you see below\nSorry, we just need to make sure you\u2019re not a robot.", "Sorry, we just need to make sure you\u2019re not a robot."],
      ["About this page\nOur systems have detected unusual traffic from your computer network. This page checks to see if it's really you.", "Our systems have detected unusual traffic from your computer network."],
      ["Request unsuccessful. Incapsula incident ID: 443000270", "Request unsuccessful."],
    ] as const) assert.equal(read(text), said);
    assert.equal(read("As you were browsing something made us think of a machine.", { title: "Pardon Our Interruption" }), "Pardon Our Interruption");
  });

  it("is not confused with a page of the site", () => {
    assert.equal(read("Contact us\nName\nEmail\nMessage\nI'm not a robot\nSend", { fields: 3 }), null, "a form that keeps machines out");
    assert.equal(read("Name\nI am not a robot\nSend", { fields: 1 }), null, "a label to tick");
    assert.equal(read(`What to do when it says "access denied"\n${"A long article about it. ".repeat(60)}`), null, "an article about it");
    assert.equal(read("Welcome to our shop. Everything is handmade."), null);
    assert.equal(read(""), null);
  });
});
