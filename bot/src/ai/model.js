// One default for every Gemini call. Set GEMINI_MODEL to use another model.
const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

function getGeminiModel() {
  return process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
}

module.exports = { DEFAULT_GEMINI_MODEL, getGeminiModel };
