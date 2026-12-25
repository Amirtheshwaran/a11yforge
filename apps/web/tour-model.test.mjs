import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ExplorationFindingSchema } from "@a11yforge/shared";
import { problemsOf } from "./lib/problems.ts";
import { liveTourModel, recordedTourModel, tourSegment } from "./lib/tour-model.ts";

const SITE = "https://shop.test";
const box = { x: 320, y: 240, width: 120, height: 40, viewportWidth: 1280, viewportHeight: 720, screenshot: "capture.png", label: "Search button", selector: "button" };
let count = 0;
const finding = (problem, overrides = {}) => ExplorationFindingSchema.parse({
  findingId: `f-${count += 1}`, category: "automated-finding", title: problem, whatHappened: "What happened.", whyItMatters: "Why it matters.", pageUrl: `${SITE}/`,
  severity: "serious", probeId: "page-axe-scan", problem, affected: 1, wcag: ["4.1.2"], screenshots: ["capture.png"], highlights: [box], ...overrides,
});
const scan = (findings, overrides = {}) => ({
  runId: "real-scan", startedAt: "2026-12-25T12:00:00.000Z", target: { entryUrl: `${SITE}/`, normalizedUrl: `${SITE}/` }, findings, screenshots: ["capture.png", "second.png"], pagesVisited: [`${SITE}/`], limitations: [],
  pageCaptures: [{ pageUrl: `${SITE}/`, screenshot: "capture.png", title: "Shop" }, { pageUrl: `${SITE}/about`, screenshot: "second.png", title: "About" }],
  probeResults: [{ pageUrl: `${SITE}/`, status: "failed", screenshots: ["capture.png"] }], ...overrides,
});
const render = (findings, overrides) => {
  const run = scan(findings, overrides);
  return liveTourModel(run, problemsOf(run), (name) => `/live/${name}`);
};
const stops = (model) => model.chapters.filter(({ problem }) => problem !== null);

