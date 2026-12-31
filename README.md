# Discord AI Social Agent

An experimental AI-powered social agent designed to participate naturally in Discord conversations.

Unlike traditional chatbots that simply respond whenever they receive a command, this project focuses on creating an AI character that behaves more like a member of a group chat. The agent can maintain a consistent personality, remember previous conversations, decide when it should speak, and generate context-aware responses.

The long-term goal is to explore how LLM-powered agents can behave naturally in real-time social environments.

---

## Features

### AI-Generated Conversations

Messages are generated using a Large Language Model while taking recent conversation history into account.

Instead of treating each message independently, the agent builds conversational context before generating a response.

Example:

```text
Andy: anyone playing valorant tonight?

Friend: probably around 9

AI: yeah i'll probably be around then
```

Rather than responding like a traditional assistant:

```text
Certainly! I would be happy to play Valorant with you at 9 PM.
```

---

### Dynamic Response Decisions

The AI does not need to respond to every message.

Before generating a response, the system evaluates whether the agent should participate in the conversation.

Possible signals include:

- Was the agent directly mentioned?
- Is someone asking a question?
- Is the agent already part of the conversation?
- How long has it been since the agent last spoke?
- Is the current topic relevant to the agent?
- How active is the conversation?
- Would responding interrupt another conversation?

Example decision:

```json
{
  "mentioned": false,
  "questionAsked": true,
  "activeConversation": true,
  "topicRelevant": true,
  "messagesSinceLastResponse": 4,
  "responseProbability": 0.82
}
```

---

### Configurable Personality

Each AI character can have its own personality configuration.

Example:

```json
{
  "name": "Milo",
  "personality": [
    "casual",
    "sarcastic",
    "friendly"
  ],
  "interests": [
    "gaming",
    "technology",
    "music"
  ],
  "messageStyle": {
    "averageLength": "short",
    "usesEmojis": false,
    "capitalization": "casual"
  }
}
```

The personality layer can influence:

- vocabulary
- humor
- interests
- response length
- emoji usage
- capitalization
- conversational style

---

## Conversation Memory

The agent can maintain memory across conversations.

### Short-Term Memory

Stores recent conversation messages so the AI understands what people are currently discussing.

```text
User A: are we still meeting tomorrow?

User B: yeah probably around 2

AI: 2 works for me
```

### Long-Term Memory

Important information can optionally be stored for later conversations.

Examples:

```text
User prefers playing support in Valorant.

User has class on Monday mornings.

The group normally plays games on Friday nights.
```

Instead of sending every previous message to the LLM, relevant memories can be retrieved when needed.

---

## Architecture

```text
Discord
   │
   ▼
Message Listener
   │
   ▼
Conversation Manager
   │
   ├──► Short-Term Memory
   │
   ├──► Long-Term Memory
   │
   ▼
Response Decision Engine
   │
   ├── Ignore
   │
   └── Respond
          │
          ▼
     Context Builder
          │
          ├── Personality
          ├── Memories
          ├── Recent Messages
          └── User Context
          │
          ▼
        LLM
          │
          ▼
 Natural Response Processing
          │
          ▼
       Discord
```

---

## Project Structure

```text
discord-ai-social-agent/
│
├── src/
│   │
│   ├── discord/
│   │   ├── client.js
│   │   ├── messageHandler.js
│   │   └── events/
│   │
│   ├── agent/
│   │   ├── agent.js
│   │   ├── shouldRespond.js
│   │   ├── contextBuilder.js
│   │   └── personality.js
│   │
│   ├── llm/
│   │   ├── provider.js
│   │   └── generateResponse.js
│   │
│   ├── memory/
│   │   ├── shortTermMemory.js
│   │   ├── longTermMemory.js
│   │   └── retrieval.js
│   │
│   ├── database/
│   │   └── database.js
│   │
│   └── utils/
│       └── helpers.js
│
├── config/
│   └── persona.json
│
├── tests/
│
├── .env.example
├── .gitignore
├── package.json
└── README.md
```

---

## Technology Stack

### Backend

- Node.js
- JavaScript
- Discord.js

### AI

- Large Language Model API
- Prompt engineering
- Context management
- Optional embedding-based memory retrieval

