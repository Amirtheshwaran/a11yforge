import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { checksOf, ExplorationFindingSchema, headlineOf, kindOf, limitsOf, noteOf, pageNameOf, placesOf, problemsOf, statusTextOf } from "@a11yforge/shared";
import { showcasesOf, unseenNote } from "./lib/problems.ts";

const SITE = "https://shop.test";
const BOX = { screenshot: "one.png", x: 10, y: 10, width: 50, height: 20, viewportWidth: 1280, viewportHeight: 720, label: "image", selector: "img" };

const fix = (overrides = {}) => ({
  status: "proven", summary: "Describe each picture in its alt text.", fixed: 1, total: 1, proof: ["Made this change on the page in a real browser and ran the same check again: it passes now."],
  edits: [{ selector: "img", before: "<img>", after: "<img alt=\"Shoes\">" }], ...overrides,
});
let count = 0;
const finding = (problem, page, overrides = {}) => ExplorationFindingSchema.parse({
  findingId: `f-${count += 1}`, category: "automated-finding", title: `Title of ${problem}`, whatHappened: "What happened.", whyItMatters: `Why ${problem} matters.`, advice: `What to do about ${problem}.`,
  pageUrl: `${SITE}${page}`, severity: "serious", probeId: "page-axe-scan", highlights: [BOX], problem, affected: 1, wcag: ["1.1.1"], ...overrides,
});
const runWith = (findings, overrides = {}) => ({
  findings, limitations: [], pagesVisited: [`${SITE}/`, `${SITE}/new`], probeResults: [{ status: "failed", pageUrl: `${SITE}/` }], target: { entryUrl: `${SITE}/` }, ...overrides,
});
const list = (...findings) => problemsOf(runWith(findings));

