import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { decodePng } from "./pixels.js";
import { findingFor, openTestSite, pageOf, problemsOf, type TestSite } from "./test-support.js";

/** What the scanner says about real pages, checked in a real browser. */

const CLEAR = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";

const PAGES = {
  "/dead-links": pageOf(`<a href="/gone-1">Old page</a> <a href="/gone-2">Older page</a> <a href="/unlabelled-field">Real page</a>`),
  "/trap": pageOf(`<a href="#a">First</a> <button type="button">Two</button>
    <label>Editor <textarea id="ed"></textarea></label> <button type="button">After</button>
    <script>ed.addEventListener("keydown", (e) => { if (e.key === "Tab") e.preventDefault(); });</script>`),
  "/trap-pair": pageOf(`<a href="#a">First</a>
    <div id="box"><button type="button" id="x">One</button> <button type="button" id="y">Two</button></div>
    <a href="#b">Last</a>
    <script>box.addEventListener("keydown", (e) => {
      if (e.key !== "Tab") return;
      e.preventDefault(); (document.activeElement === x ? y : x).focus();
    });</script>`),
  "/holds-focus-correctly": pageOf(`<a href="#a">First</a>
    <label>Date <input type="date"></label> <label>Time <input type="datetime-local"></label>
    <video controls width="320" height="180" aria-label="Clip"><track kind="captions" src="data:text/vtt,WEBVTT"></video>
    <iframe title="Embedded" srcdoc="<a href='%23'>1</a> <a href='%23'>2</a> <a href='%23'>3</a>"></iframe>
    <a href="#b">Last</a>`),
  "/native-dialog": pageOf(`<button type="button">Behind</button>
    <dialog id="d" aria-label="Native"><button type="button">OK</button> <button type="button">Cancel</button></dialog>
    <script>d.showModal();</script>`),
  "/floated-link": pageOf(`<a href="#x" style="display:block"><span style="float:left">Floated words</span></a><p style="clear:both">Text</p>`),
  "/hidden-parent": pageOf(`<div aria-hidden="true"><a href="#x">Hidden link</a></div><a href="#y">Normal link</a>`),
  "/dialog-without-id": pageOf(`<div><button type="button">Behind</button></div>
    <div role="dialog" aria-modal="true" aria-label="Choose"><button type="button">Yes</button> <button type="button">No</button></div>
    <script>
      const dialog = document.querySelector("[role=dialog]"); const [yes, no] = dialog.querySelectorAll("button"); yes.focus();
      dialog.addEventListener("keydown", (e) => { if (e.key === "Tab") { e.preventDefault(); (document.activeElement === yes ? no : yes).focus(); } });
    </script>`),
  "/leaky-dialog": pageOf(`<div><button type="button">Behind</button></div>
    <div role="dialog" aria-modal="true" aria-label="Choose"><button type="button" autofocus>Yes</button> <button type="button">No</button></div>
    <button type="button">Also behind</button>`),
  "/heading-only-dialog": pageOf(`<div role="dialog" aria-modal="true"><h2>Pick one</h2><button type="button">Yes</button></div>`),
  "/disclosure": pageOf(`<button type="button" aria-expanded="false" aria-controls="p1">More</button><div id="p1" hidden>Details</div>
    <script>
      const b = document.querySelector("[aria-expanded]");
      b.onclick = () => { const open = b.getAttribute("aria-expanded") === "true"; b.setAttribute("aria-expanded", String(!open)); p1.hidden = open; };
    </script>`),
  "/strict-csp": { html: pageOf(`<button type="button"></button>`), headers: { "content-security-policy": "default-src 'self'; script-src 'self'" } },
  "/same-names": pageOf(`<ul>${Array.from({ length: 14 }, (_, i) => `<li><a href="#story-${i}">Read more</a></li>`).join("")}</ul>`),
  "/slides": pageOf(`<style>img { display: block; width: 300px; height: 100px; }</style>
    <div style="width: 300px; height: 100px; overflow: hidden; position: relative">${["#ff0000", "#0000ff"].map((color) => `<img src="${CLEAR}" style="background: ${color}">`).join("")}
      <img src="${CLEAR}" style="position: absolute; left: -400px; top: 0; background: #00ff00"></div>`),
  "/unlabelled-field": pageOf(`<input type="text">`),
  "/undecided": pageOf(`<div style="background: linear-gradient(#fff, #000)"><p style="color: #777">Words on a gradient</p><p style="color: #888">More of them</p><p style="color: #777">x</p></div>
    <video src="/clip.mp4" width="320" height="180" controls aria-label="Clip"></video>
    <iframe title="Map"></iframe><script>document.querySelector("iframe").src = location.origin.replace("127.0.0.1", "localhost") + "/unlabelled-field";</script>`),
};

