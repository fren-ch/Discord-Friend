const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  FileUploadBuilder,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  StringSelectMenuBuilder,
  escapeMarkdown,
} = require("discord.js");
const { logError } = require("../logging");
const { DEFAULT_AVATAR_URL } = require("../ai/characterAvatar");
const { buildCharacterModal } = require("../commands/character");
const { getCharacterById, getCharactersByOwner, getUserSettings } = require("../database/characters");
const { ChatSetupError, directChatKey, openDirectChat } = require("../discord/directChat");
const { openServerChat } = require("../discord/serverChat");
const { askToDeleteCharacter } = require("./characterDelete");
const { handleCharacterEdit } = require("./characterEdit");
const { handleCharacterAvatar } = require("./characterModal");
const { handleCheckInSettings } = require("./checkInSettings");
const { handleMemories } = require("./memories");

const MENU_PREFIX = "menu:";
const opening = new Set();

function button(action, label, style = ButtonStyle.Secondary) {
  return new ButtonBuilder().setCustomId(MENU_PREFIX + action).setLabel(label).setStyle(style);
}

function shorten(text, length) {
  const characters = Array.from(text);
  return characters.length > length ? `${characters.slice(0, length - 1).join("")}…` : text;
}

function isChattingWith(settings, character) {
  return settings?.activeDirectChat === directChatKey(character.ownerUserId, character._id);
}

async function homeView(userId, inServer = false) {
  const characters = await getCharactersByOwner(userId);
  const settings = await getUserSettings(userId);
  const active = !inServer && characters.find((character) => isChattingWith(settings, character));

  const embed = new EmbedBuilder().setTitle("Your characters").setDescription(
    active ? `You're chatting with **${escapeMarkdown(active.name)}**. Pick a character to switch or make changes.`
      : characters.length ? "Pick a character to start chatting."
        : "Create your first character, then chat with them in a private thread."
  );
  const components = [];
  if (characters.length) {
    components.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`${MENU_PREFIX}pick`)
        .setPlaceholder("Choose a character")
        .addOptions(characters.slice(0, 25).map((character) => ({
          label: shorten(character.name, 100),
          value: String(character._id),
          ...(character.franchise ? { description: shorten(character.franchise, 100) } : {}),
        })))
    ));
  }
  components.push(new ActionRowBuilder().addComponents(
    button("create", "New character", characters.length ? ButtonStyle.Secondary : ButtonStyle.Primary),
    button("checkins", "Messages from characters")
  ));
  return { embeds: [embed], components, allowedMentions: { parse: [] } };
}

function characterView(character, active, inServer) {
  const id = character._id;
  const embed = new EmbedBuilder()
    .setTitle(character.name)
    .setThumbnail(character.avatarUrl || DEFAULT_AVATAR_URL)
    .addFields(
      { name: "Franchise / source", value: character.franchise || "(not set)" },
      { name: "Personality", value: character.personality || "(not set)" },
      { name: "Backstory", value: character.backstory || "(not set)" },
      { name: "Speaking style", value: character.speakingStyle || "(not set)" },
      { name: "Greeting", value: character.greeting || "(not set)" }
    );
  return {
    embeds: [embed],
    components: [
      new ActionRowBuilder().addComponents(
        inServer
          ? button(`chat:${id}`, "Chat", ButtonStyle.Primary)
          : button(`dm:${id}`, active ? "Chatting now" : "Chat here", ButtonStyle.Primary).setDisabled(active),
        button(`edit:${id}`, "Edit"),
        button(`search:${id}`, "Find a picture"),
        button(`upload:${id}`, "Upload a picture")
      ),
      new ActionRowBuilder().addComponents(
        ...(inServer ? [button(`dm:${id}`, "Chat in DMs")] : []),
        button(`memories:${id}`, "Memories"),
        button(`delete:${id}`, "Delete", ButtonStyle.Danger),
        button("home", "Back")
      ),
    ],
    allowedMentions: { parse: [] },
  };
}

