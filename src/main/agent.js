"use strict";
// Lucia's brain stem: capture → redact → route → chips, then follow-through actions.
const { randomUUID } = require("node:crypto");
const { reconstruct } = require("../core/layout");
const { redact } = require("../core/redact");
const { route, ACTIONS } = require("../core/router");
const { search, graph } = require("../core/memory");
const { canSearch } = require("../core/questions");
const { NAVIGATION } = require("../core/navigation");
const { setTimeout: wait } = require("node:timers/promises");
const { parseCommand } = require("../core/commands");
const { diagnosis, terminalPatch } = require("../core/fastpath");
const { firstSentence } = require("../core/speech");
const { meeting } = require("../core/meeting");
const llm = require("../services/llm");
const docs = require("../services/docs");
const composio = require("../services/composio");

const TWEAKS = new Set(["translate", "shorter", "longer", "formal", "casual"]);

const FIELD_NAMES = { name: "Full name", first: "First name", last: "Last name", email: "Email", phone: "Phone", team: "Company / college", role: "Role", city: "City", country: "Country", website: "Website" };

// Human-readable audit entries for confirmed writes.
function describe(plan) {
  switch (plan.kind) {
    case "issue":
      return { action: "GitHub issue", detail: `${plan.title} · ${plan.owner}/${plan.repo}` };
    case "event":
      return { action: "Calendar event", detail: `${plan.title} · ${plan.label}` };
    case "close":
      return { action: "Closed issue", detail: `#${plan.number} · ${plan.owner}/${plan.repo}` };
    case "cancel":
      return { action: "Cancelled event", detail: plan.id || "" };
    default:
      return { action: plan.kind, detail: "" };
  }
}

class Agent {
  constructor({ store, worker, ui, clipboard, speaker, ears, isOwnWindow }) {
    Object.assign(this, { store, worker, ui, clipboard, speaker, ears, isOwnWindow });
    this.current = null; // active capture item
    this.source = null; // window the capture came from
    this.result = null; // last generated text, the target of tweaks
    this.controller = new AbortController();
    this.review = null;
    this.busy = false;
    this.listening = null;
    this.tapTimer = null;
    this.session = Date.now();
    this.localUndo = new Map();
    this.conversation = [];
  }

  get settings() {
    return this.store.settings;
  }

  begin() {
    this.controller.abort();
    this.controller = new AbortController();
    this.review = null;
    return this.controller.signal;
  }

  say(text, force = false) {
    if (!text || (!this.settings.speak && !force)) return;
    this.speaker(text);
  }

  // ------------------------------------------------------------------ gestures
  interrupt() {
    return this.speaker.stop?.();
  }

  discardTap() {
    clearTimeout(this.tapTimer);
    this.tapTimer = null;
  }

  cancel() {
    this.interrupt();
    this.discardTap();
    this.controller.abort();
    if (this.listening) this.ears.cancel();
    this.listening = null;
    this.press = null;
  }

  // Record from chord-down to avoid losing the first syllable. A quick
  // tap or a larger Ctrl+Shift shortcut discards audio without decoding it.
  onPress(handle) {
    const wasSpeaking = this.interrupt();
    if (this.busy || this.press) return;
    // A new hold supersedes unfinished recognition. Session IDs reject late
    // results from the older request, even if Whisper is still decoding.
    if (this.listening) {
      if (!this.listening.stopping) this.ears.cancel();
      this.listening = null;
    }
    this.controller.abort();
    const second = Boolean(this.tapTimer);
    this.discardTap();
    const session = randomUUID();
    const recording = this.ears.start(session);
    this.press = { second, handle, wasSpeaking, recording };
    if (recording) {
      this.listening = { session, held: true, handle };
      this.ui.show({ mode: "listening" });
    }
  }

  onRelease(ms, cancelled = false) {
    const press = this.press;
    this.press = null;
    if (!press) return;
    if (cancelled || ms < 250) {
      if (press.recording) {
        this.ears.cancel();
        this.listening = null;
      }
      if (cancelled) {
        if (press.recording) this.ui.restore?.();
        return;
      }
      if (press.second && !this.settings.paused && !this.isOwnWindow(press.handle)) return this.snip(press.handle);
      this.tapTimer = setTimeout(() => this.discardTap(), 460);
      if (press.wasSpeaking) return this.ui.restore?.();
      return this.showCapture();
    }
    if (!press.recording) return this.ui.show({ mode: "error", text: "The microphone is still loading. Try again shortly." });
    return this.finishVoice();
  }

