import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { chromium, type Browser, type Page } from "playwright";
import { findCover, focusShows, type Cover } from "./focus-visibility.js";
import { installPageTools, type ElementFacts } from "./page-tools.js";
import { pageOf } from "./test-support.js";

/** How the scanner decides whether someone can see where keyboard focus is. */
describe("looking for keyboard focus", () => {
  let browser: Browser;
  let page: Page;
  let pictures = 0;
  before(async () => {
    browser = await chromium.launch();
    page = await browser.newPage();
    await page.addInitScript(installPageTools);
    await page.goto("about:blank");
    const take = page.screenshot.bind(page);
    page.screenshot = (options) => {
      pictures += 1;
      return take(options);
    };
  });
  after(() => browser.close());

  /** Shows the page, presses Tab this often, and looks. */
  const look = async (body: string, style: string, presses: number, script = ""): Promise<{ answer: string; facts: ElementFacts; pictures: number }> => {
    await page.setContent(pageOf(`${body}<script>${script}</script>`, `<style>${style}</style>`));
    for (let press = 0; press < presses; press += 1) await page.keyboard.press("Tab");
    const facts = await page.evaluate(() => window.__a11yforge.describe(window.__a11yforge.activeElement()!));
    pictures = 0;
    const { answer, box } = await focusShows(page, facts);
    return { answer, facts: { ...facts, box }, pictures };
  };
  const strip = `<div id="strip">${Array.from({ length: 12 }, (_, index) => `<a href="#p${index}">Product ${index + 1}</a>`).join("")}</div>`;
  const STRIP = "#strip { display: flex; gap: 20px; overflow-x: auto; scroll-behavior: smooth; } #strip a { flex: 0 0 300px; height: 200px; background: #eee; outline: none; }";

  it("waits for a control that is still moving into view", async () => {
    const seen = await look(strip, `${STRIP} #strip a:focus { background: #ffd; }`, 9);
    assert.equal(seen.answer, "yes");
    assert.ok(seen.pictures <= 6, `needed ${seen.pictures} pictures`);
    assert.deepEqual(seen.facts.box, await page.evaluate((id) => window.__a11yforge.boxOf(window.__a11yforge.byId(id)!), seen.facts.id), "says where it is now");
  });

  it("is not fooled by something that changes elsewhere on the screen", async () => {
    const seen = await look(`<a href="#a" id="go">Shoes</a><div id="far"></div>`, "a { outline: none; } #far { position: fixed; right: 40px; bottom: 40px; width: 200px; height: 200px; background: #eee; } #go:focus + #far { background: #fc0; }", 1);
    assert.equal(seen.answer, "elsewhere");
  });

  it("still says no when something far away changes by itself", async () => {
    // Two colors in turn look like a sign of focus every now and then.
    for (let round = 0; round < 6; round += 1) {
      const blinking = await look(`<a href="#a">Shoes</a><div id="far"></div>`, "a { outline: none; } #far { position: fixed; right: 40px; bottom: 40px; width: 200px; height: 200px; }", 1, `let on = false; setInterval(() => { on = !on; far.style.background = on ? "#999" : "#ddd"; }, 40);`);
      assert.equal(blinking.answer, "no", `round ${round}`);
    }
    const seen = await look(`<a href="#a">Shoes</a><div id="far"></div>`, "a { outline: none; } #far { position: fixed; right: 40px; bottom: 40px; width: 200px; height: 200px; animation: none; }", 1, `let n = 0; setInterval(() => { n += 40; far.style.background = "hsl(" + n + " 80% 60%)"; }, 60);`);
    assert.equal(seen.answer, "no");
  });

  it("accepts a frame around the card that the control is in", async () => {
    const seen = await look(`<div id="card"><a href="#a">Shoes</a></div>`, "a { outline: none; } #card { width: 700px; height: 400px; display: grid; place-items: center; } #card:focus-within { outline: 4px solid #000; }", 1);
    assert.equal(seen.answer, "yes");
  });

  /** Shows this box over a link, and says what is found there. */
  const over = async (box: string): Promise<Cover | null> => {
    await page.setContent(pageOf(`<p style="margin-top:600px"><a href="#a" id="go">Shoes</a></p>${box}`));
    return page.evaluate(findCover, await page.evaluate(() => window.__a11yforge.idOf(document.querySelector("#go")!)));
  };

  it("says what lies over a control as people see it", async () => {
    const wrapped = await over(`<div aria-label="More information" style="position:fixed;inset:0;pointer-events:none">
      <section style="position:absolute;left:0;right:20px;bottom:0;height:200px;background:#fff;pointer-events:auto"><h2>Your privacy</h2><p>We use cookies.</p></section></div>`);
    assert.equal(wrapped?.called, 'the bar "Your privacy"');
    assert.deepEqual([wrapped?.box?.y, wrapped?.box?.height], [520, 200], "the part that can be seen, not the wrapper");
    assert.deepEqual(wrapped?.room, { edge: "bottom", size: 200 });
    const bar = 'style="position:fixed;left:0;right:0;bottom:0;height:200px;background:#fff"';
    assert.equal((await over(`<footer ${bar}><a href="#b">Imprint</a></footer>`))?.called, "the footer");
    assert.equal((await over(`<div ${bar.replace("bottom:0;height:200px", "top:0;height:720px")}>Our logo <nav><a href="#b">Shoes</a></nav></div>`))?.called, "the header");
    assert.equal((await over(`<div ${bar}></div>`))?.called, "the bar");
    assert.equal((await over(`<div ${bar.replace("right:0", "width:400px")}>Chat with us</div>`))?.called, 'the box "Chat with us"');
    assert.equal((await over(`<div ${bar}>We use cookies and similar means to find out how people use this website.</div>`))?.called, 'the bar "We use cookies and similar means to find out how people use…"');
  });

  it("does not take a see-through box, or one that only covers a part, for a cover", async () => {
    assert.equal(await over('<div style="position:fixed;inset:0;background:#fff;opacity:.9">Loading</div>'), null);
    assert.equal(await over('<div style="position:fixed;left:0;width:30px;top:0;bottom:0;background:#fff"></div>'), null);
    assert.equal(await over('<div style="position:absolute;inset:0;background:#fff">Part of the page</div>'), null, "what scrolls along is not a bar");
  });

  it("says no when nothing changes, wherever the control ends up", async () => {
    const unseen = await look(strip, STRIP, 9);
    assert.equal(unseen.answer, "no");
    assert.deepEqual(unseen.facts.box, await page.evaluate((id) => window.__a11yforge.boxOf(window.__a11yforge.byId(id)!), unseen.facts.id));
  });
});
