const { test } = require("node:test");
const assert = require("node:assert/strict");
const { LimitError, MAX_LOOKUPS_PER_HOUR, reserveAvatarLookup, reserveCreation } = require("../src/limits/requestLimits");

test("avatar lookups can repeat immediately but cannot overlap for one user", () => {
  const userId = `avatar-lookup-${Date.now()}-${Math.random()}`;
  const releaseFirst = reserveAvatarLookup(userId);
  assert.throws(() => reserveAvatarLookup(userId), LimitError);
  releaseFirst();

  const releaseSecond = reserveAvatarLookup(userId);
  releaseSecond();

  const releaseThird = reserveAvatarLookup(userId);
  releaseThird();
});

test("avatar lookups do not inherit the character creation cooldown", () => {
  const userId = `avatar-after-create-${Date.now()}-${Math.random()}`;
  const releaseCreation = reserveCreation(userId);
  releaseCreation();

  const releaseAvatarLookup = reserveAvatarLookup(userId);
  releaseAvatarLookup();
  assert.throws(() => reserveCreation(userId), LimitError);
});

test("picture lookups and new characters share an hourly limit per user", t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const userId = `hourly-${Math.random()}`;
  reserveCreation(userId)();
  for (let i = 1; i < MAX_LOOKUPS_PER_HOUR; i++) reserveAvatarLookup(userId)();
  assert.throws(() => reserveAvatarLookup(userId), /hourly limit/);
  reserveAvatarLookup(`someone-else-${userId}`)();
  t.mock.timers.tick(60 * 60 * 1000);
  reserveAvatarLookup(userId)();
});
