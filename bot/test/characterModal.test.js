const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function setup({
  avatarError,
  saveError,
  avatarBatches,
  avatarExclusions,
  avatarGate,
  checkedBatches,
  croppedAvatar = null,
  storeError,
  updateResult = true,
} = {}) {
  const saved = [];
  const updated = [];
  const stored = [];
  const removed = [];
  const lookups = [];
  const searchedWords = [];
  let avatarCalls = 0;
  let released = 0;
  const activeLookups = new Set();
  class LimitError extends Error {}
  class Builder {
    constructor() { this.components = []; }
    addComponents(...components) { this.components.push(...components); return this; }
    setCustomId(value) { this.customId = value; return this; }
    setLabel(value) { this.label = value; return this; }
    setStyle(value) { this.style = value; return this; }
    setPlaceholder(value) { this.placeholder = value; return this; }
    setMinValues(value) { this.minValues = value; return this; }
    setMaxValues(value) { this.maxValues = value; return this; }
    setDisabled(value) { this.disabled = value; return this; }
    setTitle(value) { this.title = value; return this; }
    setMaxLength(value) { this.maxLength = value; return this; }
    setRequired(value) { this.required = value; return this; }
    addOptions(options) { this.options = options; return this; }
  }
  const context = {
    module: { exports: {} },
    console: { error() {} },
    require(name) {
      if (name === "node:crypto") return require(name);
      if (name === "discord.js") return {
        ActionRowBuilder: Builder, ButtonBuilder: Builder,
        StringSelectMenuBuilder: Builder, ModalBuilder: Builder,
        TextInputBuilder: Builder, TextInputStyle: { Short: 1 },
        ButtonStyle: { Primary: 1, Secondary: 2 }, MessageFlags: { Ephemeral: 64 },
      };
      if (name === "../database/characters") return {
        async recordAvatarImagesChecked(id, owner, urls) {
          const character = saved.find(entry => entry._id === id && entry.ownerUserId === owner);
          assert.ok(character);
          character.avatarCheckedUrls = [...new Set([...(character.avatarCheckedUrls || []), ...urls])];
        },
        getCharactersByOwner: async () => [],
        getCharacterById: async (id, owner) => saved.find((character) => character._id === id && character.ownerUserId === owner),
        async updateCharacterAvatar(id, owner, avatarUrl, avatarEmojiId = null) {
          updated.push({ id, owner, avatarUrl, avatarEmojiId });
          return updateResult;
        },
        async saveCharacter(character) {
          if (saveError) throw saveError;
          const document = { ...character, _id: "saved-character" };
          saved.push(document);
          return document;
        },
      };
      if (name === "./characterEdit") return { newCharacterRow: id => ({ voiceButtonFor: id }) };
      if (name === "../discord/avatarStorage") return {
        async storeAvatar(client, image) {
          if (storeError) throw storeError;
          stored.push(image);
          return { url: "https://cdn.discordapp.com/emojis/new.png", emojiId: "new" };
        },
        async removeStoredAvatar(client, emojiId) { if (emojiId) removed.push(emojiId); },
      };
      if (name === "../ai/gemini") return {
        async generateCharacterGreeting(character) { return `Hi, I'm ${character.name}!`; },
      };
      if (name === "../ai/avatarCrop") return {
        MAX_IMAGE_BYTES: 10 * 1024 * 1024,
        async cropUploadedAvatar() { return croppedAvatar; },
        async downloadImage() { return "original-pixels"; },
      };
      if (name === "../ai/characterAvatar") return {
        async findCharacterAvatars(character, excludedUrls, onImagesChecked, words) {
          searchedWords.push(words);
          lookups.push([...(excludedUrls || [])]);
          const callIndex = avatarCalls++;
          if (avatarGate && callIndex > 0) await avatarGate;
          if (checkedBatches?.[callIndex]) await onImagesChecked(checkedBatches[callIndex]);
          if (avatarError) throw avatarError;
          if (avatarBatches) {
            const batch = avatarBatches[callIndex];
            assert.equal(
              excludedUrls?.join(","),
              avatarExclusions
                ? avatarExclusions[callIndex]?.join(",")
                : callIndex > 0 ? avatarBatches[callIndex - 1].join(",") : undefined
            );
            return batch;
          }
          return [
            "https://example.com/avatar.png",
            "https://example.com/alternate.png",
          ];
        },
      };
      if (name === "../limits/requestLimits") return {
        LimitError,
        reserveCreation: () => () => { released++; },
        reserveAvatarLookup(userId) {
          if (activeLookups.has(userId)) {
            throw new LimitError("An avatar lookup is already in progress.");
          }
          activeLookups.add(userId);
          return () => {
            activeLookups.delete(userId);
            released++;
          };
        },
      };
      if (name === "../logging") return require("../src/logging");
      throw new Error(`Unexpected import: ${name}`);
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../src/interactions/characterModal.js"), "utf8"), context);
  return { ...context.module.exports, saved, updated, stored, removed, lookups, searchedWords, released: () => released };
}

function interaction(backstory = "") {
  const replies = [];
  return {
    customId: "character:create",
    user: { id: "user" },
    fields: { getTextInputValue: (field) => ({ name: "Test", backstory }[field] || "") },
    replies,
    async deferReply() {},
    async reply(value) { replies.push(value); },
    async editReply(value) { replies.push(value); },
    async update(value) { replies.push(value); },
  };
}

const upload = { contentType: "image/png", size: 1000, url: "https://cdn.discordapp.com/attachments/original.png?ex=1" };

test("uploaded avatar saves a stored copy instead of the expiring attachment link", async () => {
  for (const croppedAvatar of ["cropped-pixels", null]) {
    const bot = setup({ croppedAvatar });
    await bot.handleCharacterModal(interaction());
    bot.saved[0].avatarEmojiId = "old";
    const command = interaction();
    await bot.handleCharacterAvatar(command, "saved-character", upload);
    assert.deepEqual(bot.stored, [croppedAvatar || "original-pixels"]);
    assert.equal(bot.updated[0].avatarUrl, "https://cdn.discordapp.com/emojis/new.png");
    assert.equal(bot.updated[0].avatarEmojiId, "new");
    assert.deepEqual(bot.removed, ["old"]);
    assert.match(command.replies.at(-1).content, croppedAvatar ? /cropped around the face/ : /whole image/);
    assert.equal(bot.released(), 2);
  }
});

test("failed avatar storage does not overwrite the saved avatar", async () => {
  const bot = setup({ storeError: new Error("Upload failed") });
  await bot.handleCharacterModal(interaction());
  const command = interaction();
  await bot.handleCharacterAvatar(command, "saved-character", upload);
  assert.equal(bot.updated.length, 0);
  assert.equal(bot.removed.length, 0);
  assert.match(command.replies[0].content, /couldn't update/);
  assert.equal(bot.released(), 2);
});

test("a stored avatar is removed when its character is already gone", async () => {
  const bot = setup({ updateResult: false });
  await bot.handleCharacterModal(interaction());
  const command = interaction();
  await bot.handleCharacterAvatar(command, "saved-character", upload);
  assert.deepEqual(bot.removed, ["new"]);
  assert.match(command.replies[0], /could not find/);
});

test("uploads over the size limit are refused with the reason", async () => {
  const bot = setup();
  await bot.handleCharacterModal(interaction());
  const command = interaction();
  await bot.handleCharacterAvatar(command, "saved-character", { ...upload, size: 11 * 1024 * 1024 });
  assert.match(command.replies[0], /smaller than 10 MB/);
  assert.equal(bot.stored.length, 0);
});

test("blank and whitespace-only backstories save without a second prompt", async () => {
  for (const backstory of ["", " \n "]) {
    const bot = setup();
    const form = interaction(backstory);
    await bot.handleCharacterModal(form);
    assert.equal(bot.saved.length, 1);
    assert.equal(bot.saved[0].avatarUrl, "https://example.com/avatar.png");
    assert.equal(bot.saved[0].greeting, "Hi, I'm Test!");
    assert.match(form.replies[0].content, /Created Test.*choose a different picture/);
    assert.equal(form.replies[0].components.length, 3);
    assert.equal(form.replies[0].embeds.length, 2);
    assert.equal(form.replies[0].components[0].components[0].options.length, 2);
    assert.equal(form.replies[0].components[1].components[0].label, "Show 10 different");
    assert.equal(bot.released(), 1);
  }
});

test("avatar lookup failure still saves the character", async () => {
  const bot = setup({ avatarError: new Error("Lookup unavailable") });
  const form = interaction();
  await bot.handleCharacterModal(form);
  assert.equal(bot.saved.length, 1);
  assert.equal(bot.saved[0].avatarUrl, null);
  assert.equal(bot.saved[0].greeting, "Hi, I'm Test!");
  assert.match(form.replies[0].content, /Test was saved, but I couldn't find a suitable picture/);
  assert.match(form.replies[0].content, /upload one from the menu/);
  assert.match(form.replies[0].content, /Press Chat below/);
  assert.equal(form.replies[0].components.length, 2);
  assert.equal(bot.released(), 1);
});

test("retry updates the saved character without creating another character", async () => {
  const bot = setup();
  await bot.handleCharacterModal(interaction());
  const button = interaction();
  button.customId = "character:avatar:retry:saved-character";
  button.deferUpdate = async () => {};
  await bot.handleCharacterAvatarRetry(button);
  assert.equal(bot.saved.length, 1);
  assert.equal(bot.updated.length, 1);
  assert.equal(bot.updated[0].id, "saved-character");
  assert.match(button.replies[0].content, /Loading new avatar images/);
  assert.equal(button.replies[0].components[0].components[0].disabled, true);
  assert.match(button.replies[1].content, /Updated the avatar for Test.*Choose another option/);
  assert.equal(button.replies[1].components[0].components[0].options.length, 2);

  const menu = button.replies[1].components[0].components[0];
  const selection = interaction();
  selection.customId = menu.customId;
  selection.values = ["1"];
  selection.deferUpdate = async () => {};
  await bot.handleCharacterAvatarSelect(selection);
  assert.equal(bot.updated.length, 2);
  assert.equal(bot.updated[1].avatarUrl, "https://example.com/alternate.png");
  assert.equal(selection.replies[0].content, "Updated the avatar for Test.");
  assert.equal(selection.replies[0].components.length, 0);
});

test("avatar command previews choices and changes the picture only after selection", async () => {
  const originalBatch = [
    "https://example.com/current.png",
    "https://example.com/old-option.png",
  ];
  const newBatch = [
    "https://example.com/new-option.png",
    "https://example.com/another-option.png",
  ];
  const bot = setup({
    avatarBatches: [originalBatch, newBatch],
    avatarExclusions: [undefined, originalBatch],
  });
  await bot.handleCharacterModal(interaction());

  const command = interaction();
  await bot.handleCharacterAvatar(command, "saved-character");
  assert.equal(command.replies[0].embeds[0].image.url, newBatch[0]);
  assert.match(command.replies[0].content, /current picture will stay until you select one/);
  assert.equal(bot.updated.length, 0);
  assert.equal(bot.saved[0].avatarUrl, originalBatch[0]);

  const menu = command.replies[0].components[0].components[0];
  const selection = interaction();
  selection.customId = menu.customId;
  selection.values = ["1"];
  selection.deferUpdate = async () => {};
  await bot.handleCharacterAvatarSelect(selection);
  assert.equal(bot.updated[0].avatarUrl, newBatch[1]);
});

test("showing more avatar choices excludes earlier images without changing the current avatar", async () => {
  const firstBatch = [
    "https://example.com/avatar.png",
    "https://example.com/alternate.png",
  ];
  const secondBatch = [
    "https://example.com/new-one.png",
    "https://example.com/new-two.png",
  ];
  const bot = setup({ avatarBatches: [firstBatch, secondBatch] });
  const form = interaction();
  await bot.handleCharacterModal(form);
  assert.equal(bot.saved[0].avatarUrl, firstBatch[0]);

  const moreButton = form.replies[0].components[1].components[0];
  const more = interaction();
  more.customId = moreButton.customId;
  await bot.handleCharacterAvatarMore(more);

  assert.equal(bot.saved[0].avatarUrl, firstBatch[0]);
  assert.match(more.replies[0].content, /Loading up to 10 different/);
  assert.equal(more.replies[0].components[0].components[0].disabled, true);
  assert.equal(more.replies[0].components[1].components[0].label, "Loading images...");
  assert.equal(more.replies[0].components[1].components[0].disabled, true);
  assert.equal(more.replies[1].embeds[0].image.url, secondBatch[0]);
  assert.match(more.replies[1].content, /2 more verified images/);

  const menu = more.replies[1].components[0].components[0];
  const selection = interaction();
  selection.customId = menu.customId;
  selection.values = ["1"];
  selection.deferUpdate = async () => {};
  await bot.handleCharacterAvatarSelect(selection);
  assert.equal(bot.updated[0].avatarUrl, secondBatch[1]);
});

test("loading state blocks repeated more-image clicks while lookup is pending", async () => {
  const firstBatch = [
    "https://example.com/avatar.png",
    "https://example.com/alternate.png",
  ];
  const secondBatch = [
    "https://example.com/new-one.png",
    "https://example.com/new-two.png",
  ];
  let releaseLookup;
  const avatarGate = new Promise((resolve) => { releaseLookup = resolve; });
  const bot = setup({ avatarBatches: [firstBatch, secondBatch], avatarGate });
  const form = interaction();
  await bot.handleCharacterModal(form);
  const customId = form.replies[0].components[1].components[0].customId;

  const firstClick = interaction();
  firstClick.customId = customId;
  const loading = bot.handleCharacterAvatarMore(firstClick);
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(firstClick.replies[0].content, /Loading up to 10/);

  const repeatedClick = interaction();
  repeatedClick.customId = customId;
  await bot.handleCharacterAvatarMore(repeatedClick);
  assert.match(repeatedClick.replies[0].content, /already in progress/i);
  assert.equal(repeatedClick.replies.length, 1);

  releaseLookup();
  await loading;
  assert.match(firstClick.replies[1].content, /more verified images/);
});

test("failed retry preserves saved details and allows another retry", async () => {
  const bot = setup({ avatarError: new Error("Lookup unavailable") });
  await bot.handleCharacterModal(interaction());
  const button = interaction();
  button.customId = "character:avatar:retry:saved-character";
  button.deferUpdate = async () => {};
  await bot.handleCharacterAvatarRetry(button);
  assert.equal(bot.saved.length, 1);
  assert.equal(bot.updated.length, 0);
  assert.match(button.replies[1].content, /still saved/);
  assert.equal(button.replies[1].components[0].components[0].disabled, false);
});

test("failed retries persist rejected candidates and exclude them on the next attempt", async () => {
  const checkedBatches = [
    ["https://example.com/rejected-1", "https://example.com/rejected-2"],
    ["https://example.com/rejected-3"],
    ["https://example.com/rejected-4"],
  ];
  const bot = setup({ avatarError: new Error("No suitable image"), checkedBatches });
  await bot.handleCharacterModal(interaction());
  assert.equal(bot.saved[0].avatarCheckedUrls.join(","), checkedBatches[0].join(","));
  for (let index = 0; index < 2; index++) {
    const button = interaction();
    button.customId = "character:avatar:retry:saved-character";
    await bot.handleCharacterAvatarRetry(button);
    assert.equal(bot.lookups[index + 1].join(","), checkedBatches.slice(0, index + 1).flat().join(","));
    assert.equal(button.replies.at(-1).components[0].components[0].disabled, false);
  }
  assert.equal(bot.saved[0].avatarCheckedUrls.join(","), checkedBatches.flat().join(","));
  assert.equal(bot.updated.length, 0);
});

test("retry immediately shows loading and blocks overlapping clicks", async () => {
  let releaseLookup;
  const avatarGate = new Promise(resolve => { releaseLookup = resolve; });
  const bot = setup({ avatarGate });
  await bot.handleCharacterModal(interaction());
  const button = interaction();
  button.customId = "character:avatar:retry:saved-character";
  const pending = bot.handleCharacterAvatarRetry(button);
  await new Promise(resolve => setImmediate(resolve));
  assert.match(button.replies[0].content, /Loading new avatar images/);
  assert.equal(button.replies[0].components[0].components[0].label, "Loading images...");
  assert.equal(button.replies[0].components[0].components[0].disabled, true);
  assert.equal(bot.updated.length, 0);
  const repeated = interaction();
  repeated.customId = button.customId;
  await bot.handleCharacterAvatarRetry(repeated);
  assert.match(repeated.replies[0].content, /already in progress/);
  assert.equal(bot.lookups.length, 2);
  releaseLookup();
  await pending;
  assert.match(button.replies[1].content, /Updated the avatar/);
  assert.equal(bot.released(), 2);
});

test("retry cannot update another user's character", async () => {
  const bot = setup();
  await bot.handleCharacterModal(interaction());
  const button = interaction();
  button.user.id = "other-user";
  button.customId = "character:avatar:retry:saved-character";
  button.deferUpdate = async () => {};
  await bot.handleCharacterAvatarRetry(button);
  assert.equal(bot.updated.length, 0);
  assert.match(button.replies[1].content, /no longer available/);
});

test("avatar choices cannot be selected by another user", async () => {
  const bot = setup();
  const form = interaction();
  await bot.handleCharacterModal(form);
  const menu = form.replies[0].components[0].components[0];
  const selection = interaction();
  selection.customId = menu.customId;
  selection.values = ["1"];
  selection.user.id = "other-user";
  await bot.handleCharacterAvatarSelect(selection);
  assert.equal(bot.updated.length, 0);
  assert.match(selection.replies[0].content, /Only the character owner/);
});

test("a supplied backstory saves immediately without a second step", async () => {
  const bot = setup();
  const form = interaction("A character background");
  await bot.handleCharacterModal(form);
  assert.equal(bot.saved.length, 1);
  assert.equal(bot.saved[0].backstory, "A character background");
  assert.equal(form.replies[0].components.length, 3);
  assert.match(form.replies[0].content, /Press Chat below/);
});

test("database failures still report that saving failed", async () => {
  const bot = setup({ saveError: new Error("Database unavailable") });
  const form = interaction();
  await bot.handleCharacterModal(form);
  assert.equal(bot.saved.length, 0);
  assert.match(form.replies[0].content, /couldn't save/);
  assert.equal(bot.released(), 1);
});

test("a described picture is searched for, and asking for more keeps the description", async () => {
  const bot = setup();
  const form = interaction();
  await bot.handleCharacterModal(form);
  const button = interaction();
  button.customId = form.replies[0].components[1].components[1].customId;
  let modal;
  button.showModal = async value => { modal = value; };
  await bot.handleDescribePictureButton(button);

  const submit = interaction();
  submit.customId = modal.customId;
  submit.fields = { getTextInputValue: () => " smiling " };
  await bot.handleDescribePictureModal(submit);
  assert.equal(bot.updated.length, 0);

  const more = interaction();
  more.customId = submit.replies[0].components[1].components[0].customId;
  await bot.handleCharacterAvatarMore(more);
  assert.deepEqual(bot.searchedWords, ["", "smiling", "smiling"]);
});
