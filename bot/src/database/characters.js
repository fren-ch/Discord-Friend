//This file contains functions for interacting with the characters collection in MongoDB.

const { MongoClient, ObjectId } = require("mongodb");

// Stands in for a server ID in conversations held in direct messages.
const DIRECT_CHAT_GUILD_ID = "dm";

let mongoClient;
let database;
let charactersCollection;
let conversationsCollection;
let userSettingsCollection;

async function connectToDatabase() {
  if (charactersCollection) {
    return;
  }

  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error("Missing MONGODB_URI in bot/.env");
  }

  mongoClient = new MongoClient(uri);

  try {
    await mongoClient.connect();

    const connected = mongoClient.db(
      process.env.MONGODB_DATABASE || "discord_friend"
    );

    const collection = connected.collection("characters");
    await collection.createIndex({ ownerUserId: 1, createdAt: -1 });

    // Create a unique index on the threadId field in the conversations collection
    const conversations = connected.collection("conversations");

    await conversations.createIndex(
      { threadId: 1 },
      { unique: true }
    );


    await conversations.createIndex(
    { ownerUserId: 1, characterId: 1, guildId: 1 },
    {
      unique: true,
      name: "one_conversation_per_user_character_guild",
    }
  );

    await conversations.createIndex({ nextCheckInAt: 1 });

    const userSettings = connected.collection("userSettings");
    await userSettings.createIndex({ ownerUserId: 1 }, { unique: true });

    await connected.collection("memories").createIndex({ ownerUserId: 1, characterId: 1 });

    database = connected;
    charactersCollection = collection;
    userSettingsCollection = userSettings;
    conversationsCollection = conversations;


  } catch (error) {
    await mongoClient.close();
    mongoClient = undefined;
    throw error;
  }
}

function getDatabase() {
  if (!database) {
    throw new Error("MongoDB has not been connected");
  }

  return database;
}

function getCollection() {
  if (!charactersCollection) {
    throw new Error("MongoDB has not been connected");
  }

  return charactersCollection;
}

async function saveCharacter(character) {
  const now = new Date();
  const document = {
    ...character,
    createdAt: now,
    updatedAt: now,
  };

  const result = await getCollection().insertOne(document);
  return { ...document, _id: result.insertedId };
}

async function getCharactersByOwner(ownerUserId) {
  return getCollection()
    .find({ ownerUserId })
    .sort({ createdAt: -1 })
    .toArray();
}

async function getCharacterById(id, ownerUserId) {
  if (!ObjectId.isValid(id)) {
    return null;
  }

  return getCollection().findOne({
    _id: new ObjectId(id),
    ownerUserId,
  });
}

async function updateCharacterProfile(id, ownerUserId, changes) {
  if (!ObjectId.isValid(id)) return false;
  const result = await getCollection().updateOne(
    { _id: new ObjectId(id), ownerUserId },
    { $set: { ...changes, updatedAt: new Date() } }
  );
  return result.matchedCount === 1;
}

// avatarEmojiId is set only for uploaded avatars, which the bot stores itself.
async function updateCharacterAvatar(id, ownerUserId, avatarUrl, avatarEmojiId = null) {
  if (!ObjectId.isValid(id)) return false;
  const result = await getCollection().updateOne(
    { _id: new ObjectId(id), ownerUserId },
    { $set: { avatarUrl, avatarEmojiId, updatedAt: new Date() } }
  );
  return result.matchedCount === 1;
}

// An emoji copy of a picture found by search, for use inside direct messages.
async function updateCharacterEmoji(characterId, ownerUserId, chatEmoji) {
  const result = await getCollection().updateOne(
    { _id: characterId, ownerUserId },
    { $set: { chatEmoji } }
  );
  return result.matchedCount === 1;
}

async function recordAvatarImagesChecked(id, ownerUserId, urls) {
  if (!ObjectId.isValid(id)) throw new Error("Invalid character ID");
  const result = await getCollection().updateOne(
    { _id: new ObjectId(id), ownerUserId },
    { $addToSet: { avatarCheckedUrls: { $each: urls } } }
  );
  if (result.matchedCount !== 1) throw new Error("Character no longer available");
}

async function getConversationsByCharacter(ownerUserId, characterId) {
  if (!conversationsCollection) {
    throw new Error("MongoDB has not been connected");
  }

  return conversationsCollection
    .find({ ownerUserId, characterId })
    .toArray();
}

