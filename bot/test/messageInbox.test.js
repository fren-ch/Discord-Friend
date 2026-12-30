const { test } = require("node:test");
const assert = require("node:assert/strict");
const { LimitError } = require("../src/limits/requestLimits");
const { MAX_BATCH_CHARACTERS, MAX_BATCH_MESSAGES, createMessageInbox } = require("../src/discord/messageInbox");

// A clock that moves only when the inbox sleeps, with events along the way.
function setup(events = [], options = {}) {
  let time = 0;
  const inbox = createMessageInbox({
    now: () => time,
    sleep: async ms => {
      time += ms;
      while (events.length && events[0].at <= time) events.shift().run(inbox);
    },
    ...options,
  });
  return { inbox, time: () => time };
}
const message = (content, createdTimestamp = 0) => ({ content, createdTimestamp });

test("messages sent in a row are answered together, in the order they were sent", async () => {
  const { inbox, time } = setup([
    { at: 1000, run: box => assert.equal(box.join("t", message("guess what", 3)), true) },
    { at: 1500, run: box => assert.equal(box.join("t", message("so", 2)), true) },
  ]);
  inbox.open("t", message("hey", 1));
  assert.equal(await inbox.collect("t"), "hey\nso\nguess what");
  assert.ok(time() >= 3300 && time() <= 5500, String(time()));
  assert.equal(inbox.join("t", message("later")), false);
});

test("it waits while the user is typing, but never forever", async () => {
  const once = setup([{ at: 500, run: box => box.typing("t") }]);
  once.inbox.open("t", message("hey"));
  await once.inbox.collect("t");
  assert.ok(once.time() >= 9000);

  const forever = setup(Array.from({ length: 50 }, (_, i) => ({ at: i * 1000, run: box => box.typing("t") })));
  forever.inbox.open("t", message("hey"));
  await forever.inbox.collect("t");
  assert.equal(forever.time(), 20000);
});

test("threads are separate, floods are limited, and shutdown does not wait", async () => {
  const { inbox, time } = setup([], { isStopping: () => true });
  inbox.open("a", message("one"));
  assert.equal(inbox.join("b", message("two")), false);
  for (let i = 1; i < MAX_BATCH_MESSAGES; i++) inbox.join("a", message("more"));
  assert.throws(() => inbox.join("a", message("too many")), LimitError);
  await inbox.collect("a");
  assert.equal(time(), 0);
});

test("one reply takes in a limited amount of text", async () => {
  const { inbox } = setup();
  inbox.open("t", message("a".repeat(4000)));
  assert.equal(inbox.join("t", message("b".repeat(MAX_BATCH_CHARACTERS - 4000))), true);
  assert.throws(() => inbox.join("t", message("c")), LimitError);
  assert.doesNotMatch(await inbox.collect("t"), /c/);
});
