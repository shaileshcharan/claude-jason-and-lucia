"use strict";
// Autonomous context routing: classify the screen, pull out the facts that matter and
// pick three one-click actions. Everything here is local and takes well under 5 ms.
const { meeting } = require("./meeting");
const { concepts } = require("./memory");

const ACTIONS = {
  diagnose: "Diagnose & fix",
  patch: "Copy terminal patch",
  issue: "File GitHub issue",
  calendar: "Check calendar",
  book: "Book invite",
  reschedule: "Draft reschedule",
  fill: "Auto-fill form",
  fields: "List fields",
  reply: "Draft reply",
  short: "Quick reply",
  tasks: "Extract tasks",
  explain: "Explain in 2 lines",
  docs: "Fetch real docs",
  notes: "Study notes",
  summarize: "Summarize",
  takeaways: "Key takeaways",
  review: "Review code",
  copy: "Copy text",
  pin: "Pin to screen",
  stitch: "Insert root cause & fix",
  translate: "Translate",
  ask: "Ask Lucia",
};

const CHIPS = {
  STACK_TRACE: ["diagnose", "patch", "issue"],
  MEETING: ["calendar", "book", "reschedule"],
  FORM: ["fill", "fields", "pin"],
  MESSAGE: ["reply", "short", "tasks"],
  TABLE: ["summarize", "explain", "pin"],
  CODE: ["explain", "docs", "review"],
  STUDY: ["explain", "docs", "notes"],
  ARTICLE: ["summarize", "takeaways", "tasks"],
  TEXT: ["summarize", "copy", "pin"],
};

const LABELS = {
  STACK_TRACE: "stack trace",
  MEETING: "schedule invite",
  FORM: "form",
  MESSAGE: "message thread",
  TABLE: "table",
  CODE: "code",
  STUDY: "study material",
  ARTICLE: "dense article",
  TEXT: "text",
};