  finishVoice() {
    if (!this.listening || this.listening.stopping) return;
    this.listening.stopping = true;
    this.listening.signal = this.begin();
    this.ears.stop();
    this.ui.show({ mode: "scanning" });
  }

  toggleVoice(handle) {
    this.discardTap();
    this.interrupt();
    if (this.listening?.held) return this.onRelease(250);
    if (this.listening) return this.finishVoice();
    this.controller.abort();
    const session = randomUUID();
    if (!this.ears.start(session)) return this.ui.show({ mode: "error", text: "Microphone still loading. Try again shortly." });
    this.listening = { session, handle };
    this.ui.show({ mode: "listening" });
  }

  async onHeard(text, session) {
    const pending = this.listening;
    if (!pending || session !== pending.session || !pending.stopping || pending.signal.aborted) return;
    this.listening = null;
    if (!text) {
      this.begin();
      return this.ui.show({ mode: "error", text: "I didn’t catch that. Hold Ctrl + Shift while speaking, then release." });
    }
    const command = parseCommand(text);
    try {
      const revising = TWEAKS.has(command.action) && this.result;
      if (!revising && !NAVIGATION.has(command.action) && !["clock", "answer", "workspace", "dismiss", "search", "snip"].includes(command.action)) {
        const { handle, signal } = pending;
        const item = this.settings.paused || this.isOwnWindow(handle) ? null : await this.capture({ handle, quiet: true, signal });
        if (pending.signal.aborted) return;
        if (!item) this.current = null;
        if (!item && !TWEAKS.has(command.action) && !["ask", "snip"].includes(command.action))
          return this.ui.show({ mode: "error", text: "No readable screen. Try an unblocked window or a region." });
      }
      return await this.command(command, text);
    } catch (error) {
      if (!pending.signal.aborted) this.ui.show({ mode: "error", text: error.message });
    }
  }

  async workspace() {
    const { names } = await this.worker.run("workspace", { block: this.settings.block });
    return [...new Set(names.map(name => redact(name).text))].join("\n");
  }

  async answer(question, signal) {
    const prompt = redact(question).text;
    const title = firstSentence(prompt, 85);
    if (!this.lastAnswer || Date.now() - this.lastAnswer > 600000) this.conversation = [];
    this.ui.show({ mode: "working", action: "answer", title });
    let reply;
    try {
      reply = await llm.answer(prompt, this.conversation, signal);
    } catch (error) {
      if (signal.aborted) return;
      if (!error.offline || !canSearch(question)) throw error;
      reply = { mode: "live" };
    }
    if (signal.aborted) return;
    if (reply.mode === "live") {
      if (!canSearch(question)) throw Error("This needs a live lookup. Ask again with just the public search terms.");
      // Only the actual spoken question can leave the device, never model output.
      return this.command({ action: "google", query: question });
    }
    this.lastAnswer = Date.now();
    this.conversation = [...this.conversation,
      { role: "user", content: prompt },
      { role: "assistant", content: reply.text },
    ].slice(-6);
    this.output("answer", reply.text, { title, spoken: reply.text.slice(0, 500), logged: true, item: null });
  }

