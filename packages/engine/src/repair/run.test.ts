import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { passedAll, RepairRecordSchema, type RepairRecord } from "@a11yforge/shared";
import { recordedRepair } from "./recorded.js";
import { runRepair } from "./run.js";

/** The compiler, the build and the browser are real here. Only the model is not: it gives the answers that it gave in the recorded run. */
const RECORDED = new URL("../../../../demo/accepted-run/2026-10-26T19-04-29-541Z-27affb/", import.meta.url).pathname;
const answer = (name: string): object => JSON.parse(readFileSync(join(RECORDED, name), "utf8")) as object;
const DIAGNOSIS = answer("diagnosis.json");
const FIRST = answer("repair-proposal.json");
const SECOND = answer("repair-revision-proposal.json");
const REVIEW = answer("critic-decision.json");

const work = mkdtempSync(join(tmpdir(), "a11yforge-test-"));
after(() => rmSync(work, { recursive: true, force: true }));
let count = 0;

interface Outcome { record: RepairRecord; asked: string[]; changes: RepairRecord[]; problems: unknown[]; folder: string }

/** A status is an answer without an answer, and an error a server that cannot be reached. */
async function repair(...answers: (object | number | Error)[]): Promise<Outcome> {
  const id = `test-${count += 1}`;
  const folder = join(work, id);
  const [asked, changes, problems]: [string[], RepairRecord[], unknown[]] = [[], [], []];
  const fetchFn = ((_url: string, init: RequestInit) => {
    asked.push((JSON.parse(String(init.body)) as { messages: { content: string }[] }).messages[1]?.content ?? "");
    const next = answers[asked.length - 1];
    if (next === undefined || next instanceof Error) return Promise.reject(next ?? new Error("There is no answer left."));
    if (typeof next === "number") return Promise.resolve(new Response("no", { status: next }));
    return Promise.resolve(new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(next) }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 20 } })));
  }) as typeof fetch;
  const record = await runRepair({
    id, folder, model: { baseUrl: "https://model.test/v1", model: "test-model", apiKey: "test-key", fetchFn },
    onChange: (change) => changes.push(change), onProblem: (problem) => problems.push(problem),
  });
  assert.deepEqual(RepairRecordSchema.parse(JSON.parse(readFileSync(join(folder, "record.json"), "utf8"))), record);
  assert.deepEqual(changes.at(-1), record);
  assert.equal(record.now, null);
  assert.ok(record.finishedAt !== null && record.finishedAt > record.startedAt);
  return { record, asked, changes, problems, folder };
}

const resultsOf = ({ tries }: RepairRecord): string[] => tries.map(({ checks }) => checks.map(({ result }) => (result === "passed" ? "✓" : result === "failed" ? "✗" : "–")).join(""));
const stepsOf = (walk: RepairRecord["before"]): unknown => walk?.steps.map(({ key, selector, role, name, inside }) => ({ key, selector, role, name, inside }));

