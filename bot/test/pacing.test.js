const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  MAX_CHAT_MESSAGE_LENGTH, getReadingDelay, getTypingDelay, splitDiscordReply,
} = require("../src/discord/pacing");

test("sentences on one line stay in one message, and new lines start another", () => {
  for (let run = 0; run < 20; run++) {
    assert.deepEqual(splitDiscordReply("no way. you actually did it?\n\nok i'm proud of you"),
      ["no way. you actually did it?", "ok i'm proud of you"]);
  }
});

test("long text is split without losing anything or passing the limit", () => {
  const text = `${"This sentence is here to fill up space. ".repeat(30)}${"x".repeat(1000)} end`;
  const chunks = splitDiscordReply(text);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every(chunk => chunk.length <= MAX_CHAT_MESSAGE_LENGTH));
  assert.equal(chunks.join("").replace(/\s/g, ""), text.replace(/\s/g, ""));
});

test("longer messages take longer to read and type, up to Discord's typing limit", () => {
  for (let run = 0; run < 50; run++) {
    assert.ok(getTypingDelay("ok") < getTypingDelay("x".repeat(100)));
    assert.ok(getReadingDelay("ok") < getReadingDelay("x".repeat(150)));
    assert.ok(getTypingDelay("x".repeat(420)) < 10000);
  }
});
