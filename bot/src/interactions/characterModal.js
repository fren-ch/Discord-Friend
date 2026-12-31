const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require("discord.js");
const { randomUUID } = require("node:crypto");
const { saveCharacter, getCharactersByOwner, getCharacterById, updateCharacterAvatar, recordAvatarImagesChecked } = require("../database/characters");
const { findCharacterAvatars } = require("../ai/characterAvatar");
const { MAX_IMAGE_BYTES, cropUploadedAvatar, downloadImage } = require("../ai/avatarCrop");
const { removeStoredAvatar, storeAvatar } = require("../discord/avatarStorage");
const { newCharacterRow } = require("./characterEdit");
const { generateCharacterGreeting } = require("../ai/gemini");
const {
  LimitError,
  reserveAvatarLookup,
  reserveCreation,
} = require("../limits/requestLimits");

const pendingAvatarSelections = new Map();
const AVATAR_SELECTION_TTL = 15 * 60 * 1000;

async function lookupCharacterAvatars(character, excludedUrls = [], words = "") {
  const checked = new Set(character.avatarCheckedUrls || []);
  const remember = async urls => {
    const fresh = urls.filter(url => !checked.has(url));
    if (!fresh.length) return;
    if (character._id) await recordAvatarImagesChecked(String(character._id), character.ownerUserId, fresh);
    fresh.forEach(url => checked.add(url));
    character.avatarCheckedUrls = [...checked];
  };
  const excluded = [...new Set([...excludedUrls, ...checked])];
  const urls = await findCharacterAvatars(character, excluded.length ? excluded : undefined, remember, words);
  await remember(urls);
  return urls;
}

const DESCRIBE_PREFIX = "character:avatar:describe:";

function describePictureButton(characterId, loading = false) {
  return new ButtonBuilder()
    .setCustomId(`${DESCRIBE_PREFIX}${characterId}`)
    .setLabel("Describe the picture")
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(loading);
}

async function handleDescribePictureButton(interaction) {
  await interaction.showModal(new ModalBuilder()
    .setCustomId(interaction.customId)
    .setTitle("Describe the picture you want")
    .addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId("words")
        .setLabel("The character's name is added for you")
        .setPlaceholder("smiling, school uniform, manga style")
        .setStyle(TextInputStyle.Short)
        .setMaxLength(100)
        .setRequired(true)
    )));
}

async function handleDescribePictureModal(interaction) {
  const id = interaction.customId.slice(DESCRIBE_PREFIX.length);
  await handleCharacterAvatar(interaction, id, null, interaction.fields.getTextInputValue("words").trim());
}

function avatarRetryRow(characterId, loading = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`character:avatar:retry:${characterId}`)
      .setLabel(loading ? "Searching..." : "Search again")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(loading),
    describePictureButton(characterId, loading)
  );
}

function avatarSelectionControls(selection, token, loading = false) {
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`character:avatar:select:${token}`)
    .setPlaceholder("Choose a picture")
    .setMinValues(1)
    .setMaxValues(1)
    .setDisabled(loading)
    .addOptions(selection.avatarUrls.map((_, index) => ({
      label: `Picture ${index + 1}`,
      value: String(index),
      description: "Previewed above",
    })));
  const moreButton = new ButtonBuilder()
    .setCustomId(`character:avatar:more:${token}`)
    .setLabel(loading ? "Searching..." : "Show 10 different")
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(loading);

  return {
    embeds: selection.avatarUrls.map((url, index) => ({
      title: `Picture ${index + 1}`,
      image: { url },
    })),
    components: [
      new ActionRowBuilder().addComponents(menu),
      new ActionRowBuilder().addComponents(moreButton, describePictureButton(selection.characterId, loading)),
    ],
  };
}