const DEV_APPS = /^(code|code - insiders|cursor|windsurf|devenv|idea64|pycharm64|webstorm64|rider64|clion64|goland64|sublime_text|notepad\+\+|windowsterminal|wt|cmd|powershell|pwsh|conhost|alacritty|wezterm-gui|mintty|python|node)$/i;
const CHAT_APPS = /^(slack|teams|ms-teams|discord|whatsapp|telegram|signal|outlook|olk|thunderbird|zoom|skype|mailspring)$/i;
// Chat apps opened in a browser tab: the process is chrome/msedge, the title names the app.
const CHAT_TITLES = /\b(slack|discord|whatsapp|telegram|microsoft teams|messenger)\b/i;
const DAY_WORDS = /\b(today|tonight|tomorrow|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|next week|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/;
const MAIL_SITES = /gmail|outlook\.(live|office)|mail\.|inbox|slack\.com|web\.whatsapp|teams\.microsoft|discord\.com|messenger|linkedin\.com\/messaging/i;

const FIELD_WORDS = /\b(first name|last name|full name|your name|surname|e-?mail(?: address)?|phone(?: number)?|mobile(?: number)?|company|organi[sz]ation|job title|city|country|postal code|zip code|address|date of birth|linkedin|website|password|confirm password|submit|sign up|register|apply now)\b/gi;

function count(text, re) {
  return (text.match(re) || []).length;
}

function scores(text, app, title) {
  const lower = text.toLowerCase();
  const where = `${app} ${title}`;
  const s = { STACK_TRACE: 0, MEETING: 0, FORM: 0, MESSAGE: 0, TABLE: 0, CODE: 0, STUDY: 0, ARTICLE: 0, TEXT: 0.5 };

  // Stack traces & build errors
  if (/traceback \(most recent call last\)/i.test(text)) s.STACK_TRACE += 6;
  s.STACK_TRACE += 2 * Math.min(3, count(text, /\b[A-Z]\w*(?:Error|Exception)\b\s*:/g));
  s.STACK_TRACE += Math.min(3, count(text, /^\s*at .+[:(]\d+(?::\d+)?\)?$/gm));
  s.STACK_TRACE += Math.min(3, count(text, /File ".+", line \d+/g) * 1.5);
  if (/\b(panic:|segmentation fault|fatal error|uncaught|unhandled|npm err!|error\[E\d+\]|failed to compile|build failed|exit code [1-9]|command failed|cannot find module|modulenotfounderror|syntaxerror|nullpointerexception)\b/i.test(text)) s.STACK_TRACE += 3;
  if (DEV_APPS.test(app)) s.STACK_TRACE *= 1.3;

  // Meetings
  const when = meeting(text);
  const meetWords = Math.min(3, count(lower, /\b(meet(?:ing)?|let'?s (?:meet|sync|talk|catch up)|schedule|sync up|catch up|call|appointment|calendar|invite|invitation|rsvp|agenda|event|webinar|standup|stand-up|interview|available|availability|reschedule|zoom|google meet|teams call)\b/g));
  if (when && meetWords) s.MEETING += 2.5 + 1.5 * meetWords + 3; // a proposed time plus meeting words is a scheduling request
  else if (when) s.MEETING += DAY_WORDS.test(lower) ? 2 : 1; // a bare clock time is usually a chat timestamp
  else s.MEETING += 0.5 * meetWords;

  // Forms
  const fields = [...new Set((text.match(FIELD_WORDS) || []).map((f) => f.toLowerCase()))];
  s.FORM += fields.length * 1.6;
  if (/\b(submit|sign up|register|create account|apply|continue)\b/i.test(text) && fields.length >= 2) s.FORM += 2;

  // Message threads / email
  if (CHAT_APPS.test(app) || MAIL_SITES.test(where) || CHAT_TITLES.test(title)) s.MESSAGE += 4;
  s.MESSAGE += Math.min(4, count(text, /^(?:from|to|subject|cc|re|fwd):/gim) * 1.2);
  s.MESSAGE += Math.min(3, count(text, /\b(hi|hey|hello|dear|thanks|thank you|regards|cheers|best,|let me know|lmk|can you|could you)\b/gi) * 0.6);
  s.MESSAGE += Math.min(3, count(text, /^\s*[A-Z][\w .'-]{1,30}\s+\d{1,2}:\d{2}\s*(?:am|pm)?\s*$/gim));
  if (/\b(reply|send|type a message|write a message|compose)\b/i.test(text)) s.MESSAGE += 1.5;

  // Tables & charts
  const rows = text.split("\n").filter((l) => (l.match(/\t/g) || []).length >= 1 && /\d/.test(l));
  s.TABLE += Math.min(6, rows.length * 1.2);
  if (/\b(invoice|subtotal|total|qty|quantity|unit price|amount|revenue|q[1-4]|fy\d\d|balance)\b/i.test(text)) s.TABLE += 1.5;
  if (count(text, /[$€£₹]\s?\d|\d+(?:\.\d+)?%/g) >= 4) s.TABLE += 1.5;

  // Code without an error
  s.CODE += Math.min(5, count(text, /^\s*(?:def |class |function |const |let |var |import |from \w+ import|public |private |return |if \(|for \(|#include|fn |func |package )/gm) * 0.8);
  s.CODE += Math.min(2, count(text, /[{};]\s*$/gm) * 0.25);
  if (DEV_APPS.test(app)) s.CODE += 1.5;

  // Study material
  s.STUDY += Math.min(5, count(lower, /\b(theorem|lemma|proof|equation|integral|derivative|lecture|chapter|exercise|definition|hypothesis|algorithm|complexity|abstract|semester|syllabus|quiz|exam)\b/g) * 1.2);
  s.STUDY += Math.min(3, count(text, /[∫∑√∂∞≈≠≤≥πλθσμΔ]|\b[a-z]\s*=\s*[a-z0-9]+\s*[+\-*/^]/g));

  // Dense prose
  const words = text.split(/\s+/).filter(Boolean).length;
  const sentences = count(text, /[a-z][.!?](?:\s|$)/g);
  if (words > 140 && sentences >= 5) s.ARTICLE += 2 + Math.min(3, words / 300);

  return { s, when, fields, rows: rows.length };
}

// OCR can split an exception name where an underline or squiggle crosses it ("Ke Error").
// Recover it by matching the joined letters against well-known exception names.
const KNOWN_ERRORS = ["KeyError", "ValueError", "TypeError", "IndexError", "AttributeError", "NameError", "ZeroDivisionError", "ModuleNotFoundError", "ImportError", "FileNotFoundError", "RuntimeError", "AssertionError", "PermissionError", "RecursionError", "SyntaxError", "IndentationError", "UnicodeDecodeError", "ConnectionError", "TimeoutError", "OSError", "ReferenceError", "RangeError", "NullPointerException", "IllegalArgumentException", "IllegalStateException", "ClassCastException", "ArrayIndexOutOfBoundsException", "NumberFormatException", "NullReferenceException", "InvalidOperationException", "ArgumentNullException"];

function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const next = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = row[j];
      row[j] = next;
    }
  }
  return row[b.length];
}

function ocrError(text) {
  const m = text.match(/^\s*([A-Za-z][A-Za-z ]{0,30}?)\s*(Error|Exception)\s*:\s*(.{0,120})/m);
  if (!m) return null;
  const joined = (m[1] + m[2]).replace(/\s+/g, "").toLowerCase();
  let best = null;
  for (const name of KNOWN_ERRORS) {
    const d = distance(joined, name.toLowerCase());
    if (d <= Math.max(1, Math.floor(name.length / 8)) && (!best || d < best.d)) best = { name, d };
  }
  return best ? [m[0], best.name, m[3]] : null;
}

function facts(type, text, extra) {
  const out = {};
  if (type === "STACK_TRACE") {
    const error = text.match(/\b([A-Z]\w*(?:Error|Exception))\b\s*:?\s*(.{0,120})/) || ocrError(text);
    out.error = error ? error[1] : (text.match(/\b(panic|segmentation fault|fatal error|failed to compile|build failed)\b/i) || [])[1] || "Error";
    out.message = error ? error[2].trim().replace(/\s+/g, " ") : "";
    const frames = [...text.matchAll(/File "([^"]+)",?\s*line (\d+)|(?:at\s+.*?\(?)((?:[A-Za-z]:)?[\w./\\-]+\.\w{1,5}):(\d+)(?::\d+)?|([\w./\\-]+\.\w{1,5})[:(](\d+)/g)];
    const frame = frames.filter((f) => !/node_modules|site-packages|internal\/|<frozen/.test(f[0])).pop() || frames.pop();
    if (frame) {
      out.file = (frame[1] || frame[3] || frame[5] || "").split(/[\\/]/).pop();
      out.line = Number(frame[2] || frame[4] || frame[6]);
    }
    out.language = /Traceback|File ".+\.py"/.test(text) ? "Python" : /\.(?:js|ts|jsx|tsx|mjs)\b|node:|npm/.test(text) ? "JavaScript" : /\.java\b|Exception in thread/.test(text) ? "Java" : /\.rs\b|error\[E/.test(text) ? "Rust" : /\.go\b|panic:/.test(text) ? "Go" : /\.cs\b|System\.\w+Exception/.test(text) ? "C#" : "";
  }
  if (type === "MEETING" && extra.when) Object.assign(out, extra.when);
  if (type === "FORM") out.fields = extra.fields;
  if (type === "TABLE") out.rows = extra.rows;
  return out;
}

// Cross-window context stitcher: looks back over 24 captures in two hours.
// Links the new capture to a capture from a different window (app + title):
// a traceback in one Chrome tab and Gmail in another are different windows of one process.
function stitch(type, app, text, previous, now = Date.now(), title = "") {
  const recent = previous.filter((p) => p && now - p.time < 2 * 3600000).slice(0, 24);
  const elsewhere = (p) => p.app !== app || (p.title || "") !== title;
  if (["MESSAGE", "TEXT", "ARTICLE"].includes(type)) {
    const trace = recent.find((p) => p.type === "STACK_TRACE" && elsewhere(p));
    if (trace) {
      const error = trace.facts?.error || "error";
      return {
        id: trace.id,
        error,
        banner: `Drafting a message about that ${error}? Insert root cause & fix`,
        from: trace.app,
        minutes: Math.max(0, Math.round((now - trace.time) / 60000)),
      };
    }
  }
  if (type === "MEETING") {
    const thread = recent.find((p) => p.type === "MESSAGE" && elsewhere(p));
    if (thread) return { id: thread.id, banner: `Linked to the ${thread.app} thread you captured`, from: thread.app };
  }
  const mine = new Set(concepts(text).filter((t) => t.length > 4));
  for (const p of recent) {
    if (!elsewhere(p)) continue;
    const shared = concepts(p.text || "").filter((t) => t.length > 4 && mine.has(t));
    if (shared.length >= 4) return { id: p.id, banner: `Related to your ${p.app} capture · ${shared.slice(0, 3).join(", ")}`, from: p.app };
  }
  return null;
}

function route(text, app = "", previous = [], title = "", now = Date.now()) {
  const started = process.hrtime.bigint();
  const { s, when, fields, rows } = scores(text, app, title);
  let type = Object.entries(s).sort((a, b) => b[1] - a[1])[0][0];
  if (type === "CODE" && s.STACK_TRACE >= 3) type = "STACK_TRACE";
  if (type === "STUDY" && s.STUDY < 2) type = "TEXT";
  if (type === "TABLE" && rows < 2) type = s.ARTICLE > 1 ? "ARTICLE" : "TEXT";
  const total = Object.values(s).reduce((a, b) => a + b, 0) || 1;
  const confidence = Math.round((100 * s[type]) / total);
  const link = stitch(type, app, text, previous, now, title);
  let chips = [...CHIPS[type]];
  if (link?.error) chips = ["stitch", ...chips.filter((c) => c !== "short").slice(0, 2)];
  return {
    type,
    label: LABELS[type],
    confidence,
    facts: facts(type, text, { when, fields, rows }),
    chips: chips.map((id) => ({ id, label: ACTIONS[id] })),
    link,
    routeMs: Number(process.hrtime.bigint() - started) / 1e6,
  };
}

module.exports = { route, ACTIONS, CHIPS, LABELS };
