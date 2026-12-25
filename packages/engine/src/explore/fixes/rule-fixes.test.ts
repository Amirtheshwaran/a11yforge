import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { findingFor, fixFor, leftOver, openTestSite, pageOf, type TestSite } from "../test-support.js";
import { contrastRatio } from "./color.js";

/** Fixes for what the automated rules report, tried on real pages. */

const PIXEL = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

const PAGES = {
  "/contrast": pageOf(`<p class="note">Grey text on white</p><p class="note">And another</p>`, "<style>.note { color: #999; }</style>"),
  "/two-backgrounds": pageOf(`<p class="tag">On white</p><div style="background:#222"><p class="tag" style="margin:0">On black</p></div>`, "<style>.tag { color: #999; }</style>"),
  "/shared-color": pageOf(`<p class="tag">On white</p><div style="background:#222"><p class="tag">One</p><p class="tag">Two</p><p class="tag">Three</p></div>
    <button type="button" class="btn"><i class="fa fa-search"></i></button>`, "<style>.tag { color: #999; margin: 0 } button { width: 40px; height: 40px; }</style>"),
  "/inherited-color": pageOf(`<div class="byline">By <b>someone</b> <i>today</i></div>`, "<style>.byline { color: #aaa; }</style>"),
  "/icon-button": pageOf(`<button type="button" class="btn"><i class="fa fa-search"></i></button> <button type="button" class="quantity-decrement"></button>`,
    "<style>button { width: 40px; height: 40px; }</style>"),
  "/image-link": pageOf(`<a href="/shoes"><img src="${PIXEL}" width="90" height="90"></a> <a href="/shoes">Running shoes</a>`),
  "/form": pageOf(`<form><div><div class="hint-label">Email address</div><input type="email"></div>
    <div>Search: <input name="q"></div> <div><input name="postal-code"></div></form>`),
  "/label-rows": pageOf(`<form><fieldset><legend>Where are you from?</legend><label>Scotland, the north</label> <input type="checkbox" name="from.scotland">
      <label>Ireland</label> <input type="checkbox" name="from.ireland"></fieldset>
    <p>Which size? <input type="radio" name="size" value="s"> Small <input type="radio" name="size" value="l"> Large</p> <p>First name <input name="a1"> Last name <input name="a2"></p></form>`),
  "/label-guesses": pageOf(`<form><p><input name="address.city"></p> <p><input type="checkbox" name="rooms" value="balcony"></p> <p><input type="checkbox" name="rooms" value="2"></p>
    <p><label for="empty"></label><input id="empty"></p></form>`),
  "/other-name": pageOf(`<button type="button" aria-label="Find"><span>Search</span><span style="display: inline-block">shop</span></button>`),
  "/two-words": pageOf(`<button type="button" aria-label="Find">Search <span>shop</span></button>`),
  "/shortcut": pageOf(`<button type="button" aria-label="Search"><span>Search</span> <span><kbd>Ctrl</kbd><kbd>K</kbd></span></button>`),
  "/no-language": `<!doctype html><html><head><title>Garden</title></head><body><main><h1>Our garden</h1><p>We have been growing vegetables for the people of this town since the spring, and you can visit us with your family at the weekend.</p></main></body></html>`,
  "/no-language-german": `<!doctype html><html><head><title>Garten</title></head><body><main><h1>Unser Garten</h1><p>Wir bauen seit dem Frühling Gemüse für die Menschen in der Stadt an, und Sie können uns mit der Familie am Wochenende besuchen.</p></main></body></html>`,
  "/unknown-image": pageOf(`<img src="/IMG_20410.jpg" width="300" height="200">`),
  "/strict-csp": { html: pageOf(`<p class="note">Grey text</p><button type="button" title="Close"></button>`, `<link rel="stylesheet" href="/site.css">`), headers: { "content-security-policy": "default-src 'none'; style-src 'self'" } },
  "/site.css": { html: ".note { color: #999 }", headers: { "content-type": "text/css" } },
  "/zoom-blocked": pageOf("<p>Text</p>", `<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">`),
  "/bad-aria": pageOf(`<div role="buton" aria-lable="x">Words</div><button type="button" aria-checked="true">Go</button>`),
  "/headings": pageOf(`<h2>Two</h2><h4>Four</h4><h5>Five</h5><h4>Four again</h4><h2>Two again</h2>`),
  "/headings-mixed": pageOf(`<h2>Two</h2><h4>Four</h4><h3>Three</h3>`),
  "/no-main": `<!doctype html><html lang="en"><head><title>Shop</title></head><body><div class="top"><a href="/">Home</a></div><div id="content"><h1>Shop</h1><p>Lots of things to buy.</p></div></body></html>`,
  "/already-good": pageOf("<p>Nothing to fix.</p>"),
  "/logo-link": pageOf(`<a href="/"><img src="/y18.svg" width="40" height="40"></a> <label for="other">Other</label><input id="other"> <select name="time0"><option>One</option></select>`),
  "/product-picture": pageOf(`<img class="product-image" src="/product.svg" width="300" height="200"><p>$18.00</p>`).replace(/Test page/g, "Everyday Ceramic Mug"),
  "/one-big-block": `<!doctype html><html lang="en"><head><title>News</title></head><body><center><table><tr><td><a href="/new">new</a> <a href="/past">past</a></td></tr><tr><td><h1>News</h1><p>${"A story about something. ".repeat(20)}</p></td></tr></table></center></body></html>`,
  "/text-links": pageOf(`<div class="card"><p>Before you travel, read <a href="/will">our advice</a> about packing light and arriving early.</p><a href="/book">Book</a></div>`,
    "<style>a { color: #0000ee; text-decoration: none } p { color: #000 }</style>"),
  "/decoration": pageOf(`<img src="/img/border_left_top.gif" width="90" height="40"><img src="/img/nav_news.gif" width="90" height="27">`),
  "/jump-links": pageOf(`<a href="#prices" class="x"></a> <a href="#n1" class="y"></a><h2 id="prices">Our prices</h2><p id="n1">1</p>`, "<style>.x, .y { display: inline-block; width: 30px; height: 30px; }</style>"),
  "/select-prompt": pageOf(`<select><option value="">Choose a country</option><option value="fr">France</option></select> <select><option>Red</option><option>Blue</option></select>
    <select><option value="0">Adult (26+)</option><option value="1">Child</option></select> <select><option value="0">Select a size</option><option value="1">Small</option></select>`),
  "/actions": pageOf(["add-to-cart", "btn show-more", "close-btn", "search-toggle"].map((name) => `<button type="button" class="${name}" style="width:40px;height:40px"></button>`).join(" ")
    + ` <button type="button" class="wide" style="width:40px;height:40px"><i class="fa fa-trash-alt"></i></button>`),
  "/twin-picture": pageOf(`<a href="/news"><img src="/bbc-blocks-dark.svg" width="90" height="40"></a> <img src="/bbc-blocks-dark.svg" alt="BBC" width="90" height="40">`),
  "/inline-colors": pageOf(`<p style="margin: 0; color: #999">Grey words</p><p><font color="#aaaaaa">Old <b>words</b></font></p>`),
  "/changes-by-itself": pageOf(`<button type="button" class="fa fa-search" id="b" style="width:40px;height:40px"></button><div id="late"></div>
    <script>new MutationObserver(() => { if (!late.childElementCount) late.innerHTML = '<img src="/x.png" width="50" height="50">'; }).observe(b, { attributes: true });</script>`),
  "/more-later": pageOf(`<a href="#a">First</a> <button type="button" class="fa fa-search"></button> <span id="room"></span>
    <script>addEventListener("keydown", () => { room.innerHTML = '<button type="button" class="fa fa-print"></button> <button type="button" class="fa fa-trash"></button>'; }, { once: true });</script>`, "<style>button { width: 40px; height: 40px }</style>"),
  "/fewer-later": pageOf(`<a href="#a">First</a> <button type="button" class="fa fa-search"></button> <span id="room"><button type="button" class="fa fa-print"></button> <button type="button" class="fa fa-trash"></button></span>
    <script>addEventListener("keydown", () => room.remove(), { once: true });</script>`, "<style>button { width: 40px; height: 40px }</style>"),
  "/outside-main": `<!doctype html><html lang="en"><head><title>Shop</title></head><body><header><a href="/">Home</a></header><div id="content"><h1>Shop</h1><p>Lots of things to buy, every day of the week.</p></div></body></html>`,
};

