const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, escapeMarkdown } = require("discord.js");
const { logError } = require("../logging");
const {
  DIRECT_CHAT_GUILD_ID,
  deleteCharacterAndConversations,
  getCharacterById,
  getConversationsByCharacter,
} = require("../database/characters");
const { removeStoredAvatar } = require("../discord/avatarStorage");

const DELETE_PREFIX = "character:delete:";

async function askToDeleteCharacter(interaction, id) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const character = await getCharacterById(id, interaction.user.id);
  if (!character) {
    await interaction.editReply("I could not find that profile in your saved characters.");
    return;
  }
  const button = (action, label, style) => new ButtonBuilder()
    .setCustomId(`${DELETE_PREFIX}${action}:${character._id}`)
    .setLabel(label)
    .setStyle(style);
  await interaction.editReply({
    content: `Are you sure you want to permanently delete **${escapeMarkdown(character.name)}**? ` +
      "This also deletes its memories, its saved conversation history, and any chat threads in servers. " +
      "Messages already in your direct messages stay there.",
    components: [new ActionRowBuilder().addComponents(
      button("confirm", "Delete character", ButtonStyle.Danger),
      button("cancel", "Cancel", ButtonStyle.Secondary)
    )],
    allowedMentions: { parse: [] },
  });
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
    await interaction.editReply({
      content: deleted
        ? `Deleted **${escapeMarkdown(character.name)}**, its memories, and its saved conversation history.`
        : "This character was already deleted or is no longer available.",
      components: [],
    });
  } catch (error) {
    logError("Character deletion failed:", error);
    await interaction.editReply({
      content: "Character deletion could not be completed. Some chat threads may already have been deleted; check your saved characters before retrying.",
      components: [],
    });
  }
}

module.exports = { DELETE_PREFIX, askToDeleteCharacter, handleCharacterDeleteButton };
