const { ActionRowBuilder, ButtonBuilder, ButtonStyle, escapeMarkdown } = require("discord.js");
const {
  DIRECT_CHAT_GUILD_ID,
  appendHistory,
  claimGreetingDelivery,
  createConversation,
  getConversationByCharacter,
  getConversationsByCharacter,
  getConversationByThread,
  getUserSettings,
  markGreetingFailure,
  pauseOtherCheckIns,
  recordGreetingDelivery,
  updateUserSettings,
} = require("../database/characters");
const { generateCharacterGreeting } = require("../ai/gemini");
const { ensureCharacterEmoji } = require("./avatarStorage");
const { sendCharacterMessage } = require("./characterMessages");
const { CHECK_INS_ENABLED, getNextCheckInAt } = require("./checkIns");

class ChatSetupError extends Error {}

// A user's direct messages with the bot are one channel, shared by all of their
// characters. Each character keeps its own saved conversation under this key.
function directChatKey(ownerUserId, characterId) {
  return `${DIRECT_CHAT_GUILD_ID}:${ownerUserId}:${characterId}`;
}

// The conversation the user is in now, or null when none is open.
async function getActiveDirectChat(ownerUserId) {
  const settings = await getUserSettings(ownerUserId);
  if (!settings?.activeDirectChat) return null;
  return getConversationByThread(settings.activeDirectChat, ownerUserId);
}

function menuButtonRow() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("menu:show").setLabel("Menu").setStyle(ButtonStyle.Secondary)
  );
}

async function startConversation(ownerUserId, character, { threadId, guildId }) {
  const settings = await getUserSettings(ownerUserId);
  // A chat that began somewhere else carries on here.
  const [previous] = (await getConversationsByCharacter(ownerUserId, character._id))
    .filter((conversation) => conversation.messages?.some((message) => message.role === "user"))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const history = previous?.messages || [];
  try {
    return await createConversation({
      threadId,
      guildId,
      ownerUserId,
      characterId: character._id,
      greeting: previous ? null : await generateCharacterGreeting(character),
      history,
      memoryReadThrough: previous?.memoryReadThrough,
      nextCheckInAt: CHECK_INS_ENABLED
        ? getNextCheckInAt(new Date(), character, history, settings)
        : null,
    });
  } catch (error) {
    // Another request created it first, or its confirmation was lost.
    const saved = await getConversationByThread(threadId, ownerUserId);
    if (saved) return saved;
    throw error;
  }
}

// Adds what was said to this character elsewhere since this chat was last used.
async function catchUp(conversation, character) {
  const lastAt = Number(conversation.messages?.at(-1)?.createdAt || 0);
  const missed = (await getConversationsByCharacter(conversation.ownerUserId, character._id))
    .filter(({ _id }) => String(_id) !== String(conversation._id))
    .flatMap(({ messages }) => messages || [])
    .filter(({ createdAt }) => Number(createdAt) > lastAt)
    .sort((a, b) => a.createdAt - b.createdAt);
  if (missed.length) await appendHistory(conversation._id, conversation.ownerUserId, missed);
}

// Checks actual messages before recovering a send whose outcome is unknown.
async function findDeliveredGreeting(channel, text) {
  const messages = await channel.messages.fetch({ limit: 100 });
  return messages.find((message) =>
    (message.author.id === channel.client.user.id || message.webhookId) &&
    `\n${message.content}`.endsWith(`\n${text}`));
}

async function ensureGreeting(channel, conversation, character) {
  // Older conversations have no delivery state.
  const { status, text } = conversation.greetingDelivery || { status: "sent" };
  const { ownerUserId } = conversation;
  if (status === "sent") return;

  if (status === "sending" || status === "uncertain") {
    const existing = await findDeliveredGreeting(channel, text);
    if (existing) await recordGreetingDelivery(conversation._id, ownerUserId, existing.id);
    // Otherwise it may still have arrived, so it is not sent twice.
    return;
  }

  if (!await claimGreetingDelivery(conversation._id, ownerUserId)) return;
  let sent;
  try {
    sent = await sendCharacterMessage(channel, character, text);
  } catch (error) {
    const rejected = error.status >= 400 && error.status < 500 && error.status !== 408;
    await markGreetingFailure(conversation._id, ownerUserId, rejected ? "failed" : "uncertain");
    throw error;
  }
  await recordGreetingDelivery(conversation._id, ownerUserId, sent.id);
}

// Makes this the character that answers in the user's direct messages.
async function openDirectChat(client, user, savedCharacter) {
  const character = await ensureCharacterEmoji(client, savedCharacter);
  const channel = await user.createDM();
  const existing = await getConversationByCharacter({
    ownerUserId: user.id, characterId: character._id, guildId: DIRECT_CHAT_GUILD_ID,
  });
  const conversation = existing || await startConversation(user.id, character, {
    threadId: directChatKey(user.id, character._id), guildId: DIRECT_CHAT_GUILD_ID,
  });
  await catchUp(conversation, character);
  const continues = conversation.messages?.length > 0;

  try {
    await channel.send({
      content: `-# You're now chatting with **${escapeMarkdown(character.name)}**. ` +
        (continues ? "They remember your earlier chat, so just type." : "Just type to reply."),
      components: [menuButtonRow()],
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    if (Number(error.code) !== 50007) throw error;
    throw new ChatSetupError("Discord won't let me message you. Allow direct messages in this server's privacy settings, then try again.");
  }

  await updateUserSettings(user.id, { activeDirectChat: conversation.threadId });
  await pauseOtherCheckIns(user.id, conversation.threadId, character._id);
  await ensureGreeting(channel, conversation, character);
  return channel;
}

module.exports = {
  ChatSetupError,
  catchUp,
  directChatKey,
  ensureGreeting,
  getActiveDirectChat,
  openDirectChat,
  startConversation,
};
