const { test } = require("node:test");
const assert = require("node:assert/strict");
const sharp = require("sharp");
const { prepareAvatarImage, removeStoredAvatar, storeAvatar } = require("../src/discord/avatarStorage");

function noise(width, height) {
  const pixels = Buffer.alloc(width * height * 3);
  let seed = 1;
  for (let i = 0; i < pixels.length; i++) {
    seed = (seed * 48271) % 2147483647;
    pixels[i] = seed & 255;
  }
  return pixels;
}

function animation(frames) {
  return sharp(noise(200, 200 * frames), { raw: { width: 200, height: 200 * frames, channels: 3, pageHeight: 200 } })
    .gif({ loop: 0 }).toBuffer();
}

test("uploads become 128px images within Discord's emoji size limit", async () => {
  const photo = await sharp(noise(1000, 600), { raw: { width: 1000, height: 600, channels: 3 } }).png().toBuffer();
  const result = await prepareAvatarImage(photo);
  const { width, height, format } = await sharp(result).metadata();
  assert.deepEqual([width, height, format], [128, 128, "png"]);
  assert.ok(result.length <= 256 * 1024);
});

test("small animations stay animated and oversized ones become a still image", async () => {
  const small = await sharp(await prepareAvatarImage(await animation(2))).metadata();
  assert.deepEqual([small.format, small.pages, small.width], ["gif", 2, 128]);
  const large = await prepareAvatarImage(await animation(40));
  assert.equal((await sharp(large).metadata()).format, "png");
  assert.ok(large.length <= 256 * 1024);
});

test("stored avatars use the application emoji link", async () => {
  const created = [];
  const client = { application: { emojis: {
    async create(options) {
      created.push(options);
      return { id: "7", animated: false, imageURL: ({ extension }) => `https://cdn.discordapp.com/emojis/7.${extension}` };
    },
  } } };
  const image = await sharp({ create: { width: 50, height: 50, channels: 3, background: "red" } }).png().toBuffer();
  assert.deepEqual(await storeAvatar(client, image), { emojiId: "7", url: "https://cdn.discordapp.com/emojis/7.png" });
  assert.match(created[0].name, /^\w{2,32}$/);
});

test("failing to remove an old image is not fatal, and search avatars have none", async t => {
  t.mock.method(console, "error", () => {});
  let calls = 0;
  const client = { application: { emojis: { async delete() { calls++; throw new Error("Unknown Emoji"); } } } };
  await removeStoredAvatar(client, null);
  assert.equal(calls, 0);
  await removeStoredAvatar(client, "7");
  assert.equal(calls, 1);
});

test("only common picture formats are decoded", async () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
  await assert.rejects(prepareAvatarImage(svg), /unsupported image format/);
  for (const format of ["jpeg", "png", "gif", "webp"]) {
    const image = await sharp(noise(200, 200), { raw: { width: 200, height: 200, channels: 3 } })[format]().toBuffer();
    assert.equal((await sharp(await prepareAvatarImage(image)).metadata()).width, 128);
  }
});
