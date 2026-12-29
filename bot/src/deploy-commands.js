// Registers the bot's commands with Discord.
const path = require("node:path");
require("dotenv").config({
  path: path.join(__dirname, "../.env"),
});
const { REST, Routes, SlashCommandBuilder } = require("discord.js");

const { DISCORD_TOKEN, DISCORD_CLIENT_ID } = process.env;

// Everything else is done with the menu's buttons.
const menuCommand = new SlashCommandBuilder()
  .setName("menu")
  .setDescription("Chat with your characters, or create and change them");

async function deployCommands() {
  if (!DISCORD_TOKEN || !DISCORD_CLIENT_ID) {
    throw new Error("Missing DISCORD_TOKEN or DISCORD_CLIENT_ID in bot/.env");
  }

  const rest = new REST({ version: "10" }).setToken(DISCORD_TOKEN);
  await rest.put(
    Routes.applicationCommands(DISCORD_CLIENT_ID),
    { body: [menuCommand.toJSON()] }
  );
  console.log("Registered /menu globally.");
}

if (require.main === module) {
  deployCommands().catch((error) => {
    console.error("Command registration failed:", error.message);
    process.exitCode = 1;
  });
}

module.exports = { menuCommand };