describe("the list of problems", () => {
  it("has the same problem once, however many pages it is on", () => {
    const problems = list(finding("image-alt", "/", { affected: 2 }), finding("label", "/"), finding("image-alt", "/new", { affected: 3, severity: "critical" }));
    assert.equal(problems.length, 2);
    const [images] = problems;
    assert.equal(images.title, "5 images have no description");
    assert.equal(images.severity, "critical");
    assert.equal(images.affected, 5);
    assert.deepEqual(images.pages, [{ url: `${SITE}/new`, affected: 3, fixed: 0 }, { url: `${SITE}/`, affected: 2, fixed: 0 }], "the page with most of it comes first");
    assert.equal(images.findings.length, 2);
  });

  it("keeps the title of a check that brings its own", () => {
    const own = { category: "confirmed-failure", probeId: "dialog-behavior", title: "Keyboard focus can leave an open dialog", wcag: ["2.4.3"] };
    const problems = list(finding("dialog-focus-escape", "/", own), finding("dialog-focus-escape", "/new", own));
    assert.deepEqual(problems.map(({ title, topic }) => [title, topic]), [["Keyboard focus can leave an open dialog", "keyboard"]]);
  });

  it("puts what fails WCAG first, then the worst, then the most common", () => {
    const problems = list(
      finding("region", "/", { wcag: [], severity: "critical", affected: 40 }),
      finding("html-has-lang", "/", { wcag: ["3.1.1"] }),
      finding("color-contrast", "/", { wcag: ["1.4.3"], affected: 9 }),
      finding("button-name", "/", { wcag: ["4.1.2"], severity: "critical" }),
    );
    assert.deepEqual(problems.map(({ kind }) => kind), ["button-name", "color-contrast", "html-has-lang", "region"]);
    assert.deepEqual(problems.map(({ goodPractice }) => goodPractice), [false, false, false, true]);
    assert.deepEqual(problems.map(({ number }) => number), [1, 2, 3, 4]);
  });

  it("leaves out what was only noticed or could not be tested", () => {
    assert.deepEqual(list(finding("x", "/", { category: "observation" }), finding("y", "/", { category: "not-tested" })), []);
  });

  it("says how far the tested fixes go", () => {
    const status = (...fixes) => list(...fixes.map((each, index) => finding("image-alt", `/${index}`, { affected: 2, fix: each })))[0];
    const all = fix({ fixed: 2, total: 2 });
    assert.equal(status(all, all).status, "fixed");
    assert.equal(status(all, null).status, "partly");
    assert.equal(status(fix({ status: "partial", fixed: 1, total: 2 })).status, "partly");
    assert.equal(status(null).status, "person");
    assert.equal(status(all, null).fixed, 2);
  });

  it("lists a change that several pages need once", () => {
    const logo = { selector: "header img", before: "<img src=logo>", after: "<img src=logo alt=Shop>" };
    const shoe = { selector: "main img", before: "<img src=shoe>", after: "<img src=shoe alt=Shoe>" };
    const [problem] = list(finding("image-alt", "/", { affected: 2, fix: fix({ fixed: 2, total: 2, edits: [logo, shoe] }) }), finding("image-alt", "/new", { fix: fix({ edits: [logo] }) }));
    assert.deepEqual(problem.fix.changes.map(({ after, pages }) => [after, pages]), [[logo.after, [`${SITE}/`, `${SITE}/new`]], [shoe.after, [`${SITE}/`]]]);
  });

  it("joins the styles of all pages without repeating them", () => {
    const [a, b] = [".a {\n  color: #111111;\n}", ".b {\n  color: #222222;\n}"];
    const styles = (code) => ({ fix: fix({ edits: [], code }) });
    assert.equal(list(finding("color-contrast", "/", styles(`${a}\n\n${b}`)), finding("color-contrast", "/new", styles(a)))[0].fix.code, `${a}\n\n${b}`);
    const other = ".a {\n  color: #333333;\n}";
    assert.equal(list(finding("color-contrast", "/", styles(a)), finding("color-contrast", "/new", styles(other)))[0].fix.code,
      `/* On / */\n${a}\n\n/* On /new */\n${other}`, "one rule cannot have two colors, so each page keeps its own");
  });

  it("knows when the other fixes already solve it", () => {
    const solved = fix({ edits: [], code: "", summary: "Nothing more to do here: the other fixes for this page solve this too." });
    assert.equal(list(finding("region", "/", { fix: solved }))[0].fix.byOthers, true);
    assert.equal(list(finding("image-alt", "/", { fix: fix() }))[0].fix.byOthers, false);
  });

  it("does not claim that a fix was tried in scans from before fixes existed", () => {
    const old = (rule, overrides = {}) => finding("", "/", { findingId: `page-axe-scan-${rule}-0`, affected: 0, wcag: [], advice: "", title: "Automated check: images must have alternate text", whatHappened: "An automated accessibility check (image-alt) failed on 4 elements, including img.", ...overrides });
    const [images] = list(old("image-alt"));
    assert.deepEqual([images.title, images.status, images.goodPractice, images.affected], ["4 images have no description", "unknown", false, 4]);
    assert.match(images.advice, /alt text/);
    const strange = list(finding("", "/", { findingId: "a-1", affected: 0 }), finding("", "/", { findingId: "a-2", affected: 0 }));
    assert.equal(strange.length, 2, "problems of an unknown kind are not mixed");
  });

  it("recognizes the rule in the id that older scans gave a finding", () => {
    assert.equal(kindOf({ problem: "", findingId: "page-axe-scan-color-contrast-3" }), "color-contrast");
    assert.equal(kindOf({ problem: "label", findingId: "x" }), "label");
    assert.equal(kindOf({ problem: "", findingId: "dialog-behavior-1" }), "");
  });
});

