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

  it("accepts any visible change as a focus indicator", async () => {
    assert.deepEqual(problemsOf(await site.scan("/own-focus-style")), []);
  });

  it("finds a skip link that never appears", async () => {
    const finding = findingFor(await site.scan("/skip-links"), "focus-not-visible");
    assert.equal(finding?.affected, 1);
    assert.match(finding?.whatHappened ?? "", /Never shown/);
  });
});
