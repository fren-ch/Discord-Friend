const { LimitError } = require("../limits/requestLimits");
const { wait } = require("./pacing");

const MAX_BATCH_MESSAGES = 20;
// Every message is sent to the AI and saved, so one reply cannot take in endless text.
const MAX_BATCH_CHARACTERS = 6000;
const MAX_WAIT_MS = 20000;
const TYPING_MS = 9000;

// People often split one thought over several messages. This holds each thread's
// unanswered messages until the user pauses, so they get one reply together.
function createMessageInbox({ now = Date.now, sleep = wait, isStopping = () => false } = {}) {
  const batches = new Map();

  function quietUntil() {
    return now() + 1800 + Math.random() * 1400;
  }

  // Starts a batch. The caller must then collect or discard it.
  function open(threadId, message) {
    batches.set(threadId, { messages: [message], readyAt: quietUntil() });
  }

  // Adds to a batch that is still waiting. Returns false when there is none.
  function join(threadId, message) {
    const batch = batches.get(threadId);
    if (!batch) return false;
    if (batch.messages.length >= MAX_BATCH_MESSAGES) {
      throw new LimitError("That's a lot of messages at once. Please wait for a reply.");
    }
    const length = batch.messages.reduce((total, { content }) => total + content.length, message.content.length);
    if (length > MAX_BATCH_CHARACTERS) {
      throw new LimitError("That's a lot of text at once, so I left out your last message. Please wait for a reply.");
    }
    batch.messages.push(message);
    batch.readyAt = quietUntil();
    return true;
  }

  // Discord repeats this event about every 8 seconds while the user types.
  function typing(threadId) {
    const batch = batches.get(threadId);
    if (batch) batch.readyAt = Math.max(batch.readyAt, now() + TYPING_MS);
  }

  // Waits for the user to pause, then returns their messages as one text.
  async function collect(threadId) {
    const batch = batches.get(threadId);
    const deadline = now() + MAX_WAIT_MS;
    while (!isStopping()) {
      const remaining = Math.min(batch.readyAt, deadline) - now();
      if (remaining <= 0) break;
      await sleep(Math.min(remaining, 500));
    }
    batches.delete(threadId);
    return batch.messages
      .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
      .map((message) => message.content.trim())
      .join("\n");
  }

  function discard(threadId) {
    batches.delete(threadId);
  }

  return { collect, discard, join, open, typing };
}

module.exports = { MAX_BATCH_CHARACTERS, MAX_BATCH_MESSAGES, createMessageInbox };