describe("a repair from start to end", { concurrency: 3 }, () => {
  it("ends like the recorded run when the model gives the same answers", async () => {
    const { record, asked, changes, problems, folder } = await repair(DIAGNOSIS, FIRST, SECOND, REVIEW);
    const recorded = await recordedRepair(RECORDED);
    assert.equal(record.state, "ACCEPTED");
    assert.deepEqual(problems, []);
    for (const part of ["state", "error", "diagnosis", "review"] as const) assert.deepEqual(record[part], recorded[part], part);
    assert.deepEqual(stepsOf(record.before), stepsOf(recorded.before));
    // Back then, Shift+Tab was not tried when the compiler had refused a change.
    assert.deepEqual([resultsOf(record), resultsOf(recorded)], [["✗✓✓✓✓", "✓✓✓✓✓"], ["✗✓✓–✓", "✓✓✓✓✓"]]);
    record.tries.forEach((now, index) => {
      const then = recorded.tries[index];
      assert.deepEqual([now.summary, now.risks, now.refused, stepsOf(now.walk)], [then?.summary, then?.risks, then?.refused, stepsOf(then?.walk ?? null)]);
      const added = (diff: string | null | undefined): string[] => (diff ?? "").split("\n").filter((line) => /^[+-](?!\+\+ |-- )/.test(line));
      assert.deepEqual(added(now.diff), added(then?.diff));
      assert.ok(existsSync(join(folder, now.walk?.picture?.file ?? "none")));
    });
    assert.ok(existsSync(join(folder, record.before?.picture?.file ?? "none")));
    assert.deepEqual(record.calls.map(({ purpose, model, inputTokens, outputTokens, reasoningTokens }) => [purpose, model, inputTokens, outputTokens, reasoningTokens]),
      ["diagnosis", "change", "second change", "review"].map((purpose) => [purpose, "test-model", 10, 20, null]));

    // What the model gets to know, and when.
    const code = readFileSync(new URL("../../../../fixtures/broken-shop/src/App.tsx", import.meta.url), "utf8");
    assert.deepEqual(record.code, [{ file: "src/App.tsx", line: 1, text: code }]);
    assert.equal(asked.length, 4);
    assert.ok(asked[0]?.includes('"ev-focus-escape"') && !asked[0].includes("useState"));
    assert.ok(asked[1]?.includes(JSON.stringify(code)));
    assert.match(asked[2] ?? "", /TS18048: 'last' is possibly 'undefined'/);
    assert.match(asked[3] ?? "", /"id":"backwards","result":"passed","detail":"Shift\+Tab was pressed 3 times/);
    assert.match(asked[3] ?? "", /"previousRejectionReason":"compiles: src\/App\.tsx/);

    // It can be followed while it happens, and what has happened stays as it is.
    assert.deepEqual([...new Set(changes.map(({ now }) => now))], [
      "Using the shop with a keyboard, as it is", "Asking the model what is wrong", "Asking the model for a change to the code", "Trying the change",
      "Asking the model for a better change", "Trying the second change", "Asking the model for a second opinion", null,
    ]);
    assert.ok(changes.every(({ state, finishedAt }, index) => (index === changes.length - 1 ? finishedAt !== null : state === "RUNNING" && finishedAt === null)));
    assert.ok(changes.some(({ tries }) => tries[0]?.checks.some(({ result }) => result !== "not-run") && tries[0].checks.some(({ result }) => result === "not-run")));
    assert.ok(!JSON.stringify(changes).includes("test-key"));
  });

  it("needs one try when the first change is good", async () => {
    const { record, asked } = await repair(DIAGNOSIS, SECOND, REVIEW);
    assert.equal(record.state, "ACCEPTED");
    assert.deepEqual(resultsOf(record), ["✓✓✓✓✓"]);
    assert.deepEqual(record.calls.map(({ purpose }) => purpose), ["diagnosis", "change", "review"]);
    assert.ok(!asked[2]?.includes("previousRejectionReason"));
  });

  it("gives up after a second change that does not pass, without asking what the model thinks of it", async () => {
    const other = { ...FIRST, edits: [{ filePath: "src/App.tsx", originalText: 'data-testid="checkout-modal"', replacementText: 'data-testid="checkout-modal"\n                tabIndex={-1}', reason: "Test." }] };
    const { record, asked } = await repair(DIAGNOSIS, FIRST, other);
    assert.equal(record.state, "REJECTED");
    assert.equal(record.error, null);
    assert.deepEqual(resultsOf(record), ["✗✓✓✓✓", "✓✓✗✗✓"]);
    assert.equal(record.review, null);
    assert.equal(asked.length, 3);
  });

  it("gives a change that cannot be made a second chance too, and says why", async () => {
    const impossible = { ...FIRST, edits: [{ filePath: "src/App.tsx", originalText: "not in the shop", replacementText: "new", reason: "Test." }] };
    const { record, asked } = await repair(DIAGNOSIS, impossible, SECOND, REVIEW);
    assert.equal(record.state, "ACCEPTED");
    assert.deepEqual(resultsOf(record), ["–––––", "✓✓✓✓✓"]);
    assert.equal(record.tries[0]?.refused, "The text to replace is not in src/App.tsx.");
    assert.match(asked[2] ?? "", /could not be made: The text to replace is not in src\/App\.tsx\./);
    assert.match(asked[3] ?? "", /"previousRejectionReason":"The text to replace is not in src\/App\.tsx\."/);
  });

  it("does not accept a change that the second opinion is against", async () => {
    const { record } = await repair(DIAGNOSIS, SECOND, { ...REVIEW, decision: "REJECT", summary: "The proof is not enough." });
    assert.equal(record.state, "REJECTED");
    assert.ok(record.tries.every(passedAll));
    assert.equal(record.review?.accepted, false);
    assert.equal(record.review.summary, "The proof is not enough.");
  });

  it("says so when there is no second opinion on a change that passed", async () => {
    const { record, problems } = await repair(DIAGNOSIS, SECOND, 500);
    assert.equal(record.state, "FAILED");
    assert.equal(record.error, "The change passed every check, but there is no second opinion on it. The model's server answered with an error (500).");
    assert.ok(record.tries.every(passedAll));
    assert.equal(problems.length, 1);
  });

  it("asks once more when the model could not be reached, and no more than that", async () => {
    const gone = new TypeError("fetch failed");
    const back = await repair(gone, DIAGNOSIS, gone, gone);
    assert.equal(back.record.state, "FAILED");
    assert.equal(back.record.error, "The model could not be reached.");
    assert.notEqual(back.record.diagnosis, null);
    assert.equal(back.asked.length, 4);
    assert.deepEqual(back.record.calls.map(({ purpose }) => purpose), ["diagnosis"]);

    const refused = await repair(401);
    assert.equal(refused.record.error, "The model's server refused the key.");
    assert.equal(refused.asked.length, 1);
    assert.deepEqual([refused.record.diagnosis, refused.record.tries, refused.record.calls], [null, [], []]);
    // What was found out before that is kept.
    assert.equal(refused.record.before?.steps.at(-1)?.selector, "#background-control");
  });

  it("counts an answer that cannot be used, because it was paid for", async () => {
    const { record } = await repair({ ...DIAGNOSIS, issueType: "contrast" });
    assert.equal(record.state, "FAILED");
    assert.match(record.error ?? "", /"contrast"/);
    assert.equal(record.diagnosis, null);
    assert.deepEqual(record.calls.map(({ purpose, inputTokens }) => [purpose, inputTokens]), [["diagnosis", 10]]);
  });
});