  async command(command, heard = "") {
    const signal = this.controller.signal;
    if (command.action === "clock") {
      const now = new Date();
      const value = command.date ? now.toLocaleDateString(undefined, { dateStyle: "full" }) : now.toLocaleTimeString(undefined, { timeStyle: "short" });
      return this.output("clock", value, { title: command.date ? "Today" : "Local time", logged: true, item: null });
    }
    if (command.action === "answer") return this.answer(command.question, signal);
    if (NAVIGATION.has(command.action)) {
      const steps = command.steps || [command];
      const labels = { news: "Live news", openai: "OpenAI", chatgpt: "ChatGPT", chrome: "Google Chrome", youtube: "YouTube", desktop: "Desktop", google: "Google search", video: "YouTube video", music: "YouTube Music" };
      let volume;
      for (const [i, step] of steps.entries()) {
        if (signal.aborted) return;
        if (step.action === "volume") {
          volume = await this.worker.run("volume", { delta: step.delta });
          this.store.log("Changed volume", volume + "%");
          continue;
        }
        const url = await this.worker.run(step.action, { query: step.query });
        if (signal.aborted) return;
        if (["video", "music"].includes(step.action)) {
          const until = Date.now() + 15000;
          let state;
          do {
            await wait(450, undefined, { signal });
            state = await this.worker.run("media-result", { url, block: this.settings.block });
          } while (!signal.aborted && state !== "opened" && state !== "changed" && Date.now() < until);
          if (signal.aborted) return;
          if (state !== "opened" && step.action === "music" && !step.query) {
            throw Error("I couldn’t start Liked Music. Keep Chrome in front and check that you’re signed into YouTube Music with liked songs.");
          }
          if (state !== "opened") throw Error("I opened the search but couldn’t select a playable result. Keep Chrome in front and check the results.");
        }
        this.store.log("Opened " + labels[step.action]);
        if (step.action === "desktop") return this.ui.hide();
        if (i < steps.length - 1) await wait(1400, undefined, { signal });
      }
      if (signal.aborted) return;
      this.showCapture();
      const last = steps.at(-1);
      if (["google", "news"].includes(last.action)) return;
      if (last.action === "volume") this.ui.toast("Volume " + volume + "%");
      else if (!["video", "music"].includes(last.action)) this.say("Opening " + labels[last.action] + ".");
      return;
    }
    if (command.action === "workspace") {
      if (this.settings.paused) return this.ui.show({ mode: "error", text: "Screen access is paused." });
      const names = await this.workspace();
      if (!signal.aborted) this.output("workspace", names || "No accessible windows.", { title: "Apps and tabs", spoken: "Here are the windows I can see.", logged: true });
      return;
    }
    if (command.action === "screen" && this.current) {
      const { app, title, text } = this.current;
      return this.output("screen", text, { title: title || app, spoken: app + ". " + firstSentence(text), logged: true });
    }
    const map = { reply: "reply", diagnose: "diagnose", patch: "patch", issue: "issue", tasks: "tasks", explain: "explain", docs: "docs", calendar: "calendar", book: "book", fill: "fill", pin: "pin", copy: "copy", read: "read", summarize: "summarize", snip: "snip" };
    if (command.action === "none") return this.showCapture();
    if (command.action === "dismiss") return this.ui.hide();
    if (command.action === "search") return this.history(command.query);
    if (TWEAKS.has(command.action)) return this.act(command.action, { language: command.language });
    if (command.action === "ask") return this.act("ask", { question: heard });
    if (map[command.action]) return this.act(map[command.action]);
    return this.act("ask", { question: heard });
  }

  // ------------------------------------------------------------------ capture
  async capture({ handle, area = null, quiet = false, signal = null }) {
    signal = signal || this.begin();
    if (this.settings.paused) return null;
    this.speaker.stop?.();
    this.current = null;
    if (!area) this.source = null;
    const started = performance.now();
    if (!quiet) this.ui.show({ mode: "scanning", text: area ? "Reading region…" : "Reading window…" }, { atCursor: !area });
    const request = { handle, area, ocr: this.settings.ocr, block: this.settings.block };
    if (area && this.source) Object.assign(request, { handle: this.source.handle, stamp: this.source.stamp });
    let data;
    try {
      data = await this.worker.run("capture", request);
    } catch (error) {
      if (signal.aborted) return null;
      if (!quiet) this.ui.show({ mode: "error", text: error.message });
      return null;
    }
    if (signal.aborted) return null;
    if (data.blocked) {
      this.store.log("Privacy shield", data.reason);
      if (!quiet) {
        this.ui.show({ mode: "blocked", text: data.reason, app: data.app });
      }
      return null;
    }
    const raw = reconstruct(data.ocr.lines, data.ocr.backend);
    const shield = redact(raw);
    if (!shield.text.trim()) {
      if (!quiet) this.ui.show({ mode: "error", text: "No readable text here. Try a window with visible text, or snip a region." });
      return null;
    }
    const title = redact(data.title || "").text;
    const routed = route(shield.text, data.app, this.store.items, title);
    const item = {
      id: randomUUID(),
      time: Date.now(),
      app: data.app,
      title,
      text: shield.text,
      area: !!area,
      redacted: { secrets: shield.secrets, pii: shield.pii },
      ...routed,
      telemetry: {
        ocr: data.ocr.backend,
        ocrMs: data.ocr.ms,
        grabMs: data.grabMs,
        routeMs: Math.round(routed.routeMs * 100) / 100,
        totalMs: Math.round(performance.now() - started),
        lines: data.ocr.lines.length,
      },
    };
    delete item.routeMs;
    this.store.addItem(item);
    this.current = item;
    if (!quiet) this.result = null;
    this.source = { handle: data.handle, stamp: data.stamp, id: item.id };
    if (!quiet) {
      this.showCapture();
    }
    return item;
  }

