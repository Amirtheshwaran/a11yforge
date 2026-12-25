import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ExplorationRun } from "@a11yforge/shared";
import { fixFor, findingFor, openTestSite, pageOf, rowsBehind, type TestSite } from "../test-support.js";

/** Fixes for what people run into with a keyboard, proven by doing the same thing again. */

const leakyDialog = (attributes: string): string => `<button type="button" id="go">Continue</button> <a href="#help">Also behind</a>
  <div role="dialog" aria-modal="true" ${attributes} id="d" hidden style="position:fixed;inset:80px;background:#fff">
    <h2 id="t">Your details</h2><label>Name <input id="n"></label> <button type="button" id="shut">Close</button></div>
  <script>go.onclick = () => { d.hidden = false; n.focus(); }; shut.onclick = () => { d.hidden = true; };
    document.onkeydown = (e) => { if (e.key === "Escape") d.hidden = true; };</script>`;

const PAGES = {
  "/leaky-dialog": pageOf(leakyDialog(`aria-labelledby="t"`)),
  "/made-on-demand": pageOf(`<button type="button" id="go">Continue</button> <a href="#help">Also behind</a>
    <script>go.onclick = () => { const d = document.createElement("div"); d.innerHTML = '<div role="dialog" aria-modal="true" aria-label="Your details" style="position:fixed;inset:80px;background:#fff"><button type="button">Save it</button> <button type="button">Close</button></div>';
      document.body.append(d); d.querySelector("button").focus(); d.querySelectorAll("button")[1].onclick = () => d.remove(); };
      document.onkeydown = (e) => { if (e.key === "Escape") document.querySelector("[role=dialog]")?.parentElement.remove(); };</script>`),
  "/unnamed-dialog": pageOf(leakyDialog("")),
  "/no-focus-ring": pageOf(`<a href="#1" class="nav">One</a> <a href="#2" class="nav">Two</a> <button type="button">Three</button>`, "<style>a:focus, button:focus { outline: none; }</style>"),
  "/hidden-skip-link": pageOf(`<a href="#c" class="skip">Skip to content</a> <a href="#x">Visible</a><p id="c">Content</p>`, "<style>.skip { position: absolute; left: -9999px; }</style>"),
  "/div-button": pageOf(`<div class="filter" onclick="document.title = 'pressed'">Open filters</div> <div role="button" class="more">Show more</div>`),
  "/mouse-only": pageOf(`<div role="button" tabindex="0" aria-expanded="false" aria-controls="panel" id="b">Filters</div><div id="panel" hidden>Size and color</div>
    <script>b.onclick = () => { panel.hidden = !panel.hidden; b.setAttribute("aria-expanded", String(!panel.hidden)); };</script>`),
  "/silent-toggle": pageOf(`<button type="button" aria-expanded="false" aria-controls="panel" id="b">Shipping</button><div id="panel" hidden>Two to four days</div>
    <script>b.onclick = () => { panel.hidden = !panel.hidden; };</script>`),
  "/stuck-tabs": pageOf(`<div role="tablist" aria-label="Plans"><button role="tab" aria-selected="true" type="button">Monthly</button>
    <button role="tab" aria-selected="false" tabindex="-1" type="button">Yearly</button></div>`),
  "/trap": pageOf(`<a href="#a">First</a> <label>Editor <textarea id="ed"></textarea></label> <button type="button">After</button>
    <script>ed.addEventListener("keydown", (e) => { if (e.key === "Tab") { e.preventDefault(); ed.value += "  "; } });</script>`),
  "/two-dialogs": pageOf(["First step", "Second step"].map((title, n) => `<button type="button" id="b${n}">Open ${title}</button>
    <div role="dialog" id="d${n}" class="box${n}" hidden style="position:fixed;inset:80px;background:#fff"><h2>${title}</h2><button type="button">Fine</button></div>
    <script>b${n}.onclick = () => { d${n}.hidden = false; d${n}.querySelector("button").focus(); };
      addEventListener("keydown", (e) => { if (e.key === "Escape" && !d${n}.hidden) { d${n}.hidden = true; b${n}.focus(); } });</script>`).join("")),
  "/folding": pageOf(`<button type="button" aria-expanded="false" aria-controls="panel" id="b">Shipping</button><div id="panel">Two to four days</div>
    <script>b.onclick = () => panel.classList.toggle("open");</script>`, "<style>#panel { max-height: 0; overflow: hidden; transition: max-height .1s } #panel.open { max-height: 200px }</style>"),
  "/drawn-checkbox": pageOf(`<label class="choice"><input type="checkbox"><span>Weekly news</span></label> <div><input type="checkbox" id="c" class="off"><label for="c">Daily news</label></div>`,
    "<style>input { position: absolute; opacity: 0; outline: none; }</style>"),
  "/many-links": pageOf(`<div class="menu">${Array.from({ length: 14 }, (_, n) => `<p><a href="#${n}">Link ${n}</a></p>`).join("")}</div>`, "<style>a { outline: none !important; }</style>"),
  // Every look at a control takes long here, because something keeps changing at the other end of the screen.
  "/slow-to-check": pageOf(`<div style="columns:4">${Array.from({ length: 80 }, (_, index) => `<p><a href="#${index}">Link ${index + 1}</a></p>`).join("")}</div>
    <div id="far" style="position:fixed;right:0;bottom:0;width:90px;height:60px"></div><script>let n = 0; setInterval(() => { n += 40; far.style.background = "hsl(" + n + " 80% 60%)"; }, 60);</script>`,
    "<style>a:focus { outline: none }</style>"),
  "/bar-below": rowsBehind("left:0;right:0;bottom:0;height:130px", "padding-bottom:130px"),
  "/bar-over-end": rowsBehind("left:0;right:0;bottom:0;height:130px"),
  "/bar-above": rowsBehind("left:0;right:0;top:0;height:130px", "padding-top:130px"),
  "/bar-over-list": rowsBehind("left:0;right:0;bottom:0;height:130px", "position:absolute;inset:0;overflow:auto"),
  "/asks-once": rowsBehind("left:0;right:0;bottom:0;height:130px", "padding-bottom:130px").replace('<div style="position:fixed', '<div id="bar" hidden style="position:fixed')
    // Like many of them, it takes the focus while someone is on the way through the page.
    .replace("Free delivery until Sunday", '<button type="button" id="ok">Fine</button>')
    .replace("</main>", '<script>bar.hidden = document.cookie.includes("seen"); document.cookie = "seen=1"; let presses = 0; onkeydown = ({ key }) => { presses += key === "Tab"; if (presses === 3 && !bar.hidden) setTimeout(() => ok.focus()); };</script></main>'),
  "/box-beside": rowsBehind("left:0;top:0;bottom:0;width:400px"),
  "/carousel": pageOf(`<p><a href="#before">Before</a></p>
    <div class="window" style="position:relative;width:300px;height:60px;overflow:hidden"><ul style="position:absolute;top:-120px;margin:0;padding:0;list-style:none">
      ${[1, 2, 3, 4, 5].map((n) => `<li style="height:60px"><a href="/deal-${n}">Slide ${n}</a></li>`).join("")}</ul></div>
    <p><a href="#after">After</a></p>`),
  "/closed-menu": pageOf(`<nav aria-label="Menu" style="position:fixed;top:0;left:-300px;width:280px;height:100%"><ul>
    <li><a href="/a">Shoes</a></li><li><a href="/b">Hats</a></li><li><a href="/c">Coats</a></li></ul></nav><p><a href="#x">On the page</a></p>`),
  "/faded-menu": pageOf(`<ul style="opacity:0"><li><a href="/a">Shoes</a></li><li><a href="/b">Hats</a></li></ul><p><a href="#x">On the page</a></p>`),
  "/refocusing-trap": pageOf(`<a href="#a">First</a> <label>Code <input id="ed"></label> <button type="button">After</button>
    <script>ed.addEventListener("blur", () => setTimeout(() => ed.focus()));</script>`),
};