async function deleteCharacterAndConversations(id, ownerUserId) {
  if (!ObjectId.isValid(id)) {
    return false;
  }

  if (!conversationsCollection) {
    throw new Error("MongoDB has not been connected");
  }

  const characterId = new ObjectId(id);
  const result = await getCollection().deleteOne({
    _id: characterId,
    ownerUserId,
  });

  if (result.deletedCount !== 1) {
    return false;
  }

  await conversationsCollection.deleteMany({ ownerUserId, characterId });
  await getDatabase().collection("memories").deleteMany({ ownerUserId, characterId });
  return true;
}


// This function creates a new conversation document in the conversations collection
async function createConversation({
  threadId,
  guildId,
  ownerUserId,
  characterId,
  greeting,
  history = [],
  memoryReadThrough,
  nextCheckInAt,
}) {
  if (!conversationsCollection) {
    throw new Error("MongoDB has not been connected");
  }

  const now = new Date();

  const conversation = {
    threadId,
    guildId,
    ownerUserId,
    characterId,
    messages: history,
    ...(memoryReadThrough === undefined ? {} : { memoryReadThrough }),
    greetingDelivery: {
      text: greeting,
      // A chat that continues an earlier one starts without a greeting.
      status: greeting ? "pending" : "sent",
      attemptedAt: null,
      messageId: null,
    },
    nextCheckInAt,
    checkInStatus: "pending",
    checkInPendingReply: false,
    createdAt: now,
    updatedAt: now,
  };

  const result = await conversationsCollection.insertOne(conversation);

  return { ...conversation, _id: result.insertedId };
}


async function getConversationByCharacter({
  ownerUserId,
  characterId,
  guildId,
}) {
  if (!conversationsCollection) {
    throw new Error("MongoDB has not been connected");
  }

  return conversationsCollection.findOne(
    {
      ownerUserId,
      characterId,
      guildId,
    },
    {
      sort: { createdAt: -1 },
    }
  );
}

async function getConversationByThread(threadId, ownerUserId) {
  if (!conversationsCollection) {
    throw new Error("MongoDB has not been connected");
  }

  return conversationsCollection.findOne({
    threadId,
    ownerUserId,
  });
}



async function saveConversationExchange({
  conversationId,
  ownerUserId,
  userMessage,
  assistantReplies,
  userCreatedAt,
}) {
  if (!conversationsCollection) {
    throw new Error("MongoDB has not been connected");
  }

  const now = new Date();

  const result = await conversationsCollection.updateOne(
    {
      _id: conversationId,
      ownerUserId,
    },
    {

      $push: {
        messages: {
          $each: [
            {
              role: "user",
              content: userMessage,
              createdAt: userCreatedAt,
            },
            ...assistantReplies.map((content) => ({
              role: "assistant",
              content,
              createdAt: now,
            })),
          ],
          $slice: -250,
        },
      },
      $set: {
        updatedAt: now,
      },
    }
  );

  if (result.matchedCount !== 1) {
    throw new Error("Could not find the conversation to save");
  }
}

// Continues a conversation in a new thread after its old one was deleted.
async function moveConversation(conversationId, ownerUserId, threadId) {
  if (!conversationsCollection) throw new Error("MongoDB has not been connected");
  const result = await conversationsCollection.updateOne(
    { _id: conversationId, ownerUserId },
    { $set: { threadId, updatedAt: new Date() } }
  );
  if (result.matchedCount !== 1) throw new Error("Could not find the conversation to move");
}

// Copies messages the user exchanged with the same character somewhere else.
async function appendHistory(conversationId, ownerUserId, messages) {
  if (!conversationsCollection) throw new Error("MongoDB has not been connected");
  await conversationsCollection.updateOne(
    { _id: conversationId, ownerUserId },
    { $push: { messages: { $each: messages, $slice: -250 } } }
  );
}

async function recordCheckInActivity(threadId, ownerUserId, nextCheckInAt) {
  if (!conversationsCollection) {
    throw new Error("MongoDB has not been connected");
  }
  const result = await conversationsCollection.updateOne(
    { threadId, ownerUserId },
    {
      $set: {
        nextCheckInAt,
        checkInStatus: "pending",
        checkInPendingReply: false,
        checkInUnansweredCount: 0,
        checkInDecisionCount: 0,
        checkInPlan: null,
        updatedAt: new Date(),
      },
    }
  );
  if (result.matchedCount !== 1) {
    throw new Error("Could not update character check-in activity");
  }
}

