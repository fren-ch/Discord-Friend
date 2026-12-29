const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const IMG = "https://imgs.search.brave.com/";
const JOKER = '{"name":"Joker","work":"Persona 5"}';
const character = { name: "Jokr", franchise: "Persona 5" };

// Each search returns its own images unless `results` supplies them.
function setup(answers, results) {
  const calls = [];
  const searches = [];
  const thumbnails = [];
  const context = {
    module: { exports: {} },
    require(name) {
      if (name === "@google/genai") return { GoogleGenAI: class {} };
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
    process: { env: { GEMINI_API_KEY: "test", BRAVE_SEARCH_API_KEY: "test" } },
    console: { log() {}, warn() {}, info() {} },
    setTimeout: run => setImmediate(run),
    URL, URLSearchParams, AbortSignal, Buffer,
    async fetch(url) {
      if (new URL(url).hostname === "api.search.brave.com") {
        searches.push(new URL(url));
        return { ok: true, async json() {
          const search = searches.length;
          return { results: results || Array.from({ length: 50 }, (_, i) => ({
            thumbnail: { src: `${IMG}${search}-${i + 1}` },
          })) };
        } };
      }
      thumbnails.push(String(url));
      return {
        ok: true,
        headers: new Headers({ "content-type": "image/png" }),
        body: (async function* () { yield Buffer.from("test-image"); })(),
      };
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../src/ai/characterAvatar.js"), "utf8"), context);
  return { ...context.module.exports, calls, searches, thumbnails };
}


test("searches with the corrected name and returns the chosen images best first", async () => {
  const bot = setup([JOKER, "7, 2, 16, 1, 3"]);
  const urls = await bot.findCharacterAvatars(character);
  assert.equal(urls.join(","), [7, 2, 16, 1, 3].map(n => `${IMG}1-${n}`).join(","));
  assert.equal(bot.searches.length, 1);
  assert.equal(bot.searches[0].searchParams.get("q"), "Joker Persona 5 profile picture");
  assert.equal(bot.searches[0].searchParams.get("safesearch"), "strict");
  assert.equal(bot.calls[1].input.filter(part => part.type === "image").length, 16);
});

test("never offers more than ten images", async () => {
  const bot = setup([JOKER, "1,2,3,4,5,6,7,8,9,10,11,12"]);
  assert.equal((await bot.findCharacterAvatars(character)).length, 10);
});

test("searches as typed when the name lookup fails or is unreadable", async () => {
  for (const answer of [new Error("Overloaded"), "no idea"]) {
    const bot = setup([answer, "1,2,3,4,5"]);
    await bot.findCharacterAvatars(character);
    assert.equal(bot.searches[0].searchParams.get("q"), "Jokr Persona 5 profile picture");
  }
});

test("a character without a known franchise is still searched for", async () => {
  const bot = setup(['{"name":"Miku","work":""}', "1,2,3,4,5"]);
  await bot.findCharacterAvatars({ name: "Miku" });
  assert.equal(bot.searches[0].searchParams.get("q"), "Miku profile picture");
});

test("skips unusable images and leaves doubtful ones for last", async () => {
  const image = (id, extra) => ({ thumbnail: { src: IMG + id, width: 500, height: 500 }, ...extra });
  const bot = setup([JOKER, "1,2,3", "none"], [
    image("unsure", { confidence: "low" }),
    image("tiny", { properties: { width: 90, height: 90 } }),
    image("banner", { properties: { width: 3000, height: 500 } }),
    image("wide", { properties: { width: 1920, height: 1080 } }),
    image("good", { confidence: "high", properties: { url: "https://a.test/1.png" } }),
    image("copy", { confidence: "high", properties: { url: "https://a.test/1.png" } }),
    { thumbnail: { src: "https://elsewhere.test/x.png" } },
    { thumbnail: null },
  ]);
  const urls = await bot.findCharacterAvatars(character);
  assert.equal(urls.join(","), ["good", "wide", "unsure"].map(id => IMG + id).join(","));
});

test("a thin first search is topped up by a second one", async () => {
  const bot = setup([JOKER, "1, 2", "3"]);
  const urls = await bot.findCharacterAvatars(character);
  assert.equal(urls.join(","), `${IMG}1-1,${IMG}1-2,${IMG}2-3`);
  assert.equal(bot.searches[1].searchParams.get("q"), "Joker Persona 5 official art portrait");
});

test("an error in the second search keeps the first results", async () => {
  const bot = setup([JOKER, "1", new Error("Service unavailable")]);
  assert.equal((await bot.findCharacterAvatars(character)).join(","), `${IMG}1-1`);
});

test("fails when neither search has a suitable image, remembering all that were checked", async () => {
  const bot = setup([JOKER, "none", "none"]);
  const checked = [];
  await assert.rejects(
    bot.findCharacterAvatars(character, [], async urls => { checked.push(...urls); }),
    { name: "AvatarLookupError" }
  );
  assert.equal(checked.length, 32);
});

test("a service error while checking stops the lookup but remembers the images", async () => {
  const error = new Error("Unauthorized");
  const bot = setup([JOKER, error]);
  const checked = [];
  await assert.rejects(
    bot.findCharacterAvatars(character, [], async urls => { checked.push(...urls); }),
    failure => failure.cause === error
  );
  assert.equal(bot.searches.length, 1);
  assert.equal(checked.length, 16);
});

test("later lookups change the search and skip images already checked", async () => {
  const bot = setup([JOKER, "1,2,3,4,5"]);
  const excluded = Array.from({ length: 16 }, (_, i) => `${IMG}1-${i + 1}`);
  const urls = await bot.findCharacterAvatars(character, excluded);
  assert.equal(bot.searches[0].searchParams.get("q"), "Joker Persona 5 official art portrait");
  assert.equal(urls[0], `${IMG}1-17`);
  assert.ok(bot.thumbnails.every(url => !excluded.includes(url)));
});

test("the user's own words go into the search and the check", async () => {
  const bot = setup([JOKER, "1,2,3,4,5"]);
  await bot.findCharacterAvatars(character, [], undefined, " smiling,  no mask ");
  assert.equal(bot.searches[0].searchParams.get("q"), "Joker Persona 5 smiling, no mask art");
  assert.equal(JSON.parse(bot.calls[1].input[0].text).request, "smiling, no mask");
});

test("a brief Gemini overload does not fail the lookup", async () => {
  const overloaded = Object.assign(new Error("High demand"), { status: 503 });
  const bot = setup([overloaded, JOKER, overloaded, overloaded, "1,2,3,4,5"]);
  assert.equal((await bot.findCharacterAvatars(character)).length, 5);
  assert.equal(bot.searches.length, 1);
});