  view(item = this.current) {
    if (!item) return null;
    return {
      id: item.id,
      app: item.app,
      title: item.title,
      type: item.type,
      label: item.label,
      chips: item.chips,
      link: item.link,
      facts: item.facts,
      time: item.time,
    };
  }

  showCapture() {
    if (!this.current) return this.ui.show({ mode: "welcome" });
    this.ui.show({ mode: "capture", item: this.view() });
  }

  async snip(handle) {
    const signal = this.begin();
    this.speaker.stop?.();
    try {
      const target = await this.worker.run("target", { handle, block: this.settings.block });
      if (signal.aborted) return;
      if (target.blocked) return this.ui.show({ mode: "blocked", text: target.reason });
      this.source = { ...target, id: null };
      this.ui.hide({ keepState: true });
      await this.ui.snip(target);
    } catch (error) {
      this.ui.show({ mode: "error", text: error.message });
    }
  }

  async crop(rect) {
    if (!this.source) return;
    return this.capture({ handle: this.source.handle, area: rect });
  }

  // ------------------------------------------------------------------ results
  // extras.logged: the step already wrote its own audit entry (a copy, a fill, a confirmed write).
  output(action, text, extras = {}) {
    this.result = { action, text };
    if (!extras.logged) this.store.log(ACTIONS[action] || action, firstSentence(text, 120));
    this.ui.show({ mode: "result", action, title: extras.title || ACTIONS[action] || action, text, ...extras, item: this.view() });
    if (extras.speak !== false) this.say(extras.spoken || firstSentence(text));
  }

  // Electron's clipboard is async. Undo restores the previous clipboard only when it held text
  // (images or files are never overwritten by an undo).
  async copy(text, label = "Copied text") {
    const items = await this.clipboard.read().catch(() => []);
    const types = items.flatMap((item) => item.types || []).filter((t) => !t.startsWith("electron application/"));
    const restorable = types.every((t) => t.startsWith("text/"));
    const previous = restorable ? await this.clipboard.readText().catch(() => "") : "";
    await this.clipboard.writeText(text);
    const entry = this.store.log(label, firstSentence(text, 100), restorable ? { kind: "clipboard" } : null);
    if (restorable) this.localUndo.set(entry.id, { kind: "clipboard", previous, text });
    return entry;
  }

  async think(action, text, options = {}) {
    const signal = this.controller.signal;
    this.ui.show({ mode: "working", action, title: options.title || ACTIONS[action] || action, text: options.preface || "", item: this.view() });
    let last = 0;
    const answer = await llm.run(options.task || action, text, {
      signal,
      language: options.language,
      question: options.question,
      extra: options.extra,
      onToken: (partial) => {
        const now = Date.now();
        if (now - last > 40) {
          last = now;
          this.ui.stream((options.preface ? options.preface + "\n\n" : "") + partial);
        }
      },
    });
    if (signal.aborted) throw Object.assign(Error("aborted"), { name: "AbortError" });
    return options.preface ? options.preface + "\n\n" + answer : answer;
  }

