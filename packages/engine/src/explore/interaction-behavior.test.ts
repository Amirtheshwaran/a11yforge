import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { findingFor, openTestSite, pageOf, problemsOf, type TestSite } from "./test-support.js";

/** What the scanner learns by using a page: opening things, and looking at focus. */

const dialogPage = (open: string, close: string): string => pageOf(`
  <button type="button" id="go">Continue</button> <a href="#more">More offers</a>
  <div role="dialog" aria-modal="true" aria-labelledby="t" id="box" hidden><h2 id="t">Your details</h2>
    <button type="button" id="ok">Apply</button> <button type="button" id="shut">Close</button></div>
  <script>
    const show = () => { box.hidden = false; ${open} };
    const hide = () => { box.hidden = true; ${close} };
    go.onclick = show; shut.onclick = hide;
    addEventListener("keydown", (e) => { if (e.key === "Escape" && !box.hidden) hide(); });
  </script>`);

const KEEPS_FOCUS = `ok.focus(); box.onkeydown = (e) => { if (e.key === "Tab") { e.preventDefault(); (document.activeElement === ok ? shut : ok).focus(); } };`;

const PAGES = {
  "/slow-and-far-focus": pageOf(`<a href="#a" id="slow">Slow</a> <a href="#b" id="remote">Remote</a><p id="status" style="margin-top:400px">Status</p>
    <script>const paint = (color) => () => setTimeout(() => { slow.style.background = color; }, 60); slow.onfocus = paint("#fd0"); slow.onblur = paint("");</script>`,
    "<style>a:focus { outline: none } #remote:focus ~ #status { background: #fd0 }</style>"),
  "/carousel": pageOf(`<p><a href="#before">Before</a></p>
    <div style="position:relative;width:300px;height:60px;overflow:hidden"><ul style="position:absolute;top:-120px;margin:0;padding:0;list-style:none">
      ${[1, 2, 3, 4, 5].map((n) => `<li style="height:60px"><a href="/deal-${n}">Slide ${n}</a></li>`).join("")}</ul></div>
    <p><a href="#after">After</a></p>`),
  "/closed-menu": pageOf(`<nav aria-label="Menu" style="position:fixed;top:0;left:-300px;width:280px;height:100%"><ul>
    <li><a href="/a">Shoes</a></li><li><a href="/b">Hats</a></li><li><a href="/c">Coats</a></li></ul></nav><p><a href="#x">On the page</a></p>`),
  "/faded-menu": pageOf(`<ul style="opacity:0"><li><a href="/a">Shoes</a></li><li><a href="/b">Hats</a></li></ul><p><a href="#x">On the page</a></p>`),
  "/restless": pageOf(`<p><a href="#a">One</a> <a href="#b">Two</a> <a href="#c">Three</a> <a href="#d" class="seen">Four</a></p>
    <div id="spot" style="position:absolute;left:800px;top:500px;width:90px;height:30px"></div>
    <script>let on = false; setInterval(() => { on = !on; spot.style.background = on ? "#999" : "#ddd"; }, 40);</script>`, "<style>a:focus { outline: none } .seen:focus { background: #fd0 }</style>"),
  "/smooth": pageOf(["One", "Two", "Three"].map((name) => `<p style="margin-top:1200px"><a href="#x">${name}</a></p>`).join(""), "<style>html { scroll-behavior: smooth } a:focus { outline: none }</style>"),
  "/moving-links": pageOf(`<p><a href="#a">Still</a></p><p id="ticker" style="position:relative;height:30px"><a href="#b" class="quiet" style="position:absolute">News</a></p>
    <script>let at = 0; setInterval(() => { at = (at + 7) % 60; ticker.firstElementChild.style.left = at + "px"; }, 30);</script>`, "<style>.quiet:focus { outline: none }</style>"),
  "/opens-leaky-dialog": dialogPage("ok.focus();", "go.focus();"),
  "/opens-good-dialog": dialogPage(KEEPS_FOCUS, "go.focus();"),
  "/opens-forgetful-dialog": dialogPage(KEEPS_FOCUS, ""),
  "/opens-native-dialog": pageOf(`<button type="button" id="go">Continue</button>
    <dialog id="d" aria-label="Your details"><button type="button">Apply</button></dialog><script>go.onclick = () => d.showModal();</script>`),
  "/side-effects": pageOf(`
    <button type="button" id="b1">Refresh list</button> <button type="button" id="b2">Show totals</button>
    <button type="button" id="b3">Next step</button> <button type="button" id="b4">Open help</button>
    <button type="button" id="b5">Delete account</button>
    <form action="/submitted"><button>Find it</button></form>
    <script>
      b1.onclick = () => fetch("/write", { method: "POST", body: "x" }).catch(() => undefined);
      b2.onclick = () => navigator.sendBeacon("/beacon", "x");
      b3.onclick = () => { location.href = "/elsewhere"; };
      b4.onclick = () => window.open("/popup");
      b5.onclick = () => fetch("/deleted");
      navigator.serviceWorker?.register("/worker.js").catch(() => undefined);
    </script>`),
  "/elsewhere": pageOf("<p>Elsewhere</p>"),
  "/popup": pageOf("<p>Popup</p>"),
  "/mouse-only": pageOf(`<div role="button" tabindex="0" aria-expanded="false" aria-controls="p" id="b">Filters</div><div id="p" hidden>Panel</div>
    <script>b.onclick = () => { p.hidden = !p.hidden; b.setAttribute("aria-expanded", String(!p.hidden)); };</script>`),
  "/silent-toggle": pageOf(`<button type="button" aria-expanded="false" aria-controls="p" id="b">Filters</button><div id="p" hidden>Panel</div>
    <script>b.onclick = () => { p.hidden = !p.hidden; };</script>`),
  "/no-focus-ring": pageOf(`<a href="#a">One</a> <a href="#b">Two</a> <button type="button">Three</button> <label>Name <input></label>`,
    "<style>*:focus { outline: none; }</style>"),
  "/own-focus-style": pageOf(`<a href="#a">One</a> <button type="button">Two</button>
    <input type="checkbox" id="c" class="off"><label for="c">Three</label><p style="margin-top:300px" id="far">Far away</p>`,
    `<style>*:focus { outline: none; } a:focus { background: #fd0; } button:focus-visible { text-decoration: underline; }
      .off { position: absolute; opacity: 0; } .off:focus + label { box-shadow: 0 0 0 2px #06c; }</style>`),
  "/unreachable": pageOf(`<div role="button" onclick="void 0">Open filters</div> <span onclick="void 0" style="cursor:pointer">Show more</span>
    <div onclick="void 0" style="cursor:pointer"><a href="#card">Whole card</a></div>
    <a href="#text"><span onclick="void 0">Inside a link</span></a> <label onclick="void 0">Agree <input type="checkbox"></label>
    <div role="radiogroup" aria-label="Size"><div role="radio" aria-checked="true" tabindex="0">S</div><div role="radio" aria-checked="false" tabindex="-1">M</div></div>
    <div role="button" aria-disabled="true">Not yet</div> <div role="checkbox" aria-checked="false" aria-label="Weekly">Weekly</div>`),
  "/stuck-tabs": pageOf(`<div role="tablist" aria-label="Plans"><button role="tab" aria-selected="true" type="button">Monthly</button>
    <button role="tab" aria-selected="false" tabindex="-1" type="button">Yearly</button></div>`),
  "/good-tabs": pageOf(`<div role="tablist" aria-label="Plans" id="l"><button role="tab" aria-selected="true" type="button">Monthly</button>
    <button role="tab" aria-selected="false" tabindex="-1" type="button">Yearly</button></div>
    <script>l.onkeydown = (e) => { if (e.key.startsWith("Arrow")) { const t = [...l.children]; t[(t.indexOf(document.activeElement) + 1) % 2].focus(); } };</script>`),
  "/skip-links": pageOf(`<a href="#x" class="lost">Never shown</a><a href="#y" class="shown">Shown on focus</a><p id="x">x</p><p id="y">y</p>`,
    `<style>.lost, .shown { position: absolute; left: -9999px; } .shown:focus { left: 10px; top: 10px; }</style>`),
};

