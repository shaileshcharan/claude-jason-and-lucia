"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { redact, badge } = require("../src/core/redact");
const { route } = require("../src/core/router");
const { meeting } = require("../src/core/meeting");
const { search, graph, timeWindow } = require("../src/core/memory");
const { parseCommand } = require("../src/core/commands");
const { diagnosis, terminalPatch } = require("../src/core/fastpath");
const { reconstruct } = require("../src/core/layout");
const composio = require("../src/services/composio");
const docs = require("../src/services/docs");
const llm = require("../src/services/llm");

const TRACE = `Traceback (most recent call last):
  File "C:\\shop\\cart.py", line 24, in total
    return item["price"] * qty
KeyError: 'price'`;

test("shield masks secrets and PII but keeps code readable", () => {
  const r = redact(`api_key = "sk-proj-abcdefghijklmnop1234"\npassword: SampleOnly123\nOPENAI_API_KEY=abc123xyz\nmail me at dev@example.com or +91 98765 43210\nserver 192.168.1.10 line 24`);
  assert.doesNotMatch(r.text, /SampleOnly|abcdefghijklmnop|abc123xyz|dev@example|98765/);
  assert.match(r.text, /192\.168\.1\.10/);
  assert.match(r.text, /line 24/);
  assert.equal(r.secrets, 3);
  assert.equal(r.pii, 2);
  assert.equal(badge(r), "3 SECRETS · 2 PII REDACTED");
  assert.equal(redact("ghp_abcdefghijklmnopqrstuvwxyz0123").secrets, 1);
  assert.equal(redact("card 4111 1111 1111 1111").pii, 1);
  assert.equal(redact("order 1234 5678 9012 3457").pii, 0, "non-Luhn numbers stay");
});

test("routes a Python stack trace with facts and fix chips", () => {
  const r = route(TRACE, "Code");
  assert.equal(r.type, "STACK_TRACE");
  assert.deepEqual(r.chips.map((c) => c.id), ["diagnose", "patch", "issue"]);
  assert.equal(r.facts.error, "KeyError");
  assert.equal(r.facts.file, "cart.py");
  assert.equal(r.facts.line, 24);
  assert.equal(r.facts.language, "Python");
  assert.ok(r.routeMs < 50);
});

test("routes a JS crash, a meeting, a form, a table, an article and code", () => {
  assert.equal(route("TypeError: Cannot read properties of undefined (reading 'map')\n    at render (src/App.jsx:42:17)\n    at node:internal/x:1:1", "WindowsTerminal").facts.file, "App.jsx");
  const m = route("Priya 10:42 AM\nHey! Can we meet Friday at 4 to go over the launch? Should take 30 min", "slack");
  assert.equal(m.type, "MEETING");
  assert.ok(m.facts.start);
  assert.equal(route("Create account\nFirst name\nLast name\nEmail address\nPhone number\nCompany\nSign up", "chrome").type, "FORM");
  assert.equal(route("Item\tQty\tPrice\nApples\t3\t$4.50\nPears\t2\t$3.10\nTotal\t5\t$7.60", "AcroRd32").type, "TABLE");
  const prose = Array(12).fill("The mitochondria regulate cellular energy through oxidative phosphorylation. Researchers found the effect persists in older cells.").join(" ");
  assert.equal(route(prose, "chrome").type, "ARTICLE");
  assert.equal(route("import pandas as pd\ndef load(path):\n    df = pd.read_csv(path)\n    return df.dropna()\nclass Loader:\n    pass", "Code").type, "CODE");
  assert.equal(route("Hi Sam,\nThanks for the update. Could you send the report by Monday?\nRegards,\nAna", "outlook").type, "MESSAGE");
});

test("cross-window stitcher links a message to a recent crash", () => {
  const crash = { id: "a", time: Date.now() - 60000, app: "Code", type: "STACK_TRACE", text: TRACE, facts: { error: "KeyError" } };
  const r = route("Hey team, checkout is failing for some users. Any idea?\nReply", "slack", [crash]);
  assert.equal(r.type, "MESSAGE");
  assert.equal(r.chips[0].id, "stitch");
  assert.match(r.link.banner, /KeyError/);
  const stale = { ...crash, time: Date.now() - 121 * 60000 };
  assert.equal(route("Hey team, any idea?\nReply", "slack", [stale]).link, null);
});

