import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { chromium, type Browser, type Page } from "playwright";
import { installPageTools } from "./page-tools.js";
import { pageOf } from "./test-support.js";

/** The helpers every probe relies on, checked against real browser elements. */
describe("page tools", () => {
  let browser: Browser;
  let page: Page;
  before(async () => {
    browser = await chromium.launch();
    const context = await browser.newContext();
    await context.addInitScript(installPageTools);
    page = await context.newPage();
    await page.goto("about:blank");
  });
  after(() => browser.close());
  const show = async (body: string): Promise<void> => {
    await page.setContent(pageOf(body));
  };

  it("gives every element a selector that finds exactly that element", async () => {
    await show(`<div id="same"><b>1</b></div><div id="same"><b>2</b></div><p id=":r5:"><i>3</i><i>4</i></p>
      <section id="real"><a href="#">5</a><a href="#">6</a></section>`);
    const wrong = await page.evaluate(() => {
      const tools = window.__a11yforge;
      return Array.from(document.querySelectorAll("*")).filter((el) => tools.find(tools.selectorOf(el)) !== el).map((el) => el.outerHTML);
    });
    assert.deepEqual(wrong, []);
    const selectors = await page.evaluate(() => Array.from(document.querySelectorAll("a, i")).map((el) => window.__a11yforge.selectorOf(el)));
    assert.equal(selectors.at(-1), "#real > a:nth-of-type(2)");
    assert.ok(selectors.every((selector) => !selector.includes("r5")), "generated ids change on every load");
  });

  it("finds elements inside open shadow roots", async () => {
    await show(`<div id="host"></div>`);
    const result = await page.evaluate(() => {
      const root = document.querySelector("#host")!.attachShadow({ mode: "open" });
      root.innerHTML = `<button>One</button><button>Two</button>`;
      const second = root.querySelectorAll("button")[1]!;
      second.focus();
      const tools = window.__a11yforge;
      const selector = tools.selectorOf(second);
      return { selector, found: tools.find(selector) === second, focused: tools.activeElement() === second, stops: tools.tabStops().length };
    });
    assert.deepEqual(result, { selector: "#host >>> button:nth-of-type(2)", found: true, focused: true, stops: 2 });
  });

  it("reads the name a screen reader would announce", async () => {
    await show(`
      <button data-n="Close"><svg><title>Close</title></svg></button>
      <a href="#" data-n="Team photo"><img alt="Team photo" src="data:,"></a>
      <button data-n=""><span aria-hidden="true">×</span></button>
      <label>Email <input data-n="Email"></label>
      <span id="l1">Search</span><input aria-labelledby="l1" data-n="Search">
      <iframe id="l2" title="Weather"></iframe><div role="dialog" aria-labelledby="l2" data-n="Weather"></div>
      <input placeholder="Your city" data-n="Your city">
      <input type="submit" data-n="Submit">
      <iframe title="Map" data-n="Map"></iframe>`);
    const names = await page.evaluate(() => Array.from(document.querySelectorAll("[data-n]"))
      .map((el) => [el.getAttribute("data-n"), window.__a11yforge.nameOf(el)]));
    for (const [expected, actual] of names) assert.equal(actual, expected);
    assert.equal(names.length, 9);
  });

  it("keeps words apart where the page does, and only there", async () => {
    await show(`<button data-n="Save"><b>S</b>ave</button> <h2 data-n="Our prices">Our<br>prices</h2> <h2 data-n="Our prices"><div>Our</div><div>prices</div></h2>
      <button data-n="Search Ctrl K"><span>Search</span><span style="display: inline-flex"><kbd>Ctrl</kbd><kbd>K</kbd></span></button>`);
    const names = await page.evaluate(() => Array.from(document.querySelectorAll("[data-n]"))
      .map((el) => [el.getAttribute("data-n"), window.__a11yforge.nameOf(el), window.__a11yforge.textOf(el)]));
    for (const [expected, name, text] of names) assert.deepEqual([name, text], [expected, expected]);
    assert.equal(names.length, 4);
  });

  it("measures only the part of an element that is on show", async () => {
    await show(`<style>div, i { margin: 0; padding: 0; } .slides { width: 200px; height: 100px; overflow: hidden; } .slides > * { height: 100px; }</style>
      <div class="slides"><div data-size="200x100">1</div><div data-size="none">2</div></div>
      <div class="slides"><div data-size="200x40" style="margin-top: 60px">Half</div></div>
      <div class="slides" style="height: 0"><div data-size="none">Closed</div></div>
      <div class="slides"><div data-size="300x100" style="position: absolute; width: 300px">Not placed in it</div></div>
      <div class="slides" style="position: relative"><div data-size="200x100" style="position: absolute; width: 300px">Placed in it</div></div>
      <div class="slides"><div data-size="300x100" style="position: fixed; width: 300px">Not placed in it either</div></div>
      <span style="overflow: hidden"><i data-size="300x50" style="display: inline-block; width: 300px; height: 50px">Lines of text cut nothing off</i></span>`);
    const sizes = await page.evaluate(() => Array.from(document.querySelectorAll("[data-size]"), (el) => {
      const box = window.__a11yforge.boxOf(el);
      return [el.textContent, el.getAttribute("data-size"), box === null ? "none" : `${box.width}x${box.height}`];
    }));
    for (const [words, expected, actual] of sizes) assert.equal(actual, expected, words ?? "");
    assert.equal(sizes.length, 8);
  });

  it("brings a slide into view, and puts everything back", async () => {
    await show(`<div style="height: 2000px"></div><div id="slides" style="width: 200px; height: 100px; overflow: hidden"><div style="height: 100px">1</div><div id="second" style="height: 100px">2</div></div><div style="height: 2000px"></div>`);
    const seen = await page.evaluate(() => {
      const tools = window.__a11yforge;
      const [slides, second] = [document.querySelector("#slides")!, document.querySelector("#second")!];
      const places = (): number[] => [window.scrollY, slides.scrollTop];
      window.scrollTo(0, 30);
      const [before, hidden] = [places(), tools.boxOf(second)];
      tools.bringIntoView(second);
      tools.bringIntoView(slides.firstElementChild!);
      tools.bringIntoView(second);
      const shown = tools.boxOf(second);
      tools.scrollBack();
      return { before, hidden, height: shown?.height, after: places() };
    });
    assert.deepEqual(seen, { before: [30, 0], hidden: null, height: 100, after: [30, 0] });
  });

  it("tells what is around an element", async () => {
    await show(`<style>.x { color: red }</style><div id="list" class="card  big"><h2>Buttons</h2><script>let a;</script><p><button></button></p><p>After it come <b>more</b> words</p></div>`);
    const [button, card] = await page.evaluate(() => ["button", "#list"].map((selector) => window.__a11yforge.aroundOf(document.querySelector(selector)!)));
    assert.deepEqual(button, { text: "", before: "Test page Buttons", after: "After it come more words", inside: ['<div id="list" class="card big">'] });
    assert.deepEqual(card, { text: "Buttons After it come more words", before: "Test page", after: "", inside: [] });
  });

  it("shows a tag as it is written, without the whole code of a picture", async () => {
    await show(`<a href="/a?b=1&amp;c=2" title='Say "hi"' style="">x</a><img alt="" src="data:image/png;base64,${"A".repeat(5000)}">`);
    const tags = await page.evaluate(() => Array.from(document.querySelectorAll("a, img")).map((el) => window.__a11yforge.openingTag(el)));
    assert.equal(tags[0], '<a href="/a?b=1&amp;c=2" title="Say &quot;hi&quot;">');
    assert.match(tags[1] ?? "", /^<img alt="" src="data:image\/png;base64,A+…">$/);
    assert.ok((tags[1] ?? "").length < 120);
  });

  it("says when a control has no name, and does not read a dialog's contents as its name", async () => {
    await show(`<button data-l="unnamed button"></button> <a href="#" data-l="unnamed link"><img src="data:,"></a> <p data-l='p "Words"'>Words</p>
      <dialog open data-l="unnamed dialog"><h2>Heading</h2><p>Contents</p></dialog>
      <dialog open aria-label="Search" data-l='dialog "Search"'><p>Contents</p></dialog>
      <nav data-l="navigation"><a href="#">Home</a></nav>`);
    const labels = await page.evaluate(() => Array.from(document.querySelectorAll("[data-l]"))
      .map((el) => [el.getAttribute("data-l"), window.__a11yforge.describe(el).label]));
    for (const [expected, actual] of labels) assert.equal(actual, expected);
  });

  it("knows what is on screen, floated content included", async () => {
    await show(`<a href="#" id="floated" style="display:block"><span style="float:left">Words</span></a>
      <a href="#" id="empty"></a><a href="#" id="invisible" style="visibility:hidden">Words</a><a href="#" id="plain">Words</a>`);
    const rendered = await page.evaluate(() => ["floated", "empty", "invisible", "plain"]
      .filter((id) => window.__a11yforge.isRendered(document.querySelector(`#${id}`)!)));
    assert.deepEqual(rendered, ["floated", "plain"]);
  });

  it("lists what Tab reaches: one stop per radio group, nothing disabled, inert or folded away", async () => {
    await show(`<a href="#">a</a><button disabled>b</button><fieldset disabled><input aria-label="c"></fieldset>
      <input type="radio" name="g" aria-label="d"><input type="radio" name="g" aria-label="e">
      <div inert><button>f</button></div><details><summary>g</summary><button>h</button></details>
      <div tabindex="0">i</div><div tabindex="-1">j</div>`);
    const stops = await page.evaluate(() => window.__a11yforge.tabStops().map((el) => window.__a11yforge.nameOf(el)));
    assert.deepEqual(stops, ["a", "d", "g", "i"]);
  });
});