  // ------------------------------------------------------------------ actions
  async act(action, options = {}) {
    if (action === "voice" && !this.busy) return this.toggleVoice();
    if (this.listening) return;
    this.discardTap();
    if (this.busy && !["back", "history", "graph", "activity", "settings"].includes(action)) return;
    const signal = this.begin();
    const item = this.current;
    try {
      switch (action) {
        case "back":
          return await this.showCapture();
        case "history":
          return await this.history(options.query || "");
        case "graph":
          return await this.ui.show({ mode: "graph", ...graph(this.store.items.filter((i) => i.time >= this.session - 3 * 3600000)) });
        case "activity":
          return await this.activity();
        case "settings":
          return await this.ui.show({ mode: "settings", settings: this.publicSettings() }, { focus: true });
        case "open": {
          const found = this.store.items.find((i) => i.id === options.id);
          if (found) {
            this.current = found;
            if (this.source?.id !== found.id) this.source = null;
            this.result = null;
            return this.act("inspect");
          }
          return await this.showCapture();
        }
        case "inspect":
          return item && this.ui.show({ mode: "inspect", item: this.view(), text: item.text, all: Object.entries(ACTIONS).map(([id, label]) => ({ id, label })) });
        case "snip":
          if (!this.settings.paused) return await this.snip();
          return this.ui.show({ mode: "error", text: "Capture is paused." });
        case "copy-result":
          await this.copy(options.text, options.label || "Copied result");
          return await this.ui.toast("Copied to clipboard");
        case "pin-result":
          return await this.pin(options.text, options.title);
        case "speak":
          return await this.say(options.text, true);
      }
      if (action === "ask") {
        const previous = this.store.items.filter(i => i.id !== item?.id);
        const matches = search(previous, options.question).slice(0, 6);
        const recent = previous.slice(0, 24).filter(i => Date.now() - i.time < 7200000);
        const context = new Map();
        for (const i of [...matches, ...recent]) {
          const snippet = i.snippet || i.text.slice(0, 240);
          if (!context.has(snippet)) context.set(snippet, i.app + " · " + snippet);
          if (context.size === 14) break;
        }
        const windows = this.settings.paused ? "" : await this.workspace().catch(() => "");
        if (signal.aborted) return;
        const prompt = ["Active window", item?.text.slice(0, 5600) || "Unavailable",
          "Open window and tab titles", windows.slice(0, 1800), "Earlier captures", ...context.values()].join("\n");
        return this.output("ask", await this.think("ask", prompt, { question: options.question, title: options.question }), { title: options.question });
      }
      if (!item && !this.result) return await this.ui.show({ mode: "welcome" });
      const text = item?.text || this.result.text;

      switch (action) {
        case "diagnose": {
          const local = diagnosis(item.facts, text);
          // Instant local summary first; when the fast path knows the fix, show it instead of asking the model for code.
          const known = local.code || local.terminal;
          const fix = local.terminal ? "```\n" + local.terminal.command + "\n```" : local.code ? "```\n" + local.code.code + "\n```" : "";
          const extra = known ? "A verified fix is already shown below your answer, so do not include a code block." : "";
          let full = await this.think("diagnose", text, { preface: local.summary, extra }).catch((e) => (e.offline ? local.summary + "\n\n(Local model offline — showing the instant local diagnosis.)" : Promise.reject(e)));
          if (fix) full += "\n\n" + fix;
          return await this.output("diagnose", full, { command: local.terminal?.command, code: local.code?.code, spoken: firstSentence(local.summary) });
        }
        case "patch": {
          const quick = terminalPatch(text, item.facts);
          if (quick) {
            await this.copy(quick.command, "Copied terminal patch");
            return await this.output("patch", "```\n" + quick.command + "\n```\n" + quick.why + "\nCopied to your clipboard — paste it in the terminal.", { command: quick.command, spoken: "Patch copied. Paste it in your terminal.", logged: true });
          }
          const local = diagnosis(item.facts, text);
          if (local.code) {
            // Known error shape: the local fast path is instant and grounded in the trace.
            await this.copy(local.code.code, "Copied code patch");
            return await this.output("patch", "```\n" + local.code.code + "\n```\n" + local.code.why + "\nCopied to your clipboard.", { command: local.code.code, spoken: "Fix copied to your clipboard.", logged: true });
          }
          const answer = await this.think("patch", text);
          const block = answer.match(/```[\w-]*\n([\s\S]*?)```/);
          if (block) await this.copy(block[1].trim(), "Copied patch");
          return await this.output("patch", answer + (block ? "\nCopied to your clipboard." : ""), { command: block?.[1].trim(), spoken: block ? "Patch copied to your clipboard." : undefined, logged: !!block });
        }
        case "issue": {
          this.ui.show({ mode: "working", action, title: "Drafting GitHub issue…", text: "", item: this.view() });
          let draft;
          try {
            draft = await llm.run("issue", text, { signal, json: true });
          } catch (error) {
            if (!error.offline) throw error;
            const f = item.facts;
            draft = { title: `${f.error}${f.message ? ": " + f.message : ""}`.slice(0, 110), body: `## Summary\n${f.error} in ${f.file || "unknown file"}${f.line ? " line " + f.line : ""}.\n\n## Trace\n\`\`\`\n${text.slice(-1800)}\n\`\`\`\n` };
          }
          const [owner, repo] = String(this.settings.repo || "").split("/");
          if (!owner || !repo) throw Error("Set the GitHub repository (owner/name) in Settings.");
          return await this.gate({ kind: "issue", owner, repo, title: String(draft.title || item.facts.error).slice(0, 120), body: redact(String(draft.body || "")).text }, `File a public issue in ${owner}/${repo}`);
        }
        case "calendar":
        case "book": {
          const when = item.facts?.start ? item.facts : meeting(text) || {};
          return await this.ui.show({ mode: "meeting", book: action === "book", start: when.start || "", minutes: when.minutes || 30, title: guessTitle(text), simulate: this.settings.simulate, item: this.view() }, { focus: true });
        }
        case "availability": {
          const minutes = Number(options.minutes) || 30;
          if (!(new Date(options.start) > new Date())) throw Error("Pick a future date and time.");
          this.ui.show({ mode: "working", action, title: "Checking your calendar…", text: "" });
          const busy = await composio.freeBusy(this.settings, options.start, minutes, signal);
          this.store.log("Checked calendar", `${options.start} · ${minutes} min${busy.simulated ? " (simulated)" : ""}`);
          if (!busy.free) {
            this.result = { action: "calendar", text: "" };
            this.say("You're busy then. Want me to draft a reschedule?");
            return await this.ui.show({ mode: "conflict", text: `Conflict: ${busy.events.join(", ")} overlaps ${options.start.replace("T", " ")}.`, start: options.start, minutes, title: options.title });
          }
          if (!options.book) return await this.output("calendar", `You're free ${new Date(options.start).toLocaleString([], { weekday: "long", hour: "numeric", minute: "2-digit" })} for ${minutes} minutes.${busy.simulated ? "\n(Simulation mode — connect Composio for your real calendar.)" : ""}`, { buttons: ["book"] });
          return await this.gate({ kind: "event", title: options.title || "Meeting", start: options.start, minutes, email: options.email || "", label: new Date(options.start).toLocaleString() }, "Book on Google Calendar");
        }
        case "reschedule":
          return await this.output("reschedule", await this.think("reschedule", text));
        case "fill":
          return await this.fill();
        case "fields":
          return await this.output("fields", await this.think("fields", text).catch((e) => (e.offline ? (item.facts.fields || []).join("\n") : Promise.reject(e))));
        case "stitch": {
          const earlier = this.store.items.find((i) => i.id === item.link?.id);
          const context = earlier ? `Earlier error captured in ${earlier.app}:\n${earlier.text.slice(-3500)}\n\nCurrent thread:` : "";
          return await this.output("stitch", await this.think("stitch", text, { extra: context }));
        }
        case "docs": {
          const term = options.term || docs.term(text);
          this.ui.show({ mode: "working", action, title: `Fetching docs · ${term}`, text: "" });
          const doc = await docs.fetchDocs(term, text, signal, options.provider);
          let explanation;
          try {
            explanation = await this.think("grounded", `Term: ${term}\nDocumentation (${doc.source}, ${doc.title}):\n${doc.text}`, { title: `${doc.source} · ${doc.title}` });
          } catch (error) {
            if (!error.offline) throw error;
            explanation = firstSentence(doc.text, 400);
          }
          return await this.output("docs", explanation, { source: doc, title: `${doc.source} · ${doc.title}` });
        }
        case "copy":
          await this.copy(text, "Copied screen text");
          return await this.output("copy", text, { spoken: "Copied.", mono: true, logged: true });
        case "pin":
          return await this.pin(this.result?.text || text, ACTIONS[this.result?.action] || item.label);
        case "read":
          return await this.say(this.result?.text || text, true);
        default: {
          if (TWEAKS.has(action)) {
            const base = this.result?.text || text;
            const title = action === "translate" ? `Translate · ${options.language || "Telugu"}` : ACTIONS[action] || cap(action);
            return await this.output(action, await this.think(action, base, { language: options.language || "Telugu", title }), { title });
          }
          if (!llm.TASKS[action]) throw Error("Unknown action.");
          return await this.output(action, await this.think(action, text));
        }
      }
    } catch (error) {
      if (error.name === "AbortError" || signal.aborted) return;
      this.ui.show({ mode: "error", text: error.message, item: this.view() });
    }
  }