const many = (count: number, make: (number: number) => string): string => Array.from({ length: count }, (_, index) => make(index + 1)).join("");
Object.assign(PAGES, {
  "/left-closed": pageOf(`<button type="button" aria-expanded="false">Menu</button>
    <button type="button" aria-expanded="false" aria-controls="q">Sleepy</button><div id="q" hidden>Text</div>`),
  "/many-links": pageOf(many(43, (n) => `<a href="#p${n}">Link ${n}</a> `), "<style>a:focus { outline: none; color: #c00; }</style>"),
  "/busy": pageOf(`${many(13, (n) => `<button type="button">Part ${n}</button>`)}<button type="button">Buy now</button><button type="button">Subscribe</button>
    ${many(12, (n) => `<button type="button" class="more" aria-expanded="false" aria-controls="s${n}">More ${n}</button><div id="s${n}" hidden>Text ${n}</div>`)}
    <button type="button" aria-expanded="false" aria-controls="gone">Log out</button>
    ${many(5, (n) => `<div role="tablist" aria-label="Tabs ${n}"><button type="button" role="tab" aria-selected="true">Tab ${n}</button></div>`)}
    <script>for (const b of document.querySelectorAll(".more")) b.onclick = () => { const p = b.nextElementSibling; p.hidden = !p.hidden; b.setAttribute("aria-expanded", String(!p.hidden)); };</script>`),
});

