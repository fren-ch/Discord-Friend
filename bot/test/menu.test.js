// Walks through the menu's screens with MongoDB faked.
const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const { installFakeMongo } = require("../test-support/fakeMongo");

installFakeMongo();
const database = require("../src/database/characters");
const { handleMenuComponent } = require("../src/interactions/menu");

async function press(customId, { inServer = true, userId = "u1", ...extra } = {}) {
  const calls = { updated: false, screen: null };
  await handleMenuComponent({
    customId, user: { id: userId }, inGuild: () => inServer,
    deferUpdate: async () => { calls.updated = true; },
    editReply: async (screen) => { calls.screen = screen; },
    ...extra,
  });
  assert.ok(calls.updated, `${customId} should change the menu in place`);
  return {
    content: calls.screen.content,
    embed: calls.screen.embeds[0]?.toJSON(),
    rows: calls.screen.components.map((row) => row.toJSON().components),
    controls: calls.screen.components.flatMap((row) => row.toJSON().components),
  };
}
const labels = ({ controls }) => controls.map(({ label }) => label).filter(Boolean);
const add = async (ownerUserId, details) =>
  String((await database.saveCharacter({ ownerUserId, name: "Juuni", ...details }))._id);

let id;
before(async () => {
  await database.connectToDatabase();
  id = await add("u1", { personality: "p".repeat(1000), speakingStyle: "Dry wit", franchise: "Star Wars" });
});

test("a character's page shows what is filled in and keeps long text short", async () => {
  const page = await press(`menu:open:${id}`);
  assert.equal(page.embed.title, "Juuni");
  assert.equal(page.embed.description, "Star Wars");
  assert.deepEqual(page.embed.fields.map(({ name }) => name), ["Personality", "Speaking style"]);
  assert.equal(page.embed.fields[0].value.length, 300);
  assert.deepEqual(labels(page), ["Chat", "Chat in DMs", "Edit", "Memories", "Delete", "Back"]);
  assert.deepEqual(labels(await press(`menu:open:${id}`, { inServer: false })),
    ["Chat", "Edit", "Memories", "Delete", "Back"]);

  const bare = await press(`menu:open:${await add("u2", {})}`, { userId: "u2" });
  assert.match(bare.embed.description, /Press \*\*Edit\*\*/);
});

test("every screen opens in place and leads back", async () => {
  for (const action of ["edit", "memories", "delete"]) {
    const screen = await press(`menu:${action}:${id}`);
    const back = screen.controls.at(-1);
    assert.match(back.label, /^(Back|Cancel)$/, action);
    assert.equal((await press(back.custom_id)).embed.title, "Juuni", action);
    // Left over text from another screen would be confusing.
    assert.equal(screen.content, "", action);
    assert.ok(screen.rows.every((row) => row.length <= 5));
  }
  for (const customId of ["menu:checkins", `menu:open:${id}`]) {
    const back = (await press(customId)).controls.at(-1);
    assert.equal((await press(back.custom_id)).embed.title, "Your characters");
  }
});

test("editing offers the profile, the voice and both ways to change the picture", async () => {
  assert.deepEqual(labels(await press(`menu:edit:${id}`)),
    ["Profile", "Speaking style and greeting", "Find a picture", "Upload a picture", "Back"]);
});

test("another user's character is never shown, and there is a way back", async () => {
  for (const action of ["edit", "memories", "delete"]) {
    const screen = await press(`menu:${action}:${id}`, { userId: "stranger" });
    assert.match(screen.content, /could not find/);
    assert.deepEqual(labels(screen), ["Back to menu"]);
  }
});

test("New character is unavailable once ten are saved, before the form is filled in", async () => {
  for (let index = 0; index < 9; index++) await add("collector", { name: `C${index}` });
  const create = ({ controls }) => controls.find(({ label }) => label === "New character");
  assert.ok(!create(await press("menu:home", { userId: "collector" })).disabled);
  await add("collector", { name: "C9" });
  const home = await press("menu:home", { userId: "collector" });
  assert.equal(create(home).disabled, true);
  assert.match(home.embed.description, /Delete one to make room/);
});