describe("walking through the problems of a live scan", () => {
  it("starts with the result, stops once at each problem, and ends at the list", () => {
    const model = render([finding("label"), finding("button-name", { severity: "critical" }), finding("label", { pageUrl: `${SITE}/about` })]);
    assert.deepEqual([model.id, model.label, model.note], ["real-scan", "shop.test", "Checked on 25 December 2026"]);
    assert.deepEqual(model.chapters.map(({ kind }) => kind), ["overview", "finding", "finding", "summary"]);
    assert.match(model.chapters[0].title, /^2 problems/);
    assert.deepEqual(stops(model).map(({ title }) => title), ["A button has no name", "2 form fields have no label"]);
    assert.deepEqual(stops(model).map(({ eyebrow }) => eyebrow), ["Problem 1 of 2", "Problem 2 of 2"]);
    assert.ok(stops(model)[1].facts.some((fact) => fact.startsWith("2 places on 2 pages")));
    assert.ok(model.chapters.every(({ outcome }) => outcome === "unresolved"));
  });

  it("shows this scan's own pictures and measured boxes only", () => {
    const [stop] = stops(render([finding("label")]));
    assert.equal(stop.imageUrl, "/live/capture.png");
    assert.deepEqual(stop.markers.map((marker) => marker.box), [box]);
    for (const wrong of [{ ...box, screenshot: "missing.png" }, { ...box, y: 900 }]) {
      const model = render([finding("label", { highlights: [wrong] })]);
      assert.ok(model.chapters.every(({ markers }) => markers.length === 0));
    }
  });

  it("marks every problem in the opening picture, and only its own elements at each stop", () => {
    const model = render([finding("label"), finding("button-name", { severity: "critical", highlights: [box, { ...box, x: 700 }] })]);
    assert.deepEqual(model.chapters.map(({ markers }) => markers.map(({ number }) => number)), [[1, 1, 2], [1, 1], [2], [1, 1, 2]]);
  });

  it("shows a problem without a box on its own page, never on another one", () => {
    const unlocated = { highlights: [], screenshots: [] };
    assert.equal(stops(render([finding("document-title", { ...unlocated, pageUrl: `${SITE}/about` })]))[0].imageUrl, "/live/second.png");
    assert.equal(stops(render([finding("document-title", { ...unlocated, pageUrl: `${SITE}/not-captured` })]))[0].imageUrl, null);
  });

  it("draws the way focus went only for problems that are about the way focus went", () => {
    const boxes = [box, { ...box, x: 500, label: "Continue" }, { ...box, x: 900, label: "Shipping info" }];
    const [escape] = stops(render([finding("dialog-focus-escape", { category: "confirmed-failure", probeId: "dialog-behavior", highlights: boxes })]));
    assert.equal(escape.kind, "interaction");
    assert.deepEqual(escape.focusSteps.map(({ label, failed }) => [label, failed]), [["Search button", false], ["Continue", false], ["Shipping info", true]]);
    const [unseen] = stops(render([finding("focus-not-visible", { category: "confirmed-failure", probeId: "keyboard-traversal", highlights: boxes })]));
    assert.deepEqual([unseen.kind, unseen.focusSteps.length, unseen.markers.length], ["finding", 0, 3]);
  });

  it("leaves mere advice for the list below, unless there is nothing else", () => {
    const advice = () => finding("region", { wcag: [] });
    assert.deepEqual(stops(render([finding("label"), advice()])).map(({ problem }) => problem.kind), ["label"]);
    assert.deepEqual(stops(render([advice()])).map(({ problem }) => problem.kind), ["region"]);
  });

  it("has nothing to stop at when there are no problems, or no result", () => {
    const observed = [finding("label", { category: "observation" }), finding("label", { category: "not-tested" })];
    assert.deepEqual(render(observed).chapters.map(({ kind, title }) => [kind, title]), [["overview", "These checks found no problems."]]);
    const wall = render([], { probeResults: [], limitations: [{ code: "authentication-required", message: "Sign-in required.", pageUrl: "" }] });
    assert.deepEqual(wall.chapters.map(({ kind, title }) => [kind, title]), [["overview", "This site could not be checked."]]);
  });

  it("opens with the picture of the first page that shows the most problems", () => {
    const shot = (screenshot, ...xs) => ({ highlights: xs.map((x) => ({ ...box, x, screenshot })) });
    const screenshots = ["capture.png", "second.png", "top.png", "scrolled.png"];
    const findings = [finding("label", shot("scrolled.png", 10, 300, 600)), finding("button-name", shot("top.png", 10)), finding("link-name", { pageUrl: `${SITE}/about`, ...shot("second.png", 10, 100, 200, 300) })];
    const opening = (more = []) => { const [{ imageUrl, markers }] = render([...findings, ...more], { screenshots }).chapters; return [imageUrl, markers.length]; };
    assert.deepEqual(opening(), ["/live/scrolled.png", 3], "as many problems: the one with the most places");
    assert.deepEqual(opening([finding("image-alt", shot("top.png", 400))]), ["/live/top.png", 2]);
    assert.equal(render([]).chapters[0].imageUrl, "/live/capture.png");
  });

  it("says that the example is a shop with mistakes on purpose, not an address nobody can open", () => {
    const { label, note } = render([finding("label")], { runId: "example", target: { entryUrl: "http://127.0.0.1:3002/" } });
    assert.equal(label, "Example: a small test shop");
    assert.match(note, /mistakes.*on purpose/i);
  });
});

describe("reversible tour timeline", () => {
  it("returns the same state at a position whether traveling forward or backward", () => {
    const positions = Array.from({ length: 601 }, (_, index) => index / 100);
    const forward = positions.map((position) => tourSegment(position, 7));
    const reverse = positions.toReversed().map((position) => tourSegment(position, 7)).toReversed();
    assert.deepEqual(reverse, forward);
    for (let index = 1; index < forward.length; index++) {
      const a = forward[index - 1], b = forward[index];
      assert.ok(Math.abs((b.from + b.mix) - (a.from + a.mix)) < 0.03, "continuous blend at chapter boundaries");
    }
  });
  it("clamps rapid scroll beyond either end and can reuse frame storage", () => {
    assert.deepEqual(tourSegment(-200, 4), { from: 0, to: 1, mix: 0 });
    assert.deepEqual(tourSegment(200, 4), { from: 3, to: 3, mix: 0 });
    const reused = { from: 0, to: 0, mix: 0 };
    assert.equal(tourSegment(1.5, 4, reused), reused);
    assert.ok(Math.abs(reused.mix - 0.5) < 1e-12);
  });
});

