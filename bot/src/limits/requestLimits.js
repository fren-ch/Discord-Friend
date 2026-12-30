class LimitError extends Error {}

const users = new Map();
// Each picture search costs several paid requests, and each upload uses storage.
const MAX_LOOKUPS_PER_HOUR = 20;
const HOUR_MS = 60 * 60 * 1000;
const MAX_GEMINI_ACTIVE = 10;
const MAX_GEMINI_WAITING = 30;
let geminiActive = 0;
const geminiWaiting = [];

function userState(userId) {
  if (!users.has(userId)) {
    users.set(userId, {
      lastChat: -Infinity,
      lastCreation: -Infinity,
      pendingChats: 0,
      creating: false,
      lookups: [],
      touchedAt: Date.now(),
    });
  }
  const state = users.get(userId);
  state.touchedAt = Date.now();
  return state;
}

function reserveChat(userId) {
  const state = userState(userId);
  if (state.pendingChats >= 3) {
    throw new LimitError("You already have 3 chat requests pending. Please wait.");
  }
  const remaining = 1000 - (Date.now() - state.lastChat);
  if (remaining > 0) {
    throw new LimitError(`Please wait ${Math.ceil(remaining / 1000)} second(s) before sending another message.`);
  }
  state.lastChat = Date.now();
  state.pendingChats += 1;
  let released = false;
  return () => {
    if (!released) {
      released = true;
      state.pendingChats -= 1;
    }
  };
}

// Counts picture searches and uploads, including the search for a new character.
function countLookup(state) {
  const now = Date.now();
  state.lookups = state.lookups.filter((at) => now - at < HOUR_MS);
  if (state.lookups.length >= MAX_LOOKUPS_PER_HOUR) {
    const minutes = Math.ceil((state.lookups[0] + HOUR_MS - now) / 60000);
    throw new LimitError(`You've reached the hourly limit for pictures and new characters. Please try again in ${minutes} minute(s).`);
  }
  state.lookups.push(now);
}

function reserveCreation(userId) {
  const state = userState(userId);
  if (state.creating) {
    throw new LimitError("Your previous character is still being created.");
  }
  const remaining = 60000 - (Date.now() - state.lastCreation);
  if (remaining > 0) {
    throw new LimitError(`Please wait ${Math.ceil(remaining / 1000)} second(s) before creating another character.`);
  }
  countLookup(state);
  state.lastCreation = Date.now();
  state.creating = true;
  let released = false;
  return () => {
    if (!released) {
      released = true;
      state.creating = false;
    }
  };
}

function reserveAvatarLookup(userId) {
  const state = userState(userId);
  if (state.creating) {
    throw new LimitError("Your previous character lookup is still in progress.");
  }
  countLookup(state);
  state.creating = true;
  let released = false;
  return () => {
    if (!released) {
      released = true;
      state.creating = false;
    }
  };
}

async function withGeminiSlot(task) {
  if (geminiActive < MAX_GEMINI_ACTIVE) {
    geminiActive += 1;
  } else {
    if (geminiWaiting.length >= MAX_GEMINI_WAITING) {
      throw new LimitError("The bot is busy. Please try again shortly.");
    }
    await new Promise((resolve, reject) => {
      const entry = { resolve, timer: undefined };
      entry.timer = setTimeout(() => {
        const index = geminiWaiting.indexOf(entry);
        if (index !== -1) {
          geminiWaiting.splice(index, 1);
          reject(new LimitError("The bot is busy. Please try again shortly."));
        }
      }, 30000);
      geminiWaiting.push(entry);
    });
  }

  try {
    return await task();
  } finally {
    const next = geminiWaiting.shift();
    if (next) {
      clearTimeout(next.timer);
      next.resolve(); // Transfer this slot to the next waiting request.
    } else {
      geminiActive -= 1;
    }
  }
}

function generateWithLimit(client, params, options = {}) {
  return withGeminiSlot(() => client.interactions.create(params, {
    ...options,
    timeout: options.timeout ?? 30000,
    maxRetries: 0,
  }));
}

// Discard idle user records without resetting active requests or cooldowns.
setInterval(() => {
  for (const [id, state] of users) {
    if (!state.creating && state.pendingChats === 0 &&
        Date.now() - state.touchedAt > (state.lookups.length ? HOUR_MS : 120000)) {
      users.delete(id);
    }
  }
}, 60000).unref();

module.exports = {
  MAX_LOOKUPS_PER_HOUR,
  LimitError,
  reserveChat,
  reserveCreation,
  reserveAvatarLookup,
  generateWithLimit,
  withGeminiSlot,
};