function avatarSelectionMessage(characterId, ownerUserId, avatarUrls, seenAvatarUrls = avatarUrls, words = "") {
  const now = Date.now();
  for (const [token, selection] of pendingAvatarSelections) {
    if (selection.expiresAt <= now) pendingAvatarSelections.delete(token);
  }

  const token = randomUUID();
  pendingAvatarSelections.set(token, {
    characterId: String(characterId),
    ownerUserId,
    avatarUrls,
    seenAvatarUrls: [...new Set(seenAvatarUrls)],
    words,
    expiresAt: now + AVATAR_SELECTION_TTL,
  });

  return avatarSelectionControls(pendingAvatarSelections.get(token), token);
}

async function handleCharacterAvatarSelect(interaction) {
  const prefix = "character:avatar:select:";
  if (!interaction.customId.startsWith(prefix)) return;

  const token = interaction.customId.slice(prefix.length);
  const selection = pendingAvatarSelections.get(token);
  if (!selection || selection.expiresAt <= Date.now()) {
    pendingAvatarSelections.delete(token);
    await interaction.update({
      content: "These pictures expired. Use **Find a picture** in the menu to search again.",
      embeds: [],
      components: [],
    });
    return;
  }
  if (interaction.user.id !== selection.ownerUserId) {
    await interaction.reply({
      content: "Only the character's owner can choose its picture.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const index = Number(interaction.values[0]);
  if (!Number.isInteger(index) || index < 0 || index >= selection.avatarUrls.length) {
    await interaction.reply({
      content: "That picture is no longer available.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferUpdate();
  const character = await getCharacterById(selection.characterId, interaction.user.id);
  if (!character || !await updateCharacterAvatar(
    selection.characterId,
    interaction.user.id,
    selection.avatarUrls[index]
  )) {
    pendingAvatarSelections.delete(token);
    await interaction.editReply({
      content: "I could not find that character. It may have been deleted.",
      embeds: [],
      components: [],
    });
    return;
  }

  await removeStoredAvatar(interaction.client, character.avatarEmojiId);
  pendingAvatarSelections.delete(token);
  await interaction.editReply({
    content: `Updated the picture for ${character.name}.`,
    embeds: [],
    components: [],
    allowedMentions: { parse: [] },
  });
}

async function handleCharacterAvatarMore(interaction) {
  const prefix = "character:avatar:more:";
  if (!interaction.customId.startsWith(prefix)) return;

  const token = interaction.customId.slice(prefix.length);
  const selection = pendingAvatarSelections.get(token);
  if (!selection || selection.expiresAt <= Date.now()) {
    pendingAvatarSelections.delete(token);
    await interaction.update({
      content: "These pictures expired. Use **Find a picture** in the menu to search again.",
      embeds: [],
      components: [],
    });
    return;
  }
  if (interaction.user.id !== selection.ownerUserId) {
    await interaction.reply({
      content: "Only the character's owner can search for its picture.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  let release;
  let acknowledged = false;
  try {
    release = reserveAvatarLookup(interaction.user.id);
  } catch (error) {
    await interaction.reply({
      content: error instanceof LimitError
        ? error.message
        : "I couldn't start another search right now.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  try {
    await interaction.update({
      content: "Looking for 10 different pictures...",
      ...avatarSelectionControls(selection, token, true),
      allowedMentions: { parse: [] },
    });
    acknowledged = true;

    const character = await getCharacterById(selection.characterId, interaction.user.id);
    if (!character) {
      pendingAvatarSelections.delete(token);
      await interaction.editReply({
        content: "I could not find that character. It may have been deleted.",
        embeds: [],
        components: [],
      });
      return;
    }

    const avatarUrls = await lookupCharacterAvatars(character, selection.seenAvatarUrls, selection.words);
    pendingAvatarSelections.delete(token);
    const nextSelection = avatarSelectionMessage(
      selection.characterId,
      interaction.user.id,
      avatarUrls,
      [...selection.seenAvatarUrls, ...avatarUrls],
      selection.words
    );

    await interaction.editReply({
      content: `Here are ${avatarUrls.length} more pictures for ${character.name}.`,
      ...nextSelection,
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    if (!(error instanceof LimitError)) console.error("More avatar choices failed:", error);
    const content = error instanceof LimitError
      ? error.message
      : "I couldn't find more pictures right now. You can still choose one of these, or try again.";
    if (acknowledged) {
      await interaction.editReply({
        content,
        ...avatarSelectionControls(selection, token),
        allowedMentions: { parse: [] },
      });
    } else {
      await interaction.reply({
        content,
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      });
    }
  } finally {
    release?.();
  }
}

async function handleCharacterAvatar(interaction, id, uploadedImage = null, words = "") {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  let release;
  try {
    const character = await getCharacterById(id, interaction.user.id);
    if (!character) {
      await interaction.editReply({
        content: "I could not find that character. It may have been deleted.",
      });
      return;
    }

    if (uploadedImage) {
      if (!uploadedImage.contentType?.startsWith("image/")) {
        await interaction.editReply("Please upload an image file, such as PNG, JPG, or GIF.");
        return;
      }
      if (uploadedImage.size > MAX_IMAGE_BYTES) {
        await interaction.editReply("Please upload an image smaller than 10 MB.");
        return;
      }

      release = reserveAvatarLookup(interaction.user.id);
      const cropped = await cropUploadedAvatar(uploadedImage, character);
      const stored = await storeAvatar(
        interaction.client,
        cropped || await downloadImage(uploadedImage)
      );
      // If this throws, the save may still have landed, so keep both images.
      const updated = await updateCharacterAvatar(
        id, interaction.user.id, stored.url, stored.emojiId
      );
      await removeStoredAvatar(
        interaction.client,
        updated ? character.avatarEmojiId : stored.emojiId
      );
      if (!updated) {
        await interaction.editReply("I could not find that character. It may have been deleted.");
        return;
      }

      await interaction.editReply({
        content: cropped
          ? `Updated the picture for ${character.name}, cropped around the face.`
          : `Updated the picture for ${character.name}. I used the whole image because I couldn't crop it around a face.`,
        embeds: [{
          image: { url: stored.url },
        }],
        allowedMentions: { parse: [] },
      });
      return;
    }

    if (character.originalCharacter && !character.avatarUrl) {
      await interaction.editReply({
        content: `${character.name} is marked as an original character and has no picture yet. Use "Upload a picture" to add your own.`,
        allowedMentions: { parse: [] },
      });
      return;
    }

    release = reserveAvatarLookup(interaction.user.id);
    const avatarUrls = await lookupCharacterAvatars(character, [], words);
    const selection = avatarSelectionMessage(id, interaction.user.id, avatarUrls, avatarUrls, words);
    await interaction.editReply({
      content: `Choose a new picture for ${character.name}. The current one stays until you pick.`,
      ...selection,
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    if (!(error instanceof LimitError)) {
      console.error("Character avatar change failed:", error);
    }
    await interaction.editReply({
      content: error instanceof LimitError
        ? error.message
        : words
          ? "I couldn't find a good picture for that description. Please try different or fewer words."
          : "I couldn't update the picture right now. Please try again later.",
      allowedMentions: { parse: [] },
    });
  } finally {
    release?.();
  }
}

async function handleCharacterAvatarRetry(interaction) {
  const prefix = "character:avatar:retry:";
  if (!interaction.customId.startsWith(prefix)) return;
  const id = interaction.customId.slice(prefix.length);
  let release;
  try {
    release = reserveAvatarLookup(interaction.user.id);
  } catch (error) {
    await interaction.reply({
      content: error instanceof LimitError ? error.message : "I couldn't start another search right now.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  let acknowledged = false;
  try {
    await interaction.update({
      content: "Looking for new pictures...",
      embeds: [],
      components: [avatarRetryRow(id, true)],
      allowedMentions: { parse: [] },
    });
    acknowledged = true;
    const character = await getCharacterById(id, interaction.user.id);
    if (!character) {
      await interaction.editReply({ content: "I could not find that character. It may have been deleted.", components: [] });
      return;
    }
    const avatarUrls = await lookupCharacterAvatars(character);
    const avatarUrl = avatarUrls[0];
    if (!await updateCharacterAvatar(id, interaction.user.id, avatarUrl)) {
      await interaction.editReply({ content: "I could not find that character. It may have been deleted.", components: [] });
      return;
    }
    await removeStoredAvatar(interaction.client, character.avatarEmojiId);
    const selection = avatarSelectionMessage(id, interaction.user.id, avatarUrls);
    await interaction.editReply({
      content: `Updated the picture for ${character.name}. You can choose a different one below.`,
      ...selection,
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    if (!(error instanceof LimitError)) console.error("Character avatar retry failed:", error);
    const message = {
      content: error instanceof LimitError ? error.message
        : "I couldn't find a picture. Your character is still saved. You can search again, or upload one with **Edit** in the menu.",
      components: [avatarRetryRow(id)],
      allowedMentions: { parse: [] },
    };
    if (acknowledged) await interaction.editReply(message);
    else await interaction.reply({ ...message, flags: MessageFlags.Ephemeral });
  } finally {
    release?.();
  }
}

async function saveNewCharacter(interaction, character) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  let release;
  try {
    release = reserveCreation(interaction.user.id);
    const existing = await getCharactersByOwner(interaction.user.id);
    if (existing.length >= 10) {
      throw new LimitError("You can save up to 10 characters. Delete one before creating another.");
    }

    let avatarUrls = [];
    if (character.originalCharacter) {
      character.avatarUrl = null;
    } else {
      try {
        avatarUrls = await lookupCharacterAvatars(character);
        character.avatarUrl = avatarUrls[0];
      } catch (error) {
        console.error("Character avatar lookup failed; saving without an avatar:", error);
        character.avatarUrl = null;
      }
    }
    character.greeting = await generateCharacterGreeting(character);
    const saved = await saveCharacter(character);
    const avatarSelection = avatarUrls.length
      ? avatarSelectionMessage(saved._id, interaction.user.id, avatarUrls)
      : null;
    await interaction.editReply({
      content: character.originalCharacter
        ? `Created ${character.name}. Press **Chat** to start. You can upload a picture with **Edit** in the menu.`
        : avatarSelection
          ? `Created ${character.name} with the first picture below. Press **Chat** to start, or choose a different picture.`
          : `Created ${character.name}, but I couldn't find a picture. Press **Chat** to start, search again, or upload one with **Edit** in the menu.`,
      ...(avatarSelection || {}),
      components: [
        ...(avatarSelection?.components
          || (character.originalCharacter ? [] : [avatarRetryRow(saved._id)])),
        newCharacterRow(saved._id),
      ],
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    if (!(error instanceof LimitError)) {
      console.error("Character creation failed:", error);
    }
    await interaction.editReply({
      content: error instanceof LimitError
        ? error.message
        : "I couldn't save that character. Please try again later.",
      allowedMentions: { parse: [] },
    });
  } finally {
    release?.();
  }
}

async function handleCharacterModal(interaction) {
  if (interaction.customId === "character:create") {
    const character = {
      ownerUserId: interaction.user.id,
      name: interaction.fields.getTextInputValue("name").trim(),
      personality: interaction.fields.getTextInputValue("personality").trim(),
      backstory: interaction.fields.getTextInputValue("backstory").trim(),
      franchise: interaction.fields.getTextInputValue("franchise").trim(),
      originalCharacter: interaction.fields.getCheckbox?.("originalCharacter") ?? false,
    };

    if (!character.name) {
      await interaction.reply({
        content: "Please enter a character name.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await saveNewCharacter(interaction, character);
  }
}

module.exports = {
  handleCharacterModal,
  handleCharacterAvatarRetry,
  handleCharacterAvatarSelect,
  handleCharacterAvatarMore,
  handleCharacterAvatar,
  handleDescribePictureButton,
  handleDescribePictureModal,
  DESCRIBE_PREFIX,
};
