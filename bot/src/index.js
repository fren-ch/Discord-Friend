const { createLifecycle } = require("./lifecycle");
const { openCharacterChat, ChatSetupError } = require("./discord/chatRecovery");
const { LimitError, reserveChat } = require("./limits/requestLimits");
require("dotenv").config();

const {
  Client,
  GatewayIntentBits,
  Events,
  MessageFlags,
  EmbedBuilder,
  ChannelType,
  WebhookClient,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require("discord.js");



const {
  sendCharacterMessage,
} = require("./discord/characterWebhooks");

const { buildCharacterModal } = require("./commands/character");
const {
  handleCharacterAvatarCommand,
  handleCharacterAvatarMore,
  handleCharacterAvatarRetry,
  handleCharacterAvatarSelect,
  handleCharacterModal,
} = require("./interactions/characterModal");
const {
  EDIT_PREFIX,
  handleCharacterEditButton,
  handleCharacterEditCommand,
  handleCharacterEditModal,
  handleCharacterListCommand,
} = require("./interactions/characterEdit");
const { removeStoredAvatar } = require("./discord/avatarStorage");
const {
  handleMemoriesCommand,
  handleMemoryComponent,
} = require("./interactions/memories");
const {
  handleCheckInSettingsCommand,
  respondWithTimeZones,
} = require("./interactions/checkInSettings");
const { recallMemories, updateMemories } = require("./memory/longTermMemory");
const { buildCharacterInput } = require("./ai/characterInput");
const { generateCharacterReply } = require("./ai/gemini");
const { checkChatSettings, getChatModel } = require("./ai/model");
const { DEFAULT_AVATAR_URL } = require("./ai/characterAvatar");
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
  getCharactersByOwner,
  getCharacterById,
  getConversationsByCharacter,
  deleteCharacterAndConversations,
  createConversation,
  getConversationByCharacter,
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
    GatewayIntentBits.MessageContent,
  ],
});

const lifecycle = createLifecycle({ client, closeDatabase });

process.on("SIGTERM", () => { void lifecycle.shutdown("SIGTERM"); });
process.on("SIGINT", () => { void lifecycle.shutdown("SIGINT"); });

client.once(Events.ClientReady, (readyClient) => {
  console.log(`Logged in as ${readyClient.user.tag}`);
  lifecycle.track(() => startCheckInScheduler(client));
});



