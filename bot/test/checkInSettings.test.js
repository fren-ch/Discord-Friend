const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const policy = require("../src/ai/checkInPolicy");

function setup(saved = null) {
  const updates = [];
  const context = {
    module: { exports: {} }, Intl,
    require(name) {
      if (name === "discord.js") return require("discord.js");
      if (name === "../ai/checkInPolicy") return policy;
      if (name === "./views") return require("../src/interactions/views");
      if (name === "../database/characters") return {
        getUserSettings: async () => saved,
        updateUserSettings: async (id, changes) => {
          updates.push({ id, changes: { ...changes } });
          return { ...saved, ...changes };
        },
      };
      throw new Error(`Unexpected import: ${name}`);
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../src/interactions/checkInSettings.js"), "utf8"), context);
  const { handleCheckInButton, handleCheckInModal, handleCheckInSettings } = context.module.exports;
  async function run(handler, details) {
    let shown;
    await handler({
      user: { id: "u1" },
      deferReply: async () => {},
      deferUpdate: async () => {},
      editReply: async (message) => { shown = message; },
      showModal: async (modal) => { shown = modal.toJSON(); },
      ...details,
    });
    return shown;
  }
  return {
    updates,
    show: () => run(handleCheckInSettings),
    press: (action) => run(handleCheckInButton, { customId: `checkins:${action}` }),
    save: (values) => run(handleCheckInModal, { fields: { getTextInputValue: (id) => values[id] } }),
  };
}
const text = (view) => view.embeds[0].toJSON().description;
const labels = (view) => view.components[0].toJSON().components.map(({ label }) => label);

test("the form saves the time zone and quiet hours and confirms them", async () => {
  const bot = setup();
  const saved = await bot.save({ timezone: "europe/paris", "quiet-start": "0", "quiet-end": "8" });
  assert.equal(saved.content, "Saved.");
  assert.match(text(saved), /Europe\/Paris\. Quiet hours: 00:00 to 08:00/);
  await bot.save({ timezone: " Los Angeles ", "quiet-start": "22", "quiet-end": "7" });
  assert.deepEqual(bot.updates.map(({ changes }) => changes), [
    { timeZone: "Europe/Paris", quietStart: 0, quietEnd: 8 },
    { timeZone: "America/Los_Angeles", quietStart: 22, quietEnd: 7 },
  ]);
});

test("one button turns messages off and back on", async () => {
  const bot = setup();
  const off = await bot.press("off");
  assert.match(text(off), /will not message you first/);
  assert.equal(labels(off)[0], "Let characters message first");
  assert.equal(labels(await bot.press("on"))[0], "Stop characters messaging first");
  assert.deepEqual(bot.updates.map(({ changes }) => changes.checkInsEnabled), [false, true]);
});

test("viewing or entering something unusable changes nothing", async () => {
  const bot = setup();
  assert.match(text(await bot.show()), /don't know your time zone/);
  assert.equal((await bot.press("edit")).custom_id, "checkins:save");
  assert.match((await bot.save({ timezone: "Nowhere", "quiet-start": "1", "quiet-end": "2" })).content, /Nothing was changed/);
  for (const hour of ["24", "-1", "ten", ""]) {
    assert.match((await bot.save({ timezone: "UTC", "quiet-start": hour, "quiet-end": "2" })).content, /Nothing was changed/);
  }
  assert.equal(bot.updates.length, 0);
});
