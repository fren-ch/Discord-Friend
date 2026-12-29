// Drives the real bot through direct messages, with Discord, MongoDB and Gemini faked.
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { EventEmitter } = require("node:events");
const discord = require("discord.js");
const sharp = require("sharp");
const { installFakeMongo } = require("../test-support/fakeMongo");

const { collection } = installFakeMongo();
let client;
const prompts = [];
let answer = "yeah\n[[FOLLOW_UP]]\nwhat about you?";
const fakes = {
  "discord.js": { ...discord, Client: class extends EventEmitter {
    constructor() { super(); client = this; }
    async login() {}
  } },
  "@google/genai": { GoogleGenAI: class {
    interactions = { create: async (params) => {
      if (/Locate the main subject's face/.test(params.system_instruction)) {
        return { output_text: '{"face_box":[100,100,500,500]}' };
      }
      prompts.push(params);
      return { output_text: answer };
    } };
  } },
};
const load = Module._load;
Module._load = (name, ...rest) => fakes[name] || load(name, ...rest);
process.env.GEMINI_API_KEY = "test";
process.env.CHAT_PROVIDER = "gemini";
console.log = () => {};
require("../src/index.js");
Module._load = load;
const database = require("../src/database/characters");
const { processDueCheckIns } = require("../src/discord/checkIns");

const realTimeout = global.setTimeout;
global.setTimeout = (run, ms, ...rest) => realTimeout(run, Math.min(ms, 5), ...rest);
const realFetch = global.fetch;
let picture;
global.fetch = async () => new Response(picture);
after(() => { global.setTimeout = realTimeout; global.fetch = realFetch; });

const sent = [];
const emojis = [];
const channel = {
  id: "dm-channel", isDMBased: () => true, isThread: () => false,
  sendTyping: async () => {},
  send: async (message) => { sent.push(message); return { id: `m${sent.length}` }; },
};
client.application = { emojis: {
  create: async () => {
    const id = String(emojis.push("emoji"));
    return { id, animated: false, imageURL: () => `https://cdn.discordapp.com/emojis/${id}.png` };
  },
  delete: async () => {},
} };
client.users = { createDM: async () => channel };
const user = { id: "u1", bot: false, createDM: async () => channel };

const emit = (event, value) => client.listeners(event)[0](value);
async function press(customId) {
  const replies = [];
  await emit(discord.Events.InteractionCreate, {
    customId, user, client, deferred: false, replied: false,
    inGuild: () => false, isRepliable: () => true, isMessageComponent: () => true,
    isButton: () => true, isStringSelectMenu: () => false,
    isChatInputCommand: () => false, isModalSubmit: () => false,
    deferReply: async () => {}, deferUpdate: async () => {}, deleteReply: async () => {},
    editReply: async (reply) => { replies.push(reply); },
  });
  return replies;
}
let clock = 0;
const say = (content) => emit(discord.Events.MessageCreate, {
  id: String(++clock), content, author: user, channel, inGuild: () => false,
  createdAt: new Date(), createdTimestamp: clock,
});
const add = async (name, extra) => String((await database.saveCharacter({
  ownerUserId: "u1", name, personality: "Shy", greeting: `Hi from ${name}`, ...extra,
}))._id);
const saved = (id) => database.getConversationByThread(`dm:u1:${id}`, "u1");

let hitori;
let juuni;

test("without an open chat, a direct message brings up the menu", async () => {
  await database.connectToDatabase();
  await say("hello?");
  assert.equal(sent.pop().embeds[0].toJSON().title, "Your characters");
  assert.equal(prompts.length, 0);
});

test("a chat from a server continues in direct messages with the character's picture", async () => {
  picture = await sharp({ create: { width: 50, height: 50, channels: 3, background: "pink" } }).png().toBuffer();
  hitori = await add("Hitori_Gotoh", { avatarUrl: "https://imgs.search.brave.com/hitori" });
  const character = await database.getCharacterById(hitori, "u1");
  await database.createConversation({
    threadId: "thread", guildId: "server", ownerUserId: "u1", characterId: character._id,
    greeting: "x", nextCheckInAt: new Date(),
    history: [{ role: "user", content: "stfu by sidenerds", createdAt: new Date() }],
  });

  await press(`menu:chat:${hitori}`);
  assert.equal(sent.length, 1);
  assert.match(sent.pop().content, /now chatting with \*\*Hitori\\_Gotoh\*\*.*earlier chat/);
  // Only one of the two copies of the chat may write first.
  assert.equal((await database.getConversationByThread("thread", "u1")).nextCheckInAt, null);
  assert.ok((await saved(hitori)).nextCheckInAt);

  await Promise.all([say("so"), say("did you listen?")]);
  assert.deepEqual(sent.splice(0).map(({ content }) => content),
    ["<:avatar:1> **Hitori\\_Gotoh**\nyeah", "what about you?"]);
  assert.match(prompts[0].input, /stfu by sidenerds/);
  assert.match(prompts[0].input, /so\\ndid you listen\?/);
  // The name and picture are only for display.
  assert.deepEqual((await saved(hitori)).messages.slice(-3).map(({ content }) => content),
    ["so\ndid you listen?", "yeah", "what about you?"]);
});

test("switching characters greets once and keeps each conversation separate", async () => {
  juuni = await add("Juuni");
  await press(`menu:chat:${juuni}`);
  assert.deepEqual(sent.splice(0).map(({ content }) => content).slice(1), ["**Juuni**\nHi from Juuni"]);
  assert.equal((await saved(hitori)).nextCheckInAt, null);

  await say("hey juuni");
  assert.match(sent.splice(0)[0].content, /^\*\*Juuni\*\*/);
  assert.doesNotMatch(prompts.at(-1).input, /sidenerds/);

  await press(`menu:chat:${hitori}`);
  await press(`menu:chat:${juuni}`);
  assert.equal(sent.splice(0).filter(({ content }) => /Hi from/.test(content)).length, 0);
});

test("a character writes first in direct messages", async () => {
  const conversations = collection("conversations");
  const { _id } = await saved(juuni);
  const now = new Date();
  await conversations.updateOne({ _id }, {
    $set: { nextCheckInAt: now, checkInAttemptedAt: now, checkInStatus: "sending" },
  });
  // Date ranges are beyond the stand-in, so hand over the due chat directly.
  const { find, findOneAndUpdate } = conversations;
  const due = await saved(juuni);
  conversations.find = () => ({ sort: () => ({ limit: () => ({ toArray: async () => [due] }) }) });
  conversations.findOneAndUpdate = async () => due;
  answer = JSON.stringify({ action: "send", message: "look at this moon" });
  try {
    await processDueCheckIns(client);
  } finally {
    Object.assign(conversations, { find, findOneAndUpdate });
  }
  assert.deepEqual(sent.splice(0).map(({ content }) => content), ["**Juuni**\nlook at this moon"]);
  assert.equal((await saved(juuni)).messages.at(-1).content, "look at this moon");
});

test("closed direct messages are explained, and deleting ends the chat", async () => {
  const { send } = channel;
  channel.send = async () => { throw Object.assign(new Error("Cannot send"), { code: 50007 }); };
  const [reply] = await press(`menu:chat:${hitori}`);
  assert.match(reply, /Allow direct messages/);
  channel.send = send;

  await press(`character:delete:confirm:${juuni}`);
  assert.equal(await saved(juuni), null);
  await say("still there?");
  assert.equal(sent.pop().embeds[0].toJSON().title, "Your characters");
});