describe("the words for one problem", () => {
  const one = (...findings) => list(...findings)[0];

  it("say what came of the fix", () => {
    const partial = fix({ status: "partial", fixed: 8, total: 15 });
    const others = { edits: [], code: "" };
    assert.equal(statusTextOf(one(finding("label", "/", { fix: fix() }))), "Fix tested. It works.");
    assert.equal(statusTextOf(one(finding("label", "/", { affected: 15, fix: partial }))), "Fix tested. It solves 8 of 15.");
    assert.equal(statusTextOf(one(finding("region", "/", { fix: fix(others) }))), "The other fixes solve this too.");
    assert.equal(statusTextOf(one(finding("region", "/", { affected: 15, fix: { ...partial, ...others } }))), "The other fixes solve 8 of 15.");
    assert.equal(statusTextOf(one(finding("label", "/"))), "A person has to decide.");
    for (const code of ["fix-error", "time-budget-exceeded"]) {
      const [problem] = problemsOf({ findings: [finding("label", "/")], limitations: [{ code, message: "x", pageUrl: `${SITE}/` }] });
      assert.equal(statusTextOf(problem), "No fix has been tested yet.", "nobody knows whether a person has to decide");
      const [other] = problemsOf({ findings: [finding("label", "/")], limitations: [{ code, message: "x", pageUrl: `${SITE}/new` }] });
      assert.equal(statusTextOf(other), "A person has to decide.", "that was another page");
    }
    assert.equal(statusTextOf(one(finding("", "/", { affected: 0 }))), "");
  });

  it("say where it is", () => {
    assert.equal(placesOf(one(finding("label", "/"))), "1 place");
    assert.equal(placesOf(one(finding("label", "/", { affected: 4 }))), "4 places");
    assert.equal(placesOf(one(finding("label", "/", { affected: 1 }), finding("label", "/new", { affected: 3 }))), "4 places on 2 pages: /new (3), / (1)");
  });
});

describe("the note about new words", () => {
  const words = (text, guessed) => noteOf({ words: { text, from: "the words next to it", guessed } });

  it("asks a person to check a guess, and only says where the rest comes from", () => {
    assert.deepEqual(words("Search", true), { text: 'Please check: "Search" is a guess, taken from the words next to it.', check: true });
    assert.deepEqual(words("Search", false), { text: '"Search" is taken from the words next to it.', check: false });
    assert.equal(noteOf({ words: null }), null);
  });

  it("asks a person to check a picture that is left without a description", () => {
    const { text, check } = noteOf({ words: { text: "", from: "its size", guessed: true } });
    assert.match(text, /^Left without a description, because of its size\. Check/);
    assert.equal(check, true);
  });
});

describe("one script for several problems", () => {
  const scripted = (problem, code) => finding(problem, "/", { category: "confirmed-failure", fix: fix({ edits: [], code, language: "js" }) });

  it("says which problem already has the script", () => {
    const found = list(scripted("dialog-focus-escape", "keep()"), scripted("dialog-focus-lost", "keep()"), scripted("dialog-escape", "other()"));
    assert.deepEqual(found.map(({ sameScriptAs }) => sameScriptAs), [null, 1, null]);
  });
});

describe("the headline", () => {
  const read = (findings, overrides) => {
    const run = runWith(findings, overrides);
    return headlineOf(run, problemsOf(run));
  };
  const bad = (problem, works, extra = {}) => finding(problem, "/", { fix: works ? fix() : null, ...extra });
  const advice = { wcag: [] };

  it("says how many problems have a fix that works", () => {
    assert.equal(read([bad("label", true)]).title, "1 problem, and a fix that works.");
    assert.equal(read([bad("label", true), bad("image-alt", true)]).title, "2 problems, and a fix that works for each.");
    assert.equal(read([bad("label", true), bad("image-alt", false)]).title, "2 problems. 1 has a fix that works.");
    assert.equal(read([bad("label", true), bad("image-alt", true), bad("list", false)]).title, "3 problems. 2 have a fix that works.");
    assert.equal(read([bad("list", false)]).title, "1 problem to look at.");
  });

  it("says that nothing on the real site has changed", () => {
    assert.match(read([bad("label", true)]).text, /our own browser.*Nothing on the real site has changed\./);
    assert.doesNotMatch(read([bad("label", false)]).text, /tried/);
  });

  it("is no all-clear when something was in the way", () => {
    const limits = (...codes) => ({ limitations: codes.map((code) => ({ code, message: `Message about ${code}.`, pageUrl: `${SITE}/` })), probeResults: [{ status: "passed", pageUrl: `${SITE}/` }] });
    const inTheWay = read([], limits("undecided-color-contrast", "dialog-in-the-way", "time-budget-exceeded"));
    assert.deepEqual(inTheWay, { title: "No problems found, but not everything could be checked.", text: "Message about dialog-in-the-way. Message about time-budget-exceeded." });
    assert.equal(read([], limits("undecided-color-contrast", "not-pressed")).title, "These checks found no problems.");
    const onlyAdvice = read([bad("region", false, advice)], limits("probe-error"));
    assert.equal(onlyAdvice.title, "No WCAG failures found, but not everything could be checked. 1 thing could be better.");
    assert.equal(onlyAdvice.text, "Message about probe-error.");
  });

  it("keeps advice apart from what fails WCAG", () => {
    assert.equal(read([bad("label", true), bad("region", false, advice)]).title, "1 problem, and a fix that works.");
    assert.match(read([bad("label", true), bad("region", false, advice)]).text, /1 more thing could be better/);
    assert.equal(read([bad("region", false, advice), bad("tabindex", true, advice)]).title, "No WCAG failures found. 2 things could be better.");
  });

  it("does not mistake a clean result for a guarantee, or a blocked scan for a clean one", () => {
    const clean = read([], { probeResults: [{ status: "passed" }] });
    assert.equal(clean.title, "These checks found no problems.");
    assert.match(clean.text, /only a person/);
    const blocked = read([], { probeResults: [], limitations: [{ code: "authentication-required", message: "This site redirected to a sign-in page.", pageUrl: "" }] });
    assert.equal(blocked.title, "This site could not be checked.");
    assert.equal(blocked.text, "This site redirected to a sign-in page.");
  });

  it("does not talk about fixes in scans from before fixes existed", () => {
    assert.deepEqual(read([finding("", "/", { wcag: [], affected: 0 })]).title, "1 problem found.");
  });
});

