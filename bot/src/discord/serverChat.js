const { ChannelType, PermissionFlagsBits } = require("discord.js");
const {
  getConversationByCharacter,
  moveConversation,
  pauseOtherCheckIns,
} = require("../database/characters");
const { ChatSetupError, catchUp, ensureGreeting, startConversation } = require("./directChat");

const NEEDED_PERMISSIONS = [
  ["ViewChannel", "View Channel"],
  ["CreatePrivateThreads", "Create Private Threads"],
  ["SendMessagesInThreads", "Send Messages in Threads"],
  ["ManageWebhooks", "Manage Webhooks"],
];

async function createThread(interaction, character) {
  const { channel, guild } = interaction;
  const parent = channel?.isThread() ? channel.parent : channel;
  if (parent?.type !== ChannelType.GuildText) {
    throw new ChatSetupError("Chats need a regular text channel. Run `/menu` in one and try again.");
  }
  const permissions = parent.permissionsFor(guild.members.me || await guild.members.fetchMe());
  const missing = NEEDED_PERMISSIONS
    .filter(([flag]) => !permissions?.has(PermissionFlagsBits[flag]))
    .map(([, label]) => label);
  if (missing.length) {
    throw new ChatSetupError(`I'm missing permissions in <#${parent.id}>: ${missing.join(", ")}. Ask a server admin to allow them, or use "Chat in DMs".`);
  }
  const thread = await parent.threads.create({
    name: `Chat with ${character.name}`.slice(0, 100),
    type: ChannelType.PrivateThread,
    autoArchiveDuration: 1440,
    invitable: false,
  });
  try {
    await thread.members.add(interaction.user.id);
  } catch (error) {
    await removeThread(thread);
    throw error;
  }
  return thread;
}

async function removeThread(thread) {
  await thread.delete("Clean up failed character chat setup").catch((error) => {
    console.error("Chat cleanup failed:", { threadId: thread.id, code: error.code });
  });
}

// Null when the thread was deleted.
async function findThread(guild, threadId) {
  try {
    return await guild.channels.fetch(threadId);
  } catch (error) {
    if (Number(error.code) !== 10003) throw error;
    return null;
  }
}

// Opens the user's private thread with this character in the current server.
async function openServerChat(interaction, character) {
  const { guild, guildId, user } = interaction;
  if (!guild) {
    throw new ChatSetupError('I need to be added to this server first. You can also use "Chat in DMs".');
  }
  let conversation = await getConversationByCharacter({
    ownerUserId: user.id, characterId: character._id, guildId,
  });
  let thread = conversation && await findThread(guild, conversation.threadId);
  const resumed = Boolean(thread);

  if (thread) {
    if (thread.archived) await thread.setArchived(false);
    await thread.members.add(user.id);
  } else {
    thread = await createThread(interaction, character);
    try {
      if (conversation) {
        await moveConversation(conversation._id, user.id, thread.id);
        conversation = { ...conversation, threadId: thread.id };
      } else {
        conversation = await startConversation(user.id, character, { threadId: thread.id, guildId });
      }
    } catch (error) {
      await removeThread(thread);
      throw error;
    }
  }

  await catchUp(conversation, character);
  await pauseOtherCheckIns(user.id, thread.id, character._id);
  await ensureGreeting(thread, conversation, character);
  return { thread, resumed };
}

module.exports = { openServerChat };