test("meeting parser understands common phrasings", () => {
  const now = new Date(2026, 11, 16, 10, 0); // Wed 16 Dec 2026, 10:00
  assert.equal(meeting("let's meet Friday at 4", now).start, "2026-12-18T16:00");
  assert.equal(meeting("tomorrow 3:30pm for 45 min", now).start, "2026-12-17T15:30");
  assert.equal(meeting("tomorrow 3:30pm for 45 min", now).minutes, 45);
  assert.equal(meeting("call at 9am", now).start, "2026-12-17T09:00");
  assert.equal(meeting("sync on Dec 20 at 2pm for an hour", now).start, "2026-12-20T14:00");
  assert.equal(meeting("sync on Dec 20 at 2pm for an hour", now).minutes, 60);
  assert.equal(meeting("Wednesday at 11", now).start, "2026-12-16T11:00");
  assert.equal(meeting("nothing to see, 42 items", now), null);
});

test("time-machine search finds the API limit table from 20 minutes ago", () => {
  const now = Date.now();
  const items = [
    { id: "1", time: now - 2 * 60000, app: "chrome", type: "ARTICLE", text: "Weather today is sunny" },
    { id: "2", time: now - 21 * 60000, app: "chrome", type: "TABLE", label: "table", text: "Plan\tAPI limit\tPrice\nFree\t60 requests/min\t$0\nPro\t600 requests/min\t$20" },
    { id: "3", time: now - 26 * 3600000, app: "Code", type: "TABLE", text: "rate limit table for api v1" },
  ];
  const hits = search(items, "Where was that API limit table I saw 20 minutes ago?", now);
  assert.equal(hits[0].id, "2");
  assert.ok(hits[0].hits.includes("limit"));
  assert.ok(timeWindow("an hour ago", now));
  assert.equal(search(items, "", now).length, 3);
});

test("concept graph links related captures", () => {
  const g = graph([
    { id: "a", app: "Code", type: "STACK_TRACE", text: "KeyError price checkout cart.py total" },
    { id: "b", app: "chrome", type: "ARTICLE", text: "Python dict KeyError checkout handling missing price" },
    { id: "c", app: "spotify", type: "TEXT", text: "Playlist chill evening jazz" },
  ]);
  assert.equal(g.nodes.length, 3);
  assert.ok(g.edges.some((e) => [e.a, e.b].sort().join() === "a,b"));
  assert.ok(!g.edges.some((e) => e.a === "c" || e.b === "c"));
});

test("desktop voice actions use complete requests", () => {
  for (const text of ["Open YouTube", "Open Google Chrome and open YT", "Open You Tube in Chrome, but don't play any music."]) {
    assert.equal(parseCommand(text).action, "youtube");
  }
  assert.equal(parseCommand("Lucía, open Chrome").action, "chrome");
  assert.equal(parseCommand("Go to desktop.").action, "desktop");
  assert.equal(parseCommand("What tabs are open?").action, "workspace");
  assert.equal(parseCommand("What's on my screen?").action, "screen");
  for (const text of ["don't open YouTube", "open Chrome and then close it", "open Chrome https://example.org"]) {
    assert.equal(parseCommand(text).action, "ask");
  }
});

test("voice commands", () => {
  assert.deepEqual(parseCommand("Translate to Telugu"), { action: "translate", language: "Telugu" });
  assert.deepEqual(parseCommand("Hey Lucía, make it shorter."), { action: "shorter" });
  assert.equal(parseCommand("summarize this").action, "summarize");
  assert.equal(parseCommand("draft a reply").action, "reply");
  assert.equal(parseCommand("what's wrong here?").action, "diagnose");
  assert.equal(parseCommand("cancel").action, "dismiss");
  assert.deepEqual(parseCommand("find the api limit table"), { action: "search", query: "the api limit table" });
  assert.equal(parseCommand("who sent this email?").action, "ask");
});

test("fast path gives instant patches", () => {
  assert.equal(terminalPatch("ModuleNotFoundError: No module named 'cv2'").command, "pip install opencv-python");
  assert.equal(terminalPatch("Error: Cannot find module 'express'").command, "npm install express");
  const d = diagnosis({ error: "KeyError", file: "cart.py", line: 24, message: "'price'" }, TRACE);
  assert.match(d.summary, /KeyError in cart\.py, line 24/);
  assert.match(d.code.code, /item\.get\("price"\)/);
});

test("OCR layout keeps rows and columns", () => {
  const text = reconstruct([
    { text: "Price", x: 300, y: 10, width: 50, height: 14 },
    { text: "Item", x: 10, y: 11, width: 40, height: 14 },
    { text: "Apples", x: 10, y: 40, width: 60, height: 14 },
    { text: "$4.50", x: 300, y: 41, width: 50, height: 14 },
  ]);
  assert.equal(text, "Item\tPrice\nApples\t$4.50");
});

