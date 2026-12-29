const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require("discord.js");
const { buildCharacterModal, buildCharacterVoiceModal } = require("../commands/character");
const {
  getCharacterById,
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

// Shown under a character that was just created.
function newCharacterRow(characterId) {
  return new ActionRowBuilder().addComponents(
    editButton("voice", characterId, "Set speaking style and greeting"),
    new ButtonBuilder()
      .setCustomId(`menu:chat:${characterId}`)
      .setLabel("Chat")
      .setStyle(ButtonStyle.Primary)
  );
}

// Discord forms hold five fields, so editing is split into two forms.
async function handleCharacterEdit(interaction, id) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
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
  handleCharacterEdit,
  handleCharacterEditButton,
  handleCharacterEditModal,
  newCharacterRow,
};