// Each thread processes one message at a time.
const openingConversations = new Set();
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
    console.error("Typing indicator failed:", error);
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

  if (message.inGuild() && message.content.trim().toLowerCase() === "!help") {
    const helpEmbed = new EmbedBuilder()
      .setTitle("Character Bot Help")
      .setDescription("Manage your characters with these slash commands:")
      .addFields(
        { name: "/character create", value: "Create and save a character." },
        { name: "/character list", value: "List your saved characters." },
        { name: "/character edit", value: "Change a character's profile, speaking style, or greeting." },
        { name: "/character chat", value: "Start or continue a chat with one of your characters." },
        { name: "/character view", value: "View a saved character's details." },
        { name: "/character avatar", value: "Change a saved character's profile picture." },
        { name: "/character checkins", value: "Choose if and when characters may message you first." },
        { name: "/character memories", value: "See or delete what a character remembers about you." },
        { name: "/character delete", value: "Delete a character, its memories, and its saved chat history." }
      )
      .setFooter({ text: "Use these commands in a server text channel." });

    await message.reply({
      embeds: [helpEmbed],
      allowedMentions: { parse: [] },
    });
    return;
  }

  if (
    !message.inGuild() ||
    !message.channel.isThread() ||
    !message.content.trim()
  ) {
    return;
  }

  const threadId = message.channel.id;
  const receivedAt = performance.now();

  let releaseChat;
  let joined = false;
  try {
    // Check ownership before reserving a slot; reload history in the queue.
    const ownedConversation = await getConversationByThread(threadId, message.author.id);
    if (!ownedConversation) return;
    // A message sent before the character starts answering joins the same reply.
    joined = inbox.join(threadId, message);
    if (!joined) {
      releaseChat = reserveChat(message.author.id);
      inbox.open(threadId, message);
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
      console.error("Check-in activity update failed:", error);
      return;
    }
    if (releaseChat) {
      inbox.discard(threadId);
      releaseChat();
    }
    if (!(error instanceof LimitError)) {
      console.error("Chat admission failed:", error);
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
    conversationQueues.get(threadId) || Promise.resolve();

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
      const userMessage = await inbox.collect(threadId);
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

      const character = await getCharacterById(
        conversation.characterId.toString(),
        message.author.id
      );
      finishStage("buildInput");

      if (!character) {
        return;
      }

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
        await sendCharacterMessage(message.channel, {
          username: character.name,
          avatarURL: character.avatarUrl || DEFAULT_AVATAR_URL,
          content,
        });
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
      console.error("Character conversation failed:", error);

      await message.channel.send({
        content: exchangeSaved
          ? "The reply was saved, but I couldn’t deliver it completely."
          : "I couldn’t complete that reply. Please try again.",
        allowedMentions: { parse: [] },
      }).catch(console.error);
    }
  });

  conversationQueues.set(threadId, task);

  try {
    await task;
  } finally {
    releaseChat();
    if (conversationQueues.get(threadId) === task) {
      conversationQueues.delete(threadId);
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

    if (
      interaction.isButton() &&
      interaction.customId.startsWith("character:delete:")
    ) {
      const [, , action, ownerUserId, characterId] =
        interaction.customId.split(":");

      if (interaction.user.id !== ownerUserId) {
        await interaction.reply({
          content: "Only the user who started this deletion can confirm it.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (action === "cancel") {
        await interaction.update({
          content: "Character deletion canceled.",
          components: [],
        });
        return;
      }

      if (action !== "confirm") {
        return;
      }

      await interaction.deferUpdate();

      try {
        const character = await getCharacterById(characterId, ownerUserId);
        if (!character) {
          await interaction.editReply({
            content: "This character is no longer available to delete.",
            components: [],
          });
          return;
        }

        const conversations = await getConversationsByCharacter(
          ownerUserId,
          character._id
        );

        for (const conversation of conversations) {
          try {
            const guild = await client.guilds.fetch(conversation.guildId);
            const thread = await guild.channels.fetch(conversation.threadId);
            if (thread) {
              await thread.delete("Character deleted by its owner");
            }
          } catch (error) {
            if (error.code !== 10003) {
              throw error;
            }
          }
        }

        const deleted = await deleteCharacterAndConversations(
          characterId,
          ownerUserId
        );
        if (deleted) await removeStoredAvatar(client, character.avatarEmojiId);

        await interaction.editReply({
          content: deleted
            ? `Deleted **${character.name}**, its memories, its saved conversation history, and its chat threads.`
            : "This character was already deleted or is no longer available.",
          components: [],
        });
      } catch (error) {
        console.error("Character deletion failed:", error);
        await interaction.editReply({
          content:
            "Character deletion could not be completed. Some chat threads may already have been deleted; check your saved characters before retrying.",
          components: [],
        });
      }
      return;
    }

    if (
      interaction.isAutocomplete() &&
      interaction.commandName === "character" &&
      interaction.options.getSubcommand() === "checkins"
    ) {
      await respondWithTimeZones(interaction);
      return;
    }

    // Let users select their own characters by name for chat and deletion.
    if (
      interaction.isAutocomplete() &&
      interaction.commandName === "character" &&
      (
        ["avatar", "chat", "delete", "edit", "memories", "view"].includes(interaction.options.getSubcommand())
      )
    ) {
      const search = interaction.options.getFocused().toLowerCase();
      const characters = await getCharactersByOwner(interaction.user.id);

      const choices = characters
        .filter((character) =>
          character.name.toLowerCase().includes(search)
        )
        .slice(0, 25)
        .map((character) => ({
          name: `${character.name} (${character._id.toString().slice(-6)})`,
          value: character._id.toString(),
        }));

      await interaction.respond(choices);
      return;
    }


    if (
      interaction.isChatInputCommand() &&
      interaction.commandName === "character"
    ) {
      const subcommand = interaction.options.getSubcommand();


      // Handle the /character subcommands
      if (subcommand === "chat") {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        if (!interaction.inGuild() || interaction.channel?.type !== ChannelType.GuildText) {
          await interaction.editReply("Use this command in a regular server text channel.");
          return;
        }

        const characterId = interaction.options.getString("character", true);
        const openingKey = `${interaction.guildId}:${interaction.user.id}:${characterId}`;
        if (openingConversations.has(openingKey)) {
          await interaction.editReply("I'm already opening this character's chat. Please wait.");
          return;
        }
        openingConversations.add(openingKey);
        try {
          const character = await getCharacterById(characterId, interaction.user.id);
          if (!character) {
            await interaction.editReply("Please select one of your saved characters.");
            return;
          }
          const { thread, resumed, warning, tip } = await openCharacterChat(interaction, character);
          await interaction.editReply({
            content: `${resumed ? "Continue your chat" : "Your chat is ready"} with ${character.name}: <#${thread.id}>` +
              (warning ? `\n${warning}` : "") + (tip ? `\n${tip}` : ""),
            allowedMentions: { parse: [] },
          });
        } catch (error) {
          if (!(error instanceof ChatSetupError)) console.error("Chat setup failed:", error);
          await interaction.editReply({
            content: error instanceof ChatSetupError
              ? error.message
              : "I couldn't finish opening your chat. Check the bot logs and channel permissions.",
            allowedMentions: { parse: [] },
          }).catch(console.error);
        } finally {
          openingConversations.delete(openingKey);
        }
        return;
      }

      if (subcommand === "create") {
        await interaction.showModal(buildCharacterModal());
        return;
      }

      if (subcommand === "list") {
        await handleCharacterListCommand(interaction);
        return;
      }

      if (subcommand === "edit") {
        await handleCharacterEditCommand(interaction);
        return;
      }

      if (subcommand === "memories") {
        await handleMemoriesCommand(interaction);
        return;
      }

      if (subcommand === "checkins") {
        await handleCheckInSettingsCommand(interaction);
        return;
      }

      if (subcommand === "avatar") {
        await handleCharacterAvatarCommand(interaction);
        return;
      }

      if (subcommand === "delete") {
        await interaction.deferReply({
          flags: MessageFlags.Ephemeral,
        });

        const characterId = interaction.options.getString("character", true);
        const character = await getCharacterById(
          characterId,
          interaction.user.id
        );
        if (!character) {
          await interaction.editReply({
            content: "I could not find that profile in your saved characters.",
          });
          return;
        }

        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(
              `character:delete:confirm:${interaction.user.id}:${character._id}`
            )
            .setLabel("Delete character")
            .setStyle(ButtonStyle.Danger),
          new ButtonBuilder()
            .setCustomId(
              `character:delete:cancel:${interaction.user.id}:${character._id}`
            )
            .setLabel("Cancel")
            .setStyle(ButtonStyle.Secondary)
        );

        await interaction.editReply({
          content:
            `Are you sure you want to permanently delete **${character.name}**? ` +
            "This also deletes its memories, saved conversation history, and chat threads.",
          components: [row],
          allowedMentions: { parse: [] },
        });
        return;
      }

      if (subcommand === "view") {
        await interaction.deferReply({
          flags: MessageFlags.Ephemeral,
        });

        const id = interaction.options.getString("character", true);
        const character = await getCharacterById(id, interaction.user.id);

        if (!character) {
          await interaction.editReply({
            content: "I could not find that profile in your saved characters.",
          });
          return;
        }

        const embed = new EmbedBuilder()
          .setTitle(character.name)
          .setThumbnail(character.avatarUrl || DEFAULT_AVATAR_URL)
          .addFields(
            { name: "Franchise / source", value: character.franchise || "(not set)" },
            { name: "Personality", value: character.personality || "(not set)" },
            { name: "Backstory", value: character.backstory || "(not set)" },
            {
              name: "Speaking style",
              value: character.speakingStyle || "(not set)",
            },
            { name: "Greeting", value: character.greeting || "(not set)" }
          );

        await interaction.editReply({
          embeds: [embed],
          allowedMentions: { parse: [] },
        });
        return;
      }
    }

    if (interaction.isModalSubmit() && interaction.customId === "character:create") {
      await handleCharacterModal(interaction);
      return;
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith(EDIT_PREFIX)) {
      await handleCharacterEditModal(interaction);
    }
  } catch (error) {
    console.error("Character interaction failed:", error);
    
    const errorReply = {
      content: "Something went wrong. Please try again.",
    };

    if (interaction.isRepliable()) {
      if (interaction.deferred) {
        await interaction.editReply(errorReply).catch(console.error);
      } else if (!interaction.replied) {
        await interaction.reply({
          ...errorReply,
          flags: MessageFlags.Ephemeral,
        }).catch(console.error);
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
