// Builds the forms used to create and edit characters



// import discord tools 
const {
  ModalBuilder,
  LabelBuilder,
  CheckboxBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require("discord.js");

function addField(modal, field, value) {
    const input = new TextInputBuilder()
        .setCustomId(field.id)
        .setStyle(field.style)
        .setPlaceholder(field.placeholder)
        .setRequired(field.required)
        .setMaxLength(field.maxLength);
    if (value) input.setValue(value.slice(0, field.maxLength));

    const label = new LabelBuilder()
        .setLabel(field.label)
        .setTextInputComponent(input);

    modal.addLabelComponents(label);
}

// Pass a saved character to edit it, or nothing to create a new one.
function buildCharacterModal(character) {
    const modal = new ModalBuilder()
        .setCustomId(character ? `character:edit:profile:${character._id}` : "character:create")
        .setTitle(character ? "Edit Character" : "Create Character");

    const fields = [
        {
        id: "name",
        label: "Name",
        placeholder: "Juuni",
        required: true,
        maxLength: 80,
        style: TextInputStyle.Short,
        },
        {
        id: "personality",
        label: "Personality (optional)",
        placeholder: "Friendly, curious, sarcastic but kind",
        required: false,
        maxLength: 1000,
        style: TextInputStyle.Paragraph,
        },
        {
        id: "backstory",
        label: "Backstory (optional)",
        placeholder: "A college student who loves astronomy",
        required: false,
        maxLength: 1000,
        style: TextInputStyle.Paragraph,
        },
        {
        id: "franchise",
        label: "Franchise / source (optional)",
        placeholder: "Persona 5, Genshin Impact, Star Wars",
        required: false,
        maxLength: 200,
        style: TextInputStyle.Short,
        },
    ];

    for (const field of fields) {
        addField(modal, field, character?.[field.id]);
    }

    const originalCharacterLabel = new LabelBuilder()
        .setLabel("Original character (skip avatar search)")
        .setCheckboxComponent(
            new CheckboxBuilder()
                .setCustomId("originalCharacter")
                .setDefault(character?.originalCharacter ?? false)
        );
    modal.addLabelComponents(originalCharacterLabel);

    return modal;
}

function buildCharacterVoiceModal(character) {
    const modal = new ModalBuilder()
        .setCustomId(`character:edit:voice:${character._id}`)
        .setTitle("Speaking Style and Greeting");

    const fields = [
        {
        id: "speakingStyle",
        label: "Speaking style (optional)",
        placeholder: "Short, casual replies with occasional jokes",
        required: false,
        maxLength: 500,
        style: TextInputStyle.Paragraph,
        },
        {
        id: "greeting",
        label: "Greeting (optional)",
        placeholder: "Leave blank to generate one from the character profile",
        required: false,
        maxLength: 500,
        style: TextInputStyle.Paragraph,
        },
    ];

    for (const field of fields) {
        addField(modal, field, character[field.id]);
    }

    return modal;
}

module.exports = { buildCharacterModal, buildCharacterVoiceModal };
