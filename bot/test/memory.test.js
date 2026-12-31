const { before, beforeEach, test } = require("node:test");
const assert = require("node:assert/strict");
const { ObjectId } = require("mongodb");
const { installFakeMongo } = require("../test-support/fakeMongo");

installFakeMongo();
process.env.GEMINI_API_KEY = "test";

// Stand in for Gemini. Each test decides how it answers.
const requestLimits = require("../src/limits/requestLimits");
let answer;
const calls = [];
requestLimits.generateWithLimit = async (client, params) => {
  calls.push(params);
  return { output_text: await answer(params) };
};
const isExtraction = (params) => params.system_instruction.includes("long-term memory");

const database = require("../src/database/characters");
const { applyMemoryChanges, getMemories, deleteAllMemories, deleteMemories, MAX_MEMORIES } =
  require("../src/database/memories");
const { recallMemories, updateMemories } = require("../src/memory/longTermMemory");
const { buildCharacterInput } = require("../src/ai/characterInput");
const { generateCharacterReply } = require("../src/ai/gemini");
const { getMemoryBatch, selectRelevantMemories } = require("../src/ai/memorySelection");
const { handleMemories, handleMemoryComponent } = require("../src/interactions/memories");

const OWNER = "user-1";
let clock = Date.now() - 86400000;
let nextThread = 0;

before(() => database.connectToDatabase());
beforeEach(() => {
  calls.length = 0;
  answer = () => '{"add":[],"update":[],"remove":[]}';
});

async function startChat(character, ownerUserId = OWNER) {
  character ||= await database.saveCharacter({ ownerUserId, name: "Juuni", personality: "Curious" });
  const threadId = `thread-${nextThread++}`;
  await database.createConversation({
    threadId, guildId: threadId, ownerUserId, characterId: character._id, greeting: "Hi", nextCheckInAt: null,
  });
  const load = () => database.getConversationByThread(threadId, ownerUserId);
  return {
    character, threadId, load,
    facts: async () => (await getMemories(ownerUserId, character._id)).map((memory) => memory.text),
    // The same steps the bot takes for each message.
    async say(content) {
      const conversation = await load();
      const input = buildCharacterInput(
        character, conversation.messages, content, await recallMemories(conversation, content)
      );
      const replies = await generateCharacterReply(input);
      await database.saveConversationExchange({
        conversationId: conversation._id, ownerUserId, userMessage: content,
        assistantReplies: replies, userCreatedAt: new Date(clock += 1000),
      });
      await updateMemories(threadId, ownerUserId);
      return { input, replies };
    },
  };
}

const change = (changes) => JSON.stringify({ add: [], update: [], remove: [], ...changes });
async function learn(chat, ...texts) {
  answer = (params) => isExtraction(params)
    ? change({ add: texts.map((text) => ({ text, core: false })) }) : "Got it";
  await chat.say("Please remember this");
}

test("a fact older than the last 20 messages shapes a reply", async () => {
  const chat = await startChat();
  answer = (params) => {
    if (isExtraction(params)) {
      const { newMessages } = JSON.parse(params.input);
      return change({ add: newMessages.some((m) => m.content.includes("Miso"))
        ? [{ text: "The user has a cat named Miso.", core: false }] : [] });
    }
    const known = params.system_instruction + params.input;
    return known.includes("Miso") ? "How is Miso?" : "Do you have any pets?";
  };
  await chat.say("I just got back from the vet with my cat Miso");
  answer = ((earlier) => (params) => isExtraction(params) ? earlier(params) : "Mm")(answer);
  for (let i = 0; i < 20; i++) await chat.say(`Something else ${i}`);

  answer = (params) => isExtraction(params) ? change({})
    : params.system_instruction.includes("Miso") ? "How is Miso?" : "Do you have any pets?";
  const { input, replies } = await chat.say("Guess who knocked over my plant");

  assert.equal(input.messages.length, 21);
  assert.ok(!JSON.stringify(input.messages).includes("Miso"));
  assert.deepEqual(replies, ["How is Miso?"]);
});

test("every message is read for facts exactly once, before it leaves the reply window", async () => {
  const chat = await startChat();
  const read = [];
  answer = (params) => {
    if (!isExtraction(params)) return "One\n[[FOLLOW_UP]]\nTwo";
    read.push(...JSON.parse(params.input).newMessages.filter((m) => m.role === "user").map((m) => m.content));
    return change({});
  };
  for (let i = 0; i < 40; i++) {
    await chat.say(`Message ${i}`);
    const visible = (await chat.load()).messages.slice(-20).map((m) => m.content);
    for (let j = 0; j <= i; j++) {
      assert.ok(read.includes(`Message ${j}`) || visible.includes(`Message ${j}`));
    }
  }
  assert.equal(new Set(read).size, read.length);
  assert.ok(calls.filter(isExtraction).length <= 14);
});