// Each test scans a page of its own, so they can run side by side.
describe("fixes for the automated rules", { concurrency: 3 }, () => {
  let site: TestSite;
  before(async () => { site = await openTestSite(PAGES); });
  after(() => site.close());

  it("changes a color only as much as it needs, in the page's own rule, and shows the result", async () => {
    const run = await site.scan("/contrast");
    const fix = fixFor(run, "color-contrast");
    assert.equal(fix.status, "proven");
    assert.deepEqual([fix.fixed, fix.total], [2, 2]);
    assert.equal(fix.edits.length, 1);
    assert.match(fix.edits[0]?.before ?? "", /\.note \{ color: #999/);
    const color = /color: (#[0-9a-f]{6})/.exec(fix.edits[0]?.after ?? "")?.[1] ?? "";
    const ratio = contrastRatio(color, "#ffffff");
    assert.ok(ratio >= 4.5 && ratio < 5, `${color} has a contrast of ${ratio}`);
    assert.ok(fix.code.includes(`.note`) && fix.code.includes(color), fix.code);
    assert.ok(fix.images !== null);
    for (const name of [fix.images.before, fix.images.after]) await access(join(site.runsDir, run.runId, name));
  });

  it("does not break text that was fine while fixing text that was not", async () => {
    const run = await site.scan("/two-backgrounds");
    const fix = fixFor(run, "color-contrast");
    assert.equal(fix.status, "proven");
    assert.deepEqual([fix.fixed, fix.total], [1, 1]);
    assert.deepEqual(leftOver(run), []);
  });

  it("keeps the other fixes when a color used in many places has to be changed in one", async () => {
    const run = await site.scan("/shared-color");
    const color = fixFor(run, "color-contrast");
    assert.deepEqual([color.status, color.fixed, color.total], ["proven", 1, 1]);
    assert.doesNotMatch(color.code, /^\.tag \{/, "the text on the dark background keeps its color");
    assert.equal(fixFor(run, "button-name").status, "proven");
    assert.deepEqual(leftOver(run), []);
  });

  it("finds the rule that sets a color further up the page", async () => {
    const fix = fixFor(await site.scan("/inherited-color"), "color-contrast");
    assert.equal(fix.status, "proven");
    assert.match(fix.code, /\.byline/);
  });

  it("names icon buttons from their icon, and says the words are a guess", async () => {
    const fix = fixFor(await site.scan("/icon-button"), "button-name");
    assert.equal(fix.status, "proven");
    assert.match(fix.edits[0]?.after ?? "", /<button [^>]*aria-label="Search"/);
    assert.match(fix.edits[1]?.after ?? "", /aria-label="Decrease quantity"/);
    assert.ok(fix.edits.every((edit) => edit.words?.guessed === true));
    assert.ok(fix.proof.some((line) => /looks exactly the same/.test(line)), fix.proof.join("\n"));
  });

  it("records what the browser tells screen readers, before and after", async () => {
    const [icons, pictures, colors] = await Promise.all([site.scan("/icon-button"), site.scan("/decoration"), site.scan("/contrast")]);
    assert.deepEqual(fixFor(icons, "button-name").edits.map((edit) => edit.heard), [
      { before: { role: "button", name: "" }, after: { role: "button", name: "Search" } },
      { before: { role: "button", name: "" }, after: { role: "button", name: "Decrease quantity" } },
    ]);
    assert.deepEqual(fixFor(pictures, "image-alt").edits.map((edit) => edit.heard?.after), [{ role: "", name: "" }, { role: "image", name: "News" }], "a decoration is skipped without a word");
    assert.equal(fixFor(colors, "color-contrast").edits[0]?.heard, null, "nobody hears a color");
  });

  it("reuses the words of another link to the same place", async () => {
    const run = await site.scan("/image-link");
    const words = fixFor(run, "image-alt").edits[0]?.words;
    assert.equal(words?.text, "Running shoes");
    assert.equal(words?.guessed, false);
    assert.equal(fixFor(run, "link-name").status, "proven");
    assert.deepEqual(leftOver(run), []);
  });

  it("connects a field to the words people already see next to it", async () => {
    const fix = fixFor(await site.scan("/form"), "label");
    assert.equal(fix.status, "proven");
    assert.deepEqual(fix.edits.flatMap((edit) => (edit.words === null ? [] : [[edit.words.text, edit.words.guessed]])), [["Email address", false], ["Search", false], ["Postal code", true]]);
    assert.ok(fix.edits.every((edit) => !edit.before.includes("style=")), "taking pictures leaves an empty style attribute behind, which is not the page's own code");
  });

  it("uses the words that belong to each field in a row, not words from the code", async () => {
    const run = await site.scan("/label-rows");
    const { edits, status } = fixFor(run, "label");
    assert.equal(status, "proven");
    assert.deepEqual(edits.flatMap(({ words }) => (words === null ? [] : [[words.text, words.guessed]])),
      [["Scotland, the north", false], ["Ireland", false], ["Small", true], ["Large", true], ["First name", true], ["Last name", true]]);
    assert.ok(edits.some(({ after: is }) => /^<label for="[\w-]+">$/.test(is)), "a label that is there already is connected, not repeated");
  });

  it("guesses a name from the code only when it says something about this field", async () => {
    const fix = fixFor(await site.scan("/label-guesses"), "label");
    assert.deepEqual([fix.status, fix.fixed, fix.total], ["partial", 2, 4]);
    assert.deepEqual(fix.edits.map(({ words }) => [words?.text, words?.guessed]), [["Address city", true], ["Balcony", true]]);
  });

  it("starts a control's name with the words people see on it, written as people see them", async () => {
    assert.match(fixFor(await site.scan("/two-words"), "label-content-name-mismatch").edits[0]?.after ?? "", /aria-label="Search shop – Find"/);
    const finding = findingFor(await site.scan("/other-name"), "label-content-name-mismatch");
    assert.ok(finding !== undefined);
    assert.doesNotMatch(JSON.stringify(finding.fix), /Searchshop/);
  });

  it("does not take a keyboard shortcut on a button for its name", async () => {
    assert.deepEqual((await site.scan("/shortcut")).findings, []);
  });

  it("works out the page's language from its text", async () => {
    const [english, german] = await Promise.all([site.scan("/no-language"), site.scan("/no-language-german")]);
    assert.match(fixFor(english, "html-has-lang").edits[0]?.after ?? "", /<html lang="en">/);
    assert.match(fixFor(german, "html-has-lang").edits[0]?.after ?? "", /<html lang="de">/);
  });

  it("does not invent a description for a picture it knows nothing about", async () => {
    const finding = findingFor(await site.scan("/unknown-image"), "image-alt");
    assert.ok(finding !== undefined);
    assert.equal(finding.fix, null);
  });

  it("can test fixes on a page with a strict content security policy", async () => {
    const run = await site.scan("/strict-csp");
    assert.equal(fixFor(run, "color-contrast").status, "proven");
    assert.match(fixFor(run, "color-contrast").cause, /site\.css/);
  });

  it("lets people zoom", async () => {
    const fix = fixFor(await site.scan("/zoom-blocked"), "meta-viewport");
    assert.match(fix.edits[0]?.after ?? "", /content="width=device-width, initial-scale=1"/);
  });

  it("removes roles and attributes that do not exist or do not belong", async () => {
    const run = await site.scan("/bad-aria");
    assert.ok(run.findings.length > 0);
    assert.deepEqual(leftOver(run), []);
  });

  it("moves a whole group of headings up together", async () => {
    const run = await site.scan("/headings");
    const fix = fixFor(run, "heading-order");
    assert.equal(fix.status, "proven");
    assert.deepEqual(fix.edits.map((edit) => edit.after), ['<h4 aria-level="3">', '<h5 aria-level="4">', '<h4 aria-level="3">']);
  });

  it("leaves out headings that already have the right level", async () => {
    const fix = fixFor(await site.scan("/headings-mixed"), "heading-order");
    assert.equal(fix.status, "proven");
    assert.deepEqual(fix.edits.map((edit) => edit.after), ['<h4 aria-level="3">']);
  });

  it("marks the main content", async () => {
    const fix = fixFor(await site.scan("/no-main"), "landmark-one-main");
    assert.match(fix.edits[0]?.after ?? "", /<div id="content" role="main">/);
  });

  it("only suggests words that mean something", async () => {
    const run = await site.scan("/logo-link");
    assert.deepEqual(fixFor(run, "link-name").edits.map((edit) => edit.words?.text), ["Home"]);
    assert.deepEqual(fixFor(run, "select-name").edits.map((edit) => edit.words?.text), ["Time"]);
  });

  it("offers a page's title as a guess for its main picture", async () => {
    const words = fixFor(await site.scan("/product-picture"), "image-alt").edits[0]?.words;
    assert.equal(words?.text, "Everyday Ceramic Mug");
    assert.equal(words?.guessed, true);
  });

  it("says what a button does when its own name in the code says so", async () => {
    const { edits } = fixFor(await site.scan("/actions"), "button-name");
    assert.deepEqual(edits.map(({ words }) => [words?.text, words?.from]), [
      ["Add to cart", "its class name in the code (add-to-cart)"], ["Show more", "its class name in the code (show-more)"], ["Close", "its class name in the code (close-btn)"],
      ["Search", "its class name in the code (search-toggle)"], ["Delete", "the icon's name in the code (fa-trash-alt)"],
    ]);
  });

  it("uses the description that the same picture has elsewhere on the page", async () => {
    const words = fixFor(await site.scan("/twin-picture"), "link-name").edits[0]?.words;
    assert.deepEqual([words?.text, words?.guessed], ["BBC", false]);
  });

  it("does not call the whole page its main content", async () => {
    const finding = findingFor(await site.scan("/one-big-block"), "landmark-one-main");
    assert.ok(finding !== undefined);
    assert.equal(finding.fix, null);
  });

  it("underlines links inside text only, and shows the page's own rule only when it has one", async () => {
    const fix = fixFor(await site.scan("/text-links"), "link-in-text-block");
    assert.equal(fix.status, "proven");
    assert.match(fix.code, /\.card p a \{\s+text-decoration: underline/);
    assert.equal(fix.edits[0]?.before, "", "this is a new rule, not a change to an old one");
    assert.match(fix.cause, /"a \{ text-decoration: none; \}"/);
  });

  it("leaves decoration silent and describes the rest", async () => {
    const { edits } = fixFor(await site.scan("/decoration"), "image-alt");
    assert.deepEqual(edits.map((edit) => [edit.words?.text, edit.words?.guessed]), [["", true], ["News", true]]);
    assert.match(edits[0]?.after ?? "", /alt=""/);
  });

  it("names a link that jumps within the page after the place it jumps to, when that has a title", async () => {
    const fix = fixFor(await site.scan("/jump-links"), "link-name");
    assert.deepEqual([fix.status, fix.fixed, fix.total], ["partial", 1, 2]);
    assert.equal(fix.edits[0]?.words?.text, "Our prices");
  });

  it("names a drop-down after its prompt, but not after an ordinary option", async () => {
    const fix = fixFor(await site.scan("/select-prompt"), "select-name");
    assert.deepEqual(fix.edits.map((edit) => edit.words?.text), ["Country", "Size"], "\"Adult (26+)\" is an answer, not a question");
    assert.equal(fix.status, "partial");
  });

  it("changes a color where it is written, also on the element itself", async () => {
    const fix = fixFor(await site.scan("/inline-colors"), "color-contrast");
    assert.equal(fix.status, "proven");
    assert.equal(fix.code, "");
    assert.match(fix.edits[0]?.after ?? "", /<p style="margin: 0; color: #[0-9a-f]{6}">/, "the rest of the style stays as it was written");
    assert.match(fix.edits[1]?.after ?? "", /<font color="#[0-9a-f]{6}">/);
    assert.ok(fix.images !== null, "people can see this change");
  });

  it("still proves its fixes when the page changes by itself meanwhile", async () => {
    const run = await site.scan("/changes-by-itself");
    assert.equal(fixFor(run, "button-name").status, "proven");
  });

  it("counts what the check found when there are more or fewer of them later, and says so", async () => {
    const [more, fewer] = (await Promise.all([site.scan("/more-later"), site.scan("/fewer-later")])).map((run) => findingFor(run, "button-name"));
    assert.deepEqual([more?.affected, more?.fix?.status, more?.fix?.fixed, more?.fix?.total], [1, "proven", 1, 1]);
    assert.equal(more?.fix?.proof[0], "Made this change on the page in a real browser and ran the same check again: all 3 elements pass now. When the problem was found, there was 1.");
    assert.deepEqual([fewer?.affected, fewer?.fix?.status, fewer?.fix?.fixed, fewer?.fix?.total], [3, "partial", 1, 3], "nothing is known about the two that were gone");
    assert.equal(fewer?.fix?.proof[0], "Made this change on the page in a real browser and ran the same check again: it passes now. When the problem was found, there were 3.");
  });

  it("says when another fix on the page solves a problem too", async () => {
    const fix = fixFor(await site.scan("/outside-main"), "region");
    assert.equal(fix.status, "proven");
    assert.match(fix.summary, /other fix/);
  });

  it("changes nothing on a page without problems", async () => {
    const run = await site.scan("/already-good");
    assert.deepEqual(run.findings, []);
  });
});
