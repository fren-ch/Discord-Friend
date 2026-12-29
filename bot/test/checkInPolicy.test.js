const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  MAX_CHECK_IN_DECISIONS, MAX_UNANSWERED_CHECK_INS, canMessageAt, getCheckInPolicy, getFollowUpAt,
  getNextCheckInAt, getReconsiderAt, isLull, nextAllowedTime, normalizeTimeZone,
} = require('../src/ai/checkInPolicy');

test('profile traits select timing without matching denied traits', () => {
  assert.equal(getCheckInPolicy({ personality: 'Friendly and curious' }).style, 'normal');
  assert.equal(getCheckInPolicy({ personality: 'Needy, clingy and affectionate' }).style, 'needy');
  assert.equal(getCheckInPolicy({ personality: 'An obsessive yandere' }).style, 'obsessive');
  assert.equal(getCheckInPolicy({ personality: 'Not obsessive or needy' }).style, 'normal');
});

test('relationship requests use user messages and respect later requests for space', () => {
  const history = [{ role: 'user', content: 'I want you to act more obsessive with me' }];
  assert.equal(getCheckInPolicy({}, history).style, 'obsessive');
  assert.equal(getCheckInPolicy({}, [{ role: 'assistant', content: 'I am obsessed with you' }]).style, 'normal');
  assert.equal(getCheckInPolicy({}, [{ role: 'user', content: 'The villain is obsessive' }]).style, 'normal');
  history.push({ role: 'user', content: 'Give me some space' });
  assert.equal(getCheckInPolicy({ personality: 'Obsessive' }, history).style, 'normal');
  assert.equal(getCheckInPolicy({}, [{ role: 'user', content: 'message me more often' }]).style, 'needy');
});

test('randomized schedules remain inside the selected bounds', () => {
  const from = new Date('2026-10-18T12:00:00Z');
  for (const personality of ['', 'needy', 'obsessive']) {
    const profile = { personality };
    const policy = getCheckInPolicy(profile);
    for (let i = 0; i < 40; i++) {
      const minutes = (getNextCheckInAt(from, profile) - from) / 60000;
      assert.ok(minutes >= policy.minMinutes && minutes <= policy.maxMinutes);
    }
  }
});

test('stop requests cancel scheduled check-ins regardless of personality', () => {
  const { shouldPauseCheckIns } = require('../src/ai/checkInPolicy');
  for (const content of ['Stop', 'please stop checking in for now', 'Pause for a while', 'Leave me alone', 'Give me some space', "don't message me", 'no more check-ins']) {
    assert.equal(shouldPauseCheckIns(content), true, content);
    assert.equal(getNextCheckInAt(new Date(), { personality: 'Obsessive' }, [{ role: 'user', content }]), null);
  }
  for (const content of ["don't stop", 'do not stop checking in', 'unstoppable', 'hello again']) {
    assert.equal(shouldPauseCheckIns(content), false, content);
  }
});

test('a new ordinary message resumes scheduling while assistant messages do not', () => {
  const history = [{ role: 'user', content: 'stop' }, { role: 'assistant', content: 'Okay' }];
  assert.equal(getNextCheckInAt(new Date(), {}, history), null);
  history.push({ role: 'user', content: 'Hello again!' });
  assert.ok(getNextCheckInAt(new Date(), {}, history) instanceof Date);
});

const paris = { timeZone: 'Europe/Paris' };
const hourIn = (date, timeZone) => Number(new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(date));

test('quiet hours follow the local time of the user, across midnight and daylight saving', () => {
  // 21:30 UTC is 22:30 in Paris in winter; 05:59 UTC is 07:59 in Paris in summer.
  assert.equal(canMessageAt(new Date('2026-12-10T20:59:00Z'), paris, []), true);
  assert.equal(canMessageAt(new Date('2026-12-10T21:30:00Z'), paris, []), false);
  assert.equal(canMessageAt(new Date('2026-07-10T05:59:00Z'), paris, []), false);
  assert.equal(canMessageAt(new Date('2026-07-10T06:00:00Z'), paris, []), true);
  const daytime = { ...paris, quietStart: 9, quietEnd: 17 };
  assert.equal(canMessageAt(new Date('2026-12-10T11:00:00Z'), daytime, []), false);
  assert.equal(canMessageAt(new Date('2026-12-10T17:00:00Z'), daytime, []), true);
  assert.equal(canMessageAt(new Date('2026-12-10T02:00:00Z'), { ...paris, quietStart: 0, quietEnd: 0 }, []), true);
});

