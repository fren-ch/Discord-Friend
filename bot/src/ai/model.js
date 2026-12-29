// One default for every Gemini call. Set GEMINI_MODEL to use another model.
const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
const DEFAULT_CLAUDE_MODEL = "claude-sonnet-5-6";

function getGeminiModel() {
  return process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
}

function getClaudeModel() {
  return process.env.CLAUDE_MODEL?.trim() || DEFAULT_CLAUDE_MODEL;
}

// Which company's model writes the character's messages. Avatars always use Gemini.
function getChatProvider() {
  const provider = process.env.CHAT_PROVIDER?.trim().toLowerCase() || "gemini";
  if (!["gemini", "claude"].includes(provider)) {
    throw new Error(`CHAT_PROVIDER must be "gemini" or "claude", not "${provider}"`);
  }
  return provider;
}

function getChatModel() {
  return getChatProvider() === "claude" ? getClaudeModel() : getGeminiModel();
}

// Called at startup, so a bad setting stops the bot instead of breaking every reply.
function checkChatSettings() {
  if (getChatProvider() === "claude" && !process.env.ANTHROPIC_API_KEY?.trim()) {
    throw new Error("CHAT_PROVIDER is claude, but ANTHROPIC_API_KEY is missing");
  }
}

module.exports = {
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_GEMINI_MODEL,
  checkChatSettings,
  getChatModel,
  getChatProvider,
  getClaudeModel,
  getGeminiModel,
};
