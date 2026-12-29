const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function setup(answers) {
  const calls = [];
  const context = {
    module: { exports: {} },
    process: { env: { GEMINI_API_KEY: "test" } },
    require(name) {
      if (name === "node:crypto") return { randomInt: () => 0 };
      if (name === "@google/genai") return { GoogleGenAI: class {} };
      if (name === "./checkInPolicy") return require("../src/ai/checkInPolicy");
      if (name === "./model") return require("../src/ai/model");
      if (name === "../limits/requestLimits") return {
        async generateWithLimit(client, params) {
          calls.push(params);
          const answer = answers.shift();
          if (answer instanceof Error) throw answer;
          return { output_text: answer };
        },
      };
      throw new Error(`Unexpected import: ${name}`);
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../src/ai/gemini.js"), "utf8"), context);
  return { ...context.module.exports, calls };
}

const character = { name: "Juuni", personality: "Curious and friendly" };
const previous = "Hey, how has your day been going?";
const fresh = "If you could visit any planet, which one would you pick?";
const send = message => JSON.stringify({ action: "send", message });
const plain = value => JSON.parse(JSON.stringify(value));

test("the decision sees the conversation, timing, plan, and local time", async () => {
  const bot = setup([JSON.stringify({ action: "wait", wait_minutes: 600, plan: "Ask how the exam went" })]);
  const now = new Date("2026-12-10T21:00:00Z");
  const decision = await bot.decideCheckIn(character, [
    { role: "user", content: "Big chemistry exam tomorrow morning", createdAt: new Date("2026-12-10T19:00:00Z") },
  ], { now, timeZone: "Europe/Paris", plan: "Wish them luck", unansweredCount: 1 });
  assert.deepEqual(plain(decision), { action: "wait", waitMinutes: 600, plan: "Ask how the exam went" });
  const input = JSON.parse(bot.calls[0].input);
  assert.match(input.user_local_time, /Thursday.*10 December 2026.*22:00/);
  assert.equal(input.last_user_message, "2 h ago");
  assert.equal(input.unanswered_check_ins, 1);
  assert.equal(input.your_earlier_plan, "Wish them luck");
  assert.deepEqual(input.conversation, [{ role: "user", sent: "2 h ago", content: "Big chemistry exam tomorrow morning" }]);
  assert.equal(input.character.personality, character.personality);
  assert.equal(bot.calls.length, 1);
});

test("only a chat that just paused is continued without another reason", async () => {
  const now = new Date("2026-12-10T21:00:00Z");
  const instructions = async (minutesAgo, options) => {
    const bot = setup([send(fresh)]);
    const createdAt = new Date(now - minutesAgo * 60000);
    await bot.decideCheckIn(character, [{ role: "user", content: "right?", createdAt }], { now, ...options });
    return bot.calls[0].system_instruction;
  };
  assert.match(await instructions(5), /keep the chat going/);
  for (const later of [await instructions(60), await instructions(5, { unansweredCount: 1 })]) {
    assert.doesNotMatch(later, /keep the chat going/);
    assert.match(later, /wait longer/);
  }
});

test("an unknown time zone is stated instead of guessed", async () => {
  const bot = setup(['```json\n{"action":"stop"}\n```']);
  assert.deepEqual(plain(await bot.decideCheckIn(character, [])), { action: "stop" });
  assert.match(JSON.parse(bot.calls[0].input).user_local_time, /^unknown/);
});

test("separate check-in memory prevents repeats after chat history moves on", async () => {
  const bot = setup([send(previous), send(fresh)]);
  const history = Array.from({ length: 30 }, (_, i) => ({ role: "user", content: `New conversation ${i}` }));
  const decision = await bot.decideCheckIn(character, history, { recentCheckIns: [{ content: previous }] });
  assert.equal(decision.message, fresh);
  assert.equal(bot.calls.length, 2);
  assert.deepEqual(JSON.parse(bot.calls[0].input).earlier_messages_not_to_repeat, [previous]);
  assert.deepEqual(JSON.parse(bot.calls[1].input).rejected_duplicate_drafts, [previous]);
});

test("case, punctuation, and small wording changes are rejected after one retry", async () => {
  const bot = setup([send("HEY! HOW HAS YOUR DAY BEEN GOING..."), send("Hey, how has your day been going today?"), send(fresh)]);
  await assert.rejects(bot.decideCheckIn(character, [], { recentCheckIns: [{ content: previous }] }), /duplicate character check-in/);
  assert.equal(bot.calls.length, 2);
});

test("older conversations without separate memory avoid recent assistant replies", async () => {
  const bot = setup([send(previous), send(fresh)]);
  assert.equal((await bot.decideCheckIn(character, [{ role: "assistant", content: previous }])).message, fresh);
});

test("service failures and unusable answers reach the scheduler instead of sending a fallback", async () => {
  for (const [answer, expected] of [
    [new Error("Service unavailable"), /Service unavailable/],
    ["Hey there!", /readable check-in decision/],
    ["null", /unknown check-in action/],
    [send(" "), /did not return a character check-in/],
    [send("x".repeat(501)), /over 500 characters/],
    [JSON.stringify({ action: "wait" }), /without a usable time/],
  ]) {
    const bot = setup([answer]);
    await assert.rejects(bot.decideCheckIn(character, []), expected);
    assert.equal(bot.calls.length, 1);
  }
});