// Each test scans a page of its own, so they can run side by side.
describe("fixes for keyboard and screen reader behavior", { concurrency: 4 }, () => {
  let site: TestSite;
  before(async () => { site = await openTestSite(PAGES); });
  after(() => site.close());

  it("keeps focus inside a dialog and gives it back afterwards", async () => {
    const run = await site.scan("/leaky-dialog");
    const escape = fixFor(run, "dialog-focus-escape");
    assert.equal(escape.status, "proven");
    assert.equal(escape.language, "js");
    assert.match(escape.code, /inert/);
    assert.ok(escape.proof.some((line) => /Continue/.test(line) && /Tab/.test(line)), escape.proof.join("\n"));
    assert.equal(fixFor(run, "dialog-focus-lost").code, escape.code);
  });

  it("does the same for a dialog that only exists while it is open", async () => {
    const run = await site.scan("/made-on-demand");
    assert.equal(fixFor(run, "dialog-focus-escape").status, "proven");
  });

  it("names a dialog after its heading, as the browser reads it", async () => {
    const fix = fixFor(await site.scan("/unnamed-dialog"), "dialog-missing-name");
    assert.match(fix.edits[0]?.after ?? "", /aria-labelledby="t"/);
    assert.deepEqual(fix.edits[0]?.words, { text: "Your details", from: "its own heading", guessed: false });
    assert.deepEqual(fix.edits[0]?.heard, { before: { role: "dialog", name: "" }, after: { role: "dialog", name: "Your details" } });
  });

  it("makes focus visible, says which rule hid it and shows the difference", async () => {
    const fix = fixFor(await site.scan("/no-focus-ring"), "focus-not-visible");
    assert.equal(fix.status, "proven");
    assert.match(fix.code, /:focus-visible/);
    assert.match(fix.cause, /a:focus.*outline: none/);
    assert.ok(fix.images !== null);
  });

  it("brings a hidden skip link into view when it has focus", async () => {
    const fix = fixFor(await site.scan("/hidden-skip-link"), "focus-not-visible");
    assert.equal(fix.status, "proven");
    assert.match(fix.code, /\.skip:focus/);
  });

  it("makes a control reachable, and checks that Enter and Space press it", async () => {
    const fix = fixFor(await site.scan("/div-button"), "unreachable-control");
    assert.equal(fix.status, "proven");
    assert.match(fix.edits[0]?.after ?? "", /<div class="filter"[^>]* role="button" tabindex="0">/);
    assert.match(fix.edits[1]?.after ?? "", /<div role="button" class="more" tabindex="0">/);
    assert.match(fix.code, /keydown/);
  });

  it("proves scripts for mouse-only controls, silent toggles and stuck tabs", async () => {
    for (const [path, problem] of [["/mouse-only", "mouse-only-control"], ["/silent-toggle", "expanded-state-wrong"], ["/stuck-tabs", "tabs-not-reachable"]] as const) {
      const fix = fixFor(await site.scan(path), problem);
      assert.equal(fix.status, "proven", problem);
      assert.equal(fix.language, "js", problem);
    }
  });

  it("keeps the fixes of two dialogs apart", async () => {
    const run = await site.scan("/two-dialogs");
    const words = run.findings.filter((finding) => finding.problem === "dialog-missing-name").map((finding) => finding.fix?.edits.find((edit) => edit.words !== null)?.words?.text);
    assert.deepEqual(words, ["First step", "Second step"]);
  });

  it("notices a section that folds to no height, and keeps its state true", async () => {
    assert.equal(fixFor(await site.scan("/folding"), "expanded-state-wrong").status, "proven");
  });

  it("shows focus on what people see when the real control is hidden behind it", async () => {
    const fix = fixFor(await site.scan("/drawn-checkbox"), "focus-not-visible");
    assert.deepEqual([fix.status, fix.fixed], ["proven", 2]);
    assert.match(fix.code, /\.choice:has\(:focus-visible\)/);
    assert.match(fix.code, /:focus-visible \+ label/);
  });

  it("writes one short rule for many links", async () => {
    const fix = fixFor(await site.scan("/many-links"), "focus-not-visible");
    assert.equal(fix.status, "proven");
    assert.ok(fix.code.split("\n").length < 8, fix.code);
  });

  it("keeps Tab out of slides and menus while they are out of sight", async () => {
    const [slides, menu, faded] = await Promise.all([site.scan("/carousel"), site.scan("/closed-menu"), site.scan("/faded-menu")]);
    const fix = fixFor(slides, "focus-out-of-sight");
    assert.deepEqual([fix.status, fix.fixed, fix.total], ["proven", 2, 2]);
    assert.match(fix.code, /IntersectionObserver[\s\S]*inert/);
    assert.match(fix.proof[0] ?? "", /from link "Before" again: it went past 2 .* to link "Slide 3"/);
    assert.match(fix.proof[1] ?? "", /into view/);
    assert.equal(fixFor(menu, "focus-out-of-sight").status, "proven");
    assert.equal(findingFor(faded, "focus-out-of-sight")?.fix, null, "how a faded menu opens is not known");
  });

  it("keeps enough time to try a fix, however long the checks would take", async () => {
    const run = await site.scan("/slow-to-check", { maxDurationMs: 14_000 });
    assert.match(fixFor(run, "focus-not-visible").code, /outline: 2px solid/);
    assert.match(run.limitations.map(({ message }) => message).join("\n"), /^Whether keyboard focus can be seen was not checked on \d+ more controls, because there was not enough time\.$/);
    assert.match(run.probeResults.map(({ title }) => title).join("\n"), /^Pressed Tab through the page and reached the end of the page after 80 controls\.$/m);
  });

  it("tries it as someone who is there for the first time, like the check that found it", async () => {
    const fix = fixFor(await site.scan("/asks-once"), "focus-covered");
    assert.deepEqual([fix.status, fix.fixed], ["proven", fix.total]);
    assert.ok(fix.images !== null, "with a picture of a control behind the bar");
  });

  it("scrolls controls out from under a bar", async () => {
    const [below, above, end, list, beside] = await Promise.all(["/bar-below", "/bar-above", "/bar-over-end", "/bar-over-list", "/box-beside"].map((path) => site.scan(path))) as [ExplorationRun, ExplorationRun, ExplorationRun, ExplorationRun, ExplorationRun];
    const fix = fixFor(below, "focus-covered");
    assert.deepEqual([fix.status, fix.fixed, fix.language], ["proven", fix.total, "css"]);
    assert.match(fix.code, /^html \{\n {2}scroll-padding-bottom: 1[3-6]\dpx;\n\}$/);
    assert.match(fix.proof[0] ?? "", /pressed Tab .*nothing lay over/);
    assert.ok(fix.images !== null, "shows it");
    assert.match(fixFor(above, "focus-covered").code, /^html \{\n {2}scroll-padding-top: /);
    assert.match(fixFor(above, "focus-covered").proof[0] ?? "", /pressed Shift\+Tab /);
    assert.match(fixFor(end, "focus-covered").code, /^html \{\n {2}scroll-padding-bottom: (\d+)px;\n\}\n\nbody \{\n {2}padding-bottom: \1px;\n\}$/, "the last links need room below them, too");
    assert.equal(fixFor(end, "focus-covered").status, "proven");
    assert.match(fixFor(list, "focus-covered").code, /^(?!html)[^{]+ \{\n {2}scroll-padding-bottom: /, "for a list that scrolls by itself");
    assert.equal(findingFor(beside, "focus-covered")?.fix, null, "scrolling does not help beside a tall box");
  });

  it("lets Tab out of a trap, and claims nothing when it cannot", async () => {
    assert.equal(fixFor(await site.scan("/trap"), "keyboard-trap").status, "proven");
    const traps = (await site.scan("/refocusing-trap")).findings.filter((finding) => finding.problem === "keyboard-trap");
    assert.deepEqual(traps.map((finding) => finding.fix), [null], "one trap, reported once, without a fix");
  });
});
