const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require("discord.js");

const NOT_FOUND = "I could not find that character. It may have been deleted.";

function shorten(text, length) {
  const characters = Array.from(text);
  return characters.length > length ? `${characters.slice(0, length - 1).join("")}…` : text;
}

// Returns to a character's page, or to the list of characters without an id.
function backButton(characterId, label = "Back") {
  return new ButtonBuilder()
    .setCustomId(characterId ? `menu:open:${characterId}` : "menu:home")
    .setLabel(label)
    .setStyle(ButtonStyle.Secondary);
}

// One screen of the menu. Every part is set, so nothing from the last screen stays.
function screen({ title, description, notice = "", rows }) {
  return {
    content: notice,
    embeds: [new EmbedBuilder().setTitle(shorten(title, 256)).setDescription(description)],
    components: rows.map((row) => new ActionRowBuilder().addComponents(row)),
    allowedMentions: { parse: [] },
  };
}

// A result with nothing left to do on this screen.
function endScreen(content) {
  return {
    content,
    embeds: [],
    components: [new ActionRowBuilder().addComponents(backButton(null, "Back to menu"))],
    allowedMentions: { parse: [] },
  };
}

module.exports = { NOT_FOUND, backButton, endScreen, screen, shorten };
