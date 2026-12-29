// Lasting facts about a user, stored separately for each of their characters.

const { ObjectId } = require("mongodb");
const { getDatabase } = require("./characters");

const MAX_MEMORIES = 100;

const memories = () => getDatabase().collection("memories");
const conversations = () => getDatabase().collection("conversations");

// The bot runs as one process. Deleting and learning take turns here, so a fact
// cannot be written back while its owner is deleting it.
const locks = new Map();
async function withLock(ownerUserId, characterId, task) {
  const key = `${ownerUserId}:${characterId}`;
  const run = (locks.get(key) || Promise.resolve()).then(task);
  const settled = run.catch(() => {});
  locks.set(key, settled);
  try {
    return await run;
  } finally {
    if (locks.get(key) === settled) locks.delete(key);
  }
}

async function getMemories(ownerUserId, characterId) {
  return memories()
    .find({ ownerUserId, characterId })
    .sort({ core: -1, updatedAt: -1, _id: 1 })
    .toArray();
}

const normalize = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

// Saves changes read from a conversation. Returns false, saving nothing, if the
// user deleted memories or the conversation while the messages were being read.
async function applyMemoryChanges(conversation, readThrough, changes) {
  const { ownerUserId, characterId } = conversation;
  return withLock(ownerUserId, characterId, async () => {
    const claimed = await conversations().updateOne(
      {
        _id: conversation._id,
        ownerUserId,
        memoryReadThrough: conversation.memoryReadThrough ?? null,
      },
      { $set: { memoryReadThrough: readThrough } }
    );
    if (claimed.matchedCount !== 1) return false;

    const now = new Date();
    if (changes.remove.length) {
      await memories().deleteMany({ _id: { $in: changes.remove }, ownerUserId, characterId });
    }
    for (const { id, text, core } of changes.update) {
      await memories().updateOne(
        { _id: id, ownerUserId, characterId },
        { $set: { text, core, updatedAt: now } }
      );
    }

    const saved = await getMemories(ownerUserId, characterId);
    const known = new Set(saved.map((memory) => normalize(memory.text)));
    const added = [];
    for (const { text, core } of changes.add) {
      if (known.has(normalize(text))) continue;
      known.add(normalize(text));
      added.push({ ownerUserId, characterId, text, core, createdAt: now, updatedAt: now });
    }
    if (added.length) await memories().insertMany(added);

    // Saved facts are sorted with core and recent ones first; drop from the end.
    const excess = saved.length + added.length - MAX_MEMORIES;
    if (excess > 0) {
      await memories().deleteMany({ _id: { $in: saved.slice(-excess).map((memory) => memory._id) } });
    }
    return true;
  });
}

// Marks earlier messages as read before deleting, so that a deleted fact is not
// learned again from a message the user has already sent.
async function forget(ownerUserId, characterId, filter) {
  return withLock(ownerUserId, characterId, async () => {
    await conversations().updateMany(
      { ownerUserId, characterId },
      { $set: { memoryReadThrough: new Date() } }
    );
    const result = await memories().deleteMany({ ...filter, ownerUserId, characterId });
    return result.deletedCount;
  });
}

async function deleteMemories(ownerUserId, characterId, ids) {
  const valid = ids.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
  return forget(ownerUserId, characterId, { _id: { $in: valid } });
}

async function deleteAllMemories(ownerUserId, characterId) {
  return forget(ownerUserId, characterId, {});
}

module.exports = {
  MAX_MEMORIES,
  applyMemoryChanges,
  deleteAllMemories,
  deleteMemories,
  getMemories,
};