describe("what the scanner reports about real pages", { concurrency: 4 }, () => {
  let site: TestSite;
  before(async () => { site = await openTestSite(PAGES); });
  after(() => site.close());

  it("reports a field that swallows Tab as a keyboard trap", async () => {
    const run = await site.scan("/trap");
    const trap = findingFor(run, "keyboard-trap");
    assert.equal(trap?.category, "confirmed-failure");
    assert.equal(trap?.severity, "critical");
    assert.match(trap?.whatHappened ?? "", /Editor/);
    assert.ok(!run.findings.some((finding) => /no focus trap/i.test(finding.whatHappened)));
  });

  it("reports two controls that only pass focus to each other as a trap", async () => {
    assert.ok(problemsOf(await site.scan("/trap-pair")).includes("keyboard-trap"));
  });

  it("does not call date fields, players or embedded pages a trap", async () => {
    assert.deepEqual(problemsOf(await site.scan("/holds-focus-correctly")), []);
  });

  it("accepts a browser-native modal dialog", async () => {
    assert.deepEqual(problemsOf(await site.scan("/native-dialog")), []);
  });

  it("does not call a visible link with floated content hidden", async () => {
    assert.deepEqual(problemsOf(await site.scan("/floated-link")), []);
  });

  it("reports focus inside a region hidden from screen readers", async () => {
    const problems = problemsOf(await site.scan("/hidden-parent"));
    assert.ok(problems.includes("focus-hidden-from-screen-readers") || problems.includes("aria-hidden-focus"), problems.join());
  });

  it("tests the dialog itself when it has no id", async () => {
    assert.deepEqual(problemsOf(await site.scan("/dialog-without-id")), []);
  });

  it("still reports a dialog that lets focus out", async () => {
    const run = await site.scan("/leaky-dialog");
    assert.match(findingFor(run, "dialog-focus-escape")?.whatHappened ?? "", /Also behind/);
  });

  it("does not accept a heading alone as the dialog's name", async () => {
    const problems = problemsOf(await site.scan("/heading-only-dialog"));
    assert.ok(problems.includes("dialog-missing-name") || problems.includes("aria-dialog-name"), problems.join());
  });

  it("tests an expandable button that has no id and stays on the page", async () => {
    const run = await site.scan("/disclosure");
    const result = run.probeResults.find((entry) => entry.probeId === "disclosure-popup");
    assert.equal(result?.status, "passed", JSON.stringify(result?.actionTrace.map((step) => step.detail)));
  });

  it("runs every automated check on a page with a strict content security policy", async () => {
    const run = await site.scan("/strict-csp");
    assert.ok(problemsOf(run).includes("button-name"));
    assert.ok(!run.limitations.some((limitation) => limitation.code === "probe-error"));
  });

  it("walks past links that share the same words", async () => {
    const run = await site.scan("/same-names");
    const walk = run.probeResults.find((entry) => entry.probeId === "keyboard-traversal");
    assert.equal(walk?.actionTrace.filter((step) => step.action === "tab-step").length, 14);
  });

  it("counts one unlabelled field once", async () => {
    assert.deepEqual(problemsOf(await site.scan("/unlabelled-field")), ["label"]);
  });

  it("says what the automated rules could not decide, and where", async () => {
    const run = await site.scan("/undecided");
    const said = run.limitations.map(({ message }) => message);
    assert.ok(said.includes("The contrast of 2 pieces of text could not be measured, because there is more than a plain color behind them. Look at them yourself: \"Words on a gradient\" and \"More of them\"."), said.join("\n"));
    assert.ok(said.includes("Maybe a video has no captions. The automated rules could not decide that, so look at it yourself."), said.join("\n"));
    assert.ok(said.includes("An embedded part could not be checked."), said.join("\n"));
    const rules = run.probeResults.find(({ probeId }) => probeId === "page-axe-scan");
    assert.doesNotMatch(rules?.humanSummary ?? "", /every automated rule/i);
  });

  it("outlines each picture where it really is, and nothing where it is not", async () => {
    const run = await site.scan("/slides");
    const boxes = run.findings.filter((finding) => finding.problem === "image-alt").flatMap((finding) => finding.highlights);
    const colors = await Promise.all(boxes.map(async ({ x, y, width, height, screenshot }) => {
      const picture = decodePng(await readFile(join(site.runsDir, run.runId, screenshot)));
      const start = Math.round(y + height / 2) * picture.stride + Math.round(x + width / 2) * (picture.stride / picture.width);
      return [...picture.data.subarray(start, start + 3)].join();
    }));
    assert.deepEqual(colors.sort(), ["0,0,255", "255,0,0"], "the third one is to the left of what can be scrolled to");
  });

  it("does not let dead links use up the pages it may test", async () => {
    const run = await site.scan("/dead-links", { maxPages: 2 });
    assert.deepEqual(run.pagesVisited.map((url) => new URL(url).pathname), ["/dead-links", "/unlabelled-field"]);
  });
});
