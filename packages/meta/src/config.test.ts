import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { hasModelKey, modelFrom } from "./config.js";

const KEY = { MODEL_API_KEY: "test-key" };

describe("which model is asked", () => {
  it("uses Meta's own server and model unless told otherwise", () => {
    assert.deepEqual(modelFrom({ ...KEY, MODEL_BASE_URL: " ", A11YFORGE_META_MODEL: "" }), { apiKey: "test-key", baseUrl: "https://api.meta.ai/v1", model: "muse-spark-1.3-contributor" });
    assert.deepEqual(modelFrom({ ...KEY, MODEL_BASE_URL: "https://model.test/v1/", A11YFORGE_META_MODEL: " other " }), { apiKey: "test-key", baseUrl: "https://model.test/v1", model: "other" });
  });

  it("sends the key to nothing but a plain HTTPS address, and does not repeat a wrong one", () => {
    for (const address of ["http://model.test/v1", "https://user:hidden-value@model.test", "https://model.test/v1?key=hidden-value", "https://model.test/#hidden-value", "hidden-value"]) {
      assert.throws(() => modelFrom({ ...KEY, MODEL_BASE_URL: address }), (error: Error) => error.message.includes("MODEL_BASE_URL") && !error.message.includes("hidden-value"));
    }
  });

  it("asks nothing without a key", () => {
    for (const env of [{}, { MODEL_API_KEY: "" }, { MODEL_API_KEY: "  " }]) {
      assert.equal(hasModelKey(env), false);
      assert.throws(() => modelFrom(env), /MODEL_API_KEY is missing/);
    }
    assert.equal(hasModelKey(KEY), true);
  });
});
