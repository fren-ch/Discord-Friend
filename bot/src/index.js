const { createLifecycle } = require("./lifecycle");
const { getActiveDirectChat } = require("./discord/directChat");
const { logError } = require("./logging");
const { LimitError, reserveChat } = require("./limits/requestLimits");
require("dotenv").config();

const {
  Client,
  GatewayIntentBits,
  Events,
  MessageFlags,
  Partials,
} = require("discord.js");
const { sendCharacterMessage } = require("./discord/characterMessages");
const {
  handleCharacterAvatarMore,
  handleCharacterAvatarRetry,
  handleCharacterAvatarSelect,
  handleCharacterModal,
  handleDescribePictureButton,
  handleDescribePictureModal,
  DESCRIBE_PREFIX,
} = require("./interactions/characterModal");
const { DELETE_PREFIX, handleCharacterDeleteButton } = require("./interactions/characterDelete");
const {
  EDIT_PREFIX,
  handleCharacterEditButton,
  handleCharacterEditModal,
} = require("./interactions/characterEdit");
const { handleCheckInButton, handleCheckInModal } = require("./interactions/checkInSettings");
const { handleMemoryComponent } = require("./interactions/memories");
const {
  MENU_PREFIX,
  handleMenuCommand,
  handleMenuComponent,
  handleMenuModal,
  homeView,
} = require("./interactions/menu");
const { ensureCharacterEmoji } = require("./discord/avatarStorage");
const { recallMemories, updateMemories } = require("./memory/longTermMemory");
const { buildCharacterInput } = require("./ai/characterInput");
const { generateCharacterReply } = require("./ai/gemini");
const { checkChatSettings, getChatModel } = require("./ai/model");
const { createMessageInbox } = require("./discord/messageInbox");
const {
  getPauseBetweenMessages,
  getReadingDelay,
  getTypingDelay,
  splitDiscordReply,
  wait,
} = require("./discord/pacing");
const { getNextCheckInAt, startCheckInScheduler } = require("./discord/checkIns");
const {
  connectToDatabase,
  closeDatabase,
  getCharacterById,
  getConversationByThread,
  getUserSettings,
  recordCheckInActivity,
  saveConversationExchange,
} = require("./database/characters");


const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMessageTyping,
    GatewayIntentBits.DirectMessages,
    GatewayIntentBits.DirectMessageTyping,
    GatewayIntentBits.MessageContent,
  ],
  // Direct message channels are not known to the bot until it loads them.
  partials: [Partials.Channel],
});

const lifecycle = createLifecycle({ client, closeDatabase });

process.on("SIGTERM", () => { void lifecycle.shutdown("SIGTERM"); });
process.on("SIGINT", () => { void lifecycle.shutdown("SIGINT"); });

client.once(Events.ClientReady, (readyClient) => {
  console.log(`Logged in as ${readyClient.user.tag}`);
  lifecycle.track(() => startCheckInScheduler(client));
});



// Each channel processes one message at a time.
const conversationQueues = new Map();
const inbox = createMessageInbox({ isStopping: () => lifecycle.stopping });

client.on(Events.TypingStart, (typing) => {
  if (!typing.user?.bot) inbox.typing(typing.channel.id);
});

// Reads for a moment, then shows the typing indicator until the reply is ready.
// Returns the replies and how long the indicator has been showing.
async function generateReplyWhileTyping(channel, aiInput, userMessage) {
  const generating = generateCharacterReply(aiInput);
  // Handled below; this only stops an early failure from counting as unhandled.
  generating.catch(() => {});
  await wait(getReadingDelay(userMessage));

  const typingSince = performance.now();
  const showTyping = () => channel.sendTyping().catch((error) => {
    logError("Typing indicator failed:", error);
  });
  void showTyping();
  const typingRefresh = setInterval(showTyping, 8000);

  try {
    const replies = await generating;
    return { replies, typedMs: performance.now() - typingSince };
  } finally {
    clearInterval(typingRefresh);
  }
}