test("facts are updated and removed instead of piling up", async () => {
  const chat = await startChat();
  await learn(chat, "The user works as a chef.", "The user lives in Lyon.");
  answer = (params) => {
    if (!isExtraction(params)) return "Oh nice";
    const { savedFacts } = JSON.parse(params.input);
    const id = (word) => savedFacts.find((fact) => fact.text.includes(word)).id;
    return change({
      update: [{ id: id("chef"), text: "The user works as a nurse.", core: false }],
      remove: [id("Lyon")],
      add: [{ text: "the user works as a NURSE" }],
    });
  };
  await chat.say("Remember I'm a nurse now, and I left Lyon");
  assert.deepEqual(await chat.facts(), ["The user works as a nurse."]);
});

test("characters and users never see each other's memories", async () => {
  const chat = await startChat();
  const otherCharacter = await startChat();
  const otherUser = await startChat(undefined, "user-2");
  await learn(chat, "The user is afraid of moths.");
  assert.deepEqual(await chat.facts(), ["The user is afraid of moths."]);
  assert.deepEqual(await otherCharacter.facts(), []);
  assert.deepEqual(await otherUser.facts(), []);
  assert.ok(!(await otherCharacter.say("Hi")).input.systemInstruction.includes("moths"));
});

test("one character keeps the same memories across servers", async () => {
  const chat = await startChat();
  const elsewhere = await startChat(chat.character);
  await learn(chat, "The user plays the cello.");
  assert.match((await elsewhere.say("Hi")).input.systemInstruction, /plays the cello/);
});

test("a deleted fact is not learned again from earlier messages", async () => {
  const chat = await startChat();
  await learn(chat, "The user has a twin.");
  answer = () => "Mm";
  await chat.say("My twin says hi");
  const [memory] = await getMemories(OWNER, chat.character._id);
  assert.equal(await deleteMemories(OWNER, chat.character._id, [memory._id.toString()]), 1);

  let read;
  answer = (params) => {
    if (isExtraction(params)) read = params.input;
    return isExtraction(params) ? change({}) : "Mm";
  };
  await new Promise((resolve) => setTimeout(resolve, 5));
  clock = Date.now();
  await chat.say("Remember I like tea");
  assert.ok(read.includes("tea"));
  assert.ok(!read.includes("twin"));
});

test("deleting memories while messages are being read discards what was read", async () => {
  const chat = await startChat();
  answer = async (params) => {
    if (!isExtraction(params)) return "Okay";
    await deleteAllMemories(OWNER, chat.character._id);
    return change({ add: [{ text: "The user has a secret." }] });
  };
  await chat.say("Remember my secret");
  assert.deepEqual(await chat.facts(), []);
});

test("failed updates retry, and unusable answers eventually stop blocking", async () => {
  const chat = await startChat();
  let failure = () => { throw new Error("Service unavailable"); };
  answer = (params) => isExtraction(params) ? failure() : "Okay";
  await chat.say("Remember I like tea");
  assert.equal((await chat.load()).memoryReadThrough, undefined);

  failure = () => "Sorry, I can't do that";
  await chat.say("One");
  await chat.say("Two");
  assert.equal((await chat.load()).memoryReadThrough, undefined);
  await chat.say("Three");
  assert.ok((await chat.load()).memoryReadThrough);
});

test("unknown ids and overlong or malformed facts are ignored", async () => {
  const chat = await startChat();
  await learn(chat, "The user likes rain.");
  answer = (params) => isExtraction(params) ? "```json\n" + JSON.stringify({
    add: [{ text: "x".repeat(201) }, { text: 5 }, null, { text: "The user likes snow." }],
    update: [{ id: 99, text: "Nope" }, { id: 1 }], remove: [0, 42, "x"],
  }) + "\n```" : "Okay";
  await chat.say("Remember I like snow");
  assert.deepEqual((await chat.facts()).sort(), ["The user likes rain.", "The user likes snow."]);
});

test("the oldest ordinary facts make room at the limit, and core facts stay", async () => {
  const chat = await startChat();
  let readThrough = 1;
  const add = async (facts) => applyMemoryChanges(
    await chat.load(), new Date(readThrough++), { add: facts, update: [], remove: [] });
  await add([{ text: "The user's name is Ana.", core: true }]);
  await add([{ text: "Oldest", core: false }]);
  await new Promise((resolve) => setTimeout(resolve, 5));
  await add(Array.from({ length: MAX_MEMORIES - 1 }, (_, i) => ({ text: `Fact ${i}`, core: false })));
  const facts = await chat.facts();
  assert.equal(facts.length, MAX_MEMORIES);
  assert.ok(facts.includes("The user's name is Ana."));
  assert.ok(!facts.includes("Oldest"));
});

