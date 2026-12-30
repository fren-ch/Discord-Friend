const { test } = require("node:test");
const assert = require("node:assert/strict");
const { inspect } = require("node:util");
const { DiscordAPIError } = require("discord.js");
const { describeError } = require("../src/logging");

test("logged errors leave out webhook tokens and chat text", () => {
  const error = new DiscordAPIError(
    { code: 50035, message: "Invalid Form Body" }, 50035, 400, "POST",
    "https://discord.com/api/v10/webhooks/123/webhook-token",
    { files: undefined, body: { content: "private chat text" } }
  );
  for (const logged of [error, new Error("Delivery failed", { cause: error })]) {
    const text = inspect(describeError(logged), { depth: null });
    assert.doesNotMatch(text, /webhook-token|private chat text/);
    assert.match(text, /50035/);
    assert.match(text, /Invalid Form Body/);
  }
});