### Database

Initial implementation:

- SQLite

Possible future implementations:

- PostgreSQL
- Supabase
- MongoDB
- Vector database

### Future Dashboard

A React + Vite dashboard could be added for managing characters and viewing the agent's state.

---

## Response Pipeline

When a Discord message is received, the system follows several steps.

```text
1. Receive message
        ↓
2. Store message
        ↓
3. Analyze conversation
        ↓
4. Decide whether to respond
        ↓
5. Retrieve relevant memories
        ↓
6. Build LLM context
        ↓
7. Generate response
        ↓
8. Apply personality/style
        ↓
9. Send response
```

---

## Example

Conversation:

```text
Andy:
anyone getting on tonight

Alex:
maybe after dinner

AI:
what time

Alex:
probably like 8:30

AI:
yeah i'll be on
```

Internally:

```text
Incoming message
        ↓
Agent currently participating? YES
        ↓
Message relevant? YES
        ↓
Should respond? YES
        ↓
Retrieve recent conversation
        ↓
Apply personality
        ↓
Generate short response
```

---

# Roadmap

## Phase 1 — Discord Foundation

Create the basic Discord integration.

- [ ] Initialize Node.js project
- [ ] Install Discord.js
- [ ] Create Discord client
- [ ] Listen for incoming messages
- [ ] Send messages
- [ ] Add environment variable configuration
- [ ] Ignore messages generated by the agent itself

---

## Phase 2 — LLM Integration

Connect the Discord message system to an LLM.

- [ ] Create LLM provider module
- [ ] Send Discord messages to the model
- [ ] Generate responses
- [ ] Handle API errors
- [ ] Add response-length limits
- [ ] Add conversation context

---

## Phase 3 — Personality System

Create configurable AI characters.

- [ ] Add `persona.json`
- [ ] Character name
- [ ] Character description
- [ ] Personality traits
- [ ] Interests
- [ ] Speaking style
- [ ] Response length
- [ ] Emoji preferences

Example:

```json
{
  "name": "Milo",
  "description": "A college student who likes gaming and technology.",
  "traits": [
    "friendly",
    "casual",
    "sarcastic"
  ],
  "interests": [
    "Valorant",
    "AI",
    "music"
  ]
}
```

---

## Phase 4 — Short-Term Memory

Give the agent awareness of recent conversations.

- [ ] Store recent channel messages
- [ ] Track conversation participants
- [ ] Pass recent messages into the LLM
- [ ] Limit context length
- [ ] Remove outdated messages

---

## Phase 5 — Response Decision Engine

Allow the AI to decide when it should participate.

- [ ] Detect direct mentions
- [ ] Detect questions
- [ ] Track active conversations
- [ ] Calculate topic relevance
- [ ] Track time since previous response
- [ ] Generate response probability
- [ ] Allow agent to ignore conversations

Possible interface:

```js
const decision = await shouldRespond({
  message,
  recentMessages,
  currentConversation,
  personality
});

if (!decision.respond) {
  return;
}

await generateResponse();
```

---

## Phase 6 — Long-Term Memory

Allow the AI to remember useful information over time.

- [ ] Create memory database
- [ ] Extract important information from conversations
- [ ] Store user-related memories
- [ ] Retrieve relevant memories
- [ ] Add memory expiration
- [ ] Allow memories to be updated

Example:

```json
{
  "user": "Andy",
  "memory": "Usually plays Valorant around 9 PM.",
  "importance": 0.7
}
```

---

## Phase 7 — Natural Interaction

Improve conversational realism.

- [ ] Typing indicators
- [ ] Variable response delays
- [ ] Reactions
- [ ] Reply-to-message support
- [ ] Different message lengths
- [ ] Avoid repetitive responses
- [ ] Conversation cooldowns

---

## Phase 8 — Multiple Characters

Support multiple AI personalities.

```text
characters/
├── milo.json
├── luna.json
└── kai.json
```

Each character could have separate:

- personalities
- memories
- interests
- speaking styles
- conversation histories

---

## Phase 9 — Character Dashboard

Create a React dashboard for managing agents.

Potential features:

