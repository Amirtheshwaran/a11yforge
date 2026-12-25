import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ExplorationRun } from "@a11yforge/shared";
import { findingFor, fixFor, openTestSite, pageOf, problemsOf, type TestSite } from "./test-support.js";

/** Pages that open with a dialog in the way, and what is inside dialogs. */

const BEHIND = `<p><a href="#a">Shoes</a> <a href="#b">Hats</a></p><input id="q"><p id="behind">Free delivery</p>`;
const STYLES = "<style>#behind { color: #bbb; } .faint { color: #aaa; } [role=dialog] { position: fixed; inset: 0; background: #fff; } [hidden] { display: none; }</style>";
const page = (body: string): string => pageOf(BEHIND + body, STYLES);

const KEEPS_FOCUS = `box.onkeydown = (e) => { if (e.key === "Tab") { e.preventDefault(); controls[(controls.indexOf(document.activeElement) + (e.shiftKey ? controls.length - 1 : 1)) % controls.length].focus(); } };`;
/** A dialog that is open when the page loads, and that Escape does not close. */
const covering = (name: string, inside: string, script: string): string => page(`<div role="dialog" aria-modal="true" aria-label="${name}" id="box">${inside}</div>
  <script>const controls = [...box.querySelectorAll("button")]; const close = () => box.remove(); controls[0].focus(); ${script}</script>`);
const button = (id: string, name: string): string => `<button type="button" id="${id}">${name}</button> `;

/** A bar about cookies that takes the focus, on a page with a button that has nothing to do with it. */
const LATE_BAR = `<p><a href="#a">Shoes</a> <a href="#b">Hats</a></p><p id="news">Now with free delivery ${button("hide", "Close announcement")}</p>
  <script>hide.onclick = () => news.remove(); const showBar = () => {
    if (window.ok) return;
    document.body.insertAdjacentHTML("beforeend", \`<div role="dialog" aria-label="Privacy" id="bar"><p>We use cookies.</p>${button("ok", "Accept all")}</div>\`);
    ok.focus(); ok.onclick = () => bar.remove();
  };</script>`;

const PAGES = {
  "/native": page(`<dialog id="d" aria-label="Cookies"><p>We use cookies.</p>${button("yes", "Accept")}${button("no", "Reject all")}</dialog>
    <script>d.showModal(); yes.onclick = no.onclick = () => d.close();</script>`),
  "/consent": covering("Cookies", `<p>We use cookies.</p><p class="faint">For ads, too</p>${button("yes", "Accept all")}${button("no", "Reject all")}`, `${KEEPS_FOCUS}
    const answer = (body) => { fetch("/answer", { method: "POST", body }); localStorage.answer = body; close(); };
    yes.onclick = () => answer("yes"); no.onclick = () => answer("no"); if (localStorage.answer) close();`),
  "/picture": covering("Offer", `<p style="background-image: linear-gradient(#000, #fff)">On a picture</p>${button("no", "Close")}`, `${KEEPS_FOCUS} no.onclick = close;`),
  // Scripts that ask about cookies often come from another server, after the page.
  "/slow": { html: "", delay: 1200 },
  "/late": page(`<script>onload = () => fetch("/slow").then(() => {
    document.body.insertAdjacentHTML("beforeend", \`<div role="dialog" aria-modal="true" aria-label="Cookies" id="box"><p>We use cookies.</p>${button("no", "Reject all")}</div>\`);
    const controls = [no]; no.focus(); no.onclick = () => box.remove(); ${KEEPS_FOCUS}
  });</script>`),
  "/late-bar": pageOf(`${LATE_BAR}<script>onload = () => fetch("/slow").then(showBar);</script>`),
  "/timed-bar": pageOf(`${LATE_BAR}<script>setTimeout(showBar, 1200); hide.addEventListener("click", showBar);</script>`),
  // Services that ask about cookies often put their question in an embedded page of their own.
  "/embedded": page(`<div role="dialog" aria-modal="true" aria-labelledby="frame" id="box"><iframe id="frame" title="Consent message" width="600" height="300"></iframe></div>
    <script>frame.src = location.origin.replace("127.0.0.1", "localhost") + "/question"; onmessage = ({ data }) => { if (data === "close") box.remove(); };</script>`),
  "/question": pageOf(`<p>We use cookies.</p>${button("yes", "Accept all")}${button("no", "Reject all")}
    <script>yes.onclick = no.onclick = () => parent.postMessage("close", "*");</script>`),
  "/two-steps": covering("Cookies", `<div id="first"><p>We use cookies.</p>${button("yes", "Accept all")}${button("more", "Manage or reject cookies")}</div><div id="second" hidden>${button("no", "Reject all")}${button("save", "Save")}</div>`, `
    more.onclick = () => { first.hidden = true; second.hidden = false; no.focus(); }; yes.onclick = no.onclick = save.onclick = close;`),
  "/only-accept": covering("Cookies", `<p>This shop uses cookies.</p>${button("yes", "Accept")}`, `${KEEPS_FOCUS} yes.onclick = close;`),
  "/sale": covering("Summer sale", `<p>Ten percent off</p>${button("no", "×")}${button("yes", "Subscribe")}`, `${KEEPS_FOCUS} no.onclick = close;`),
  "/age": covering("Age check", `<p>Are you 18 or older?</p>${button("yes", "Yes, I am")}${button("no", "No")}`, `${KEEPS_FOCUS} yes.onclick = close;`),
  "/leaky": covering("Cookies", `<p>We use cookies.</p>${button("no", "Reject all")}`, `no.onclick = () => { sessionStorage.seen = localStorage.seen = 1; close(); }; if (localStorage.seen) close();`),
  "/again": covering("Cookies", `<p class="faint">We use cookies.</p>${button("no", "Reject all")}<a href="/again-2">Policy</a>`, `${KEEPS_FOCUS} no.onclick = close;`),
  "/again-2": covering("Cookies", `<p class="faint">We use cookies.</p>${button("no", "Reject all")}<a href="/again">Policy</a>`, `${KEEPS_FOCUS} no.onclick = close;`),
  "/contact": pageOf(`<button type="button" id="go">Contact us</button>
    <div role="dialog" aria-modal="true" aria-labelledby="t" id="box" hidden><h2 id="t">Write to us</h2><input id="mail" type="email"><p class="faint">We answer within a day</p>${button("shut", "Close")}</div>
    <script>const controls = [mail, shut]; go.onclick = () => { box.hidden = false; mail.focus(); }; shut.onclick = () => { box.hidden = true; go.focus(); }; ${KEEPS_FOCUS}</script>`, STYLES),
};