  async fill() {
    if (!this.source || this.source.id !== this.current?.id) throw Error("Capture the form first.");
    const profile = Object.fromEntries(Object.entries(this.settings.profile || {}).filter(([, v]) => v));
    if (!Object.keys(profile).length) {
      this.ui.show({ mode: "settings", settings: this.publicSettings(), open: "profile", note: "Add your profile once — Lucia fills forms from it." }, { focus: true });
      return;
    }
    const target = { handle: this.source.handle, stamp: this.source.stamp, block: this.settings.block };
    const { fields } = await this.worker.run("inspect", { ...target, profile });
    if (!fields?.length) throw Error("No empty fields matched your profile. Lucia fills labelled, empty, non-password fields only.");
    const values = Object.fromEntries(fields.map((f) => [f, profile[f]]));
    return this.gate({ kind: "fill", target, profile: values }, `Fill ${fields.length} fields in ${this.current.app}`, fields.map((f) => `${FIELD_NAMES[f] || f} → ${values[f]}`).join("\n"));
  }

  pin(text, title = "Pinned") {
    const entry = this.store.log("Pinned card", firstSentence(text, 80), { kind: "unpin" });
    this.ui.pin(text, title, entry.id);
    this.ui.toast("Pinned to screen");
  }

  // ------------------------------------------------------------------ confirmation gate & audit
  gate(plan, heading, preview) {
    const token = randomUUID();
    this.review = { token, plan };
    const shown = preview ?? (plan.kind === "issue" ? `${plan.title}\n\n${plan.body}` : plan.kind === "event" ? `${plan.title}\n${plan.label} · ${plan.minutes} min${plan.email ? "\nInvite " + plan.email : "\nNo guests"}` : "");
    this.ui.show({ mode: "review", token, heading, text: shown, simulate: this.settings.simulate && plan.kind !== "fill", kind: plan.kind });
    this.say(plan.kind === "fill" ? "Review the fields, then confirm." : "Here's the preview. Confirm when you're ready.");
  }