client.on(Events.MessageCreate, lifecycle.handle(async (message) => {
  if (message.author.bot || message.webhookId) {
    return;
  }

  const text = message.content.trim();
  const direct = message.channel.isDMBased();
  if (["!help", "!menu"].includes(text.toLowerCase())) {
    await message.reply({
      ...(direct
        ? await homeView(message.author.id)
        : { content: "Use `/menu` to create characters and chat with them." }),
      allowedMentions: { parse: [] },
    });
    return;
  }

  if (!text || (!direct && !message.channel.isThread())) return;

  const channelId = message.channel.id;
  const receivedAt = performance.now();

  let releaseChat;
  let joined = false;
  let threadId;
  try {
    // Check ownership before reserving a slot; reload history in the queue.
    const ownedConversation = direct
      ? await getActiveDirectChat(message.author.id)
      : await getConversationByThread(channelId, message.author.id);
    if (!ownedConversation) {
      if (direct) await message.channel.send(await homeView(message.author.id));
      return;
    }
    threadId = ownedConversation.threadId;
    // A message sent before the character starts answering joins the same reply.
    joined = inbox.join(channelId, message);
    if (!joined) {
      releaseChat = reserveChat(message.author.id);
      inbox.open(channelId, message);
    }
    const checkInCharacter = await getCharacterById(
      ownedConversation.characterId.toString(), message.author.id
    );
    await recordCheckInActivity(
      threadId,
      message.author.id,
      getNextCheckInAt(message.createdAt, checkInCharacter || {}, [
        ...(ownedConversation.messages || []), { role: "user", content: message.content },
      ], await getUserSettings(message.author.id))
    );
  } catch (error) {
    // The message is already waiting for a reply, so only its timer update failed.
    if (joined) {
      logError("Check-in activity update failed:", error);
      return;
    }
    if (releaseChat) {
      inbox.discard(channelId);
      releaseChat();
    }
    if (!(error instanceof LimitError)) {
      logError("Chat admission failed:", error);
    }
    await message.channel.send({
      content: error instanceof LimitError
        ? error.message
        : "I couldn't check that conversation. Please try again later.",
      allowedMentions: { parse: [] },
    }).catch(() => {});
    return;
  }
  if (joined) return;

  const previousTask =
    conversationQueues.get(channelId) || Promise.resolve();

  const task = previousTask.catch(() => {}).then(async () => {
    let exchangeSaved = false;
    let stage = "waitForPause";
    const timings = { queueWaitMs: Math.round(performance.now() - receivedAt) };
    let stageStartedAt = performance.now();
    const finishStage = (nextStage) => {
      timings[`${stage}Ms`] = Math.round(performance.now() - stageStartedAt);
      stage = nextStage;
      stageStartedAt = performance.now();
    };

    try {
      const userMessage = await inbox.collect(channelId);
      finishStage("loadConversation");

      // Load history after earlier messages have finished.
      const conversation = await getConversationByThread(
        threadId,
        message.author.id
      );
      finishStage("loadCharacter");

      if (!conversation) {
        return;
      }

      let character = await getCharacterById(
        conversation.characterId.toString(),
        message.author.id
      );
      finishStage("buildInput");

      if (!character) {
        return;
      }
      // The picture may have changed since the chat was opened.
      if (direct) character = await ensureCharacterEmoji(client, character);

      const aiInput = buildCharacterInput(
        character,
        conversation.messages || [],
        userMessage,
        await recallMemories(conversation, userMessage)
      );
      finishStage("generate");

      const { replies, typedMs } = await generateReplyWhileTyping(
        message.channel, aiInput, userMessage
      );
      const replyMessageGroups = replies.map(splitDiscordReply);
      finishStage("saveExchange");

      await saveConversationExchange({
        conversationId: conversation._id,
        ownerUserId: message.author.id,
        userMessage,
        assistantReplies: replyMessageGroups.flat(),
        userCreatedAt: message.createdAt,
      });
      finishStage("discordDelivery");

      exchangeSaved = true;
      // Learn in the background so it never delays the conversation.
      void lifecycle.track(() => updateMemories(threadId, message.author.id));

      for (const [index, content] of replyMessageGroups.flat().entries()) {
        let typingDelay = getTypingDelay(content);
        if (index === 0) {
          // The indicator already showed while the reply was being written.
          typingDelay = Math.max(300, typingDelay - typedMs);
        } else {
          await wait(getPauseBetweenMessages());
        }
        await message.channel.sendTyping();
        await wait(typingDelay);
        await sendCharacterMessage(message.channel, character, content, { showName: index === 0 });
      }
      finishStage("complete");
      console.log("Character reply timing:", {
        messageId: message.id,
        model: getChatModel(),
        ...timings,
        totalMs: Math.round(performance.now() - receivedAt),
      });
    } catch (error) {
      console.error("Character reply failed timing:", {
        messageId: message.id,
        failedStage: stage,
        ...timings,
        failedStageMs: Math.round(performance.now() - stageStartedAt),
        totalMs: Math.round(performance.now() - receivedAt),
      });
      logError("Character conversation failed:", error);

      await message.channel.send({
        content: exchangeSaved
          ? "The reply was saved, but I couldn’t deliver it completely."
          : "I couldn’t complete that reply. Please try again.",
        allowedMentions: { parse: [] },
      }).catch((error) => logError("Could not send an error message:", error));
    }
  });

  conversationQueues.set(channelId, task);

  try {
    await task;
  } finally {
    releaseChat();
    if (conversationQueues.get(channelId) === task) {
      conversationQueues.delete(channelId);
    }
  }
}));