test('a check-in that falls in quiet hours moves to the morning', () => {
  for (let i = 0; i < 40; i++) {
    const at = getReconsiderAt(new Date('2026-12-10T21:20:00Z'), 30, 1, paris);
    assert.equal(at.toISOString().slice(0, 10), '2026-12-11');
    assert.equal(hourIn(at, 'Europe/Paris'), 8);
  }
});

test('a chat that just paused can continue in quiet hours, but not much later', () => {
  const from = new Date('2026-12-10T22:30:00Z');
  for (const personality of ['', 'clingy', 'yandere']) {
    for (let i = 0; i < 40; i++) {
      const at = getNextCheckInAt(from, { personality }, [], paris);
      assert.ok(at - from <= 8 * 60000);
      assert.equal(isLull(new Date(at.getTime() + 60000), from), true);
    }
  }
  assert.equal(isLull(new Date('2026-12-10T22:46:00Z'), from), false);
  assert.equal(isLull(from, undefined), false);
});

test('without a time zone, messages stay near times of day the user has been active', () => {
  const history = [{ role: 'user', content: 'hi', createdAt: new Date('2026-12-09T18:00:00Z') }];
  const active = new Date('2026-12-10T18:30:00Z');
  assert.equal(nextAllowedTime(active, null, history), active);
  const moved = nextAllowedTime(new Date('2026-12-10T23:00:00Z'), null, history);
  assert.ok(moved >= new Date('2026-12-11T16:30:00Z') && moved <= new Date('2026-12-11T19:30:00Z'), moved.toISOString());
  assert.equal(nextAllowedTime(active, null, []), null);
  // The window also wraps around midnight.
  assert.equal(canMessageAt(new Date('2026-12-10T00:30:00Z'), null, [23 * 60 + 30]), true);
});

test('turning check-ins off cancels scheduling', () => {
  assert.equal(getNextCheckInAt(new Date(), {}, [], { ...paris, checkInsEnabled: false }), null);
});

test('waits honor the model, grow with each decision, and end at the decision limit', () => {
  const now = new Date('2026-12-10T08:00:00Z');
  const open = { timeZone: 'UTC', quietStart: 0, quietEnd: 0 };
  const minutes = (wait, used) => (getReconsiderAt(now, wait, used, open) - now) / 60000;
  assert.equal(minutes(300, 1), 300);
  assert.equal(minutes(1, 1), 30);
  assert.equal(minutes(1, 4), 240);
  assert.equal(minutes(1e9, 1), 7 * 24 * 60);
  assert.equal(getReconsiderAt(now, 300, MAX_CHECK_IN_DECISIONS, open), null);
});

test('follow-ups leave a long gap and stop at the unanswered limit', () => {
  const now = new Date('2026-12-10T08:00:00Z');
  const open = { timeZone: 'UTC', quietStart: 0, quietEnd: 0 };
  assert.equal((getFollowUpAt(now, 1, 1, {}, open) - now) / 3600000, 12);
  assert.equal((getFollowUpAt(now, 1, 1, { personality: 'clingy' }, open) - now) / 3600000, 6);
  assert.equal(getFollowUpAt(now, MAX_UNANSWERED_CHECK_INS, 2, {}, open), null);
  assert.equal(getFollowUpAt(now, 1, MAX_CHECK_IN_DECISIONS, {}, open), null);
});

test('time zones are validated', () => {
  assert.equal(normalizeTimeZone('europe/paris'), 'Europe/Paris');
  assert.equal(normalizeTimeZone('Paris time'), null);
});
