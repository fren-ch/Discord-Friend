const { test } = require("node:test");
const assert = require("node:assert/strict");
const { DEFAULT_GEMINI_MODEL, getGeminiModel } = require("../src/ai/model");

test("GEMINI_MODEL overrides the default and a blank value does not", () => {
  const original = process.env.GEMINI_MODEL;
  try {
    delete process.env.GEMINI_MODEL;
    assert.equal(getGeminiModel(), DEFAULT_GEMINI_MODEL);
    process.env.GEMINI_MODEL = "  ";
    assert.equal(getGeminiModel(), DEFAULT_GEMINI_MODEL);
    process.env.GEMINI_MODEL = "another-model";
    assert.equal(getGeminiModel(), "another-model");
  } finally {
    if (original === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = original;
  }
});
