// How long a person would take to read, type, and pause, in milliseconds.
const MAX_CHAT_MESSAGE_LENGTH = 420;
const sentenceSegmenter = new Intl.Segmenter(undefined, { granularity: "sentence" });

function between(min, max) {
  return min + Math.random() * (max - min);
}

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

// Before the typing indicator shows: notice the message, then read it.
function getReadingDelay(text) {
  return Math.min(5000, between(500, 1500) + text.length * between(15, 25));
}

// Discord hides the typing indicator after 10 seconds, so stay under that.
function getTypingDelay(text) {
  return Math.min(9000, between(500, 1100) + text.length * between(35, 55));
}

// Between two messages of the same reply, with no typing indicator.
function getPauseBetweenMessages() {
  return Math.random() < 0.2 ? between(2000, 4000) : between(500, 1600);
}

// The writer decides where messages break, with a new line or a follow-up.
// Only text too long for one chat message is split further, between sentences.
function splitDiscordReply(text) {
  const chunks = [];
  for (const paragraph of text.split(/\n+/u)) {
    let chunk = "";
    const add = (piece) => {
      if (chunk && chunk.length + 1 + piece.length > MAX_CHAT_MESSAGE_LENGTH) {
        chunks.push(chunk);
        chunk = "";
      }
      chunk = chunk ? `${chunk} ${piece}` : piece;
    };

    for (const { segment } of sentenceSegmenter.segment(paragraph.trim())) {
      const sentence = segment.trim();
      if (!sentence) continue;
      if (sentence.length <= MAX_CHAT_MESSAGE_LENGTH) {
        add(sentence);
        continue;
      }
      for (const word of sentence.match(/\S+/gu)) {
        const characters = Array.from(word);
        for (let index = 0; index < characters.length; index += MAX_CHAT_MESSAGE_LENGTH / 2) {
          add(characters.slice(index, index + MAX_CHAT_MESSAGE_LENGTH / 2).join(""));
        }
      }
    }
    if (chunk) chunks.push(chunk);
  }
  return chunks;
}

module.exports = {
  MAX_CHAT_MESSAGE_LENGTH,
  getPauseBetweenMessages,
  getReadingDelay,
  getTypingDelay,
  splitDiscordReply,
  wait,
};
