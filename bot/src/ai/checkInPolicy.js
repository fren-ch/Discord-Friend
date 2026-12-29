// Local rules around proactive messages. The model decides whether, when, and
// what to send (see decideCheckIn in gemini.js); this file decides when it is
// worth asking the model at all, and which hours are off limits.
//
// minMinutes/maxMinutes: how long after the user goes quiet to take a first look.
// followUpMinutes: shortest gap after a check-in that got no answer.
const POLICIES = {
  normal: { minMinutes: 3, maxMinutes: 8, followUpMinutes: 12 * 60 },
  needy: { minMinutes: 2, maxMinutes: 5, followUpMinutes: 6 * 60 },
  obsessive: { minMinutes: 2, maxMinutes: 4, followUpMinutes: 4 * 60 },
};

// Check-ins in a row without a reply before the character goes quiet.
const MAX_UNANSWERED_CHECK_INS = 2;
// Model decisions per silence. Both limits reset when the user sends a message.
const MAX_CHECK_IN_DECISIONS = 6;

const MINUTE_MS = 60000;
// This soon after the user's last message, the chat is paused rather than over.
// It must be longer than every maxMinutes above.
const LULL_MINUTES = 15;
const MIN_WAIT_MINUTES = 30;
const MAX_WAIT_MINUTES = 7 * 24 * 60;
const DEFAULT_QUIET_START = 22;
const DEFAULT_QUIET_END = 8;
const ACTIVITY_WINDOW_MINUTES = 90;
const RECENT_ACTIVITY_MESSAGES = 30;