test("composio previews and simulation never call the network", async () => {
  const original = global.fetch;
  global.fetch = () => assert.fail("network called in simulation");
  try {
    const plan = { kind: "event", title: "Launch sync", start: "2030-01-04T16:00", minutes: 90, email: "" };
    const p = composio.preview(plan);
    assert.equal(p.slug, "GOOGLECALENDAR_CREATE_EVENT");
    assert.equal(p.args.event_duration_hour, 1);
    assert.equal(p.args.event_duration_minutes, 30);
    assert.equal(p.args.send_updates, "none");
    const done = await composio.publish({ simulate: true }, plan);
    assert.ok(done.simulated);
    assert.equal((await composio.freeBusy({ simulate: true }, plan.start, 30)).free, true);
    assert.equal(composio.preview({ kind: "issue", owner: "o", repo: "r", title: "t", body: "b" }).slug, "GITHUB_CREATE_AN_ISSUE");
  } finally {
    global.fetch = original;
  }
});

test("composio real call shape", async () => {
  const original = global.fetch;
  const calls = [];
  global.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), key: init.headers["x-api-key"] });
    return { ok: true, status: 200, json: async () => ({ successful: true, data: { number: 7, html_url: "https://github.com/o/r/issues/7" } }) };
  };
  try {
    const done = await composio.publish({ simulate: false, composioKey: "k", composioUser: "u" }, { kind: "issue", owner: "o", repo: "r", title: "t", body: "b" });
    assert.equal(done.undo.number, 7);
    assert.match(calls[0].url, /tools\/execute\/GITHUB_CREATE_AN_ISSUE$/);
    assert.equal(calls[0].body.user_id, "u");
    assert.equal(calls[0].key, "k");
  } finally {
    global.fetch = original;
  }
});

test("docs explainer picks the right reference", () => {
  assert.equal(docs.pick("pandas", "import pandas as pd"), "pypi");
  assert.equal(docs.pick("express", "const x = require('express')"), "npm");
  assert.equal(docs.pick("curl --retry"), "cli");
  assert.equal(docs.pick("Fourier transform"), "wikipedia");
  assert.equal(docs.term("ModuleNotFoundError: No module named 'x'\nimport numpy as np"), "numpy");
  assert.equal(docs.term(TRACE), "KeyError");
});

test("model output cleanup strips preambles", () => {
  assert.equal(llm.clean("Here's a reply:\nSounds good!"), "Sounds good!");
  assert.equal(llm.clean('"Quoted reply"'), "Quoted reply");
});

test("a chat timestamp is not a meeting; chat apps in a browser tab are messages", () => {
  const slack = route("Maya 10:42 AM\nHey, checkout is failing for some users right now. Any idea what's going on?", "chrome", [], "checkout (Channel) - Acme - Slack");
  assert.equal(slack.type, "MESSAGE");
  const invite = route("Demo review\nThursday, December 17 · 4:00 – 4:30pm\nGoogle Meet joining info", "chrome", [], "Google Calendar");
  assert.equal(invite.type, "MEETING");
});

test("stitcher links two windows of the same process, but never a window to itself", () => {
  const trace = { id: "t1", type: "STACK_TRACE", app: "chrome", title: "Colab - cart.ipynb", time: Date.now() - 60000, facts: { error: "KeyError" }, text: "KeyError: 'price'" };
  const gmail = route("Hi Maya,\nthe checkout is failing for some users.\nThanks", "chrome", [trace], "Inbox - Gmail");
  assert.equal(gmail.chips[0].id, "stitch");
  const same = route("Hi Maya,\nthe checkout is failing for some users.\nThanks", "chrome", [trace], "Colab - cart.ipynb");
  assert.notEqual(same.chips[0].id, "stitch");
});

test("layout keeps table cells apart and phrases together (GPU OCR boxes)", () => {
  const boxes = [{"x":43,"y":23,"width":49,"height":37,"text":"Plan"},{"x":136,"y":23,"width":100,"height":35,"text":"API limit"},{"x":281,"y":23,"width":67,"height":36,"text":"Price"},{"x":42,"y":78,"width":57,"height":37,"text":"Free"},{"x":135,"y":78,"width":86,"height":36,"text":"60/min"},{"x":286,"y":76,"width":27,"height":41,"text":"$0"}];
  assert.equal(reconstruct(boxes), "Plan\tAPI limit\tPrice\nFree\t60/min\t$0");
});