```text
Dashboard
│
├── Characters
├── Personality Editor
├── Memory Viewer
├── Conversation History
├── Agent Settings
└── Usage Analytics
```

Possible stack:

- React
- Vite
- Tailwind CSS
- Express
- SQLite/PostgreSQL

---

## Phase 10 — Advanced Agent Behavior

Possible future experiments:

- sentiment awareness
- topic tracking
- relationship modeling
- conversation summaries
- semantic memory search
- RAG-based memories
- voice channel support
- image understanding
- GIF/reaction selection
- tool usage
- web search
- multiple LLM providers

---

# Design Goals

The project focuses on four main ideas.

### Natural Conversation

Responses should sound appropriate for casual group conversations rather than like formal AI assistant responses.

### Selective Participation

The agent should understand that sometimes the most natural response is no response at all.

### Persistent Personality

The agent should maintain recognizable personality traits across conversations.

### Contextual Memory

Previous interactions should influence future conversations without requiring the entire conversation history to be sent to the model.

---

# Possible Research Questions

This project can also be used to experiment with questions such as:

- How should an AI decide when to join a group conversation?
- How much conversation history is necessary for natural responses?
- How should long-term memories be selected?
- How can personality consistency be measured?
- When should old memories be forgotten?
- How can repetitive LLM behavior be reduced?
- How should an AI distinguish conversations directed toward it from conversations between other users?

---

# Safety and Platform Notes

Discord provides official bot accounts and APIs for automated applications. Automating regular Discord user accounts may violate Discord's platform rules and can result in account restrictions or termination.

The core social-agent architecture in this repository is therefore designed to remain independent from any specific account type or chat platform.

Platform-specific integrations should follow the applicable platform's API rules and terms.

---

# Future Platform Support

Because the AI logic is separated from the Discord integration, additional adapters could eventually be added.

```text
Social Agent Core
        │
        ├── Discord Adapter
        ├── Web Chat Adapter
        ├── Slack Adapter
        └── Custom Chat Adapter
```

This allows the conversational agent, personality system, and memory architecture to remain reusable.

---

# Status

🚧 **Early Development**

Current focus:

```text
Phase 1 — Discord Foundation
```

---

# License

This project is intended for educational and experimental use.

License to be determined.

---

## Current Implementation (October 2026)

This section describes what is implemented in the repository today. The architecture, response pipeline, and roadmap above describe the longer-term project vision; they should not be read as features that are already implemented.

### Character Profiles

The bot registers one global command, `/menu`. It works in servers, where only the user sees it, and in the bot's direct messages. Everything else is done with buttons:

- **Choose a character** shows one of the user's saved profiles, with buttons for everything below. Each user can save up to 10 profiles.
- **New character** opens a form for a character's name, optional franchise/source, personality, and backstory, plus a checkbox for original characters that skips the avatar search. The name is the only required field. Once the character is saved, **Speaking style and greeting** opens a second form for those. Supplying the franchise/source helps Gemini identify the right character and find a matching avatar.
- **Chat** opens a private thread with the character in the current server. **Chat in DMs** makes this the character that answers in the user's direct messages instead.
- **Edit** changes the profile fields, the speaking style and greeting, or the picture. The forms open with the saved values filled in. **Find a picture** searches for profile pictures to choose from. **Upload a picture** takes an image of up to 10 MB.
- **Memories** shows what a character remembers about the user, and lets them delete chosen facts or all of them.
- **Delete** asks for confirmation before deleting a character, its memories, its saved conversation history, and any chat threads it has in servers.
- **Message settings** controls whether characters write first, with a time zone and quiet hours.

Each of these screens replaces the menu message and has a **Back** button. A character's page shortens long descriptions; the full text is under **Edit**.

The profile decides a character's voice. The prompt in `bot/src/ai/characterInput.js` treats its texting rules as defaults that the profile can override, and points out the character's own recent openings and repeated questions so replies vary.