describe("recorded repair truth", () => {
  const attempt = { attempt: 1, summary: "Create a bounded patch", state: "TYPECHECK_FAILED", behaviorFixed: true, typecheckPassed: false, buildPassed: false, scenarioPassed: false, outcomeNote: "The compiler rejected the patch.", diagnosticCodes: ["TS18048"], diagnosticMessages: ["src/App.tsx(152,21): error TS18048: 'last' is possibly 'undefined'."] };
  const recorded = { runId: "recorded-run", model: "test-meta-model", critic: { decision: "ACCEPT" }, targetLabel: "Controlled test website", artifacts: { beforeModalUrl: "/before.png", modalOpenUrl: "/modal.png", focusEscapedUrl: "/failure.png", afterUrl: "/after.png" }, focusTrace: [{ role: "button", accessibleName: "Continue", insideModal: true }, { role: "link", accessibleName: "Help", insideModal: false }], finding: { passedBefore: false }, sourceTrace: { topFile: "src/App.tsx", startLine: 10, endLine: 30 }, attempts: [attempt, { ...attempt, attempt: 2, state: "ACCEPTED", typecheckPassed: true, buildPassed: true, scenarioPassed: true }], finalStatus: "ACCEPTED", verification: { typecheckPassed: true, buildPassed: true, primaryReplayPassed: true, reverseReplayPassed: true, axeBaselinePreserved: true, decisionBasis: "Measured gates passed." } };
  it("preserves rejection, revision, and proof and never manufactures legacy coordinates", () => {
    const model = recordedTourModel(recorded, (url) => url, { 1: "+ first", 2: "+ revised" });
    assert.deepEqual(model.chapters.map((chapter) => chapter.kind), ["overview", "finding", "interaction", "source", "repair", "rejection", "revision", "verification"]);
    assert.equal(model.chapters.find((chapter) => chapter.kind === "source").source.text, "+ first");
    assert.equal(model.chapters.at(-1).outcome, "verified");
    assert.ok(model.chapters.every((chapter) => chapter.markers.length === 0 && chapter.focusSteps.every((step) => step.box === null)));
  });
  it("shows the compiler's own words and credits the model only with reasoning", () => {
    const model = recordedTourModel(recorded, (url) => url, {});
    const byKind = (kind) => model.chapters.find((chapter) => chapter.kind === kind);
    assert.ok(byKind("rejection").facts.some((fact) => fact.includes("'last' is possibly 'undefined'")));
    assert.match(byKind("rejection").body, /rejected its own AI repair/);
    assert.ok(byKind("repair").facts.includes("Proposed by test-meta-model"));
    assert.ok(byKind("revision").facts.some((fact) => fact.includes("test-meta-model")));
    assert.doesNotMatch(byKind("verification").body, /meta|model/i);
    assert.ok(byKind("verification").facts.at(-1).includes("cannot override a failed gate"));
    const withoutCritic = recordedTourModel({ ...recorded, critic: null }, (url) => url, {});
    assert.ok(withoutCritic.chapters.at(-1).facts.every((fact) => !fact.includes("critic")));
  });
  it("cannot show a verified payoff if any deterministic gate failed", () => {
    const model = recordedTourModel({ ...recorded, verification: { ...recorded.verification, primaryReplayPassed: false } }, (url) => url, {});
    assert.equal(model.chapters.at(-1).outcome, "unresolved");
    assert.notEqual(model.chapters.at(-1).title, "Fixed. Checked. Proven.");
  });
});
