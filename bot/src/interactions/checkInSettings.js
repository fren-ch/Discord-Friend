const { MessageFlags } = require("discord.js");
const { getUserSettings, updateUserSettings } = require("../database/characters");
const { getQuietHours, normalizeTimeZone } = require("../ai/checkInPolicy");

const TIME_ZONES = ["UTC", ...Intl.supportedValuesOf("timeZone").filter((zone) => zone !== "UTC")];

async function respondWithTimeZones(interaction) {
  const search = interaction.options.getFocused().trim().toLowerCase().replace(/\s+/g, "_");
  await interaction.respond(
    TIME_ZONES.filter((zone) => zone.toLowerCase().includes(search))
      .slice(0, 25)
      .map((zone) => ({ name: zone, value: zone }))
  );
}

function formatHour(hour) {
  return `${String(hour).padStart(2, "0")}:00`;
}

function describeSettings(settings) {
  if (settings?.checkInsEnabled === false) {
    return "Your characters will not message you first. Turn this back on with `/character checkins enabled:True`.";
  }
  const lines = ["Your characters may message you first when the conversation gives them a reason."];
  if (settings?.timeZone) {
    const { start, end } = getQuietHours(settings);
    lines.push(start === end
      ? `Time zone: ${settings.timeZone}. Quiet hours are off.`
      : `Time zone: ${settings.timeZone}. Quiet hours: ${formatHour(start)} to ${formatHour(end)}, except to continue a chat you were just having.`);
  } else {
    lines.push("I don't know your time zone, so they only write around times of day when you have written before. Set it with the `timezone` option to use quiet hours.");
  }
  return lines.join("\n");
}

async function handleCheckInSettingsCommand(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const reply = (content) => interaction.editReply({ content, allowedMentions: { parse: [] } });

  const enabled = interaction.options.getBoolean("enabled");
  const requestedZone = interaction.options.getString("timezone");
  const quietStart = interaction.options.getInteger("quiet-start");
  const quietEnd = interaction.options.getInteger("quiet-end");

  const changes = {};
  if (enabled !== null) changes.checkInsEnabled = enabled;
  if (requestedZone !== null) {
    changes.timeZone = normalizeTimeZone(requestedZone);
    if (!changes.timeZone) {
      await reply("I don't recognize that time zone. Pick one from the list, for example Europe/Paris. Nothing was changed.");
      return;
    }
  }
  if (quietStart !== null) changes.quietStart = quietStart;
  if (quietEnd !== null) changes.quietEnd = quietEnd;

  if (Object.keys(changes).length === 0) {
    await reply(describeSettings(await getUserSettings(interaction.user.id)));
    return;
  }

  const settings = await updateUserSettings(interaction.user.id, changes);
  await reply(describeSettings(settings) +
    (enabled ? "\nEach character starts again after you next write to them." : ""));
}

module.exports = { handleCheckInSettingsCommand, respondWithTimeZones };
