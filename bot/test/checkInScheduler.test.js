const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const policy = require("../src/ai/checkInPolicy");

const ALWAYS_OPEN = { timeZone: "UTC", quietStart: 0, quietEnd: 0 };

// Runs the real scheduler and policy against in-memory storage, Discord, and model stand-ins.
function setup({ settings = ALWAYS_OPEN, decide, conversation = {} } = {}) {
  const state = {
    _id: "c1", characterId: "ch1", ownerUserId: "u1", guildId: "g1", threadId: "t1",
    createdAt: new Date(), checkInStatus: "pending", nextCheckInAt: new Date(Date.now() - 1000),
    messages: [{ role: "user", content: "exam tomorrow", createdAt: new Date() }],
    ...conversation,
  };
  const sent = [];
  const decisions = [];
  const errors = [];
  const database = {
    getDueCheckIns: async () => (state.nextCheckInAt && state.nextCheckInAt <= new Date() ? [{ ...state }] : []),
    claimCheckIn: async (id, now) => {
      Object.assign(state, { checkInStatus: "sending", checkInAttemptedAt: now });
      return { ...state };
    },
    getUserSettings: async () => settings,
    getCharacterById: async () => ({ name: "Juuni", personality: "Friendly" }),
    getConversationByThread: async () => ({ ...state }),
    deferCheckIn: async (id, attemptedAt, { nextCheckInAt, decisionCount, plan }) => {
      Object.assign(state, { checkInStatus: "pending", nextCheckInAt });
      if (decisionCount !== undefined) state.checkInDecisionCount = decisionCount;
      if (plan !== undefined) state.checkInPlan = plan;
    },
    recordCheckInDelivery: async (id, content, messageId, { followUpAt, unansweredCount, decisionCount }) => {
      Object.assign(state, {
        checkInStatus: "sent", nextCheckInAt: followUpAt,
        checkInUnansweredCount: unansweredCount, checkInDecisionCount: decisionCount,
      });
    },
    markCheckInFailure: async (id, { uncertain, retryAt, decisionCount }) => {
      Object.assign(state, {
        checkInStatus: uncertain ? "uncertain" : "failed", nextCheckInAt: retryAt,
        checkInDecisionCount: decisionCount,
      });
    },
  };
  const context = {
    module: { exports: {} }, Date, setInterval,
    console: { error: (...args) => errors.push(args) },
    require(name) {
      if (name === "discord.js") return { ChannelType: { PrivateThread: 12 } };
      if (name === "../database/characters") return database;
      if (name === "../ai/checkInPolicy") return policy;
      if (name === "../ai/characterAvatar") return { DEFAULT_AVATAR_URL: "avatar" };
      if (name === "./characterWebhooks") return {
        sendCharacterMessage: async (thread, message) => { sent.push(message.content); return { id: "m1" }; },
      };
      if (name === "../ai/gemini") return {
        decideCheckIn: async (character, history, options) => {
          decisions.push(options);
          return decide(state, decisions.length);
        },
      };
      throw new Error(`Unexpected import: ${name}`);
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../src/discord/checkIns.js"), "utf8"), context);
  const thread = { type: 12, archived: false, members: { add: async () => {} } };
  const client = { guilds: { fetch: async () => ({ channels: { fetch: async () => thread } }) } };
  return {
    state, sent, decisions, errors,
    run: () => context.module.exports.processDueCheckIns(client),
    makeDue: () => { state.nextCheckInAt = new Date(Date.now() - 1000); },
  };
}

test("waiting keeps the chosen time and hands the plan to the next decision", async () => {
  const bot = setup({ decide: (state, call) => call === 1
    ? { action: "wait", waitMinutes: 600, plan: "Ask how the exam went" }
    : { action: "send", message: "So, how was the exam?" } });
  await bot.run();
  assert.equal(bot.sent.length, 0);
  assert.ok(Math.abs(bot.state.nextCheckInAt - Date.now() - 600 * 60000) < 5000);
  bot.makeDue();
  await bot.run();
  assert.equal(bot.decisions[1].plan, "Ask how the exam went");
  assert.deepEqual(bot.sent, ["So, how was the exam?"]);
  assert.equal(bot.state.checkInDecisionCount, 2);
});

test("a character stops after two unanswered messages", async () => {
  const bot = setup({ decide: (state, call) => ({ action: "send", message: `Message ${call}` }) });
  await bot.run();
  assert.ok(bot.state.nextCheckInAt - Date.now() > 11 * 3600000);
  bot.makeDue();
  await bot.run();
  assert.equal(bot.sent.length, 2);
  assert.equal(bot.decisions[1].unansweredCount, 1);
  assert.equal(bot.state.nextCheckInAt, null);
});

test("a silent user costs at most six decisions", async () => {
  const bot = setup({ decide: () => ({ action: "wait", waitMinutes: 60, plan: "" }) });
  for (let i = 0; i < 10 && bot.state.nextCheckInAt; i++) {
    bot.makeDue();
    await bot.run();
  }
  assert.equal(bot.decisions.length, 6);
  assert.equal(bot.state.nextCheckInAt, null);
});

test("quiet hours postpone without calling the model or using up a decision", async () => {
  const hour = new Date().getUTCHours();
  const settings = { timeZone: "UTC", quietStart: hour, quietEnd: (hour + 3) % 24 };
  const createdAt = new Date(Date.now() - 20 * 60000);
  const bot = setup({ settings, conversation: { messages: [{ role: "user", content: "hi", createdAt }] } });
  await bot.run();
  assert.equal(bot.decisions.length, 0);
  assert.ok(bot.state.nextCheckInAt > new Date());
  assert.equal(bot.state.checkInDecisionCount, undefined);
});

test("a chat that paused minutes ago continues even in quiet hours", async () => {
  const hour = new Date().getUTCHours();
  const bot = setup({
    settings: { timeZone: "UTC", quietStart: hour, quietEnd: (hour + 3) % 24 },
    decide: () => ({ action: "send", message: "Oh, and another thing" }),
  });
  await bot.run();
  assert.deepEqual(bot.sent, ["Oh, and another thing"]);
  assert.ok(bot.state.nextCheckInAt - Date.now() > 11 * 3600000);
});

test("turned-off check-ins and stop decisions leave nothing scheduled", async () => {
  const off = setup({ settings: { ...ALWAYS_OPEN, checkInsEnabled: false } });
  await off.run();
  assert.equal(off.decisions.length, 0);
  assert.equal(off.state.nextCheckInAt, null);
  const stopped = setup({ decide: () => ({ action: "stop" }) });
  await stopped.run();
  assert.equal(stopped.sent.length, 0);
  assert.equal(stopped.state.nextCheckInAt, null);
});

test("a reply or switch-off while the model is deciding cancels the message", async () => {
  for (const change of [{ nextCheckInAt: null }, { checkInStatus: "pending" }]) {
    const bot = setup({ decide: (state) => {
      Object.assign(state, change);
      return { action: "send", message: "Too late" };
    } });
    await bot.run();
    assert.equal(bot.sent.length, 0);
  }
});

test("failures count toward the limit and are retried later", async () => {
  const bot = setup({ decide: () => { throw new Error("Service unavailable"); } });
  await bot.run();
  assert.equal(bot.state.checkInStatus, "failed");
  assert.equal(bot.state.checkInDecisionCount, 1);
  assert.ok(bot.state.nextCheckInAt > new Date());
  assert.equal(bot.errors[0][1].reason, "Service unavailable");
  assert.ok(bot.state.nextCheckInAt - Date.now() <= 5 * 60000);

  const createdAt = new Date(Date.now() - 20 * 60000);
  const later = setup({
    decide: () => { throw new Error("Service unavailable"); },
    conversation: { messages: [{ role: "user", content: "hi", createdAt }] },
  });
  await later.run();
  assert.ok(later.state.nextCheckInAt - Date.now() > 55 * 60000);
});