  async confirm(token) {
    if (!this.review || this.review.token !== token) return;
    const { plan } = this.review;
    this.review = null;
    this.busy = true;
    this.ui.show({ mode: "working", title: "Applying…", text: "" });
    try {
      if (plan.kind === "fill") {
        const { fields } = await this.worker.run("fill", { ...plan.target, profile: plan.profile });
        const entry = this.store.log("Filled form", fields.join(", "), { kind: "restoreForm" });
        this.localUndo.set(entry.id, { kind: "restoreForm", target: plan.target, profile: plan.profile });
        return this.output("fill", `Filled ${fields.length} fields: ${fields.join(", ")}.\nCheck the form, then submit it yourself.`, { spoken: `Filled ${fields.length} fields. Check them before you submit.`, logged: true });
      }
      if (plan.kind === "restoreForm") {
        await this.worker.run("restore", { ...plan.target, profile: plan.profile });
        this.store.log("Cleared filled fields", Object.keys(plan.profile).join(", "));
        return this.output("undo", "Cleared the fields Lucia filled.", { logged: true });
      }
      const done = await composio.publish(this.settings, plan, AbortSignal.timeout(30000));
      const what = describe(plan);
      const entry = this.store.log(done.simulated ? `${what.action} (simulated)` : what.action, done.simulated ? what.detail : [what.detail, done.url].filter(Boolean).join(" · "), done.undo);
      if (plan.entry) {
        const old = this.store.audit.find((e) => e.id === plan.entry);
        if (old) old.undo = null;
      }
      const detail = done.simulated ? `${done.text}\n\n${done.slug}\n${JSON.stringify(done.args, null, 2).slice(0, 1200)}` : done.text + (done.url ? "\n" + done.url : "");
      return this.output("done", detail, { title: done.simulated ? "Simulated · preview only" : "Done", spoken: done.simulated ? "Simulated. Nothing was sent." : firstSentence(done.text), mono: done.simulated, entry: entry.id, logged: true });
    } catch (error) {
      this.store.log(`Failed · ${describe(plan).action}`, error.message);
      this.ui.show({ mode: "error", text: error.message });
    } finally {
      this.busy = false;
    }
  }