test("with many facts, the ones related to the message are chosen first", () => {
  const memories = Array.from({ length: 60 }, (_, i) => ({
    text: `The user mentioned topic${i}`, core: false, updatedAt: new Date(i + 10),
  }));
  memories.push({ text: "The user plays the guitar", core: false, updatedAt: new Date(1) });
  memories.push({ text: "Has a peanut allergy", core: true, updatedAt: new Date(0) });
  const chosen = selectRelevantMemories(memories, [], "I bought new guitars today").map((m) => m.text);
  assert.equal(chosen.length, 40);
  assert.equal(chosen[0], "The user plays the guitar");
  assert.equal(chosen[1], "Has a peanut allergy");
});

test("replies saved with a later time do not hide queued user messages", () => {
  const messages = [
    { role: "user", content: "first", createdAt: new Date(1000) },
    { role: "assistant", content: "reply", createdAt: new Date(9000) },
    { role: "user", content: "please remember this", createdAt: new Date(2000) },
  ];
  const batch = getMemoryBatch(messages, new Date(1000));
  assert.deepEqual(batch.messages.map((m) => m.content), ["reply", "please remember this"]);
  assert.equal(getMemoryBatch(messages, new Date(2000)), null);
});

test("deleting a character deletes its memories", async () => {
  const chat = await startChat();
  await learn(chat, "The user likes tea.");
  await database.deleteCharacterAndConversations(String(chat.character._id), OWNER);
  assert.deepEqual(await chat.facts(), []);
});

function fakeInteraction(fields) {
  const edits = [];
  return {
    edits, user: { id: OWNER },
    async deferReply() {}, async deferUpdate() {},
    async editReply(message) { edits.push(JSON.parse(JSON.stringify(message))); },
    ...fields,
  };
}

test("users can page through, delete, and clear memories", async () => {
  const chat = await startChat();
  const id = String(chat.character._id);
  await learn(chat, ...Array.from({ length: 10 }, (_, i) => `The user likes *thing* ${i}.`));
  // Newer facts are listed first, so the two saves need different times.
  await new Promise((resolve) => setTimeout(resolve, 5));
  await learn(chat, "The user has a dog.");

  const command = fakeInteraction({});
  await handleMemories(command, id);
  const [menu] = command.edits[0].components[0].components;
  assert.equal(menu.options.length, 10);
  assert.match(command.edits[0].embeds[0].description, /\\\*thing\\\*/);
  const next = command.edits[0].components[1].components.find((b) => b.label === "Next");

  const page = fakeInteraction({ customId: next.custom_id });
  await handleMemoryComponent(page);
  assert.match(page.edits[0].embeds[0].footer.text, /Page 2 of 2/);

  const dog = menu.options.find((option) => option.label.includes("dog"));
  const forget = fakeInteraction({ customId: menu.custom_id, values: [dog.value] });
  await handleMemoryComponent(forget);
  assert.match(forget.edits[0].content, /Deleted 1 memory/);
  assert.ok(!(await chat.facts()).includes("The user has a dog."));

  const stranger = fakeInteraction({
    customId: `character:memory:clearconfirm:${id}`, user: { id: "user-2" },
  });
  await handleMemoryComponent(stranger);
  assert.match(stranger.edits[0].content, /could not find/);
  assert.equal((await chat.facts()).length, 10);

  const ask = fakeInteraction({ customId: `character:memory:clear:${id}` });
  await handleMemoryComponent(ask);
  assert.equal((await chat.facts()).length, 10);
  const confirm = fakeInteraction({ customId: ask.edits[0].components[0].components[0].custom_id });
  await handleMemoryComponent(confirm);
  assert.deepEqual(await chat.facts(), []);
  assert.match(confirm.edits[0].embeds[0].description, /Nothing yet/);
  assert.deepEqual(confirm.edits[0].components[0].components.map((b) => b.label), ["Back"]);
});

test("a full page of the longest memories fits Discord's limits", async () => {
  const chat = await startChat();
  await learn(chat, ...Array.from({ length: 10 }, (_, i) => `${i}${"*".repeat(199)}`));
  const command = fakeInteraction({});
  await handleMemories(command, String(chat.character._id));
  assert.ok(command.edits[0].embeds[0].description.length <= 4096);
  assert.ok(ObjectId.isValid(command.edits[0].components[0].components[0].options[0].value));
});