client.on(Events.InteractionCreate, lifecycle.handle(async (interaction) => {
  try {
    if (
      interaction.isButton() &&
      interaction.customId.startsWith("character:avatar:retry:")
    ) {
      await handleCharacterAvatarRetry(interaction);
      return;
    }

    if (
      interaction.isStringSelectMenu() &&
      interaction.customId.startsWith("character:avatar:select:")
    ) {
      await handleCharacterAvatarSelect(interaction);
      return;
    }

    if (
      interaction.isButton() &&
      interaction.customId.startsWith("character:avatar:more:")
    ) {
      await handleCharacterAvatarMore(interaction);
      return;
    }

    if (interaction.isButton() && interaction.customId.startsWith(DESCRIBE_PREFIX)) {
      await handleDescribePictureButton(interaction);
      return;
    }

    if (interaction.isButton() && interaction.customId.startsWith(EDIT_PREFIX)) {
      await handleCharacterEditButton(interaction);
      return;
    }

    if (
      interaction.isMessageComponent() &&
      interaction.customId.startsWith("character:memory:")
    ) {
      await handleMemoryComponent(interaction);
      return;
    }

    if (interaction.isButton() && interaction.customId.startsWith(DELETE_PREFIX)) {
      await handleCharacterDeleteButton(interaction);
      return;
    }

    if (interaction.isButton() && interaction.customId.startsWith("checkins:")) {
      await handleCheckInButton(interaction);
      return;
    }

    if (interaction.isMessageComponent() && interaction.customId.startsWith(MENU_PREFIX)) {
      await handleMenuComponent(interaction);
      return;
    }

    if (interaction.isChatInputCommand() && interaction.commandName === "menu") {
      await handleMenuCommand(interaction);
      return;
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith(DESCRIBE_PREFIX)) {
      await handleDescribePictureModal(interaction);
      return;
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith(MENU_PREFIX)) {
      await handleMenuModal(interaction);
      return;
    }

    if (interaction.isModalSubmit() && interaction.customId === "checkins:save") {
      await handleCheckInModal(interaction);
      return;
    }

    if (interaction.isModalSubmit() && interaction.customId === "character:create") {
      await handleCharacterModal(interaction);
      return;
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith(EDIT_PREFIX)) {
      await handleCharacterEditModal(interaction);
    }
  } catch (error) {
    logError("Character interaction failed:", error);
    
    const errorReply = {
      content: "Something went wrong. Please try again.",
    };

    if (interaction.isRepliable()) {
      if (interaction.deferred) {
        await interaction.editReply(errorReply).catch((error) => logError("Could not send an error message:", error));
      } else if (!interaction.replied) {
        await interaction.reply({
          ...errorReply,
          flags: MessageFlags.Ephemeral,
        }).catch((error) => logError("Could not send an error message:", error));
      }
    }

  }
}));

async function startBot() {
  checkChatSettings();
  console.log(`Chat model: ${getChatModel()}`);
  await connectToDatabase();
  // A signal may arrive while MongoDB is connecting.
  if (lifecycle.stopping) return;
  await client.login(process.env.DISCORD_TOKEN);
}

lifecycle.track(startBot).catch(() => {
  void lifecycle.shutdown("startup failure", 1);
});
