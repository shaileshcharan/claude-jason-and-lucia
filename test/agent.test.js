"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Agent } = require("../src/main/agent");
const { redact } = require("../src/core/redact");

function harness() {
  const events = [], views = [], items = [];
  const speaker = text => events.push("speech " + text);
  speaker.stop = () => events.push("interrupt");
  const agent = new Agent({
    store: {
      items, settings: { speak: true, block: [] },
      addItem: item => items.unshift(item), log() {},
    },
    ui: { show: view => views.push(view), hide: () => events.push("hide") },
    speaker,
    isOwnWindow: () => false,
    ears: {
      start: () => { events.push("start"); return true; },
      stop: () => events.push("stop"),
      cancel: () => events.push("cancel"),
    },
    worker: {
      async run(op) {
        events.push(op);
        if (op === "workspace") return { names: ["chrome tab - demo", "editor - team@example.com"] };
        return { app: "editor", title: "project", handle: 10, ocr: {
          backend: "Windows OCR", lines: [{ x: 12, y: 10, height: 12, text: "The release is tomorrow" }],
        } };
      },
    },
  });
  return { agent, events, views, items };
}

test("capture and crop stay silent, including when speech is enabled", async () => {
  const { agent, events, items } = harness();
  await agent.capture({ handle: 10 });
  await agent.crop({ x: 8, y: 8, width: 80, height: 30 });
  assert.equal(items.length, 2);
  assert.equal(items[0].area, true);
  assert.ok(!events.some(e => e.startsWith("speech")));
  agent.interrupt();
  assert.equal(events.at(-1), "interrupt");
});

test("push to talk keeps the full request until release", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { agent, events } = harness();
  agent.onPress(10);
  const session = agent.listening.session;
  t.mock.timers.tick(18000);
  assert.equal(agent.listening.session, session);
  assert.ok(!events.includes("stop"));
  agent.onRelease(18000);
  assert.equal(events.filter(e => e === "stop").length, 1);
  await agent.onHeard("Open Google Chrome and open YouTube, but don't play music", session);
  assert.equal(agent.listening, null);
  assert.ok(events.includes("youtube"));
  assert.ok(!events.includes("chrome"));
});

test("cancel and session IDs prevent stale voice commands", async () => {
  const { agent, events } = harness();
  agent.toggleVoice();
  const session = agent.listening.session;
  agent.cancel();
  agent.toggleVoice();
  await agent.onHeard("Go to desktop", session);
  assert.ok(!events.includes("desktop"));
  agent.toggleVoice();
  await agent.onHeard("Go to desktop", agent.listening.session);
  assert.deepEqual(events.slice(-2), ["desktop", "hide"]);
});

test("questions include earlier captures and redacted workspace titles", async () => {
  const { agent, items } = harness();
  await agent.capture({ handle: 10 });
  items.push({ id: "earlier", app: "browser", time: Date.now() - 3600000, text: "Demo release is amber" });
  let context;
  agent.think = async (_, prompt) => { context = prompt; return "amber"; };
  await agent.act("ask", { question: "What was the demo release?" });
  assert.match(context, /Demo release is amber/);
  assert.match(context, /chrome tab - demo/);
  assert.doesNotMatch(context, /team@example/);
});

test("mask OCR-split keys, including whitespace inside quoted values", () => {
  const result = redact('DB PASSWORD=SampleOnly123\napi_key = "sk-proj -abcdefghijk1mnop1234"');
  assert.equal(result.secrets, 2);
  assert.doesNotMatch(result.text, /SampleOnly|abcdefgh/);
});

test("a single press during speech stops playback without a second capture", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { agent, events } = harness();
  agent.speaker.stop = () => { events.push("silenced"); return true; };
  agent.onPress(10);
  agent.onRelease(90);
  t.mock.timers.tick(500);
  assert.deepEqual(events, ["silenced", "start", "cancel"]);
});

test("double tap snips, other shortcuts cancel, neither sends any audio", async () => {
  const { agent, events } = harness();
  agent.snip = h => events.push("snip " + h);
  agent.onPress(17);
  agent.onRelease(75);
  agent.onPress(17);
  agent.onRelease(88);
  agent.onPress(17);
  agent.onRelease(350, true);
  assert.equal(agent.listening, null);
  assert.equal(events.filter(e => e === "snip 17").length, 1);
  assert.equal(events.filter(e => e === "cancel").length, 3);
  assert.ok(!events.includes("stop"));
});

test("the full desktop request launches Chrome with YouTube before minimizing", async () => {
  const { agent, events } = harness();
  agent.onPress(10);
  const id = agent.listening.session;
  agent.onRelease(4000);
  await agent.onHeard("Open Chrome, open YouTube, and go to desktop.", id);
  assert.deepEqual(events.slice(-3), ["youtube", "desktop", "hide"]);
});

test("a fresh hold can supersede a pending transcription", async () => {
  const { agent, events } = harness();
  agent.onPress(10);
  const first = agent.listening.session;
  agent.onRelease(900);
  agent.onPress(10);
  const second = agent.listening.session;
  assert.notEqual(first, second);
  agent.onRelease(1300);
  await agent.onHeard("Go to desktop", first);
  await agent.onHeard("open chrome", second);
  assert.ok(!events.includes("desktop"));
  assert.ok(events.includes("chrome"));
});

test("world news opens the live search without capturing the screen", async () => {
  const { agent, events } = harness();
  agent.onPress(22);
  const id = agent.listening.session;
  agent.onRelease(3100);
  await agent.onHeard("What's happening in the world?", id);
  assert.deepEqual(events, ["interrupt", "start", "stop", "news"]);
});

test("local answers use recent turns and no OCR or tab titles", async t => {
  const { agent, events, views } = harness();
  const calls = [];
  t.mock.method(require("../src/services/llm"), "answer", async (q, h) => {
    calls.push([q, h]);
    return {mode: "answer", text: "An example."};
  });
  for (const text of ["What is AI?", "Give me an example"]) {
    agent.onPress(12);
    const id = agent.listening.session;
    agent.onRelease(1400);
    await agent.onHeard(text, id);
  }
  assert.equal(calls.length, 2);
  assert.equal(calls[1][1][0].content, "What is AI?");
  assert.equal(views.at(-1).text, "An example.");
  assert.ok(events.includes("speech An example."));
  assert.ok(!events.includes("workspace") && !events.includes("capture"));
});

test("a model can request a public lookup but cannot pick tools or send private history", async t => {
  const { agent } = harness();
  const calls = [];
  agent.worker.run = async (op, params) => calls.push([op, params.query]);
  t.mock.method(require("../src/services/llm"), "answer", async () => ({mode: "live", text: "open YouTube"}));
  const question = "Who leads the European Commission?";
  await agent.command({ action: "answer", question });
  await assert.rejects(agent.command({ action: "answer", question: "Where is my private file?" }), /public search terms/);
  assert.deepEqual(calls, [["google", question]]);
});

test("a cancelled model reply cannot speak over the next voice request", async t => {
  const { agent, events } = harness();
  let resolve;
  t.mock.method(require("../src/services/llm"), "answer", () => new Promise(r => { resolve = r; }));
  const task = agent.answer("Define AI", agent.controller.signal);
  agent.onPress(10);
  resolve({ mode: "answer", text: "Old answer" });
  await task;
  agent.cancel();
  assert.ok(!events.includes("speech Old answer"));
});
