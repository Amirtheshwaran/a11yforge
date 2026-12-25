import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { EvidenceBundle, RepairCheck, RepairContext, RepairProposal, ReviewRequest } from "@a11yforge/shared";
import { ModelError } from "./ask.js";
import { diagnose, proposeChange, reviewChange, reviseChange } from "./questions.js";
import { answering, askedOf, completion, OPTIONS } from "./testing.js";

/** What the model really answered in the recorded run. */
const recorded = <T>(name: string): T => JSON.parse(readFileSync(new URL(`../../../demo/accepted-run/2026-10-26T19-04-29-541Z-27affb/${name}`, import.meta.url), "utf8")) as T;
const DIAGNOSIS = recorded<{ issueType: string; evidenceIds: string[] }>("diagnosis.json");
const FIRST = recorded<RepairProposal>("repair-proposal.json");
const SECOND = recorded<RepairProposal>("repair-revision-proposal.json");
const REVIEW = recorded<{ evidenceIds: string[] }>("critic-decision.json");

const EVIDENCE: EvidenceBundle = {
  bundleId: "bundle-1", scenarioId: "checkout-modal-keyboard", targetUrl: "http://127.0.0.1:3002", assertion: "focus-contained-in-modal",
  expectedRegion: "#checkout-modal", failedStep: 3, failingKey: "Tab", actualFocus: "#background-control",
  items: ["ev-modal-open", "ev-focus-step-1", "ev-focus-step-2", "ev-focus-escape", "ev-assertion-failed"].map((id) => ({ id, kind: "focus-observation", summary: `What ${id} shows.` })),
};
const CONTEXT: RepairContext = {
  diagnosisId: "diag-1", evidenceIds: EVIDENCE.items.map(({ id }) => id), observedFailure: "Tab left the dialog.", repairStrategy: "Keep it inside.",
  snippets: [{ filePath: "src/App.tsx", startLine: 1, endLine: 2, content: "<div\n/>" }],
};
const checks = (results: Partial<Record<RepairCheck["id"], RepairCheck["result"]>>, detail = "As measured."): RepairCheck[] =>
  (["compiles", "builds", "keyboard", "backwards", "rules"] as const).map((id) => ({ id, result: results[id] ?? "passed", detail }));

const asks = async (question: (fetchFn: typeof fetch) => Promise<unknown>, answer: unknown): Promise<{ system: string; prompt: string; name: string; schema: Record<string, unknown> }> => {
  const fetchFn = answering(completion(answer));
  await question(fetchFn);
  const [sent] = askedOf(fetchFn);
  assert.ok(sent);
  const [system, prompt] = sent.body.messages;
  return { system: system?.content ?? "", prompt: prompt?.content ?? "", name: sent.body.response_format.json_schema.name, schema: sent.body.response_format.json_schema.schema };
};
const refuses = (question: (fetchFn: typeof fetch) => Promise<unknown>, answer: unknown, text: RegExp): Promise<void> =>
  assert.rejects(() => question(answering(completion(answer))), (error: unknown) => error instanceof ModelError && text.test(error.message));

/** With `strict`, the provider wants every property to be required and nothing else to be allowed. */
function assertStrict(schema: unknown): void {
  if (typeof schema !== "object" || schema === null) return;
  const { type, properties, required, additionalProperties } = schema as Record<string, unknown>;
  if (type === "object") {
    assert.equal(additionalProperties, false);
    assert.deepEqual(required, Object.keys(properties as object));
  }
  Object.values(schema).forEach(assertStrict);
}

