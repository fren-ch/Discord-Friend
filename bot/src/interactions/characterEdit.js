const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require("discord.js");
const { buildCharacterModal, buildCharacterVoiceModal } = require("../commands/character");
const {
  getCharacterById,
  getCharactersByOwner,
  updateCharacterProfile,
} = require("../database/characters");

const EDIT_PREFIX = "character:edit:";
const NOT_FOUND = "I could not find that profile in your saved characters.";

function editButton(section, characterId, label) {
  return new ButtonBuilder()
    .setCustomId(`${EDIT_PREFIX}${section}:${characterId}`)
    .setLabel(label)
    .setStyle(ButtonStyle.Secondary);
}

function voiceButtonRow(characterId) {
  return new ActionRowBuilder().addComponents(
    editButton("voice", characterId, "Set speaking style and greeting")
  );
}

async function handleCharacterListCommand(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const characters = await getCharactersByOwner(interaction.user.id);
  const lines = characters.map(({ name, _id }) => `${name} (ID: ${_id})`);
  await interaction.editReply({
    content: lines.length
      ? `Your saved characters:\n${lines.join("\n")}`.slice(0, 2000)
      : "You have no saved characters yet. Use /character create to add one.",
    allowedMentions: { parse: [] },
  });
}

// Discord forms hold five fields, so editing is split into two forms.
async function handleCharacterEditCommand(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const id = interaction.options.getString("character", true);
  const character = await getCharacterById(id, interaction.user.id);
  if (!character) {
    await interaction.editReply({ content: NOT_FOUND });
    return;
  }
  await interaction.editReply({
    content: `What would you like to change about ${character.name}?`,
    components: [
      new ActionRowBuilder().addComponents(
        editButton("profile", character._id, "Profile"),
        editButton("voice", character._id, "Speaking style and greeting")
      ),
    ],
    allowedMentions: { parse: [] },
  });
}

async function handleCharacterEditButton(interaction) {
  const [section, id] = interaction.customId.slice(EDIT_PREFIX.length).split(":");
  const character = await getCharacterById(id, interaction.user.id);
  if (!character) {
    await interaction.reply({ content: NOT_FOUND, flags: MessageFlags.Ephemeral });
    return;
  }
  const modal = section === "voice"
    ? buildCharacterVoiceModal(character)
    : buildCharacterModal(character);
  await interaction.showModal(modal);
}

async function handleCharacterEditModal(interaction) {
  const [section, id] = interaction.customId.slice(EDIT_PREFIX.length).split(":");
  const text = field => interaction.fields.getTextInputValue(field).trim();
  const changes = section === "voice"
    ? { speakingStyle: text("speakingStyle"), greeting: text("greeting") }
    : {
      name: text("name"),
      personality: text("personality"),
      backstory: text("backstory"),
      franchise: text("franchise"),
      originalCharacter: interaction.fields.getCheckbox("originalCharacter"),
    };

  if (section !== "voice" && !changes.name) {
    await interaction.reply({
      content: "Please enter a character name.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const character = await getCharacterById(id, interaction.user.id);
  if (!character) {
    await interaction.editReply({ content: NOT_FOUND });
    return;
  }
  // Images rejected for the old identity may be right for the new one.
  if (section !== "voice" &&
      (changes.name !== character.name || changes.franchise !== (character.franchise || ""))) {
    changes.avatarCheckedUrls = [];
  }
  if (!await updateCharacterProfile(id, interaction.user.id, changes)) {
    await interaction.editReply({ content: NOT_FOUND });
    return;
  }
  await interaction.editReply({
    content: `Saved your changes to ${changes.name || character.name}. ` + (section === "voice"
      ? "The speaking style applies from the next reply, and the greeting is used when a new chat starts."
      : "They apply from the next reply."),
    allowedMentions: { parse: [] },
  });
}

module.exports = {
  EDIT_PREFIX,
  handleCharacterEditButton,
  handleCharacterEditCommand,
  handleCharacterEditModal,
  handleCharacterListCommand,
  voiceButtonRow,
};