Character creation searches for pictures and has Gemini check them, offering up to 10 with the best profile picture first. Small, very wide and very tall images are skipped before checking. If fewer than five pass, a second search with different words adds more. The first result is used by default; an ephemeral image picker lets the user preview and choose another result, or request 10 different images. **Describe the picture** searches with the user's own words, such as "smiling, school uniform". All searches use strict SafeSearch, and previously checked image URLs are excluded. Follow-up searches do not use the character-creation cooldown, although simultaneous lookups for the same user are still prevented. If lookup fails, the character is still saved and the avatar lookup can be retried. Each saved MongoDB document includes `ownerUserId`, the form fields, `avatarUrl`, `createdAt`, and `updatedAt`. MongoDB adds the document `_id`. Profiles are filtered by the invoking Discord user's ID for list and view operations.

Uploaded avatars, and copies of searched ones for use in direct messages, are resized to 128×128 and stored as emojis owned by the bot's Discord application, because links to Discord attachments expire. The bot removes the stored image when the avatar is replaced or the character is deleted. Discord allows 2,000 application emojis per bot. Avatars uploaded before this change were saved as expiring links and need to be uploaded again.

The database defaults to `discord_friend`. Character profiles are stored in `characters`; conversations and message history are stored in `conversations`. The bot creates the indexes it needs during startup.

### AI Conversations and Data

The bot sends the selected character profile, recent conversation context, and
the user's new message to Gemini, or to Claude when `CHAT_PROVIDER` is `claude`,
to generate replies. It stores conversation
messages in MongoDB, retaining up to 250 messages per conversation; up to the
most recent 20 are used to generate a reply. Gemini requests do not enable
provider-side conversation storage.

Characters also keep long-term memories. About every 10 messages, or sooner when
the user says something like "remember" or "call me", the bot sends the new
messages and the saved facts to Gemini, which adds, updates, or removes lasting
facts about the user. This adds one Gemini request each time. Facts are stored
in the `memories` collection, up to 100 per character, and up to 40 relevant
ones are included when generating a reply. Each character has its own memories
and never sees another character's. Users can see and delete them with
**Memories** in the menu. A deleted fact is not learned again from messages already
sent, although the character can still see the most recent 20 messages.

Characters can message users first by default. Each user's on/off choice, time
zone, and quiet hours are stored in `userSettings`. See "Create a Character and
Chat" below for how this works and its limits.

Users should be told that messages are processed by Gemini or Claude and saved in the
bot's MongoDB database. Deleting a character deletes its memories and saved
conversations and attempts to delete its associated chat threads. Establish an appropriate
privacy notice, consent process, and retention policy before inviting users.

### Setup and Run

Requirements: Node.js 20.19 or newer, a Discord bot application, and a MongoDB database. MongoDB Atlas is supported.

Copy `bot/.env.example` to `bot/.env` and fill in your own values:

```dotenv
DISCORD_TOKEN=your_discord_bot_token
DISCORD_CLIENT_ID=your_discord_application_id
MONGODB_URI=your_mongodb_connection_string
MONGODB_DATABASE=discord_friend
GEMINI_API_KEY=your_gemini_api_key
GEMINI_MODEL=gemini-3.5-flash-lite
BRAVE_SEARCH_API_KEY=your_brave_search_api_key
```

The token and application ID must belong to the same Discord application.
Gemini and Brave Search credentials are required: Gemini generates replies and
verifies avatars, while Brave Search finds avatar candidates. In the Discord
Developer Portal, invite the bot with the `bot` and `applications.commands`
scopes. The bot also uses the privileged Message Content intent.

`GEMINI_MODEL` is optional and defaults to `gemini-3.5-flash-lite`. On Gemini's
free tier, Google can use the messages to improve its products. On the paid tier
it does not, so turn on billing before inviting other people.

For MongoDB Atlas, create a database user under **Database Access**, allow the bot computer's IP under **Network Access**, and copy the Node.js URI from **Connect → Drivers**. Use the database user's credentials, not your Atlas website login. For an `mongodb+srv://` connection string, use the hostname exactly as Atlas provides it and do not add a port. URL-encode special characters in the password.

From the repository root:

```powershell
Set-Location bot
npm install
npm run deploy:commands
npm start
```

Register the global slash command with `npm run deploy:commands` when first
setting up the bot or whenever its command definition changes. Then `npm start`
connects to MongoDB and logs the bot in; it does not register commands.
Leave the process running while testing. Press **Ctrl+C** to stop it. Try
`/menu` in a server where the bot is installed, or message the bot directly.