function attachmentStyle(text) {
  const sentences = String(text || "").toLowerCase().split(/[.!?;\n]+/);
  let style = "normal";
  for (const sentence of sentences) {
    // Avoid interpreting denied traits as requests for more contact.
    if (/\b(not|never|no|without|stop|don't|do not|less)\b/.test(sentence)) continue;
    if (/\b(obsessive|obsessed|possessive|yandere)\b/.test(sentence)) return "obsessive";
    if (/\b(needy|clingy|attached|attention.seeking)\b/.test(sentence)) style = "needy";
  }
  return style;
}

function getCheckInPolicy(character = {}, history = []) {
  let style = attachmentStyle([character.personality, character.speakingStyle].filter(Boolean).join(". "));
  for (const message of history.filter((entry) => entry.role === "user").slice(-12)) {
    const text = String(message.content || "").toLowerCase();
    if (/\b(stop checking|stop messaging|leave me alone|give me (some )?space|check in less|less often)\b/.test(text)) {
      style = "normal";
      continue;
    }
    // Only user requests about this relationship affect frequency, not assistant claims.
    if (/\b(be|act|become|want you|our relationship|with me|about me|over me|check in|message me)\b/.test(text)) {
      const requested = attachmentStyle(text);
      if (requested !== "normal") style = requested;
      else if (/\b(check in|message me)\s+(more often|frequently)\b/.test(text)) style = "needy";
    }
  }
  return { style, ...POLICIES[style] };
}

// Returns the canonical IANA name, or null when the zone is not recognized.
function normalizeTimeZone(timeZone) {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: String(timeZone).trim() })
      .resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

function getQuietHours(settings) {
  return {
    start: settings?.quietStart ?? DEFAULT_QUIET_START,
    end: settings?.quietEnd ?? DEFAULT_QUIET_END,
  };
}

function minuteOfDay(date) {
  return date.getUTCHours() * 60 + date.getUTCMinutes();
}

// Times of day (UTC) at which the user is known to have been around.
function getActivityMinutes(history, alsoActiveAt) {
  return [
    ...history.filter((message) => message.role === "user")
      .slice(-RECENT_ACTIVITY_MESSAGES).map((message) => message.createdAt),
    alsoActiveAt,
  ].filter(Boolean).map((value) => new Date(value))
    .filter((date) => !Number.isNaN(date.getTime())).map(minuteOfDay);
}

function canMessageAt(date, settings, activityMinutes) {
  const timeZone = settings?.timeZone;
  if (timeZone) {
    const { start, end } = getQuietHours(settings);
    if (start === end) return true;
    const hour = Number(new Intl.DateTimeFormat("en-US", {
      timeZone, hour: "2-digit", hourCycle: "h23",
    }).format(date));
    return start < end ? hour < start || hour >= end : hour >= end && hour < start;
  }
  // Discord does not share time zones. Until the user sets one, stay close to
  // times of day when they have written before instead of guessing the night.
  const minute = minuteOfDay(date);
  return activityMinutes.some((active) => {
    const gap = Math.abs(minute - active);
    return Math.min(gap, 1440 - gap) <= ACTIVITY_WINDOW_MINUTES;
  });
}

// First moment at or after `from` when the user may be messaged, or null.
function nextAllowedTime(from, settings, history = [], alsoActiveAt = null) {
  const activity = getActivityMinutes(history, alsoActiveAt);
  if (canMessageAt(from, settings, activity)) return from;
  const stepMs = 5 * MINUTE_MS;
  const base = Math.floor(from.getTime() / stepMs) * stepMs;
  // Slightly over a day, so daylight saving changes cannot hide the opening.
  for (let step = 1; step <= 26 * 12; step++) {
    const opening = new Date(base + step * stepMs);
    if (!canMessageAt(opening, settings, activity)) continue;
    // Avoid messaging at the exact minute that quiet hours end.
    const varied = new Date(opening.getTime() + Math.floor(Math.random() * 45 * MINUTE_MS));
    return canMessageAt(varied, settings, activity) ? varied : opening;
  }
  return null;
}

// Whether the user wrote so recently that a message now continues the same chat.
function isLull(now, lastUserMessageAt) {
  return Boolean(lastUserMessageAt) &&
    now - new Date(lastUserMessageAt) <= LULL_MINUTES * MINUTE_MS;
}

// When to first consider writing after the user was active at `from`. Quiet
// hours do not apply this soon, because the user is still up and chatting.
function getNextCheckInAt(from = new Date(), character = {}, history = [], settings = null) {
  if (settings?.checkInsEnabled === false) return null;
  const latestUserMessage = history.filter((message) => message.role === "user").at(-1);
  if (shouldPauseCheckIns(latestUserMessage?.content)) return null;
  const { minMinutes, maxMinutes } = getCheckInPolicy(character, history);
  const delay = minMinutes * MINUTE_MS +
    Math.floor(Math.random() * ((maxMinutes - minMinutes) * MINUTE_MS + 1));
  return new Date(from.getTime() + delay);
}

// When to look again after the model chose to wait. The shortest wait doubles
// with every decision, so the few decisions allowed spread over many hours.
function getReconsiderAt(now, waitMinutes, decisionsUsed, settings, history = [], alsoActiveAt = null) {
  if (decisionsUsed >= MAX_CHECK_IN_DECISIONS) return null;
  const shortest = MIN_WAIT_MINUTES * 2 ** Math.max(0, decisionsUsed - 1);
  const minutes = Math.min(MAX_WAIT_MINUTES, Math.max(shortest, waitMinutes));
  return nextAllowedTime(new Date(now.getTime() + minutes * MINUTE_MS), settings, history, alsoActiveAt);
}

// When to consider a follow-up to a check-in that was just sent, or null.
function getFollowUpAt(now, unansweredCount, decisionsUsed, character, settings, history = [], alsoActiveAt = null) {
  if (unansweredCount >= MAX_UNANSWERED_CHECK_INS || decisionsUsed >= MAX_CHECK_IN_DECISIONS) return null;
  const { followUpMinutes } = getCheckInPolicy(character, history);
  return nextAllowedTime(new Date(now.getTime() + followUpMinutes * MINUTE_MS), settings, history, alsoActiveAt);
}

function shouldPauseCheckIns(content) {
  const text = String(content || "").toLowerCase().replace(/[’]/g, "'");
  if (/\b(don't|do not|never|can't|cannot|won't)\s+stop\b/.test(text)) return false;
  return /\b(stop|pause|leave me alone|give me (some )?space|do not (message|contact|check)|don't (message|contact|check)|no more (messages|check.ins)|take a break)\b/.test(text);
}

module.exports = {
  MAX_CHECK_IN_DECISIONS,
  MAX_UNANSWERED_CHECK_INS,
  MAX_WAIT_MINUTES,
  canMessageAt,
  getCheckInPolicy,
  getFollowUpAt,
  getNextCheckInAt,
  getQuietHours,
  getReconsiderAt,
  isLull,
  nextAllowedTime,
  normalizeTimeZone,
  shouldPauseCheckIns,
};
