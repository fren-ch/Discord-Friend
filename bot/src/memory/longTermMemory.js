// Connects saved conversations, fact extraction, and stored memories.

const { MemoryFormatError, extractMemoryChanges } = require("../ai/memoryExtraction");
const { getMemoryBatch, selectRelevantMemories } = require("../ai/memorySelection");
const { getConversationByThread } = require("../database/characters");
const { applyMemoryChanges, getMemories } = require("../database/memories");

const MAX_UNREADABLE_ATTEMPTS = 3;
const NO_CHANGES = { add: [], update: [], remove: [] };

const updating = new Set();
const unreadableAttempts = new Map();

// A character can still reply when its memories are unavailable.
async function recallMemories(conversation, userMessage) {
  try {
    const memories = await getMemories(conversation.ownerUserId, conversation.characterId);
    return selectRelevantMemories(memories, conversation.messages || [], userMessage);
  } catch (error) {
    console.error("Could not load character memories:", { code: error.code });
    return [];
  }
}

// Messages stay unread after a failure, so the next exchange tries them again.
async function updateMemories(threadId, ownerUserId) {
  if (updating.has(threadId)) return;
  updating.add(threadId);
  try {
    const conversation = await getConversationByThread(threadId, ownerUserId);
    const batch = conversation &&
      getMemoryBatch(conversation.messages || [], conversation.memoryReadThrough);
    if (!batch) return;

    const memories = await getMemories(ownerUserId, conversation.characterId);
    let changes;
    try {
      changes = await extractMemoryChanges(batch.messages, memories);
    } catch (error) {
      if (!(error instanceof MemoryFormatError)) throw error;
      // Do not let messages the model cannot handle block all later ones.
      const attempts = (unreadableAttempts.get(threadId) || 0) + 1;
      unreadableAttempts.set(threadId, attempts);
      if (attempts < MAX_UNREADABLE_ATTEMPTS) throw error;
      changes = NO_CHANGES;
    }
    unreadableAttempts.delete(threadId);
    await applyMemoryChanges(conversation, batch.readThrough, changes);
  } catch (error) {
    console.error("Character memory update failed:", {
      threadId, message: error.message, code: error.code, status: error.status,
    });
  } finally {
    updating.delete(threadId);
  }
}

module.exports = { recallMemories, updateMemories };
