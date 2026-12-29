const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

async function connect() {
  const updates = [];
  const collection = {
    async createIndex() {},
    async updateOne(filter, update) {
      updates.push({ filter, update });
      return { matchedCount: 1 };
    },
    async updateMany(filter, update) { updates.push({ filter, update }); },
    async findOneAndUpdate(filter, update, options) {
      updates.push({ filter, update, options });
      return { ...filter, ...update.$set };
    },
  };
  const context = {
    module: { exports: {} },
    process: { env: { MONGODB_URI: "test" } },
    require(name) {
      assert.equal(name, "mongodb");
      return {
        ObjectId: class {},
        MongoClient: class {
          async connect() {}
          db() { return { collection: () => collection }; }
        },
      };
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../src/database/characters.js"), "utf8"), context);
  const database = context.module.exports;
  await database.connectToDatabase();
  return { database, updates };
}

test("delivery atomically records separate check-in memory capped at twenty entries", async () => {
  const { database, updates } = await connect();
  await database.recordCheckInDelivery("conversation", "A fresh check-in", "message-id");
  const { filter, update } = updates[0];
  assert.equal(filter._id, "conversation");
  assert.equal(filter.checkInStatus, "sending");
  assert.equal(update.$set.checkInPendingReply, true);
  assert.equal(update.$set.nextCheckInAt, null);
  const memory = update.$push.recentCheckIns;
  assert.equal(memory.$slice, -20);
  assert.equal(memory.$each[0].content, "A fresh check-in");
  assert.equal(memory.$each[0].messageId, "message-id");
  assert.ok(memory.$each[0].createdAt);
  assert.equal(update.$push.messages.$each[0].content, memory.$each[0].content);
  assert.equal(updates.length, 1);
});

test("a follow-up keeps the conversation eligible until the user replies", async () => {
  const { database, updates } = await connect();
  const followUpAt = new Date();
  await database.recordCheckInDelivery("conversation", "Hi", "m", { followUpAt, unansweredCount: 1, decisionCount: 3 });
  assert.equal(updates[0].update.$set.nextCheckInAt, followUpAt);
  assert.equal(updates[0].update.$set.checkInPendingReply, false);
  assert.equal(updates[0].update.$set.checkInDecisionCount, 3);
  await database.recordCheckInActivity("thread", "user", followUpAt);
  assert.equal(updates[1].update.$set.checkInUnansweredCount, 0);
  assert.equal(updates[1].update.$set.checkInDecisionCount, 0);
  assert.equal(updates[1].update.$set.checkInPlan, null);
});

test("deferring only touches the attempt that was claimed", async () => {
  const { database, updates } = await connect();
  const attemptedAt = new Date();
  await database.deferCheckIn("conversation", attemptedAt, { nextCheckInAt: null });
  assert.equal(updates[0].filter.checkInAttemptedAt, attemptedAt);
  assert.equal(updates[0].filter.checkInStatus, "sending");
  assert.equal("checkInDecisionCount" in updates[0].update.$set, false);
});

test("turning check-ins off also cancels everything already scheduled", async () => {
  const { database, updates } = await connect();
  await database.updateUserSettings("user", { checkInsEnabled: false });
  assert.equal(updates[0].options.upsert, true);
  assert.equal(updates[1].filter.ownerUserId, "user");
  assert.equal(updates[1].update.$set.nextCheckInAt, null);
  await database.updateUserSettings("user", { timeZone: "UTC" });
  assert.equal(updates.length, 3);
});
