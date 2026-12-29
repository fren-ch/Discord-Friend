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
      if (name === "discord.js") return { MessageFlags: { Ephemeral: 64 } };
      if (name === "../ai/checkInPolicy") return policy;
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
  async function command(options = {}) {
    let content;
    const get = (name) => options[name] ?? null;
    await context.module.exports.handleCheckInSettingsCommand({
      user: { id: "u1" },
      options: { getBoolean: get, getString: get, getInteger: get },
      deferReply: async () => {},
      editReply: async (message) => { content = message.content; },
    });
    return content;
  }
  return { ...context.module.exports, command, updates };
}

test("the command saves only what was given and confirms it", async () => {
  const bot = setup();
  assert.match(await bot.command({ timezone: "europe/paris", "quiet-start": 0 }), /Europe\/Paris\. Quiet hours: 00:00 to 08:00/);
  assert.deepEqual(bot.updates, [{ id: "u1", changes: { timeZone: "Europe/Paris", quietStart: 0 } }]);
  assert.match(await bot.command({ enabled: false }), /will not message you first/);
  assert.deepEqual(bot.updates[1].changes, { checkInsEnabled: false });
});

test("no options shows the settings, and a bad time zone changes nothing", async () => {
  const bot = setup();
  assert.match(await bot.command(), /don't know your time zone/);
  assert.match(await bot.command({ timezone: "Nowhere", enabled: false }), /Nothing was changed/);
  assert.equal(bot.updates.length, 0);
});

test("time zones autocomplete by city", async () => {
  let choices;
  await setup().respondWithTimeZones({
    options: { getFocused: () => "new york" }, respond: async (list) => { choices = list; },
  });
  assert.equal(choices[0].value, "America/New_York");
});
