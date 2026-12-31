// Checks what the model is told. Whether a reply sounds right needs a real model.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { buildCharacterInput } = require("../src/ai/characterInput");

const rex = { name: "Rex", personality: "Loud, competitive, never shy", speakingStyle: "ALL CAPS when excited" };
const mira = { name: "Mira", personality: "Shy, bookish", speakingStyle: "Soft, careful sentences" };
const user = (content) => ({ role: "user", content });
const says = (content) => ({ role: "assistant", content });
const prompt = (character, history = [], message = "i lost my job", memories) =>
  buildCharacterInput(character, history, message, memories).systemInstruction;
const chatted = (count) => Array.from({ length: count }, (_, i) => [user(`message ${i}`), says(`reply ${i}`)]).flat();

test("two characters get different directions for the same message", () => {
  const [loud, shy] = [prompt(rex), prompt(mira)];
  assert.match(loud, /^You are Rex,/);
  assert.match(loud, /ALL CAPS when excited/);
  assert.doesNotMatch(loud, /Mira|careful sentences/);
  assert.match(shy, /^You are Mira,/);
  assert.match(shy, /Soft, careful sentences/);
  assert.deepEqual(
    buildCharacterInput(rex, [], "hi").messages, buildCharacterInput(mira, [], "hi").messages
  );
});

test("the profile stays in charge of the voice in long chats", () => {
  for (const history of [[], chatted(3), chatted(60)]) {
    const text = prompt(mira, history);
    assert.match(text, /Soft, careful sentences/);
    assert.match(text, /The profile decides how you talk/);
    assert.match(text, /Keep the same voice in every reply/);
    assert.ok(text.indexOf("Character profile:") < text.indexOf("How to text."));
    assert.match(text, /where the profile calls for a different style, follow the profile/);
  }
});

test("a guarded character opens up over time, and only if really guarded", () => {
  assert.match(prompt(mira), /still new/);
  assert.match(prompt(mira, chatted(8)), /growing familiarity/);
  assert.match(prompt(mira, chatted(30)), /know each other well/);
  // Denying a trait is not having it.
  for (const personality of ["Loud, never shy", "Not reserved at all", "Cheerful"]) {
    assert.doesNotMatch(prompt({ name: "Rex", personality }), /still new/, personality);
  }
  assert.match(prompt({ name: "Kai", personality: "Not mean, but blunt" }), /still new/);
});

test("a character without a description still gets one steady personality", () => {
  assert.match(prompt({ name: "Joker", franchise: "Persona 5" }), /canon personality/);
  assert.match(prompt({ name: "Bob" }), /one believable personality/);
  assert.doesNotMatch(prompt(rex), /wrote no description/);
});

test("recent openings are named so the next reply starts differently", () => {
  const history = [user("yo"), says("Haha okay so listen to this"), user("what"), says("Haha no way"), says("wild")];
  assert.match(prompt(rex, history), /latest replies began: \["Haha okay so listen","Haha no way"\]/);
  assert.doesNotMatch(prompt(rex), /latest replies began/);
});

test("questions are held back only after two replies in a row ended with one", () => {
  const held = /both ended with a question/;
  const asked = [user("hi"), says("hey"), says("how was work?"), user("fine"), says("just fine?")];
  assert.match(prompt(rex, asked), held);
  // The last message of a reply decides, not one in the middle.
  assert.doesNotMatch(prompt(rex, [...asked, says("ok ignore me")]), held);
  assert.doesNotMatch(prompt(rex, asked.slice(0, 3)), held);
});

test("assistant habits and unasked-for decoration are ruled out", () => {
  const text = prompt(rex);
  assert.match(text, /Never sound like an assistant/);
  assert.match(text, /slang, emojis, catchphrases, and \*actions\* or narration only if the profile/);
});

test("memories and requests for space still reach the character", () => {
  const memories = [{ text: "The user has a cat named Miso.", updatedAt: new Date("2026-12-01") }];
  const text = prompt(mira, [], "please give me some space", memories);
  assert.match(text, /cat named Miso/);
  assert.match(text, /acknowledge their request for space in character/);
});
