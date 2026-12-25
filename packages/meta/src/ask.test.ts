import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { ask, ModelError, type Question } from "./ask.js";
import { answering, askedOf, completion, OPTIONS, respond } from "./testing.js";

const QUESTION: Question<{ word: string }> = {
  purpose: "diagnosis", name: "one-word", shape: z.object({ word: z.string().min(1) }),
  system: "Answer with one word.", prompt: "Which?", maxTokens: 100,
};

/** The error of a question that has no usable answer. */
async function errorOf(fetchFn: typeof fetch, question: Question<{ word: string }> = QUESTION, timeoutMs?: number): Promise<ModelError> {
  const error: unknown = await ask(question, { ...OPTIONS, fetchFn, ...(timeoutMs === undefined ? {} : { timeoutMs }) }).then(() => null, (reason: unknown) => reason);
  assert.ok(error instanceof ModelError, String(error));
  return error;
}

describe("asking the model", () => {
  it("asks once, demands the shape of the answer, and says what the call cost", async () => {
    const fetchFn = answering(completion({ word: "focus" }, { prompt_tokens: 12, completion_tokens: 30, completion_tokens_details: { reasoning_tokens: 25 } }));
    const { answer, call } = await ask(QUESTION, { ...OPTIONS, fetchFn });
    assert.deepEqual(answer, { word: "focus" });
    assert.ok(call.ms >= 0);
    assert.deepEqual({ ...call, ms: 0 }, { purpose: "diagnosis", model: "test-model", inputTokens: 12, outputTokens: 30, reasoningTokens: 25, ms: 0 });

    const [request, ...more] = askedOf(fetchFn);
    assert.ok(request);
    assert.equal(more.length, 0);
    assert.equal(request.url, "https://model.test/v1/chat/completions");
    assert.equal(request.headers["authorization"], "Bearer test-key");
    assert.ok(!JSON.stringify(request.body).includes("test-key"));
    assert.equal(request.body.model, "test-model");
    assert.deepEqual(request.body.messages, [{ role: "system", content: "Answer with one word." }, { role: "user", content: "Which?" }]);
    assert.equal(request.body.max_completion_tokens, 100);
    assert.equal(request.body.reasoning_effort, "low");
    assert.deepEqual(request.body.response_format, {
      type: "json_schema",
      json_schema: { name: "one-word", strict: true, schema: { $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", properties: { word: { type: "string", minLength: 1 } }, required: ["word"], additionalProperties: false } },
    });
  });

  it("does not make up a cost that the provider did not give", async () => {
    for (const usage of [undefined, null, {}, { prompt_tokens: "many", completion_tokens: -1 }]) {
      const { call } = await ask(QUESTION, { ...OPTIONS, fetchFn: answering(completion({ word: "focus" }, usage)) });
      assert.deepEqual([call.inputTokens, call.outputTokens, call.reasoningTokens], [null, null, null]);
    }
  });

  it("says when the model could not be reached, which is the one case where nothing was spent", async () => {
    const error = await errorOf((() => Promise.reject(new TypeError("fetch failed"))) as typeof fetch);
    assert.equal(error.message, "The model could not be reached.");
    assert.equal(error.wasUnreachable, true);
    assert.equal(error.call, null);
    assert.match(String(error.cause), /fetch failed/);
  });

  it("explains a refusal without repeating what the server said, and never gives away the key", async () => {
    for (const [status, text] of [[401, /refused the key/], [403, /refused the key/], [404, /does not know/], [429, /too many requests|credit/], [500, /error \(500\)/]] as const) {
      const error = await errorOf(answering(respond(status, { error: "Incorrect API key provided: test-key" })));
      assert.match(error.message, text);
      assert.ok(!error.message.includes("test-key"));
      assert.match(String(error.cause), /Incorrect API key provided: \[key\]/);
      assert.equal(error.wasUnreachable, false);
    }
  });

  it("says when the model spent its whole answer on thinking, and what that cost", async () => {
    const error = await errorOf(answering({ choices: [{ message: { content: "" }, finish_reason: "length" }], usage: { prompt_tokens: 900, completion_tokens: 100, completion_tokens_details: { reasoning_tokens: 100 } } }));
    assert.match(error.message, /thinking/);
    assert.equal(error.call?.outputTokens, 100);
  });

  it("does not use an empty answer, one that is not JSON, or one in another shape", async () => {
    const usage = { prompt_tokens: 5, completion_tokens: 6 };
    for (const [body, text] of [
      [{ usage }, /gave no answer/],
      [{ choices: [], usage }, /gave no answer/],
      [{ choices: [{ message: { content: null }, finish_reason: "stop" }], usage }, /gave no answer/],
      [{ choices: [{ message: { content: "{{{" } }], usage }, /agreed form/],
      [completion({ word: "" }, usage), /agreed form.*word/s],
      [completion({ words: "focus" }, usage), /agreed form.*word/s],
    ] as const) {
      const error = await errorOf(answering(body));
      assert.match(error.message, text);
      assert.equal(error.call?.inputTokens, 5);
      assert.equal(error.wasUnreachable, false);
    }
  });

  it("does not use an answer that the question finds a problem with", async () => {
    const error = await errorOf(answering(completion({ word: "contrast" }, { prompt_tokens: 5 })), { ...QUESTION, problemWith: ({ word }) => `This is not about ${word}.` });
    assert.equal(error.message, "This is not about contrast.");
    assert.equal(error.call?.inputTokens, 5);
  });

  it("gives up on a model that does not answer", async () => {
    const never = ((_url: string, init: RequestInit) => new Promise((_done, fail) => {
      const connection = setTimeout(() => undefined, 5000);
      init.signal?.addEventListener("abort", () => { clearTimeout(connection); fail(init.signal?.reason as Error); });
    })) as unknown as typeof fetch;
    const error = await errorOf(never, QUESTION, 30);
    assert.match(error.message, /did not answer in time/);
    assert.equal(error.wasUnreachable, false);
  });
});