describe("what the scanner learns by using a page", { concurrency: 4 }, () => {
  let site: TestSite;
  before(async () => { site = await openTestSite(PAGES); });
  after(() => site.close());

  it("opens a dialog and finds that focus can leave it", async () => {
    const finding = findingFor(await site.scan("/opens-leaky-dialog"), "dialog-focus-escape");
    assert.equal(finding?.category, "confirmed-failure");
    assert.match(finding?.whatHappened ?? "", /Your details/);
    assert.match(finding?.howReproduced.join("\n") ?? "", /Continue/, "says which button opened it");
    assert.equal(finding?.highlights.length !== 0, true, "shows where focus went");
  });

  it("accepts dialogs that behave", async () => {
    const [custom, native] = await Promise.all([site.scan("/opens-good-dialog"), site.scan("/opens-native-dialog")]);
    assert.deepEqual([...problemsOf(custom), ...problemsOf(native)], []);
    for (const run of [custom, native]) {
      assert.equal(run.probeResults.find((result) => result.probeId === "dialog-behavior")?.status, "passed");
    }
  });

  it("finds that closing a dialog loses the reader's place", async () => {
    assert.deepEqual(problemsOf(await site.scan("/opens-forgetful-dialog")), ["dialog-focus-lost"]);
  });

  it("never sends data, submits a form, leaves the page or presses a risky button", async () => {
    await site.scan("/side-effects");
    const others = site.requests.filter((line) => /write|beacon|elsewhere|popup|deleted|submitted|worker/.test(line));
    assert.deepEqual(others, []);
  });

  it("says what it did not press or open", async () => {
    const run = await site.scan("/busy");
    const said = run.limitations.filter(({ code }) => code === "not-pressed").map(({ message }) => message);
    assert.deepEqual(said.sort(), [
      "1 more row of tabs was not checked.",
      "2 buttons were not pressed, because they may do something for real: \"Buy now\" and \"Subscribe\". Try them yourself with the keyboard.",
      "3 more buttons that may open a dialog were not pressed.",
      "3 more menus or sections were not opened.",
    ]);
  });

  it("says which menus it left closed, and which did not react", async () => {
    const run = await site.scan("/left-closed");
    assert.deepEqual(run.limitations.filter(({ code }) => code === "not-pressed").map(({ message }) => message).sort(), [
      "1 menu or section did not react when it was pressed, so nothing is known about it: button \"Sleepy\".",
      "1 menu or section was left closed, because its code does not say whether it is safe to press: button \"Menu\". Try it yourself with the keyboard.",
    ]);
  });

  it("says on how many controls it did not look for keyboard focus", async () => {
    const run = await site.scan("/many-links");
    assert.deepEqual(run.limitations.map(({ message }) => message), ["Whether keyboard focus can be seen was not checked on 3 more controls, because there are so many of them."]);
  });

  it("says nothing about that when it tried everything", async () => {
    const run = await site.scan("/opens-leaky-dialog");
    assert.deepEqual(run.limitations.filter(({ code }) => code === "not-pressed"), []);
  });

  it("finds a control that works with a mouse but not a keyboard", async () => {
    const finding = findingFor(await site.scan("/mouse-only"), "mouse-only-control");
    assert.equal(finding?.severity, "critical");
    assert.match(finding?.whatHappened ?? "", /Filters/);
  });

  it("finds a control that opens without telling screen readers", async () => {
    assert.deepEqual(problemsOf(await site.scan("/silent-toggle")), ["expanded-state-wrong"]);
  });

  it("finds controls that Tab never reaches, and only those", async () => {
    const finding = findingFor(await site.scan("/unreachable"), "unreachable-control");
    assert.equal(finding?.affected, 3);
    assert.match(finding?.whatHappened ?? "", /Open filters.*Show more.*Weekly/);
  });

  it("finds tabs that a keyboard cannot switch", async () => {
    const [stuck, good] = await Promise.all([site.scan("/stuck-tabs"), site.scan("/good-tabs")]);
    assert.match(findingFor(stuck, "tabs-not-reachable")?.whatHappened ?? "", /Yearly/);
    assert.deepEqual(problemsOf(good), []);
  });

  it("finds focus that cannot be seen, and leaves text fields alone", async () => {
    const run = await site.scan("/no-focus-ring");
    assert.deepEqual(problemsOf(run), ["focus-not-visible"]);
    const finding = findingFor(run, "focus-not-visible");
    assert.equal(finding?.affected, 3);
    assert.ok((finding?.highlights.length ?? 0) > 0);
  });

  it("is not fooled by something else on the page that changes by itself", async () => {
    const finding = findingFor(await site.scan("/restless"), "focus-not-visible");
    assert.deepEqual(finding?.highlights.map(({ label }) => label), ['link "One"', 'link "Two"', 'link "Three"']);
  });

  it("is not fooled by a page that scrolls smoothly", async () => {
    assert.equal(findingFor(await site.scan("/smooth"), "focus-not-visible")?.affected, 3);
  });

  it("claims nothing about a control inside something that keeps moving", async () => {
    const run = await site.scan("/moving-links");
    assert.deepEqual(problemsOf(run), []);
    const walk = run.probeResults.find(({ probeId }) => probeId === "keyboard-traversal");
    assert.match(walk?.humanSummary ?? "", /visible on the 1 control where that was checked/);
    assert.match(run.limitations.map(({ message }) => message).join("\n"), /^Whether keyboard focus can be seen could not be judged on \d+ controls?, because the page keeps moving there: link ".*Press Tab and look yourself\.$/m);
  });

  it("accepts any visible change as a focus indicator", async () => {
    assert.deepEqual(problemsOf(await site.scan("/own-focus-style")), []);
  });

  it("accepts one that a script adds late, and one that shows up far from the control", async () => {
    const run = await site.scan("/slow-and-far-focus");
    assert.deepEqual(problemsOf(run), []);
    assert.match(run.probeResults.find(({ probeId }) => probeId === "keyboard-traversal")?.humanSummary ?? "", /visible on the 2 controls where that was checked/);
  });

  it("finds focus that goes to slides and menus nobody can see", async () => {
    const [slides, menu, faded] = await Promise.all([site.scan("/carousel"), site.scan("/closed-menu"), site.scan("/faded-menu")]);
    for (const run of [slides, menu, faded]) assert.deepEqual(problemsOf(run), ["focus-out-of-sight"]);
    const finding = findingFor(slides, "focus-out-of-sight");
    assert.equal(finding?.affected, 2);
    assert.match(finding?.whatHappened ?? "", /link "Slide 1" and link "Slide 2"/);
    // The slides themselves are not on the picture, so the part that hides them is marked.
    assert.deepEqual([finding?.highlights.length, finding?.highlights[0]?.height], [1, 60]);
    assert.equal(findingFor(menu, "focus-out-of-sight")?.affected, 3);
    assert.equal(findingFor(faded, "focus-out-of-sight")?.affected, 2);
  });

  it("finds a skip link that never appears", async () => {
    const finding = findingFor(await site.scan("/skip-links"), "focus-not-visible");
    assert.equal(finding?.affected, 1);
    assert.match(finding?.whatHappened ?? "", /Never shown/);
  });
});
