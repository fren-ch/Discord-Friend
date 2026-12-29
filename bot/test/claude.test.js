const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { checkChatSettings, getChatModel } = require("../src/ai/model");
const { decideCheckIn, generateCharacterGreeting, generateCharacterReply } = require("../src/ai/gemini");

const NAMES = ["CHAT_PROVIDER", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "CLAUDE_MODEL", "GEMINI_API_KEY", "GEMINI_MODEL"];
const saved = Object.fromEntries(NAMES.map(name => [name, process.env[name]]));
const aiInput = { systemInstruction: "You are Milo.", messages: [{ role: "user", content: "hey" }] };
let server;
let requests = [];
let answer;

// A stand-in for Claude's API, so the real SDK builds and parses each request.
before(async () => {
  server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push({ url: req.url, headers: req.headers, body: JSON.parse(body) });
    res.writeHead(answer.status || 200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      id: "msg_1", type: "message", role: "assistant", model: "claude-sonnet-5-6",
      stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 }, ...answer.body,
    }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
});

beforeEach(() => {
  requests = [];
  for (const name of NAMES) delete process.env[name];
  process.env.CHAT_PROVIDER = "claude";
  process.env.ANTHROPIC_API_KEY = "test-key";
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  server.closeAllConnections();
  for (const name of NAMES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

test("Claude writes replies, and its thinking stays out of them", async () => {
  answer = { body: { stop_reason: "end_turn", content: [
    { type: "thinking", thinking: "private", signature: "s" },
    { type: "text", text: "hey you\n[[FOLLOW_UP]]\nhow was today?" },
  ] } };
  assert.deepEqual(await generateCharacterReply(aiInput), ["hey you", "how was today?"]);

  const [{ url, headers, body }] = requests;
  assert.match(url, /^\/v1\/messages/);
  assert.equal(body.model, "claude-sonnet-5-6");
  assert.deepEqual(body.output_config, { effort: "low" });
  assert.equal(body.fallbacks, "default");
  assert.match(headers["anthropic-beta"], /server-side-fallback-2026-07-01/);
  assert.match(body.system, /You are Milo\./);
  assert.match(body.messages[0].content, /hey/);
  // Sonnet 5.6 rejects these.
  for (const name of ["temperature", "top_p", "top_k", "thinking"]) assert.equal(name in body, false);
});

test("a declined, cut-off or failed answer is an error, never a message", async () => {
  answer = { body: { stop_reason: "refusal", stop_details: { type: "refusal", category: "bio" }, content: [{ type: "text", text: "partial" }] } };
  await assert.rejects(generateCharacterReply(aiInput), /declined to answer \(bio\)/);
  answer = { body: { stop_reason: "max_tokens", content: [{ type: "text", text: "partial" }] } };
  await assert.rejects(generateCharacterReply(aiInput), /cut off/);
  answer = { status: 401, body: { type: "error", error: { type: "authentication_error", message: "bad key" } } };
  await assert.rejects(generateCharacterReply(aiInput), /401/);
});

test("greetings use Claude too", async () => {
  answer = { body: { stop_reason: "end_turn", content: [{ type: "text", text: "Yo, Milo here." }] } };
  assert.equal(await generateCharacterGreeting({ name: "Milo" }), "Yo, Milo here.");
  assert.equal(requests.length, 1);
});

test("Claude decides on check-ins from the same prompt", async () => {
  answer = { body: { stop_reason: "end_turn", content: [
    { type: "text", text: '```json\n{"action":"wait","wait_minutes":600,"plan":"Ask about the exam"}\n```' },
  ] } };
  const history = [{ role: "user", content: "exam tomorrow", createdAt: new Date() }];
  assert.deepEqual(await decideCheckIn({ name: "Milo" }, history), {
    action: "wait", waitMinutes: 600, plan: "Ask about the exam",
  });
  const [{ body }] = requests;
  assert.equal(body.model, "claude-sonnet-5-6");
  assert.match(body.system, /Return only JSON/);
  assert.match(body.messages[0].content, /exam tomorrow/);
  assert.equal("response_format" in body, false);
});

test("Gemini is the default, and Claude settings are checked at startup", () => {
  checkChatSettings();
  assert.equal(getChatModel(), "claude-sonnet-5-6");
  delete process.env.ANTHROPIC_API_KEY;
  assert.throws(checkChatSettings, /ANTHROPIC_API_KEY is missing/);
  process.env.CHAT_PROVIDER = "cluade";
  assert.throws(checkChatSettings, /must be "gemini" or "claude"/);
  delete process.env.CHAT_PROVIDER;
  checkChatSettings();
  assert.equal(getChatModel(), "gemini-3.5-flash-lite");
});
