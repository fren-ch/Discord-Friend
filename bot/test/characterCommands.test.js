// Drives the real bot entry point, with only Discord, MongoDB and Gemini faked.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { EventEmitter } = require("node:events");
const discord = require("discord.js");
const { ObjectId } = require("mongodb");

let client;
const documents = [];
const matches = filter => document => Object.entries(filter)
  .every(([key, value]) => String(document[key]) === String(value));
const collection = {
  async createIndex() {},
  async insertOne(document) {
    const _id = new ObjectId();
    documents.push({ ...document, _id });
    return { insertedId: _id };
  },
  async findOne(filter) { return documents.find(matches(filter)) || null; },
  find: filter => ({ sort: () => ({ toArray: async () => documents.filter(matches(filter)) }) }),
  async updateOne(filter, update) {
    const document = documents.find(matches(filter));
    if (document) Object.assign(document, update.$set);
    return { matchedCount: document ? 1 : 0 };
  },
};
const fakes = {
  "discord.js": { ...discord, Client: class extends EventEmitter {
    constructor() { super(); client = this; }
    async login() {}
  } },
  mongodb: { ObjectId, MongoClient: class {
    async connect() {}
    db() { return { collection: () => collection }; }
  } },
  "@google/genai": { GoogleGenAI: class { constructor() { throw new Error("offline"); } } },
};
const load = Module._load;
Module._load = (name, ...rest) => fakes[name] || load(name, ...rest);
process.env.MONGODB_URI = "test";
process.env.GEMINI_API_KEY = "test";
console.warn = () => {};
require("../src/index.js");
Module._load = load;
const { menuCommand } = require("../src/deploy-commands");

async function send(kind, details, userId = "owner") {
  const sent = { modals: [], replies: [] };
  const interaction = {
    user: { id: userId }, client, inGuild: () => true,
    deferred: false, replied: false,
    isRepliable: () => true,
    async deferReply() { this.deferred = true; },
    async deferUpdate() { this.deferred = true; },
    async reply(value) { sent.replies.push(value); },
    async editReply(value) { sent.replies.push(value); },
    async showModal(modal) { sent.modals.push(modal.toJSON()); },
    isMessageComponent: () => ["isButton", "isStringSelectMenu"].includes(kind),
    ...details,
  };
  for (const check of ["isButton", "isStringSelectMenu", "isChatInputCommand", "isModalSubmit"]) {
    interaction[check] = () => check === kind;
  }
  await client.listeners(discord.Events.InteractionCreate)[0](interaction);
  return sent;
}
const openMenu = userId => send("isChatInputCommand", { commandName: "menu" }, userId);
const pick = (id, userId) => send("isStringSelectMenu", { customId: "menu:pick", values: [id] }, userId);
const press = (customId, userId) => send("isButton", { customId }, userId);
const submit = (customId, values, userId) => send("isModalSubmit", {
  customId,
  fields: {
    getTextInputValue: field => {
      assert.ok(field in values, `The form has no ${field} field`);
      return values[field];
    },
    getCheckbox: () => values.originalCharacter ?? false,
  },
}, userId);
const formValues = modal => Object.fromEntries(modal.components
  .map(({ component }) => [component.custom_id, component.value ?? component.default]));
const buttons = reply => reply.components.flatMap(row => row.toJSON().components);

const profile = {
  name: "Juuni", personality: "Curious", backstory: "Astronomy student",
  franchise: "", originalCharacter: true,
};

test("a character can be created, listed and edited with every field", async () => {
  const create = await press("menu:create");
  assert.deepEqual(Object.keys(formValues(create.modals[0])),
    ["name", "personality", "backstory", "franchise", "originalCharacter"]);

  const created = await submit("character:create", profile);
  const id = String(documents[0]._id);
  assert.match(created.replies[0].content, /Created Juuni/);

  // The button on the creation message opens the remaining two fields.
  const [chatButton, voiceButton, menuButton] = buttons(created.replies[0]);
  assert.deepEqual([chatButton, voiceButton, menuButton].map(({ label }) => label),
    ["Chat", "Speaking style and greeting", "Menu"]);
  const voiceForm = (await press(voiceButton.custom_id)).modals[0];
  assert.deepEqual(formValues(voiceForm), { speakingStyle: undefined, greeting: documents[0].greeting });
  await submit(voiceForm.custom_id, { speakingStyle: " Dry wit ", greeting: "Look up!" });
  assert.equal(documents[0].speakingStyle, "Dry wit");
  assert.equal(documents[0].greeting, "Look up!");

  const [choices] = buttons((await openMenu()).replies[0]);
  assert.deepEqual(choices.options.map(({ label, value }) => [label, value]), [["Juuni", id]]);
  const card = (await pick(id)).replies[0];
  assert.equal(card.embeds[0].toJSON().title, "Juuni");
  const editButton = buttons(card).find(({ label }) => label === "Edit");
  const edit = await press(editButton.custom_id);
  const [profileButton, secondButton] = buttons(edit.replies[0]);
  assert.equal(secondButton.custom_id, voiceButton.custom_id);
  const profileForm = (await press(profileButton.custom_id)).modals[0];
  assert.deepEqual(formValues(profileForm), { ...profile, franchise: undefined });
  documents[0].avatarCheckedUrls = ["https://example.com/rejected.png"];
  const saved = await submit(profileForm.custom_id, { ...profile, personality: "Bold" });
  assert.match(saved.replies[0].content, /Saved your changes to Juuni/);
  assert.equal(documents[0].personality, "Bold");
  assert.equal(documents[0].speakingStyle, "Dry wit");
  assert.equal(documents[0].avatarCheckedUrls.length, 1);

  // A renamed character may match pictures that were rejected before.
  await submit(profileForm.custom_id, { ...profile, name: "Juno" });
  assert.equal(documents[0].name, "Juno");
  assert.deepEqual(documents[0].avatarCheckedUrls, []);
  assert.equal(documents.length, 1);
});

test("a blank name is refused and other users cannot list or edit a character", async () => {
  const id = String(documents[0]._id);
  const before = { ...documents[0] };
  const blank = await submit(`character:edit:profile:${id}`, { ...profile, name: "  " });
  assert.match(blank.replies[0].content, /enter a character name/);

  assert.ok(!buttons((await openMenu("stranger")).replies[0]).some(({ options }) => options));
  assert.equal((await pick(id, "stranger")).replies[0].embeds[0].toJSON().title, "Your characters");
  for (const action of ["edit", "memories", "delete", "search", "chat"]) {
    assert.match(JSON.stringify((await press(`menu:${action}:${id}`, "stranger")).replies[0]), /could not find/, action);
  }
  const pressed = await press(`character:edit:voice:${id}`, "stranger");
  assert.equal(pressed.modals.length, 0);
  assert.match(pressed.replies[0].content, /could not find/);
  const stolen = await submit(`character:edit:voice:${id}`, { speakingStyle: "x", greeting: "x" }, "stranger");
  assert.match(stolen.replies[0].content, /could not find/);
  assert.deepEqual(documents[0], before);
});

test("the menu command is registered with Discord", () => {
  assert.equal(menuCommand.toJSON().name, "menu");
});
