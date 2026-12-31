const {
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  escapeMarkdown,
} = require("discord.js");
const { getCharacterById } = require("../database/characters");
const { deleteAllMemories, deleteMemories, getMemories } = require("../database/memories");
const { NOT_FOUND, backButton, endScreen, screen, shorten } = require("./views");

const PAGE_SIZE = 10;
const RECENT_CHAT_NOTE = "Recent chat messages can still mention it for a little while.";

function button(action, characterId, label, style = ButtonStyle.Secondary) {
  return new ButtonBuilder()
    .setCustomId(`character:memory:${action}:${characterId}`)
    .setLabel(label)
    .setStyle(style);
}

function memoryPage(character, memories, requestedPage = 0, notice = "") {
  const title = `What ${character.name} remembers about you`;
  if (!memories.length) {
    return screen({
      title,
      notice,
      description: "Nothing yet. Memories build up as you chat.",
      rows: [[backButton(character._id)]],
    });
  }

  const pages = Math.ceil(memories.length / PAGE_SIZE);
  const page = Math.min(Math.max(requestedPage, 0), pages - 1);
  const start = page * PAGE_SIZE;
  const shown = memories.slice(start, start + PAGE_SIZE);

  const menu = new StringSelectMenuBuilder()
    .setCustomId(`character:memory:forget:${character._id}:${page}`)
    .setPlaceholder("Choose memories to delete")
    .setMinValues(1)
    .setMaxValues(shown.length)
    .addOptions(shown.map((memory, index) => ({
      label: shorten(`${start + index + 1}. ${memory.text}`, 100),
      value: memory._id.toString(),
    })));

  const view = screen({
    title,
    notice,
    description: shown.map((memory, index) =>
      `${start + index + 1}. ${escapeMarkdown(memory.text)}`).join("\n"),
    rows: [
      [menu],
      [
        ...(page > 0 ? [button("page", `${character._id}:${page - 1}`, "Previous")] : []),
        ...(page < pages - 1 ? [button("page", `${character._id}:${page + 1}`, "Next")] : []),
        button("clear", character._id, "Forget everything", ButtonStyle.Danger),
        backButton(character._id),
      ],
    ],
  });
  view.embeds[0].setFooter({ text: `Page ${page + 1} of ${pages}. Only this character uses these memories.` });
  return view;
}

function clearConfirmation(character) {
  return screen({
    title: `Forget everything ${character.name} remembers?`,
    description: "This can't be undone. Your chat history is kept.",
    rows: [[
      button("clearconfirm", character._id, "Forget everything", ButtonStyle.Danger),
      button("page", `${character._id}:0`, "Cancel"),
    ]],
  });
}

async function handleMemories(interaction, id) {
  await interaction.deferUpdate();
  const character = await getCharacterById(id, interaction.user.id);
  await interaction.editReply(character
    ? memoryPage(character, await getMemories(interaction.user.id, character._id))
    : endScreen(NOT_FOUND));
}

async function handleMemoryComponent(interaction) {
  const [, , action, characterId, page] = interaction.customId.split(":");
  const ownerUserId = interaction.user.id;
  await interaction.deferUpdate();

  // Looking the character up by its owner keeps other users' memories out of reach.
  const character = await getCharacterById(characterId, ownerUserId);
  if (!character) {
    await interaction.editReply(endScreen(NOT_FOUND));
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

module.exports = { handleMemories, handleMemoryComponent };
