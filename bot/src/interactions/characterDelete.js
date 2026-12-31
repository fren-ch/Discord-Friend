const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, escapeMarkdown } = require("discord.js");
const {
  DIRECT_CHAT_GUILD_ID,
  deleteCharacterAndConversations,
  getCharacterById,
  getConversationsByCharacter,
} = require("../database/characters");
const { removeStoredAvatar } = require("../discord/avatarStorage");
const { NOT_FOUND, backButton, endScreen, screen } = require("./views");

const DELETE_PREFIX = "character:delete:";

async function askToDeleteCharacter(interaction, id) {
  await interaction.deferUpdate();
  const character = await getCharacterById(id, interaction.user.id);
  if (!character) {
    await interaction.editReply(endScreen(NOT_FOUND));
    return;
  }
  await interaction.editReply(screen({
    title: `Delete ${character.name}?`,
    description: "This also deletes its memories, its saved conversation history, and any chat threads in servers. " +
      "It can't be undone. Messages already in your direct messages stay there.",
    rows: [[
      new ButtonBuilder()
        .setCustomId(`${DELETE_PREFIX}confirm:${character._id}`)
        .setLabel("Delete character")
        .setStyle(ButtonStyle.Danger),
      backButton(character._id, "Cancel"),
    ]],
  }));
}

async function deleteThreads(client, conversations) {
  for (const { guildId, threadId } of conversations) {
    if (guildId === DIRECT_CHAT_GUILD_ID) continue;
    try {
      const guild = await client.guilds.fetch(guildId);
      const thread = await guild.channels.fetch(threadId);
      if (thread) await thread.delete("Character deleted by its owner");
    } catch (error) {
      // The thread is already gone.
      if (error.code !== 10003) throw error;
    }
  }
}

async function handleCharacterDeleteButton(interaction) {
  const [action, id] = interaction.customId.slice(DELETE_PREFIX.length).split(":");
  // Only confirmations sent before Cancel became a Back button use this.
  if (action === "cancel") {
    await interaction.update({ content: "Character deletion canceled.", components: [] });
    return;
  }
  if (action !== "confirm") return;

  await interaction.deferUpdate();
  const ownerUserId = interaction.user.id;
  try {
    const character = await getCharacterById(id, ownerUserId);
    let deleted = false;
    if (character) {
      await deleteThreads(
        interaction.client, await getConversationsByCharacter(ownerUserId, character._id)
      );
      deleted = await deleteCharacterAndConversations(id, ownerUserId);
    }
    if (deleted) {
      await removeStoredAvatar(interaction.client, character.avatarEmojiId);
      await removeStoredAvatar(interaction.client, character.chatEmoji?.id);
    }
    await interaction.editReply(endScreen(deleted
      ? `Deleted **${escapeMarkdown(character.name)}**, its memories, and its saved conversation history.`
      : NOT_FOUND));
  } catch (error) {
    console.error("Character deletion failed:", error);
    await interaction.editReply({
      ...endScreen("I couldn't finish deleting that character. Some of its chat threads may already be gone. Go back to the menu to try again."),
    });
  }
}

module.exports = { DELETE_PREFIX, askToDeleteCharacter, handleCharacterDeleteButton };