test("Windows OCR segments split at one monospace space stay one line; frames survive tabs", () => {
  const boxes = [
    { text: 'File "C:\\shop\\cart.py",', x: 28, y: 60, width: 290, height: 24 },
    { text: "line 24,", x: 331, y: 60, width: 96, height: 24 },
    { text: "in total", x: 440, y: 60, width: 96, height: 24 },
  ];
  assert.equal(reconstruct(boxes, "Windows OCR"), 'File "C:\\shop\\cart.py", line 24, in total');
  const r = route('Traceback (most recent call last):\nFile "C:\\shop\\cart.py",\tline 24,\tin total\nKeyError: \'price\'', "code", [], "cart.py");
  assert.equal(r.facts.file, "cart.py");
  assert.equal(r.facts.line, 24);
});

test("exception names split by OCR are recovered", () => {
  const r = route('Traceback (most recent call last) :\nFile "C:\\shop\\cart.py", line 24,\tin total\nreturn item[ "price"]\nKe Error: \'price\'', "notepad", [], "crash - Notepad");
  assert.equal(r.type, "STACK_TRACE");
  assert.equal(r.facts.error, "KeyError");
  assert.equal(r.facts.message, "'price'");
  assert.equal(r.facts.file, "cart.py");
});

test("fast-path patch works from recovered OCR facts", () => {
  const text = 'Traceback (most recent call last) :\nFile "C:\\shop\\cart.py", line 24,\tin total\nreturn item[ "price"]\nKe Error: \'price\'';
  const r = route(text, "notepad", [], "crash - Notepad");
  const d = diagnosis(r.facts, text);
  assert.match(d.summary, /KeyError in cart\.py, line 24/);
  assert.match(d.code.code, /item\.get\("price"\)/);
});

test("voice search and playback keep the query separate from the command", () => {
  const parse = text => parseCommand(text);
  assert.deepEqual(parse("search Google for C++ and node.js"), { action: "google", query: "C++ and node.js" });
  assert.deepEqual(parse("Search for a flight on Google"), { action: "google", query: "a flight" });
  assert.deepEqual(parse("open YouTube and type AI, and open and click the first video."), { action: "video", query: "AI" });
  assert.deepEqual(parse("open youtube and search for AI and play the first video"), { action: "video", query: "AI" });
  assert.deepEqual(parse("Play lo-fi on YouTube Music"), { action: "music", query: "lo-fi" });
  assert.deepEqual(parse("Play music"), { action: "music" });
  assert.equal(parse("don't play music").action, "ask");
  assert.equal(parse("search my captures for shopping").action, "search");
  assert.equal(parse("open YouTube but do not play music").action, "youtube");
});

test("liked playlist and volume requests", () => {
  for (const q of ["Play music", "play my liked songs", "Play some music from YouTube Music", "Play my liked music playlist", "play music from the YouTube Music", "Open YouTube Music and play my liked songs"]) {
    assert.deepEqual(parseCommand(q), { action: "music" });
  }
  for (const q of ["increase the sound", "turn up the volume", "volume up", "make it louder"]) {
    assert.deepEqual(parseCommand(q), { action: "volume", delta: 5 });
  }
  for (const q of ["decrease the sound", "turn the volume down", "lower my volume", "make it quieter"]) {
    assert.deepEqual(parseCommand(q), { action: "volume", delta: -5 });
  }
  assert.equal(parseCommand("don't turn up the volume").action, "ask");
});

test("current information opens the web, general conversation stays local", () => {
  for (const question of ["What's happening in the world?", "Hey Lucia, what is going on around the world today?", "What’s new in the world right now?"]) {
    assert.deepEqual(parseCommand(question), { action: "news", query: "latest world news today" });
  }
  assert.equal(parseCommand("What's the latest news about AI?").action, "news");
  assert.equal(parseCommand("Will it rain tomorrow in Mumbai?").action, "google");
  assert.equal(parseCommand("What's the weather in Mumbai?").action, "google");
  assert.equal(parseCommand("What time is it?").action, "clock");
  assert.equal(parseCommand("What's the local time?").action, "clock");
  for (const question of ["What is AI?", "Explain why it rains", "How do sports teams qualify?", "Where is Mount Fuji?", "Compare Java and Python", "Give me an everyday example", "Invent a story"]) {
    assert.equal(parseCommand(question).action, "answer", question);
  }
  assert.equal(parseCommand("Explain this code").action, "explain");
  assert.equal(parseCommand("What's on my screen?").action, "screen");
  assert.equal(parseCommand("Who sent this email today?").action, "ask");
  assert.equal(parseCommand("Open AI").action, "openai");
  assert.equal(parseCommand("Open ChatGPT").action, "chatgpt");
  assert.equal(parseCommand("Bring Chrome to the front").action, "chrome");
});