describe("what the model is asked", () => {
  it("explains the failure from what was measured, without any code", async () => {
    const question = (fetchFn: typeof fetch) => diagnose(EVIDENCE, { ...OPTIONS, fetchFn });
    const { prompt, name, schema } = await asks(question, DIAGNOSIS);
    assert.equal(name, "accessibility-diagnosis");
    assertStrict(schema);
    assert.ok(prompt.endsWith(JSON.stringify(EVIDENCE)));
    await refuses(question, { ...DIAGNOSIS, evidenceIds: ["ev-modal-open", "ev-made-up"] }, /was not given: ev-made-up/);
    await refuses(question, { ...DIAGNOSIS, issueType: "contrast" }, /"contrast".*keyboard focus/);
  });

  it("proposes a change to the code that it was shown", async () => {
    const question = (fetchFn: typeof fetch) => proposeChange(CONTEXT, { ...OPTIONS, fetchFn });
    const { prompt, name, schema } = await asks(question, FIRST);
    assert.equal(name, "accessibility-repair-proposal");
    assertStrict(schema);
    assert.ok(prompt.endsWith(JSON.stringify(CONTEXT)));
    await refuses(question, { ...FIRST, evidenceIds: ["ev-made-up"] }, /was not given: ev-made-up/);
  });

  it("is told what really happened to its first change", async () => {
    const why = async (request: { refused?: string; checks: RepairCheck[] }): Promise<string> => {
      const all = { context: CONTEXT, originalProposal: FIRST, refused: null, ...request };
      const { system, prompt, name } = await asks((fetchFn) => reviseChange(all, { ...OPTIONS, fetchFn }), SECOND);
      assert.equal(name, "accessibility-repair-proposal");
      assert.ok(prompt.endsWith(JSON.stringify(all)));
      assert.ok(!/functionally resolved|TypeScript configuration/.test(system), "the first message is the same whatever failed");
      return prompt.split("\n")[0] ?? "";
    };
    // The sentence from the recorded run, where this is what had happened.
    assert.match(await why({ checks: checks({ compiles: "failed", backwards: "not-run" }) }), /The previous repair functionally resolved the keyboard failure but was rejected because the code does not satisfy the repository's strict TypeScript configuration\. /);
    assert.match(await why({ checks: checks({ backwards: "failed" }) }), /The previous repair was rejected because pressing Shift\+Tab moves focus out of the open dialog\. /);
    assert.match(await why({ checks: checks({ compiles: "failed", keyboard: "failed", backwards: "failed" }) }), /The previous repair was rejected because the code .* configuration, pressing Tab still moves focus out of the open dialog, and pressing Shift\+Tab moves focus out of the open dialog\. /);
    assert.match(await why({ checks: checks({ rules: "failed" }) }), /functionally resolved the keyboard failure but was rejected because the automated accessibility rules no longer find exactly what they found before\. /);
    assert.match(await why({ checks: checks({ builds: "failed", keyboard: "not-run", backwards: "not-run", rules: "not-run" }) }), /The previous repair was rejected because the code cannot be built\. /);
    assert.match(await why({ refused: "The text to replace is not in src/App.tsx.", checks: checks({ compiles: "not-run", builds: "not-run", keyboard: "not-run", backwards: "not-run", rules: "not-run" }) }), /The previous repair could not be made: The text to replace is not in src\/App\.tsx\. /);
  });

  it("does not take the same change a second time as an answer", async () => {
    await refuses((fetchFn) => reviseChange({ context: CONTEXT, originalProposal: FIRST, refused: null, checks: checks({ compiles: "failed" }) }, { ...OPTIONS, fetchFn }), FIRST, /same change again/);
  });

  it("judges a change from every check that was made, the way back included", async () => {
    const request: ReviewRequest = {
      proposalId: "prop-2", diagnosisId: "diag-1", observedFailure: "Tab left the dialog.", proposalSummary: "Keeps it inside.", proposalRationale: "It wraps around.", evidenceIds: CONTEXT.evidenceIds,
      diff: "+ onKeyDown", before: { passed: false, actualFocus: "#background-control" }, after: { passed: true, actualFocus: "#checkout-modal-email" }, checks: checks({}),
    };
    const question = (fetchFn: typeof fetch) => reviewChange(request, { ...OPTIONS, fetchFn });
    const { prompt, name, schema } = await asks(question, REVIEW);
    assert.equal(name, "repair-critic-decision");
    assertStrict(schema);
    assert.match(prompt, /"id":"backwards","result":"passed"/);
    await refuses(question, { ...REVIEW, evidenceIds: ["ev-made-up"] }, /was not given: ev-made-up/);
  });
});