const titlesOf = (run: ExplorationRun): string[] => run.probeResults.filter(({ status }) => status === "passed").map(({ title }) => title);
const limitsOf = (run: ExplorationRun, code: string): string[] => run.limitations.filter((limit) => limit.code === code).map(({ message }) => message);

describe("a dialog that covers the page when it opens", { concurrency: 4 }, () => {
  let site: TestSite;
  before(async () => { site = await openTestSite(PAGES); });
  after(() => site.close());

  it("is closed, so that the page behind it is checked", async () => {
    const run = await site.scan("/native");
    assert.deepEqual(problemsOf(run).sort(), ["color-contrast", "label"]);
    assert.ok(titlesOf(run).includes('Closed the "Cookies" dialog with Escape and checked the page behind it.'), titlesOf(run).join("\n"));
    assert.ok(titlesOf(run).includes("Pressed Tab through the page and reached the end of the page after 3 controls."), titlesOf(run).join("\n"));
    assert.ok(titlesOf(run).includes('The "Cookies" dialog can be used with a keyboard.'), "it is checked itself");
    assert.deepEqual(run.limitations, []);
  });

  it("is checked itself, and its fixes are tried while it is open, although the site shows it only once", async () => {
    const run = await site.scan("/consent");
    assert.deepEqual(problemsOf(run).sort(), ["color-contrast", "color-contrast", "label"]);
    const inside = run.findings.find(({ howReproduced }) => howReproduced.includes("The dialog opened by itself."));
    assert.equal(inside?.problem, "color-contrast");
    assert.equal(inside.affected, 1);
    assert.equal(inside.fix?.status, "proven");
    assert.match(inside.fix.code, /\.faint/);
    assert.equal(inside.fix.proof[0], "Made this change in a real browser with the dialog open and ran the same check again: it passes now.");
    assert.ok(inside.highlights.length > 0, "shows where it is");
  });

  it("is refused before it is accepted, and the site never hears of it", async () => {
    const [refused, accepted] = await Promise.all([site.scan("/consent"), site.scan("/only-accept")]);
    assert.ok(titlesOf(refused).includes('Closed the "Cookies" dialog with button "Reject all" and checked the page behind it.'), titlesOf(refused).join("\n"));
    assert.ok(titlesOf(accepted).includes('Closed the "Cookies" dialog with button "Accept" and checked the page behind it.'), titlesOf(accepted).join("\n"));
    assert.deepEqual(site.requests.filter((line) => line.startsWith("POST")), []);
  });

  it("is closed when its buttons are in an embedded page", async () => {
    const run = await site.scan("/embedded");
    assert.ok(titlesOf(run).includes('Closed the "Consent message" dialog with button "Reject all" and checked the page behind it.'), titlesOf(run).join("\n"));
    assert.ok(problemsOf(run).includes("color-contrast"), problemsOf(run).join());
    assert.deepEqual(limitsOf(run, "dialog-in-the-way"), []);
  });

  it("is refused in two steps when it takes two", async () => {
    const run = await site.scan("/two-steps");
    assert.ok(titlesOf(run).includes('Closed the "Cookies" dialog with button "Reject all" and checked the page behind it.'), titlesOf(run).join("\n"));
  });

  it("is closed with a button that shows only a cross", async () => {
    const run = await site.scan("/sale");
    assert.ok(titlesOf(run).includes('Closed the "Summer sale" dialog with button "×" and checked the page behind it.'), titlesOf(run).join("\n"));
    assert.deepEqual(problemsOf(run).sort(), ["color-contrast", "label"]);
  });

  it("is waited for when it comes a moment after the page", async () => {
    const run = await site.scan("/late");
    assert.ok(titlesOf(run).includes('Closed the "Cookies" dialog with button "Reject all" and checked the page behind it.'), titlesOf(run).join("\n"));
    assert.deepEqual(problemsOf(run).sort(), ["color-contrast", "label"]);
    assert.deepEqual(run.limitations, []);
  });

  it("says when something could not be decided inside it", async () => {
    const run = await site.scan("/picture");
    assert.deepEqual(limitsOf(run, "undecided-color-contrast"), ['In the "Offer" dialog: the contrast of a piece of text could not be measured, because there is more than a plain color behind it. Look at it yourself: "On a picture".']);
  });

  it("is said to be in the way when it cannot be closed", async () => {
    const run = await site.scan("/age");
    assert.deepEqual(limitsOf(run, "dialog-in-the-way"), ['The page opened with the "Age check" dialog, which could not be closed. What is behind it was only checked in part.']);
    assert.deepEqual(limitsOf(run, "walk-ended-early"), ["The walk with the Tab key ended in an open dialog, so what is behind it was not tried with the keyboard."]);
    assert.doesNotMatch(titlesOf(run).join("\n"), /reached|Tab skips|checked the page behind/);
  });

  it("can have a problem of its own, with a fix that is tried on a first visit", async () => {
    const run = await site.scan("/leaky");
    assert.ok(problemsOf(run).includes("dialog-focus-escape"), problemsOf(run).join());
    assert.equal(fixFor(run, "dialog-focus-escape").status, "proven");
  });

  it("is checked once, however many pages open with it", async () => {
    const run = await site.scan("/again", { maxPages: 2 });
    assert.equal(run.pagesVisited.length, 2);
    assert.equal(run.findings.filter(({ howReproduced }) => howReproduced.includes("The dialog opened by itself.")).length, 1);
    assert.equal(titlesOf(run).filter((title) => title.startsWith('Closed the "Cookies" dialog')).length, 2);
  });
});