// A character writes first in one place only. In direct messages, only the one
// the user is talking to does, so an answer never reaches the wrong character. A chat resumes its schedule when the user writes there.
async function pauseOtherCheckIns(ownerUserId, threadId, characterId) {
  if (!conversationsCollection) {
    throw new Error("MongoDB has not been connected");
  }
  await conversationsCollection.updateMany(
    {
      ownerUserId,
      threadId: { $ne: threadId },
      $or: [
        { characterId },
        ...(threadId.startsWith(`${DIRECT_CHAT_GUILD_ID}:`) ? [{ guildId: DIRECT_CHAT_GUILD_ID }] : []),
      ],
    },
    { $set: { nextCheckInAt: null, checkInPlan: null, updatedAt: new Date() } }
  );
}

async function getDueCheckIns(now, limit = 10) {
  if (!conversationsCollection) {
    throw new Error("MongoDB has not been connected");
  }
  return conversationsCollection
    .find({
      nextCheckInAt: { $type: "date", $lte: now },
      "greetingDelivery.status": "sent",
      checkInPendingReply: { $ne: true },
      checkInStatus: { $ne: "sending" },
    })
    .sort({ nextCheckInAt: 1 })
    .limit(limit)
    .toArray();
}

async function claimCheckIn(conversationId, now) {
  if (!conversationsCollection) {
    throw new Error("MongoDB has not been connected");
  }
  return conversationsCollection.findOneAndUpdate(
    {
      _id: conversationId,
      nextCheckInAt: { $type: "date", $lte: now },
      "greetingDelivery.status": "sent",
      checkInPendingReply: { $ne: true },
      checkInStatus: { $ne: "sending" },
    },
    {
      $set: {
        checkInStatus: "sending",
        checkInAttemptedAt: now,
        updatedAt: now,
      },
    },
    { returnDocument: "after" }
  );
}

// Release a claimed check-in without sending. A decision that used the model
// passes decisionCount; waiting for quiet hours to end leaves it unchanged.
// Matching the attempt leaves the schedule alone if the user has since written.
async function deferCheckIn(conversationId, attemptedAt, { nextCheckInAt, decisionCount, plan }) {
  if (!conversationsCollection) {
    throw new Error("MongoDB has not been connected");
  }
  await conversationsCollection.updateOne(
    {
      _id: conversationId,
      checkInStatus: "sending",
      checkInAttemptedAt: attemptedAt,
      nextCheckInAt: { $ne: null },
    },
    {
      $set: {
        checkInStatus: "pending",
        nextCheckInAt,
        ...(decisionCount === undefined ? {} : { checkInDecisionCount: decisionCount }),
        ...(plan === undefined ? {} : { checkInPlan: plan }),
        updatedAt: new Date(),
      },
    }
  );
}

// Without a followUpAt the character stays quiet until the user replies.
async function recordCheckInDelivery(conversationId, content, messageId, {
  followUpAt = null, unansweredCount = 1, decisionCount = 1,
} = {}) {
  if (!conversationsCollection) {
    throw new Error("MongoDB has not been connected");
  }
  const now = new Date();
  const result = await conversationsCollection.updateOne(
    { _id: conversationId, checkInStatus: "sending" },
    {
      $set: {
        checkInStatus: "sent",
        checkInPendingReply: followUpAt === null,
        nextCheckInAt: followUpAt,
        checkInUnansweredCount: unansweredCount,
        checkInDecisionCount: decisionCount,
        checkInPlan: null,
        checkInMessageId: messageId,
        updatedAt: now,
      },
      $push: {
        messages: {
          $each: [{ role: "assistant", content, createdAt: now }],
          $slice: -250,
        },
        recentCheckIns: {
          $each: [{ content, messageId, createdAt: now }],
          $slice: -20,
        },
      },
    }
  );
  if (result.matchedCount !== 1) {
    throw new Error("Could not record character check-in delivery");
  }
}

async function markCheckInFailure(conversationId, { uncertain, retryAt, decisionCount }) {
  if (!conversationsCollection) {
    throw new Error("MongoDB has not been connected");
  }
  const result = await conversationsCollection.updateOne(
    { _id: conversationId, checkInStatus: "sending" },
    {
      $set: {
        checkInStatus: uncertain ? "uncertain" : "failed",
        checkInPendingReply: uncertain,
        nextCheckInAt: retryAt,
        checkInDecisionCount: decisionCount,
        updatedAt: new Date(),
      },
    }
  );
  if (result.matchedCount !== 1) {
    throw new Error("Could not record character check-in failure");
  }
}

async function recoverStaleCheckIns(staleBefore) {
  if (!conversationsCollection) {
    throw new Error("MongoDB has not been connected");
  }
  await conversationsCollection.updateMany(
    {
      checkInStatus: "sending",
      checkInAttemptedAt: { $lt: staleBefore },
    },
    {
      $set: {
        checkInStatus: "uncertain",
        checkInPendingReply: true,
        nextCheckInAt: null,
        updatedAt: new Date(),
      },
    }
  );
}


