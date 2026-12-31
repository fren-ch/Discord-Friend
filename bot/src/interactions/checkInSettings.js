const {
  ButtonBuilder,
  ButtonStyle,
  LabelBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require("discord.js");
const { getUserSettings, updateUserSettings } = require("../database/characters");
const { getQuietHours, normalizeTimeZone } = require("../ai/checkInPolicy");
const { backButton, screen } = require("./views");

const TIME_ZONES = Intl.supportedValuesOf("timeZone");

// Accepts a full zone name, or just its city, such as "Los Angeles".
function findTimeZone(text) {
  const zone = normalizeTimeZone(text);
  if (zone) return zone;
  const city = text.trim().toLowerCase().replace(/\s+/g, "_");
  return TIME_ZONES.find((name) => name.toLowerCase().split("/").at(-1) === city) || null;
}

function formatHour(hour) {
  return `${String(hour).padStart(2, "0")}:00`;
}

function describeSettings(settings) {
  if (settings?.checkInsEnabled === false) {
    return "Your characters will not message you first. They still reply when you write.";
  }
  const lines = ["Your characters may message you first when the conversation gives them a reason."];
  if (settings?.timeZone) {
    const { start, end } = getQuietHours(settings);
    lines.push(start === end
      ? `Time zone: ${settings.timeZone}. Quiet hours are off.`
      : `Time zone: ${settings.timeZone}. Quiet hours: ${formatHour(start)} to ${formatHour(end)}, except to continue a chat you were just having.`);
  } else {
    lines.push("I don't know your time zone, so they only write around times of day when you have written before. Set it to use quiet hours.");
  }
  return lines.join("\n");
}

function settingsView(settings, notice = "") {
  const off = settings?.checkInsEnabled === false;
  return screen({
    title: "Message settings",
    description: describeSettings(settings),
    notice,
    rows: [[
      new ButtonBuilder()
        .setCustomId(`checkins:${off ? "on" : "off"}`)
        .setLabel(off ? "Let characters message first" : "Stop characters messaging first")
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId("checkins:edit")
        .setLabel("Time zone and quiet hours")
        .setStyle(ButtonStyle.Secondary),
      backButton(),
    ]],
  });
}

function buildSettingsModal(settings) {
  const { start, end } = getQuietHours(settings);
  const field = (id, label, value, placeholder, maxLength) => {
    const input = new TextInputBuilder()
      .setCustomId(id)
      .setStyle(TextInputStyle.Short)
      .setPlaceholder(placeholder)
      .setMaxLength(maxLength);
    if (value) input.setValue(value);
    return new LabelBuilder().setLabel(label).setTextInputComponent(input);
  };
  return new ModalBuilder()
    .setCustomId("checkins:save")
    .setTitle("Time zone and quiet hours")
    .addLabelComponents(
      field("timezone", "Your time zone or city", settings?.timeZone, "Los Angeles", 60),
      field("quiet-start", "Quiet from (hour, 0 to 23)", String(start), "22", 2),
      field("quiet-end", "Quiet until (hour, 0 to 23)", String(end), "8", 2)
    );
}

async function handleCheckInSettings(interaction) {
  await interaction.deferUpdate();
  await interaction.editReply(settingsView(await getUserSettings(interaction.user.id)));
}

async function handleCheckInButton(interaction) {
  const action = interaction.customId.split(":")[1];
  if (action === "edit") {
    await interaction.showModal(buildSettingsModal(await getUserSettings(interaction.user.id)));
    return;
  }
  await interaction.deferUpdate();
  const enabled = action === "on";
  const settings = await updateUserSettings(interaction.user.id, { checkInsEnabled: enabled });
  await interaction.editReply(settingsView(
    settings, enabled ? "Turned on. Each character starts again after you next write to them." : "Turned off."
  ));
}

async function handleCheckInModal(interaction) {
  // The form opens from the settings screen, which then shows the result.
  await interaction.deferUpdate();
  const refuse = async (reason) => interaction.editReply(settingsView(
    await getUserSettings(interaction.user.id), `${reason} Nothing was changed.`
  ));
  const timeZone = findTimeZone(interaction.fields.getTextInputValue("timezone"));
  if (!timeZone) {
    await refuse("I don't recognize that time zone. Try a large city in it, for example Los Angeles.");
    return;
  }
  const [quietStart, quietEnd] = ["quiet-start", "quiet-end"]
    .map((id) => interaction.fields.getTextInputValue(id).trim());
  if (![quietStart, quietEnd].every((hour) => /^\d{1,2}$/.test(hour) && Number(hour) < 24)) {
    await refuse("Please enter quiet hours as whole numbers from 0 to 23.");
    return;
  }
  const settings = await updateUserSettings(interaction.user.id, {
    timeZone, quietStart: Number(quietStart), quietEnd: Number(quietEnd),
  });
  await interaction.editReply(settingsView(settings, "Saved."));
}

module.exports = { handleCheckInButton, handleCheckInModal, handleCheckInSettings };