describe("what could not be checked", () => {
  const limit = (code, message, ...pages) => pages.map((page) => ({ code, message: message.replace("PAGE", `${SITE}${page}`), pageUrl: page === "" ? "" : `${SITE}${page}` }));
  const read = (limitations, pagesVisited = [`${SITE}/`, `${SITE}/new`]) => limitsOf({ limitations, pagesVisited });

  it("sums up what is behind a password, or on other websites", () => {
    const closed = limit("authentication-required", "PAGE leads to a page that asks for a password.", "/orders", "/account");
    const elsewhere = limit("leads-elsewhere", "PAGE leads to another website (partner.test), so it was not checked.", "/partner", "/map");
    assert.deepEqual(read([...closed, ...elsewhere]), [
      { text: "2 pages ask for a password first. This check does not sign in, so it says nothing about what is behind them.", pages: [`${SITE}/orders`, `${SITE}/account`] },
      { text: "2 pages lead to other websites, so they were not checked.", pages: [`${SITE}/partner`, `${SITE}/map`] },
    ]);
    assert.deepEqual(read([closed[0]]), [{ text: closed[0].message, pages: [] }]);
  });

  it("says the same thing about several pages once", () => {
    const gone = limit("page-unavailable", "There is no page at PAGE (error 404).", "/a", "/b");
    const [slow] = limit("time-budget-exceeded", "The time ran out after 120 seconds.", "");
    assert.deepEqual(read([gone[0], slow, gone[1]]), [
      { text: "2 linked pages answered with an error, so there was nothing to check on them.", pages: [`${SITE}/a`, `${SITE}/b`] },
      { text: slow.message, pages: [] },
    ]);
    assert.deepEqual(read([gone[0]]), [{ text: gone[0].message, pages: [] }], "the page is in the sentence already");
  });

  it("says once that text could not be measured, and with its words for one page", () => {
    const contrast = limit("undecided-color-contrast", "The contrast of 2 pieces of text could not be measured.", "/", "/new");
    assert.deepEqual(read([contrast[0]], [`${SITE}/`]), [{ text: contrast[0].message, pages: [] }]);
    assert.deepEqual(read(contrast), [{ text: "The contrast of some text could not be measured on 2 pages, because there is more than a plain color behind it. Look at it yourself.", pages: contrast.map(({ pageUrl }) => pageUrl) }]);
  });

  it("names the page when more than one was checked", () => {
    const [one] = limit("undecided-video-caption", "Maybe a video has no captions.", "/new");
    assert.deepEqual(read([one]), [{ text: one.message, pages: [one.pageUrl] }]);
    assert.deepEqual(read([one], [`${SITE}/new`]), [{ text: one.message, pages: [] }]);
  });

  it("keeps different things about one page apart, and joins them over several", () => {
    const here = [...limit("not-pressed", "2 buttons were not pressed.", "/"), ...limit("not-pressed", "1 menu was left closed.", "/")];
    assert.deepEqual(read(here, [`${SITE}/`]).map(({ text }) => text), ["2 buttons were not pressed.", "1 menu was left closed."]);
    assert.deepEqual(read([...here, ...limit("not-pressed", "3 buttons were not pressed.", "/new")]), [
      { text: "Not every button and menu was tried on 2 pages. Try the others yourself with the keyboard.", pages: [`${SITE}/`, `${SITE}/new`] },
    ]);
  });
});