async function claimGreetingDelivery(conversationId, ownerUserId) {
  if (!conversationsCollection) throw new Error("MongoDB has not been connected");
  return conversationsCollection.findOneAndUpdate(
    {
      _id: conversationId,
      ownerUserId,
      "greetingDelivery.status": { $in: ["pending", "failed"] },
    },
    { $set: {
      "greetingDelivery.status": "sending",
      "greetingDelivery.attemptedAt": new Date(),
      updatedAt: new Date(),
    } },
    { returnDocument: "after" }
  );
}

async function recordGreetingDelivery(conversationId, ownerUserId, messageId) {
  if (!conversationsCollection) throw new Error("MongoDB has not been connected");
  const conversation = await conversationsCollection.findOne({
    _id: conversationId, ownerUserId,
  });
  if (!conversation?.greetingDelivery) {
    throw new Error("Conversation greeting state is unavailable");
  }
  if (conversation.greetingDelivery.status === "sent") return;
  const now = new Date();
  const result = await conversationsCollection.updateOne(
    { _id: conversationId, ownerUserId, "greetingDelivery.status": { $ne: "sent" } },
    {
      $set: {
        "greetingDelivery.status": "sent",
        "greetingDelivery.messageId": messageId,
        updatedAt: now,
      },
      $push: { messages: {
        $each: [{
          role: "assistant",
          content: conversation.greetingDelivery.text,
          createdAt: conversation.createdAt,
        }],
        $position: 0,
        $slice: -250,
      } },
    }
  );
  if (result.matchedCount !== 1) {
    const latest = await conversationsCollection.findOne({ _id: conversationId, ownerUserId });
    if (latest?.greetingDelivery?.status !== "sent") {
      throw new Error("Could not record greeting delivery");
    }
  }
}

async function markGreetingFailure(conversationId, ownerUserId, status) {
  if (!conversationsCollection) throw new Error("MongoDB has not been connected");
  if (!["failed", "uncertain"].includes(status)) throw new Error("Invalid greeting status");
  await conversationsCollection.updateOne(
    { _id: conversationId, ownerUserId, "greetingDelivery.status": "sending" },
    { $set: { "greetingDelivery.status": status, updatedAt: new Date() } }
  );
}


async function getUserSettings(ownerUserId) {
  if (!userSettingsCollection) throw new Error("MongoDB has not been connected");
  return userSettingsCollection.findOne({ ownerUserId });
}

async function updateUserSettings(ownerUserId, changes) {
  if (!userSettingsCollection) throw new Error("MongoDB has not been connected");
  const now = new Date();
  const settings = await userSettingsCollection.findOneAndUpdate(
    { ownerUserId },
    { $set: { ...changes, updatedAt: now }, $setOnInsert: { createdAt: now } },
    { upsert: true, returnDocument: "after" }
  );
  if (changes.checkInsEnabled === false) {
    // Also cancels a check-in that is being written right now.
    await conversationsCollection.updateMany(
      { ownerUserId, nextCheckInAt: { $ne: null } },
      { $set: { nextCheckInAt: null, checkInPlan: null, updatedAt: now } }
    );
  }
  return settings;
}


let databaseClosing;

function closeDatabase() {
  if (databaseClosing) return databaseClosing;
  const client = mongoClient;
  if (!client) return Promise.resolve();

  databaseClosing = Promise.resolve().then(() => client.close()).finally(() => {
    if (mongoClient === client) {
      mongoClient = undefined;
      charactersCollection = undefined;
      conversationsCollection = undefined;
      userSettingsCollection = undefined;
    }
    databaseClosing = undefined;
  });
  return databaseClosing;
}

module.exports = {
  appendHistory,
  moveConversation,
  DIRECT_CHAT_GUILD_ID,
  pauseOtherCheckIns,
  updateCharacterEmoji,
  closeDatabase,
  claimCheckIn,
  deferCheckIn,
  getUserSettings,
  updateUserSettings,
  claimGreetingDelivery,
  getDueCheckIns,
  recordGreetingDelivery,
  recordCheckInActivity,
  recordCheckInDelivery,
  markGreetingFailure,
  markCheckInFailure,
  recoverStaleCheckIns,
  connectToDatabase,
  getDatabase,
  saveCharacter,
  updateCharacterAvatar,
  updateCharacterProfile,
  recordAvatarImagesChecked,
  getCharactersByOwner,
  getCharacterById,
  getConversationsByCharacter,
  deleteCharacterAndConversations,
  createConversation,
  getConversationByCharacter,
  getConversationByThread,
  saveConversationExchange,
};
