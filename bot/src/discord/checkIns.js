const { ChannelType } = require("discord.js");
const { logError } = require("../logging");
const {
  DIRECT_CHAT_GUILD_ID,
  claimCheckIn,
  deferCheckIn,
  getDueCheckIns,
  getUserSettings,
  getCharacterById,
  getConversationByThread,
  markCheckInFailure,
  recordCheckInDelivery,
  recoverStaleCheckIns,
} = require("../database/characters");
const { decideCheckIn } = require("../ai/gemini");
const { sendCharacterMessage } = require("./characterMessages");
const {
  MAX_CHECK_IN_DECISIONS,
  getFollowUpAt,
  getNextCheckInAt,
  getReconsiderAt,
  isLull,
  nextAllowedTime,
} = require("../ai/checkInPolicy");

// Set false to disable all proactive character check-ins.
const CHECK_INS_ENABLED = true;
const CHECK_IN_INTERVAL_MS = 60_000;
const CHECK_IN_BATCH_SIZE = 10;
const STALE_CHECK_IN_MS = 10 * 60 * 1000;
const FAILURE_RETRY_MINUTES = 60;
const LULL_RETRY_MINUTES = 5;

async function processDueCheckIns(client) {
  const now = new Date();
  const due = await getDueCheckIns(now, CHECK_IN_BATCH_SIZE);

  for (const candidate of due) {
    const conversation = await claimCheckIn(candidate._id, new Date());
    if (!conversation) continue;

    const attemptedAt = conversation.checkInAttemptedAt;
    const history = conversation.messages || [];
    const decisionCount = (conversation.checkInDecisionCount || 0) + 1;
    let settings = null;
    let lull = false;
    let stage = "loadSettings";
    try {
      settings = await getUserSettings(conversation.ownerUserId);
      if (settings?.checkInsEnabled === false || decisionCount > MAX_CHECK_IN_DECISIONS) {
        await deferCheckIn(conversation._id, attemptedAt, { nextCheckInAt: null });
        continue;
      }
      // Quiet hours are checked before the model is called, so nights cost nothing.
      // They do not interrupt a chat that only just paused.
      const lastUserMessage = history.filter((message) => message.role === "user").at(-1);
      lull = isLull(attemptedAt, lastUserMessage?.createdAt);
      const allowedAt = lull
        ? attemptedAt
        : nextAllowedTime(attemptedAt, settings, history, conversation.createdAt);
      if (!allowedAt || allowedAt > attemptedAt) {
        await deferCheckIn(conversation._id, attemptedAt, { nextCheckInAt: allowedAt });
        continue;
      }

      stage = "loadCharacter";
      const character = await getCharacterById(
        conversation.characterId.toString(),
        conversation.ownerUserId
      );
      if (!character) {
        throw new Error("Character profile for check-in is unavailable");
      }

      stage = "loadThread";
      const direct = conversation.guildId === DIRECT_CHAT_GUILD_ID;
      let thread;
      if (direct) {
        thread = await client.users.createDM(conversation.ownerUserId);
      } else {
        const guild = await client.guilds.fetch(conversation.guildId);
        thread = await guild.channels.fetch(conversation.threadId);
        if (!thread || thread.type !== ChannelType.PrivateThread) {
          throw new Error("Character check-in thread is unavailable");
        }
      }

      stage = "decide";
      const unansweredCount = conversation.checkInUnansweredCount || 0;
      const decision = await decideCheckIn(character, history, {
        recentCheckIns: conversation.recentCheckIns || [],
        plan: conversation.checkInPlan || "",
        unansweredCount,
        timeZone: settings?.timeZone || null,
      });
      if (decision.action !== "send") {
        await deferCheckIn(conversation._id, attemptedAt, {
          nextCheckInAt: decision.action === "wait"
            ? getReconsiderAt(new Date(), decision.waitMinutes, decisionCount,
              settings, history, conversation.createdAt)
            : null,
          decisionCount,
          plan: decision.plan || null,
        });
        continue;
      }

      // A user message or pause request during generation cancels this check-in.
      const current = await getConversationByThread(conversation.threadId, conversation.ownerUserId);
      if (!current || current.checkInStatus !== "sending" ||
          !current.nextCheckInAt ||
          current.checkInAttemptedAt?.getTime() !== attemptedAt?.getTime()) continue;

      if (!direct) {
        if (thread.archived) await thread.setArchived(false);
        await thread.members.add(conversation.ownerUserId);
      }

      stage = "send";
      const sent = await sendCharacterMessage(thread, character, decision.message);

      stage = "record";
      await recordCheckInDelivery(conversation._id, decision.message, sent.id, {
        followUpAt: getFollowUpAt(new Date(), unansweredCount + 1, decisionCount,
          character, settings, history, conversation.createdAt),
        unansweredCount: unansweredCount + 1,
        decisionCount,
      });
    } catch (error) {
      const uncertain = stage === "send" || stage === "record";
      const status = Number(error.status);
      const definitelyRejected = status >= 400 && status < 500 && status !== 408;
      const mayHaveDelivered = uncertain && !definitelyRejected;
      try {
        let retryAt = null;
        if (!mayHaveDelivered) {
          // Try again while the chat is still warm, for example if the AI is busy.
          retryAt = lull && decisionCount < MAX_CHECK_IN_DECISIONS
            ? new Date(Date.now() + LULL_RETRY_MINUTES * 60000)
            : getReconsiderAt(new Date(), FAILURE_RETRY_MINUTES, decisionCount,
              settings, history, conversation.createdAt);
        }
        await markCheckInFailure(conversation._id, {
          uncertain: mayHaveDelivered,
          retryAt,
          decisionCount,
        });
      } catch (markError) {
        console.error("Could not save character check-in failure:", {
          conversationId: conversation._id.toString(),
          code: markError.code,
        });
      }
      console.error("Character check-in failed:", {
        conversationId: conversation._id.toString(),
        stage,
        reason: error.message,
        code: error.code,
        status: error.status,
      });
    }
  }
}

async function startCheckInScheduler(client) {
  if (!CHECK_INS_ENABLED) return null;

  const run = async () => {
    try {
      await recoverStaleCheckIns(new Date(Date.now() - STALE_CHECK_IN_MS));
      await processDueCheckIns(client);
    } catch (error) {
      logError("Character check-in scheduler failed:", error);
    }
  };

  await run();
  const timer = setInterval(run, CHECK_IN_INTERVAL_MS);
  timer.unref();
  return timer;
}

module.exports = {
  CHECK_INS_ENABLED,
  getNextCheckInAt,
  processDueCheckIns,
  startCheckInScheduler,
};
