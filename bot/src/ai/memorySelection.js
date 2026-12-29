// Decides which saved facts reach the prompt and when new messages are read for facts.

// Below this many facts the model sees them all and judges relevance itself.
const MAX_PROMPT_MEMORIES = 40;

// Replies see the last 20 messages, so facts must be read well before that.
const MESSAGES_BEFORE_UPDATE = 10;
const MAX_BATCH_MESSAGES = 60;

const UPDATE_NOW = /\b(remember|forget|call me|my name is|my name's|allergic)\b/i;

function words(text) {
  return new Set(
    (String(text || "").toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])
      .filter((word) => word.length > 2)
      .map((word) => word.replace(/(?<=.{3})s$/, ""))
  );
}

function selectRelevantMemories(memories, history, userMessage, limit = MAX_PROMPT_MEMORIES) {
  if (memories.length <= limit) return memories;

  const current = words(userMessage);
  const recent = words(history.slice(-6).map((message) => message.content).join(" "));

  return memories
    .map((memory) => {
      let score = memory.core ? 2 : 0;
      for (const word of words(memory.text)) {
        if (current.has(word)) score += 3;
        else if (recent.has(word)) score += 1;
      }
      return { memory, score };
    })
    .sort((a, b) => b.score - a.score || b.memory.updatedAt - a.memory.updatedAt)
    .slice(0, limit)
    .map(({ memory }) => memory);
}

// User messages are saved in order, so the last one read marks where to resume.
// Replies are saved with a later clock time and cannot be used as the marker.
function getUnreadMessages(messages, readThrough) {
  if (!readThrough) return messages;
  const lastRead = messages.findLastIndex(
    (message) => message.role === "user" && message.createdAt <= readThrough
  );
  return messages.slice(lastRead + 1);
}

// Returns the next messages to read for facts, or null if it is too soon.
function getMemoryBatch(messages, readThrough) {
  const unread = getUnreadMessages(messages, readThrough);
  const firstUser = unread.findIndex((message) => message.role === "user");
  if (firstUser === -1) return null;

  const due = unread.length - firstUser >= MESSAGES_BEFORE_UPDATE ||
    unread.some((message) => message.role === "user" && UPDATE_NOW.test(message.content));
  if (!due) return null;

  // Always reach the first user message, however many replies come before it.
  const batch = unread.slice(0, Math.max(MAX_BATCH_MESSAGES, firstUser + 1));
  return {
    messages: batch,
    readThrough: batch.findLast((message) => message.role === "user").createdAt,
  };
}

module.exports = { getMemoryBatch, selectRelevantMemories };