### Inspecting Data in VS Code

Install the MongoDB for VS Code extension, choose **Add Connection**, and connect to the same Atlas cluster. Browse the `discord_friend` database and `characters` collection. Keep the URI private; do not commit it or post it in chat.

### Security and Development Notes

- `bot/.env` and `bot/node_modules/` are ignored by Git. Keep `bot/package-lock.json` tracked for repeatable installs.
- Check `git status` before committing and stage only files intended for the update. Never commit `.env` or paste tokens and database URIs into logs or screenshots.
- If a credential has been exposed, reset it in Discord or Atlas. Removing a secret in a later commit does not remove it from Git history.
- The bot stores conversation message content in MongoDB and sends message context to Gemini. Protect database access and credentials, disclose this processing to users, and establish a retention policy before using the bot with other people.

### Current Limitations

- Long-term memories are chosen by importance, matching words, and age once a character has more than 40; there is no embedding-based semantic search.
- Run the tests with `npm test` in `bot`. They do not run automatically, and deploys are manual. Validate a deploy in a private test server before broader use.








## Run the Bot and Add It to Other Servers

The bot runs as one hosted process and can serve multiple Discord servers.
Server owners only need an installation link; they do not need your code,
API keys, database credentials, or webhook URLs.

### 1. Configure the Discord Application

Open https://discord.com/developers/applications and select your application.

Under **Bot**:

- Enable **Message Content Intent**.
- Enable **Public Bot** if other people should be able to install it.
- Leave **Requires OAuth2 Code Grant** disabled for this basic installation flow.

Under **Installation**:

- Enable **Guild Install**.
- Select **Discord Provided Link**.
- Configure the Guild Install scopes:
  - `bot`
  - `applications.commands`

Give the bot these permissions:

- View Channels
- Send Messages
- Send Messages in Threads
- Read Message History
- Manage Webhooks
- Embed Links

Channel permission overrides must also allow the bot to perform these actions.
Users need permission to use application commands in the selected channel.

### 2. Deploy to Fly.io

The setup in `bot/fly.toml` and `bot/Dockerfile` runs one small, always-on
machine. It costs about $3.69 a month, which fits in the $5 of monthly usage in
Fly's Free plan once a card is added (prices checked December 2026).

First fill in `bot/.env` from `bot/.env.example`. Then install the Fly command
line tool. On Windows, in PowerShell:

```powershell
powershell -Command "iwr https://fly.io/install.ps1 -useb | iex"
```

On macOS use `brew install flyctl`. Open a new terminal and run these from the
repository root, replacing `my-discord-friend` with a name of your own:

```powershell
cd bot
fly auth signup
fly apps create my-discord-friend
Get-Content .env | Where-Object { $_ -match '^[A-Z_]+=.+' } | fly secrets import --stage -a my-discord-friend
fly deploy --ha=false -a my-discord-friend
```

On macOS or Linux, the secrets line is:

```bash
grep -E '^[A-Z_]+=.+' .env | fly secrets import --stage -a my-discord-friend
```

Use `fly auth login` if you already have an account. Keep `--ha=false`, because
two running copies would both reply. Each deploy registers the slash commands
before it starts the bot, so `npm run deploy:commands` is only for local use.

The bot also needs access to MongoDB Atlas under **Network Access**. Fly's
outgoing address can change, so choose one:

- Allow `0.0.0.0/0`. This is free, but the database then relies on its password
  alone, so use a long generated one.
- Run `fly ips allocate-egress -a my-discord-friend -r iad` and allow only the
  IPv4 address it prints. This costs $3.60 a month and brings the total above
  the free usage.

Any other host that runs a Dockerfile as an always-on worker also works. Run
exactly one instance.

### Choose Who Writes the Messages

`CHAT_PROVIDER` picks the AI behind replies, greetings, and check-ins:

- `gemini` (the default) uses `GEMINI_MODEL`.
- `claude` uses `CLAUDE_MODEL`, which defaults to `claude-sonnet-5-6`. It costs
  more, and needs an `ANTHROPIC_API_KEY` from https://platform.claude.com with
  credits on the account.