function uploadModal(id) {
  return new ModalBuilder()
    .setCustomId(`${MENU_PREFIX}upload:${id}`)
    .setTitle("Upload a Picture")
    .addLabelComponents(new LabelBuilder()
      .setLabel("Picture")
      .setDescription("PNG, JPG, or GIF, up to 10 MB")
      .setFileUploadComponent(new FileUploadBuilder().setCustomId("image").setMaxValues(1)));
}

async function startChat(interaction, id, direct) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const userId = interaction.user.id;
  const character = await getCharacterById(id, userId);
  if (!character) {
    await interaction.editReply("I could not find that profile in your saved characters.");
    return;
  }
  if (opening.has(userId)) {
    await interaction.editReply("I'm already opening a chat for you. Please wait.");
    return;
  }
  opening.add(userId);
  try {
    if (!direct) {
      const { thread, resumed } = await openServerChat(interaction, character);
      await interaction.editReply({
        content: `${resumed ? "Continue your chat" : "Your chat is ready"} with ${escapeMarkdown(character.name)}: <#${thread.id}>\n` +
          "-# Other members can't see this thread, but the server's owner, admins, and anyone who manages threads can. For a chat they can't open, use **Chat in DMs** in `/menu`.",
        allowedMentions: { parse: [] },
      });
      return;
    }
    const channel = await openDirectChat(interaction.client, interaction.user, character);
    if (interaction.inGuild()) {
      await interaction.editReply(
        `${escapeMarkdown(character.name)} is waiting in your direct messages: https://discord.com/channels/@me/${channel.id}`
      );
    } else {
      await interaction.deleteReply();
    }
  } catch (error) {
    if (!(error instanceof ChatSetupError)) logError("Chat setup failed:", error);
    await interaction.editReply(error instanceof ChatSetupError
      ? error.message
      : "I couldn't finish opening your chat. Please try again.");
  } finally {
    opening.delete(userId);
  }
}

// In a server only the user sees the menu. In direct messages it stays.
async function handleMenuCommand(interaction) {
  await interaction.deferReply(interaction.inGuild() ? { flags: MessageFlags.Ephemeral } : {});
  await interaction.editReply(await homeView(interaction.user.id, interaction.inGuild()));
}

async function handleMenuComponent(interaction) {
  const [action, buttonId] = interaction.customId.slice(MENU_PREFIX.length).split(":");
  const id = action === "pick" ? interaction.values[0] : buttonId;
  switch (action) {
    case "show":
      return handleMenuCommand(interaction);
    case "home":
      await interaction.deferUpdate();
      return interaction.editReply(await homeView(interaction.user.id, interaction.inGuild()));
    case "pick": {
      await interaction.deferUpdate();
      const character = await getCharacterById(id, interaction.user.id);
      const settings = await getUserSettings(interaction.user.id);
      return interaction.editReply(character
        ? characterView(character, isChattingWith(settings, character), interaction.inGuild())
        : await homeView(interaction.user.id, interaction.inGuild()));
    }
    case "create":
      return interaction.showModal(buildCharacterModal());
    case "upload":
      return interaction.showModal(uploadModal(id));
    case "chat":
      return startChat(interaction, id, !interaction.inGuild());
    case "dm":
      return startChat(interaction, id, true);
    case "edit":
      return handleCharacterEdit(interaction, id);
    case "search":
      return handleCharacterAvatar(interaction, id);
    case "memories":
      return handleMemories(interaction, id);
    case "delete":
      return askToDeleteCharacter(interaction, id);
    case "checkins":
      return handleCheckInSettings(interaction);
  }
}

async function handleMenuModal(interaction) {
  const [action, id] = interaction.customId.slice(MENU_PREFIX.length).split(":");
  if (action !== "upload") return;
  await handleCharacterAvatar(
    interaction, id, interaction.fields.getUploadedFiles("image", true).first()
  );
}

module.exports = {
  MENU_PREFIX,
  handleMenuCommand,
  handleMenuComponent,
  handleMenuModal,
  homeView,
};