describe("a dialog that comes by itself and covers nothing", { concurrency: 2 }, () => {
  let site: TestSite;
  before(async () => { site = await openTestSite(PAGES); });
  after(() => site.close());

  for (const [when, path] of [["with a slow answer", "/late-bar"], ["after some time", "/timed-bar"]] as const) {
    it(`is not mistaken for something that a button opened, when it comes ${when}`, async () => {
      const run = await site.scan(path);
      const about = run.probeResults.filter(({ probeId }) => probeId === "dialog-behavior").map(({ humanSummary }) => humanSummary).join("\n");
      assert.match(about, /^The dialog opened by itself\./m);
      assert.doesNotMatch(about, /Pressed Enter on button "Close announcement"/);
    });
  }

  it("does not keep Tab from the page above it", async () => {
    const run = await site.scan("/late-bar");
    assert.ok(titlesOf(run).includes("Pressed Tab through the page and reached the end of the page after 4 controls."), titlesOf(run).join("\n"));
  });
});

describe("the inside of a dialog that a button opens", () => {
  it("is checked with the automated rules, and fixed while it is open", async () => {
    const site = await openTestSite(PAGES);
    try {
      const run = await site.scan("/contact");
      assert.deepEqual(problemsOf(run).sort(), ["color-contrast", "label"]);
      assert.ok(findingFor(run, "label")?.howReproduced.includes('Pressed Enter on button "Contact us", and the "Write to us" dialog opened.'), findingFor(run, "label")?.howReproduced.join("\n"));
      assert.equal(fixFor(run, "label").status, "proven");
      assert.equal(fixFor(run, "color-contrast").status, "proven");
      assert.ok(titlesOf(run).includes("The automated rules found no problems on this page."), "the page itself has none");
    } finally {
      await site.close();
    }
  });
});
