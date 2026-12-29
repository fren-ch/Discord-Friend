const { randomBytes } = require("node:crypto");
const sharp = require("sharp");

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

module.exports = { prepareAvatarImage, removeStoredAvatar, storeAvatar };
