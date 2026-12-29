const Anthropic = require("@anthropic-ai/sdk");
const { withGeminiSlot: withModelSlot } = require("../limits/requestLimits");
const { getClaudeModel } = require("./model");

// Claude counts its thinking toward this limit, so it is far above the length
// of a chat message. The prompts keep the messages themselves short.
const MAX_TOKENS = 4000;

let client;

// Returns the same { output_text } shape as Gemini's Interactions API.
async function generateWithClaude({ system_instruction: system, input }, { timeout = 30000 } = {}) {
  client ||= new Anthropic();

  const response = await withModelSlot(() => client.beta.messages.create({
    model: getClaudeModel(),
    max_tokens: MAX_TOKENS,
    output_config: { effort: "low" },
    // If a safety check declines the request, the API retries it on a model
    // Anthropic picks, within the same call.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system,
    messages: [{ role: "user", content: input }],
  }, { timeout, maxRetries: 0 }));

  if (response.stop_reason === "refusal") {
    throw new Error(`Claude declined to answer (${response.stop_details?.category || "no category"})`);
  }
  if (response.stop_reason === "max_tokens") {
    throw new Error("Claude's answer was cut off at the token limit");
  }

  return {
    output_text: response.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join(""),
  };
}

module.exports = { generateWithClaude };