  activity() {
    this.ui.show({
      mode: "activity",
      entries: this.store.audit.slice(0, 80).map((e) => ({ id: e.id, time: e.time, action: e.action, detail: e.detail, undo: e.undo?.kind && (e.undo.kind !== "clipboard" || this.localUndo.has(e.id)) && (e.undo.kind !== "restoreForm" || this.localUndo.has(e.id)) && (e.undo.kind !== "unpin" || this.ui.hasPin(e.id)) ? e.undo.kind : "" })),
    });
  }

  async undo(id) {
    const entry = this.store.audit.find((e) => e.id === id);
    if (!entry?.undo) return;
    const kind = entry.undo.kind;
    if (kind === "clipboard") {
      const saved = this.localUndo.get(id);
      if (!saved) throw Error("Clipboard history expired.");
      if ((await this.clipboard.readText()) !== saved.text) throw Error("Clipboard changed since then — nothing restored.");
      await this.clipboard.writeText(saved.previous);
      this.localUndo.delete(id);
      entry.undo = null;
      this.store.log("Restored clipboard");
      return this.activity();
    }
    if (kind === "unpin") {
      this.ui.unpin(id);
      entry.undo = null;
      this.store.log("Unpinned card");
      return this.activity();
    }
    if (kind === "restoreForm") {
      const saved = this.localUndo.get(id);
      if (!saved) throw Error("Form undo expired.");
      return this.gate({ kind: "restoreForm", target: saved.target, profile: saved.profile, entry: id }, "Clear the fields Lucia filled", Object.keys(saved.profile).join(", "));
    }
    if (entry.undo.simulated) {
      entry.undo = null;
      this.store.log("Undid simulated action");
      return this.activity();
    }
    if (kind === "close") return this.gate({ kind: "close", owner: entry.undo.owner, repo: entry.undo.repo, number: entry.undo.number, entry: id }, `Close issue #${entry.undo.number}`, `${entry.undo.owner}/${entry.undo.repo}`);
    if (kind === "cancel") return this.gate({ kind: "cancel", id: entry.undo.id, entry: id }, "Cancel this calendar event and notify guests", entry.action);
  }

  history(query = "") {
    this.ui.show({ mode: "history", query, items: search(this.store.items, query) }, { focus: true });
  }

  publicSettings() {
    const { composioKey, ...rest } = this.settings;
    return { ...rest, composioConfigured: !!(composioKey || process.env.COMPOSIO_API_KEY), voices: ["Lucía", "Isabel", "Elena"], model: llm.model };
  }

  saveSettings(next) {
    const clean = { ...next };
    if (!clean.composioKey) delete clean.composioKey;
    this.store.update(clean);
    llm.setModel(this.settings.model);
  }
}

function guessTitle(text) {
  const m = text.match(/\b(?:re:|subject:)\s*(.{3,60})/i) || text.match(/\b(sync|standup|stand-up|review|interview|demo|1:1|one on one|catch up|kickoff|planning)\b/i);
  return m ? (m[1] || m[0]).trim().replace(/^\w/, (c) => c.toUpperCase()) : "Meeting";
}

function cap(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

module.exports = { Agent };
