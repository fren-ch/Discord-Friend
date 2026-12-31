const { randomBytes } = require("node:crypto");
const { cropUploadedAvatar, downloadImage } = require("../ai/avatarCrop");
const { sharp } = require("../ai/imageFormats");
const { updateCharacterEmoji } = require("../database/characters");

// Discord signs attachment links and they expire. Emoji links do not,
// so uploaded avatars are stored as emojis owned by the bot's application.
const EMOJI_SIZE = 128;
const MAX_EMOJI_BYTES = 256 * 1024;
const IMAGE_OPTIONS = { limitInputPixels: 40_000_000 };

async function prepareAvatarImage(image) {
  const { pages = 1 } = await sharp(image, IMAGE_OPTIONS).metadata();
  if (pages > 1) {
    const animated = await sharp(image, { ...IMAGE_OPTIONS, animated: true })
      .resize(EMOJI_SIZE, EMOJI_SIZE, { fit: "cover" })
      .gif()
      .toBuffer();
    if (animated.length <= MAX_EMOJI_BYTES) return animated;
  }
  // A 128px PNG always fits; oversized animations become their first frame.
  return sharp(image, IMAGE_OPTIONS)
    .autoOrient()
    .resize(EMOJI_SIZE, EMOJI_SIZE, { fit: "cover" })
    .png()
    .toBuffer();
}

async function storeAvatar(client, image) {
  const emoji = await client.application.emojis.create({
    attachment: await prepareAvatarImage(image),
    name: `avatar_${randomBytes(8).toString("hex")}`,
  });
  return {
    emojiId: emoji.id,
    url: emoji.imageURL({ extension: emoji.animated ? "gif" : "png", size: EMOJI_SIZE }),
  };
}

// Best effort: a leftover image must not undo a change that already succeeded.
async function removeStoredAvatar(client, emojiId) {
  if (!emojiId) return;
  try {
    await client.application.emojis.delete(emojiId);
  } catch (error) {
    console.error("Could not remove an old avatar image:", { emojiId, code: error.code });
  }
}

// The emoji that shows this character's current picture, or null.
function getCharacterEmoji(character) {
  if (character.avatarEmojiId) {
    return { id: character.avatarEmojiId, animated: /\.gif(\?|$)/.test(character.avatarUrl || "") };
  }
  const emoji = character.chatEmoji;
  return emoji && emoji.sourceUrl === character.avatarUrl ? emoji : null;
}

const unusablePictures = new Set();

// Pictures from a search are only links, so store one as an emoji the first
// time it is needed. Chatting still works without it.
async function ensureCharacterEmoji(client, character) {
  const sourceUrl = character.avatarUrl;
  if (!sourceUrl || getCharacterEmoji(character) || unusablePictures.has(sourceUrl)) return character;
  try {
    // The emoji is small, so show the face when one can be found.
    const source = { url: sourceUrl };
    const stored = await storeAvatar(client,
      await cropUploadedAvatar(source, character) || await downloadImage(source));
    const chatEmoji = { id: stored.emojiId, animated: stored.url.includes(".gif"), sourceUrl };
    if (!await updateCharacterEmoji(character._id, character.ownerUserId, chatEmoji)) {
      await removeStoredAvatar(client, stored.emojiId);
      return character;
    }
    await removeStoredAvatar(client, character.chatEmoji?.id);
    return { ...character, chatEmoji };
  } catch (error) {
    unusablePictures.add(sourceUrl);
    console.error("Could not prepare a character's chat picture:", error.message);
    return character;
  }
}

module.exports = {
  ensureCharacterEmoji,
  getCharacterEmoji,
  prepareAvatarImage,
  removeStoredAvatar,
  storeAvatar,
};