describe("places that are in no picture", () => {
  it("are counted, unless there is no picture at all", () => {
    assert.equal(unseenNote(4, 2), "2 more places could not be shown in a picture.");
    assert.equal(unseenNote(4, 3), "1 more place could not be shown in a picture.");
    assert.deepEqual([unseenNote(4, 4), unseenNote(4, 0)], [null, null]);
  });
});

describe("page names", () => {
  it("are short, and mark the first page", () => {
    assert.equal(pageNameOf(`${SITE}/`), "/");
    assert.equal(pageNameOf(`${SITE}/new?p=2`), "/new?p=2");
    assert.equal(pageNameOf(`${SITE}/${"long/".repeat(30)}`).length, 60);
    assert.equal(pageNameOf("not an address"), "not an address");
  });
});

describe("what was checked", () => {
  const probe = (probeId, status, title, path = "/") => ({ probeId, status, title, pageUrl: `https://shop.test${path}` });

  it("lists what went well and what there was nothing to check for, once for all pages", () => {
    const checks = checksOf({ probeResults: [
      probe("page-axe-scan", "failed", "Automated checks found 4 problems on this page."),
      probe("keyboard-reach", "passed", "No control was found that Tab skips."),
      probe("dialog-behavior", "not-applicable", "No dialog opened on this page."),
      probe("keyboard-reach", "passed", "No control was found that Tab skips.", "/about"),
      probe("dialog-behavior", "failed", "Keyboard focus can leave an open dialog.", "/about"),
    ] });
    assert.deepEqual(checks, [
      { text: "No control was found that Tab skips.", passed: true, pages: ["https://shop.test/", "https://shop.test/about"] },
      { text: "No dialog opened on this page.", passed: false, pages: ["https://shop.test/"] },
    ]);
  });

  it("leaves out checks that did not finish", () => {
    assert.deepEqual(checksOf({ probeResults: [probe("page-axe-scan", "not-tested", "The automated checks could not run."), probe("x", "inconclusive", "Unclear.")] }), []);
  });
});

describe("the problems that the home page shows", () => {
  const images = { before: "fix-0-before.png", after: "fix-0-after.png" };
  const heard = { before: { role: "textbox", name: "" }, after: { role: "textbox", name: "Email" } };
  const edit = (overrides = {}) => ({ selector: "input", before: "<input>", after: "<input aria-label=\"Email\">", heard, words: { text: "Email", from: "the words next to it", guessed: false }, ...overrides });
  const chosen = (...findings) => showcasesOf(list(...findings)).map(({ problem, heard: said, pictures }) => [problem.kind, said ?? pictures]);

  it("are one that can be heard and one that can be seen", () => {
    assert.deepEqual(chosen(
      finding("color-contrast", "/", { severity: "critical", fix: fix({ images }) }),
      finding("html-has-lang", "/", { severity: "critical", fix: fix() }),
      finding("label", "/", { fix: fix({ edits: [edit()] }) }),
    ), [["label", heard], ["color-contrast", images]]);
  });

  it("have a change that solves all of it, and is short enough to read there", () => {
    assert.deepEqual(chosen(finding("color-contrast", "/", { affected: 2, fix: fix({ status: "partial", total: 2, images }) })), []);
    assert.deepEqual(chosen(finding("color-contrast", "/", { fix: fix({ edits: [], images }) }), finding("label", "/")), []);
    assert.deepEqual(chosen(finding("color-contrast", "/", { fix: fix({ images, edits: [1, 2, 3].map((number) => edit({ selector: `p:nth-child(${number})` })) }) })), []);
  });

  it("have no words that are only a guess", () => {
    assert.deepEqual(chosen(finding("label", "/", { fix: fix({ edits: [edit({ words: { text: "Email", from: "its id", guessed: true } })] }) })), []);
  });
});
