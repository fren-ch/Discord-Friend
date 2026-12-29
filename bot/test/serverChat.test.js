const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ChannelType, PermissionsBitField, WebhookType } = require("discord.js");
const { installFakeMongo } = require("../test-support/fakeMongo");

const { collection } = installFakeMongo();
const database = require("../src/database/characters");
const { handleMenuComponent } = require("../src/interactions/menu");

const sent = [];
const threads = new Map();
const client = { user: { id: "bot" } };
const user = { id: "u1" };
const guild = { id: "g1", members: { me: {} }, channels: {
  async fetch(id) {
    const found = id === "parent" ? channel : threads.get(id);
    if (!found) throw Object.assign(new Error("Unknown Channel"), { code: 10003 });
    return found;
  },
} };
let allowed = new PermissionsBitField(PermissionsBitField.All);
const channel = {
  id: "parent", type: ChannelType.GuildText, client, guild,
  isThread: () => false, permissionsFor: () => allowed,
  fetchWebhooks: async () => [],
  createWebhook: async () => ({ type: WebhookType.Incoming, send: async m => { sent.push(m); return { id: "m1" }; } }),
  threads: { async create(options) {
    const id = `t${threads.size + 1}`;
    const thread = {
      ...options, id, client, guild, parentId: "parent", parent: channel, added: [],
      isDMBased: () => false, isThread: () => true,
      members: { add: async member => thread.added.push(member) },
      delete: async () => threads.delete(id),
    };
    threads.set(id, thread);
    return thread;
  } },
};

async function press(customId, extra = {}) {
  const replies = [];
  await handleMenuComponent({
    customId, user, client, guild, guildId: "g1", channel, inGuild: () => true,
    deferReply: async () => {}, deferUpdate: async () => {},
    editReply: async reply => { replies.push(reply); }, ...extra,
  });
  return replies.at(-1);
}
let id;

test("Chat opens a private thread where the character is the sender", async () => {
  await database.connectToDatabase();
  id = String((await database.saveCharacter({
    ownerUserId: "u1", name: "Hitori", greeting: "h-hi", avatarUrl: "https://example.com/h.png",
  }))._id);
  const view = await press("menu:pick", { values: [id] });
  const labels = view.components.flatMap(row => row.toJSON().components.map(button => button.label));
  assert.ok(labels.includes("Chat") && labels.includes("Chat in DMs"));

  const reply = await press(`menu:chat:${id}`);
  assert.match(reply.content, /<#t1>[\s\S]*admins/);
  const thread = threads.get("t1");
  assert.equal(thread.type, ChannelType.PrivateThread);
  assert.equal(thread.invitable, false);
  assert.deepEqual(thread.added, ["u1"]);
  assert.deepEqual([sent[0].username, sent[0].content, sent[0].threadId], ["Hitori", "h-hi", "t1"]);
});

test("opening it again reuses the thread and brings over newer direct messages", async () => {
  const character = await database.getCharacterById(id, "u1");
  await database.createConversation({
    threadId: `dm:u1:${id}`, guildId: "dm", ownerUserId: "u1", characterId: character._id,
    greeting: null, nextCheckInAt: new Date(),
    history: [{ role: "user", content: "said in DMs", createdAt: new Date(Date.now() + 1000) }],
  });
  for (let i = 0; i < 2; i++) assert.match((await press(`menu:chat:${id}`)).content, /Continue your chat/);
  assert.equal(threads.size, 1);
  assert.equal(sent.length, 1);
  const saved = await database.getConversationByThread("t1", "u1");
  assert.deepEqual(saved.messages.map(({ content }) => content), ["h-hi", "said in DMs"]);
  // Only one of the two copies may write first.
  assert.equal((await database.getConversationByThread(`dm:u1:${id}`, "u1")).nextCheckInAt, null);
});

test("a deleted thread is replaced without losing the conversation", async () => {
  threads.get("t1").delete();
  threads.set("other", {});
  assert.match((await press(`menu:chat:${id}`)).content, /<#t2>/);
  const saved = await database.getConversationByThread("t2", "u1");
  assert.equal(saved.messages.length, 2);
  assert.equal(await database.getConversationByThread("t1", "u1"), null);
});

test("missing permissions are named and nothing is created", async () => {
  threads.clear();
  allowed = new PermissionsBitField(["ViewChannel", "CreatePrivateThreads", "SendMessagesInThreads"]);
  assert.match(await press(`menu:chat:${id}`), /missing permissions in <#parent>: Manage Webhooks\./);
  assert.equal(threads.size, 0);
  assert.equal((await collection("conversations").find({ guildId: "g1" }).toArray()).length, 1);
});