Avatars and long-term memories always use Gemini, so `GEMINI_API_KEY` is needed either way. To add the
Claude key without leaving it in your terminal history, put it in `bot/.env` and
run the `fly secrets import` line above without `--stage`. After that, switch at
any time. The bot restarts with the new setting:

```bash
fly secrets set CHAT_PROVIDER=claude -a my-discord-friend
fly secrets set CHAT_PROVIDER=gemini -a my-discord-friend
```

The `Chat model:` line in the logs shows which one is running. Saved characters
and conversations carry over.

### 3. Confirm the Bot is Running

```bash
fly logs -a my-discord-friend
```

Look for `Logged in as ...`. Stop any copy on your own computer to prevent
duplicate replies. To deploy a later change, run the `fly deploy` line again.

### 4. Install the Bot in a Server

Copy the installation link from the application's **Installation** page.

Open the link, select **Add to server**, choose a server you are authorized
to manage, and approve the requested permissions.

The same installation link can be used for other servers. Registering global
commands does not automatically install the bot into a server.

### 5. Create a Character and Chat

1. Run `/menu` in a server with the bot, or send the bot a direct message.
2. Press **New character** and enter the name and any optional details. After it saves, press **Speaking style and greeting** if you want to add those.
3. Press **Chat**, then open the thread the bot links to and write there. To chat in direct messages instead, press **Chat in DMs**.

In a server, each character gets a private thread per user and appears as the
sender with its own name and picture. Other members cannot see the thread, but
Discord always lets the server's owner, anyone with **Administrator**, and
anyone with **Manage Threads** open it. A bot cannot prevent that. Server admins
cannot open direct messages with the bot. The bot needs **Create Private
Threads**, **Send Messages in Threads** and **Manage Webhooks** in the channel.

In direct messages, all of a user's characters share one direct message channel, and the last one
opened answers. Each keeps its own conversation. In direct messages a bot has a
single name and picture, so each reply starts with the character's picture and
name instead. A character's history carries over between threads and direct
messages when the chat is opened from the menu.

If you don't set a greeting, the bot generates a short one from the character's
profile when it is created. You can replace it with **Edit**. A greeting you
enter yourself is used as-is.

Characters can also message first. In direct messages, only the character you are
talking to does. After the
user goes quiet for 3 to 8 minutes (less for clingy characters), the character
usually keeps the chat going. Later, it looks at the recent conversation, its own
personality, and the user's local time, then either writes, picks a later
moment (for example, after an exam the user mentioned), or stays silent.

- **Settings:** **Message settings** in the menu turns this on or off for all of a user's
  characters and sets a time zone and quiet hours (22:00 to 08:00 by default).
  Quiet hours do not stop a character from continuing a chat that just paused.
  Without a time zone, characters only write near times of day when the user has
  written before. Telling a character to stop also pauses it until the next
  message.
- **Limits:** After 2 unanswered messages in a chat, the character waits for a
  reply. Each silence uses at most 6 decisions (one model request each, plus one
  retry if a draft repeats an earlier message). Quiet hours use none. The limits
  are in `bot/src/ai/checkInPolicy.js`.
- **For the bot owner:** Set `CHECK_INS_ENABLED` to `false` in
  `bot/src/discord/checkIns.js` to turn this off for everyone.

Existing conversations receive a schedule after the user next sends a message.

No manual webhook setup is required from server owners.

### Troubleshooting

- **No `/menu` command:** Confirm the application is installed with the
  correct scopes, global registration succeeded, and channel command permissions
  allow access. Refresh Discord if necessary.
- **Bot is offline:** Check the hosting logs and confirm the process is running.
- **No direct message arrives:** The user must allow direct messages from the
  server they share with the bot, in that server's privacy settings.
- **Replies fail in an old thread:** Check Manage Webhooks in the parent channel.
- **Ordinary messages receive no response:** Check Message Content Intent,
  thread membership, and the runtime logs.
- **Character creation reports an avatar lookup failure:** Check the
  `Avatar lookup failed:` log, confirm Gemini and Brave Search credentials and
  quota, and use the avatar retry button on the saved character. Character
  details are saved even when no suitable image is found.
