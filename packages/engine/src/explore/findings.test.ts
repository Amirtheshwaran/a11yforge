import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { criterionOf, type ProbeResult } from "@a11yforge/shared";
import { criteriaOf, PROBE_WCAG, projectFindings } from "./findings.js";

function baseResult(overrides: Partial<ProbeResult>): ProbeResult {
  return {
    probeId: "keyboard-traversal",
    targetId: "tgt-1",
    pageUrl: "https://example.com/",
    status: "observed",
    title: "Traversal observed.",
    humanSummary: "Something notable happened.",
    severity: "info",
    evidence: [],
    actionTrace: [],
    screenshots: [],
    standardReferences: [],
    startedAt: "2026-10-26T00:00:00.000Z",
    completedAt: "2026-10-26T00:00:01.000Z",
    ...overrides,
  };
}

const { _audit: audit } = createRequire(import.meta.url)("axe-core") as { _audit: { rules: { id: string; enabled: boolean; tags: string[] }[] } };
const RUNNING_RULES = audit.rules.filter((rule) => rule.enabled && !rule.tags.some((tag) => tag === "experimental" || tag === "deprecated"));

describe("projectFindings", () => {
  it("associates offscreen measurements with their exact bounded screenshot", () => {
    const box = { x: 80, y: 210, width: 240, height: 30, viewportWidth: 1280, viewportHeight: 720 };
    const result = baseResult({ probeId: "page-axe-scan", status: "failed", screenshots: ["initial.png", "scrolled.png"], evidence: [
      { kind: "axe-violation", summary: "contrast", data: { ruleId: "color-contrast", selector: "p", box, boxLabel: "Text", screenshot: "scrolled.png" } },
    ] });
    const [finding] = projectFindings([result]);
    assert.equal(finding?.highlights[0]?.screenshot, "scrolled.png");
    assert.equal(finding?.highlights[0]?.y, 210);
    result.evidence[0]!.data["screenshot"] = "unrecorded.png";
    assert.equal(projectFindings([result])[0]?.highlights.length, 0);
  });
  it("groups axe violations by rule into automated findings", () => {
    const axe = baseResult({
      probeId: "page-axe-scan",
      status: "failed",
      evidence: [
        { kind: "axe-violation", summary: "a", data: { ruleId: "image-alt", help: "Images need text", helpUrl: "https://example.com/h", impact: "critical", selector: "img", html: "<img>", failureSummary: "fix" } },
        { kind: "axe-violation", summary: "b", data: { ruleId: "image-alt", help: "Images need text", helpUrl: "https://example.com/h", impact: "critical", selector: "img.x", html: "<img>", failureSummary: "fix" } },
        { kind: "axe-violation", summary: "c", data: { ruleId: "label", help: "Label it", helpUrl: "", impact: "serious", selector: "#e", html: "<input>", failureSummary: "fix" } },
      ],
    });
    const findings = projectFindings([axe]);
    assert.equal(findings.length, 2);
    assert.ok(findings.every((finding) => finding.category === "automated-finding"));
    assert.deepEqual(findings.map((finding) => finding.title), ["2 images have no description", "A form field has no label"]);
    assert.match(findings[0]?.whatHappened ?? "", /image-alt/);
    for (const finding of findings) {
      assert.ok(finding.whatHappened !== "");
      assert.ok(finding.whyItMatters !== "");
      assert.ok(finding.howReproduced.length > 0);
    }
  });

  it("has plain words for every automated rule that runs by default", () => {
    assert.ok(RUNNING_RULES.length > 80, `${RUNNING_RULES.length} rules`);
    for (const { id } of RUNNING_RULES) {
      const [one, several] = [1, 12].map((count) => {
        const evidence = Array.from({ length: count }, () => ({ kind: "axe-violation", summary: "x", data: { ruleId: id, help: "Rule text", selector: "p" } }));
        return projectFindings([baseResult({ probeId: "page-axe-scan", status: "failed", evidence })])[0];
      });
      assert.ok(one !== undefined && several !== undefined);
      assert.notEqual(one.title, "Rule text", id);
      for (const text of [one.title, several.title, one.whyItMatters, one.advice]) assert.doesNotMatch(text, /#|undefined|<|must|discernible|accessible name/i, id);
      assert.match(one.title, /^[A-Z].*[^.]$/, id);
      for (const sentence of [one.whyItMatters, one.advice]) assert.match(sentence, /^[A-Z].*\.$/, id);
    }
  });

  it("knows the name of every WCAG criterion it can report", () => {
    const reported = new Set([...RUNNING_RULES.flatMap((rule) => criteriaOf(rule.tags)), ...Object.values(PROBE_WCAG).flat()]);
    assert.ok(reported.size > 20);
    for (const number of reported) assert.ok(criterionOf(number) !== null, number);
    assert.deepEqual(criterionOf("1.4.3"), { name: "Contrast (Minimum)", url: "https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html" });
    assert.equal(criterionOf("9.9.9"), null);
  });

  it("says what to do about every problem it runs into while using the page", () => {
    for (const kind of Object.keys(PROBE_WCAG)) {
      const [finding] = projectFindings([baseResult({ status: "failed", evidence: [{ kind, summary: "x", data: {} }] })]);
      for (const sentence of [finding?.whyItMatters ?? "", finding?.advice ?? ""]) assert.match(sentence, /^[A-Z].*\.$/, kind);
      assert.notEqual(finding?.whyItMatters, "This pattern is known to stop some people from reading or operating the page.", kind);
    }
  });

  it("keeps the rule's own words when it has none of its own", () => {
    const [finding] = projectFindings([baseResult({ probeId: "page-axe-scan", status: "failed", evidence: [
      { kind: "axe-violation", summary: "x", data: { ruleId: "brand-new-rule", help: "Things must be good", selector: "p" } },
    ] })]);
    assert.equal(finding?.title, "Things must be good");
  });

  it("maps failed interaction probes to confirmed failures", () => {
    const failed = baseResult({
      status: "failed",
      title: "Keyboard focus can leave this dialog while it is still open.",
      evidence: [{ kind: "dialog-focus-escape", summary: "escaped", data: {} }],
    });
    const findings = projectFindings([failed]);
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.category, "confirmed-failure");
    assert.equal(findings[0]?.title, "Keyboard focus can leave this dialog while it is still open");
  });

  it("maps observed to observations and untested to not-tested", () => {
    const observed = baseResult({ status: "observed", title: "Traversal noted." });
    const untested = baseResult({
      probeId: "disclosure-popup",
      status: "not-tested",
      title: "Could not safely test.",
    });
    const findings = projectFindings([observed, untested]);
    assert.deepEqual(
      findings.map((finding) => finding.category),
      ["observation", "not-tested"],
    );
  });

  it("emits nothing for passed and not-applicable results", () => {
    const findings = projectFindings([
      baseResult({ status: "passed" }),
      baseResult({ status: "not-applicable", probeId: "dialog-behavior" }),
    ]);
    assert.equal(findings.length, 0);
  });

  it("uses plain human language, never assertion identifiers", () => {
    const failed = baseResult({
      status: "failed",
      title: "Keyboard focus can leave this dialog while it is still open.",
      evidence: [{ kind: "dialog-focus-escape", summary: "escaped", data: {} }],
    });
    const [finding] = projectFindings([failed]);
    assert.ok(finding !== undefined);
    for (const text of [finding.title, finding.whatHappened, finding.whyItMatters]) {
      assert.ok(!text.includes("ev-focus-step"), text);
      assert.ok(!text.includes("assertion failed"), text);
    }
  });

  it("carries measured axe boxes into highlights aligned to the page shot", () => {
    const box = { x: 10, y: 20, width: 100, height: 30, viewportWidth: 1280, viewportHeight: 720 };
    const axe = baseResult({
      probeId: "page-axe-scan",
      status: "failed",
      screenshots: ["screenshot-0.png"],
      evidence: [
        { kind: "axe-violation", summary: "a", data: { ruleId: "image-alt", help: "Images need text", helpUrl: "https://example.com/h", impact: "critical", selector: "img.a", html: "<img>", failureSummary: "fix", box, boxLabel: "photo image" } },
        { kind: "axe-violation", summary: "b", data: { ruleId: "image-alt", help: "Images need text", helpUrl: "https://example.com/h", impact: "critical", selector: "img.b", html: "<img>", failureSummary: "fix", box: null, boxLabel: "" } },
      ],
    });
    const [finding] = projectFindings([axe]);
    assert.ok(finding !== undefined);
    assert.equal(finding.highlights.length, 1);
    assert.deepEqual(finding.highlights[0], {
      screenshot: "screenshot-0.png",
      ...box,
      label: "photo image",
      selector: "img.a",
    });
  });

  it("emits no highlights when boxes are missing, invalid, or unaligned", () => {
    const bad = { x: 0, y: 0, width: 0, height: 5, viewportWidth: 1280, viewportHeight: 720 };
    const axe = baseResult({
      probeId: "page-axe-scan",
      status: "failed",
      screenshots: [],
      evidence: [
        { kind: "axe-violation", summary: "a", data: { ruleId: "label", help: "Label it", helpUrl: "", impact: "serious", selector: "#e", html: "<input>", failureSummary: "fix", box: bad, boxLabel: "x" } },
      ],
    });
    const [noShot] = projectFindings([axe]);
    assert.deepEqual(noShot?.highlights ?? null, []);
    const withShot = baseResult({
      probeId: "page-axe-scan",
      status: "failed",
      screenshots: ["screenshot-0.png"],
      evidence: [
        { kind: "axe-violation", summary: "a", data: { ruleId: "label", help: "Label it", helpUrl: "", impact: "serious", selector: "#e", html: "<input>", failureSummary: "fix", box: { what: "nope" }, boxLabel: "x" } },
      ],
    });
    const [invalid] = projectFindings([withShot]);
    assert.deepEqual(invalid?.highlights ?? null, []);
  });

  it("points at every element of a problem, in the order focus reached them", () => {
    const at = (x: number) => ({ x, y: 10, width: 40, height: 20, viewportWidth: 1280, viewportHeight: 720, scrollY: 0 });
    const step = (label: string, box: unknown, screenshot = "screenshot-1.png") =>
      ({ kind: "dialog-focus-escape", summary: "focus moved", data: { boxLabel: label, selector: `#${label}`, box, screenshot } });
    const [finding] = projectFindings([baseResult({
      probeId: "dialog-behavior",
      status: "failed",
      screenshots: ["screenshot-1.png"],
      evidence: [step("close", at(10)), step("save", at(90)), step("unmeasured", null), step("elsewhere", at(5), "screenshot-9.png"), step("help", at(300))],
    })]);
    assert.deepEqual(finding?.highlights.map((highlight) => highlight.label), ["close", "save", "help"]);
    assert.equal(finding?.problem, "dialog-focus-escape");
    assert.equal(finding?.affected, 1, "the way focus went is one problem, not five");
    assert.deepEqual(finding?.wcag, ["2.4.3"]);
  });

  it("reads the WCAG criteria of an automated rule from its own tags", () => {
    const [finding] = projectFindings([baseResult({
      probeId: "page-axe-scan",
      status: "failed",
      evidence: [{ kind: "axe-violation", summary: "a", data: { ruleId: "color-contrast", tags: ["cat.color", "wcag2aa", "wcag143", "TTv5"] } }],
    })]);
    assert.deepEqual(finding?.wcag, ["1.4.3"]);
  });
});
