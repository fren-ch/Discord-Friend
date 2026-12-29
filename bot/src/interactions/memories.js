const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  StringSelectMenuBuilder,
  escapeMarkdown,
} = require("discord.js");
const { getCharacterById } = require("../database/characters");
const { deleteAllMemories, deleteMemories, getMemories } = require("../database/memories");

const PAGE_SIZE = 10;
const RECENT_CHAT_NOTE = "Recent chat messages can still mention it for a little while.";

function shorten(text, length) {
  const characters = Array.from(text);
  return characters.length > length ? `${characters.slice(0, length - 1).join("")}…` : text;
}

function button(action, characterId, label, style = ButtonStyle.Secondary) {
  return new ButtonBuilder()
    .setCustomId(`character:memory:${action}:${characterId}`)
    .setLabel(label)
    .setStyle(style);
}

function memoryPage(character, memories, requestedPage = 0, notice = "") {
  const name = escapeMarkdown(character.name);
  if (!memories.length) {
    return {
      content: [notice, `**${name}** doesn't have any saved memories of you. They build up as you chat.`]
        .filter(Boolean).join("\n"),
      embeds: [],
      components: [],
      allowedMentions: { parse: [] },
    };
  }

  const pages = Math.ceil(memories.length / PAGE_SIZE);
  const page = Math.min(Math.max(requestedPage, 0), pages - 1);
  const start = page * PAGE_SIZE;
  const shown = memories.slice(start, start + PAGE_SIZE);

  const embed = new EmbedBuilder()
    .setTitle(shorten(`What ${character.name} remembers about you`, 256))
    .setDescription(shown.map((memory, index) =>
      `${start + index + 1}. ${escapeMarkdown(memory.text)}`).join("\n"))
    .setFooter({ text: `Page ${page + 1} of ${pages}. Only this character uses these memories.` });

  const menu = new StringSelectMenuBuilder()
    .setCustomId(`character:memory:forget:${character._id}:${page}`)
    .setPlaceholder("Choose memories to delete")
    .setMinValues(1)
    .setMaxValues(shown.length)
    .addOptions(shown.map((memory, index) => ({
      label: shorten(`${start + index + 1}. ${memory.text}`, 100),
      value: memory._id.toString(),
    })));

  const buttons = new ActionRowBuilder();
  if (page > 0) buttons.addComponents(button("page", `${character._id}:${page - 1}`, "Previous"));
  if (page < pages - 1) buttons.addComponents(button("page", `${character._id}:${page + 1}`, "Next"));
  buttons.addComponents(button("clear", character._id, "Forget everything", ButtonStyle.Danger));

  return {
    content: notice,
    embeds: [embed],
    components: [new ActionRowBuilder().addComponents(menu), buttons],
    allowedMentions: { parse: [] },
  };
}

function clearConfirmation(character) {
  return {
    content: `Delete everything **${escapeMarkdown(character.name)}** remembers about you? ` +
      "This can't be undone. Your chat history is kept.",
    embeds: [],
    components: [new ActionRowBuilder().addComponents(
      button("clearconfirm", character._id, "Forget everything", ButtonStyle.Danger),
      button("page", `${character._id}:0`, "Cancel")
    )],
    allowedMentions: { parse: [] },
  };
}

async function handleMemoriesCommand(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const character = await getCharacterById(
    interaction.options.getString("character", true),
    interaction.user.id
  );
  if (!character) {
    await interaction.editReply({ content: "I could not find that profile in your saved characters." });
    return;
  }
  await interaction.editReply(
    memoryPage(character, await getMemories(interaction.user.id, character._id))
  );
}

async function handleMemoryComponent(interaction) {
  const [, , action, characterId, page] = interaction.customId.split(":");
  const ownerUserId = interaction.user.id;
  await interaction.deferUpdate();

  // Looking the character up by its owner keeps other users' memories out of reach.
  const character = await getCharacterById(characterId, ownerUserId);
  if (!character) {
    await interaction.editReply({
      content: "This character is no longer available.", embeds: [], components: [],
    });
    return;
  }

  if (action === "clear") {
    await interaction.editReply(clearConfirmation(character));
    return;
  }

  let notice = "";
  if (action === "forget") {
    const count = await deleteMemories(ownerUserId, character._id, interaction.values);
    notice = `Deleted ${count} ${count === 1 ? "memory" : "memories"}. ${RECENT_CHAT_NOTE}`;
  } else if (action === "clearconfirm") {
    await deleteAllMemories(ownerUserId, character._id);
    notice = `Deleted all memories. ${RECENT_CHAT_NOTE}`;
  }
  await interaction.editReply(memoryPage(
    character, await getMemories(ownerUserId, character._id), Number(page) || 0, notice
  ));
}

module.exports = { handleMemoriesCommand, handleMemoryComponent };
