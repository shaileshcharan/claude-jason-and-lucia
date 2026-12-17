"use strict";
const $ = (s, root = document) => root.querySelector(s);
const main = $("main");
const section = $("section");
const nav = $("nav");
const kind = new URLSearchParams(location.search).get("kind") || "hud";
const send = (message) => window.lucia.send(message);
const act = (action, options = {}) => send({ type: "act", action, options });
let view = {};

const ICONS = {
  stop: "M6 6H18V18H6Z",
  voice: "M12 3a3 3 0 0 1 3 3v6a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3z M5.5 11a6.5 6.5 0 0 0 13 0 M12 17.5V21",
  snip: "M8 3H5a2 2 0 0 0-2 2v3 M16 3h3a2 2 0 0 1 2 2v3 M3 16v3a2 2 0 0 0 2 2h3 M21 16v3a2 2 0 0 1-2 2h-3 M8 9h8v6H8z",
  history: "M10.5 4a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13z M15.5 15.5 20 20",
  graph: "M6 8.5a2.5 2.5 0 1 0 0-.01 M18 4.5a2.5 2.5 0 1 0 0-.01 M18 17.5a2.5 2.5 0 1 0 0-.01 M8.3 7.4l7.4-2.3 M8.2 9.8l7.6 6.6",
  activity: "M3.5 12a8.5 8.5 0 1 0 2.5-6 M3.5 4v4.5H8 M12 7.5V12l3 2",
  settings: "M4 7h9 M17 7h3 M4 17h3 M11 17h9 M15 5v4 M9 15v4",
  close: "M6.5 6.5l11 11 M17.5 6.5l-11 11",
  back: "M19 12H5 M11 6l-6 6 6 6",
};
const SHIELD = '<svg viewBox="0 0 24 24"><path d="M12 3l7 3v5c0 5-3.5 8.5-7 10-3.5-1.5-7-5-7-10V6z M9 12l2 2 4-4"/></svg>';

function el(parent, tag, text, cls) {
  const node = document.createElement(tag);
  if (text != null && text !== "") node.textContent = text;
  if (cls) node.className = cls;
  parent?.append(node);
  return node;
}
function btn(parent, label, onClick, cls = "ghost") {
  const b = el(parent, "button", label, cls);
  b.type = "button";
  b.onclick = onClick;
  return b;
}
function icon(name, title, onClick, on = false) {
  const b = btn(nav, "", onClick, on ? "on" : "");
  b.title = title;
  b.setAttribute("aria-label", title);
  b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;
}
function status(parent, text) {
  const row = el(parent, "div", "", "status");
  const dots = el(row, "span", "", "dots");
  el(dots, "i");
  el(dots, "i");
  el(dots, "i");
  el(row, "span", text);
  return row;
}
const date = (t) => new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const ago = (t) => {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? "just now" : m < 60 ? m + " min ago" : m < 1440 ? Math.round(m / 60) + " h ago" : date(t);
};

// Render model text safely: fenced blocks become <pre>, everything else stays plain text.
function rich(card, text, streaming = false) {
  card.replaceChildren();
  const parts = String(text || "").split(/```[\w-]*\n?/);
  parts.forEach((part, i) => {
    if (!part) return;
    if (i % 2) el(card, "pre", part.replace(/\n$/, ""));
    else card.append(document.createTextNode(part.replace(/^\n+/, i ? "" : "")));
  });
  if (streaming) el(card, "span", "", "caret");
}

// ------------------------------------------------------------------ liquid glass material
const PRESETS = {
  frosted: { opacity: 92, blur: 6, bend: 11, rim: 40, light: 44, split: 12, radius: 26, tint: "#b65cd6" },
  clear: { opacity: 76, blur: 1, bend: 17, rim: 62, light: 64, split: 26, radius: 28, tint: "#9d7bff" },
  blur: { opacity: 97, blur: 12, bend: 6, rim: 24, light: 26, split: 5, radius: 22, tint: "#7b8fd0" },
};
function material(name = "frosted", values = {}) {
  const optics = { ...(PRESETS[name] || PRESETS.frosted), ...values };
  document.documentElement.dataset.glass = name;
  main.dataset.optics = JSON.stringify(optics);
  const paint = optics.gradient ? "linear-gradient(" + optics.angle + "deg," + optics.start + "," + optics.end + ")" : optics.start;
  main.style.setProperty("--paint", paint || "linear-gradient(125deg, #36243e, #1b1723 55%, #31202e)");
  document.documentElement.style.setProperty("--opacity", optics.opacity / 100);
  document.documentElement.style.setProperty("--radius", optics.radius + "px");
  document.documentElement.style.setProperty("--tint", optics.tint);
  main.dispatchEvent(new Event("material"));
}

// ------------------------------------------------------------------ header: drag to move
function draggable(handle) {
  let start = null;
  let moved = false;
  handle.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || e.target.closest("button, input, select")) return;
    moved = false;
    start = { x: e.screenX, y: e.screenY };
    handle.setPointerCapture(e.pointerId);
    send({ type: "drag-start" });
  });
  handle.addEventListener("pointermove", (e) => {
    if (!start) return;
    const dx = e.screenX - start.x, dy = e.screenY - start.y;
    if (!moved && Math.hypot(dx, dy) < 3) return;
    moved = true;
    send({ type: "drag", dx, dy });
  });
  const end = () => (start = null);
  handle.addEventListener("pointerup", () => {
    if (start && !moved && view.mode === "capture") act("inspect");
    end();
  });
  handle.addEventListener("lostpointercapture", end);
  handle.addEventListener("pointercancel", end);
}
draggable($("header"));

function resize() {
  if (!["hud", "pin"].includes(kind) || main.hidden) return;
  send({ type: "size", height: main.offsetHeight + 34 });
}
new ResizeObserver(resize).observe(main);

// ------------------------------------------------------------------ header content
function header(v) {
  const titles = {
    welcome: "Lucia",
    scanning: "Lucia",
    listening: "Lucia",
    capture: "Lucia",
    working: v.title,
    result: v.title,
    review: "Review before sending",
    error: "Lucia",
    blocked: "Privacy shield",
    inspect: "What Lucia read",
    history: "Screen time-machine",
    graph: "Concept graph",
    activity: "Activity & undo",
    settings: "Settings",
    meeting: v.book ? "Book invite" : "Check calendar",
    conflict: "Calendar conflict",
    pin: v.title || "Pinned",
  };
  $(".title strong").textContent = titles[v.mode] || "Lucia";
  $(".title").title = v.mode === "capture" ? "View capture · drag to move" : "Drag to move";
  nav.replaceChildren();
  if (kind === "pin") {
    icon("close", "Close pin", () => send({ type: "close" }));
    return;
  }
  if (["welcome", "capture", "listening", "scanning"].includes(v.mode)) {
    const recording = v.mode === "listening";
    icon(recording ? "stop" : "voice", recording ? "Release Ctrl + Shift or click to finish" : "Listen · hold Ctrl + Shift", () => act("voice"), recording);
    icon("snip", "Screenshot a region · double-tap Ctrl + Shift", () => act("snip"));
    icon("history", "Search captures · Ctrl + Shift + Space", () => act("history"));
    icon("settings", "Settings", () => act("settings"));
    if (recording) for (const b of [...nav.children].slice(1)) b.disabled = true;
  } else icon("back", "Back", () => act("back"));
  icon("close", "Close · Esc", () => send({ type: "close" }));
}

// ------------------------------------------------------------------ views
const views = {
  welcome() {},
  scanning() {},
  listening() {},
  capture() {},
  working(v) {
    const card = el(section, "div", "", "card");
    if (v.text) rich(card, v.text, true);
    else status(card, "Thinking locally…");
  },
  result(v) {
    const card = el(section, "div", "", "card" + (v.mono ? " mono" : ""));
    rich(card, v.text);
    if (v.source) {
      const s = el(section, "div", "", "source");
      el(s, "span", "Source:");
      btn(s, v.source.title + " (" + v.source.source + ")", () => send({ type: "open-url", url: v.source.url }), "");
    }
    const row = el(section, "div", "", "row");
    const copyText = v.command || v.code || v.text;
    const copy = btn(row, v.command ? "Copy fix" : "Copy", async () => {
      await act("copy-result", { text: copyText });
      copy.textContent = "Copied";
    }, "primary");
    btn(row, "Pin", () => act("pin-result", { text: v.text, title: v.title }));
    btn(row, "Read aloud", () => act("speak", { text: v.text }));
    if (!["done", "copy", "fill", "undo"].includes(v.action)) {
      btn(row, "Shorter", () => act("shorter"));
      btn(row, "Telugu", () => act("translate", { language: "Telugu" }));
    }
    if (v.action === "diagnose") btn(row, "File issue", () => act("issue"));
    if (v.buttons?.includes("book")) btn(row, "Book it", () => act("book"));
  },
  review(v) {
    const head = el(section, "div", "", "row");
    el(head, "strong", v.heading, "grow");
    if (v.simulate) el(head, "span", "SIMULATION · nothing is sent", "sim");
    const card = el(section, "div", "", "card mono");
    card.textContent = v.text;
    const row = el(section, "div", "", "row");
    el(row, "span", "", "grow");
    btn(row, "Cancel", () => act("back"));
    btn(row, v.kind === "fill" ? "Fill fields" : v.simulate ? "Simulate" : "Confirm & send", () => send({ type: "confirm", token: v.token }), "primary");
  },
  error(v) {
    el(section, "div", v.text, "card err");
    const row = el(section, "div", "", "row");
    if (v.item) btn(row, "Back", () => act("back"));
    btn(row, "Settings", () => act("settings"));
  },
  blocked(v) {
    const b = el(section, "div", "", "shield-note");
    b.innerHTML = SHIELD;
    el(b, "div", v.text + " Nothing was read or stored.");
  },
  inspect(v) {
    const link = v.item.link;
    if (link?.banner) btn(section, link.banner, () => act(link.error ? "stitch" : "open", { id: link.id }), "banner");
    const card = el(section, "div", "", "card mono");
    card.textContent = v.text;
    const chips = el(section, "div", "", "row");
    const suggested = new Set(v.item.chips.map(a => a.id));
    for (const a of v.all.filter(a => suggested.has(a.id) && a.id !== "stitch")) btn(chips, a.label, () => act(a.id));
    const more = group(section, "More actions");
    for (const a of v.all.filter(a => !suggested.has(a.id) && !["stitch", "ask", "translate"].includes(a.id))) btn(more, a.label, () => act(a.id));
  },
  history(v) {
    const input = el(section, "input", "", "search");
    input.placeholder = "Where was that API limit table I saw 20 minutes ago?";
    input.value = v.query || "";
    const list = el(section, "div", "", "list");
    const render = (items, query) => {
      list.replaceChildren();
      if (!items.length) el(list, "div", query ? "No capture matches that. Try a word you saw, or a time like “an hour ago”." : "Nothing captured yet. Double-tap Ctrl + Shift to snip a region.", "empty");
      for (const it of items) {
        const row = btn(list, "", () => act("open", { id: it.id }), "item");
        const when = el(row, "div", "", "when");
        el(when, "span", `${it.app} · ${it.label || it.type}`);
        el(when, "span", ago(it.time));
        const snip = el(row, "div", "", "snip");
        const re = it.hits?.length ? new RegExp(`(${it.hits.map((h) => h.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi") : null;
        for (const part of re ? it.snippet.split(re) : [it.snippet]) {
          if (re && re.test(part)) el(snip, "mark", part);
          else snip.append(document.createTextNode(part));
          if (re) re.lastIndex = 0;
        }
      }
    };
    let ticket = 0;
    input.oninput = async () => {
      const mine = ++ticket;
      const items = await send({ type: "search", query: input.value });
      if (mine === ticket) render(items || [], input.value);
    };
    render(v.items, v.query);
    setTimeout(() => input.focus(), 30);
  },
  graph(v) {
    if (!v.nodes.length) return el(section, "div", "Capture a few windows and Lucia links them by shared ideas here.", "empty");
    const W = 500;
    const H = 250;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.classList.add("graph-map");
    section.append(svg);
    const pts = v.nodes.map((n, i) => {
      const a = (i / v.nodes.length) * Math.PI * 2 - Math.PI / 2;
      const r = v.nodes.length === 1 ? 0 : 1;
      return { ...n, x: W / 2 + Math.cos(a) * 185 * r, y: H / 2 + Math.sin(a) * 92 * r };
    });
    const ns = (tag, attrs, parent = svg) => {
      const n = document.createElementNS("http://www.w3.org/2000/svg", tag);
      for (const k in attrs) n.setAttribute(k, attrs[k]);
      parent.append(n);
      return n;
    };
    const defs = ns("defs", {});
    const grad = ns("linearGradient", { id: "rib", x1: "0", y1: "0", x2: "1", y2: "1" }, defs);
    ns("stop", { offset: "0", "stop-color": "#7a3cf0" }, grad);
    ns("stop", { offset: ".55", "stop-color": "#d0258f" }, grad);
    ns("stop", { offset: "1", "stop-color": "#f0443a" }, grad);
    for (const e of v.edges) {
      const a = pts.find((p) => p.id === e.a);
      const b = pts.find((p) => p.id === e.b);
      ns("line", { x1: a.x, y1: a.y, x2: b.x, y2: b.y, "stroke-width": 1 + Math.min(3, e.weight * 0.5) });
      const t = ns("text", { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 - 3, "text-anchor": "middle", class: "edge-label" });
      t.textContent = e.label;
    }
    for (const p of pts) {
      const g = ns("g", {});
      const c = ns("circle", { cx: p.x, cy: p.y, r: 9 + Math.min(6, v.edges.filter((e) => e.a === p.id || e.b === p.id).length * 2), fill: "url(#rib)" }, g);
      c.addEventListener("click", () => act("open", { id: p.id }));
      const title = ns("title", {}, c);
      title.textContent = `${p.app} · ${p.label}\n${p.terms.join(", ")}`;
      const t = ns("text", { x: p.x, y: p.y + 26, "text-anchor": "middle" }, g);
      t.textContent = `${p.app} · ${p.label}`.slice(0, 26);
    }
    if (v.topics?.length) {
      const topics = el(section, "div", "", "topics");
      for (const t of v.topics) el(topics, "span", t);
    }
  },
  activity(v) {
    if (!v.entries.length) return el(section, "div", "Actions Lucia takes for you appear here, with undo where possible.", "empty");
    const list = el(section, "div", "", "list");
    const labels = { clipboard: "Restore clipboard", unpin: "Unpin", restoreForm: "Clear fields", close: "Close issue", cancel: "Cancel event" };
    for (const e of v.entries) {
      const row = el(list, "div", "", "log");
      const what = el(row, "div", "", "what");
      el(what, "div", e.action);
      el(what, "small", `${ago(e.time)}${e.detail ? " · " + e.detail : ""}`);
      if (e.undo) btn(row, labels[e.undo] || "Undo", () => send({ type: "undo", id: e.id }));
    }
  },
  meeting(v) {
    const form = el(section, "form");
    const fields = el(form, "div", "", "fields");
    const start = input(fields, "Start (your local time)", "start", v.start, "datetime-local");
    start.required = true;
    const minutes = select(fields, "Length", ["15", "30", "45", "60", "90"], String(v.minutes || 30), (x) => x + " min");
    let title, email;
    if (v.book) {
      title = input(fields, "Title", "title", v.title || "Meeting", "text", true);
      email = input(fields, "Invite guest (optional)", "email", "", "email", true);
    }
    el(form, "div", `Google Calendar · primary · ${Intl.DateTimeFormat().resolvedOptions().timeZone}${v.simulate ? " · simulation" : ""}`, "note");
    const row = el(form, "div", "", "row");
    el(row, "span", "", "grow");
    btn(row, "Cancel", () => act("back"));
    const go = el(row, "button", v.book ? "Check & preview" : "Check availability", "primary");
    go.type = "submit";
    form.onsubmit = (e) => {
      e.preventDefault();
      act("availability", { start: start.value, minutes: +minutes.value, book: v.book, title: title?.value, email: email?.value });
    };
    setTimeout(() => start.focus(), 30);
  },
  conflict(v) {
    el(section, "div", v.text, "card err");
    const row = el(section, "div", "", "row");
    btn(row, "Draft reschedule reply", () => act("reschedule"), "primary");
    btn(row, "Pick another time", () => act("book"));
  },
  settings: drawSettings,
  pin(v) {
    const card = el(section, "div", "", "card");
    rich(card, v.text);
    const row = el(section, "div", "", "row");
    const copy = btn(row, "Copy", async () => {
      await send({ type: "copy", text: v.text });
      copy.textContent = "Copied";
    }, "primary");
  },
};

function input(parent, title, name, value = "", type = "text", wide = false) {
  const label = el(parent, "label", title, wide ? "wide" : "");
  const node = el(label, "input");
  Object.assign(node, { name, type, value: value ?? "", autocomplete: "off", spellcheck: false });
  return node;
}
function select(parent, title, options, value, format = (x) => x) {
  const label = el(parent, "label", title);
  const node = el(label, "select");
  for (const o of options) el(node, "option", format(o)).value = o;
  node.value = value;
  return node;
}
function check(parent, title, checked) {
  const label = el(parent, "label", "", "check wide");
  const box = el(label, "input");
  box.type = "checkbox";
  box.checked = !!checked;
  label.append(title);
  return box;
}
function group(parent, title, open = false) {
  const d = el(parent, "details");
  d.open = open;
  el(d, "summary", title);
  return el(d, "div", "", "fields");
}
function slider(parent, title, value, min, max, step = 1) {
  const row = el(parent, "div", "", "range-row");
  row.style.gridColumn = "1 / -1";
  el(row, "span", title);
  const r = el(row, "input");
  Object.assign(r, { type: "range", min, max, step, value });
  const out = el(row, "output", String(value));
  r.addEventListener("input", () => (out.textContent = r.value));
  return r;
}

function drawSettings(v) {
  const s = v.settings;
  const form = el(section, "form");
  const prefs = el(form, "div", "", "prefs");
  if (v.note) el(prefs, "div", v.note, "banner");

  const voice = group(prefs, "Lucia's voice", !v.open);
  const voices = el(voice, "div", "", "voices wide");
  voices.style.gridColumn = "1 / -1";
  const blurbs = { "Lucía": "Warm, a little Puerto Rican", Isabel: "Bright and quick", Elena: "Calm, British" };
  let chosen = s.voice || "Lucía";
  const cards = s.voices.map((name) => {
    const b = btn(voices, "", () => {
      chosen = name;
      cards.forEach((c) => c.classList.toggle("on", c.dataset.name === name));
      send({ type: "test-voice", voice: name, speed: +speed.value });
    }, "voice" + (name === chosen ? " on" : ""));
    b.dataset.name = name;
    el(b, "strong", name);
    el(b, "small", blurbs[name] + " · tap to hear");
    return b;
  });
  const speed = slider(voice, "Speed", s.speed || 1, 0.8, 1.3, 0.05);
  const speak = check(voice, "Speak replies out loud", s.speak);

  const look = group(prefs, "Liquid glass");
  const mat = select(look, "Material", Object.keys(PRESETS), s.glass, (x) => x[0].toUpperCase() + x.slice(1));
  const base = { ...PRESETS[s.glass], ...s.optics };
  const palette = el(look, "div", "", "palette wide");
  const start = input(look, "Base color", "start", base.start || "#39254c", "color");
  const end = input(look, "End color", "end", base.end || "#471934", "color");
  const gradient = check(look, "Custom gradient", base.gradient ?? true);
  const angle = slider(look, "Angle", base.angle ?? 125, 0, 360);
  const reflect = () => {
    end.disabled = angle.disabled = !gradient.checked;
    for (const b of palette.children) b.setAttribute("aria-pressed", !gradient.checked && start.value === b.dataset.color);
    material(mat.value, optics());
  };
  for (const [name, color] of Object.entries({ Graphite: "#252630", Ocean: "#123d60", Plum: "#57294e", Forest: "#17483f" })) {
    const b = btn(palette, name, () => {
      start.value = color;
      gradient.checked = false;
      reflect();
    }, "swatch");
    b.style.backgroundColor = b.dataset.color = color;
    b.setAttribute("aria-pressed", !gradient.checked && start.value === color);
  }
  end.disabled = angle.disabled = !gradient.checked;
  const tint = input(look, "Tint", "tint", base.tint, "color");
  const optic = {
    opacity: slider(look, "Opacity", base.opacity, 60, 100),
    blur: slider(look, "Frost", base.blur, 0, 18),
    bend: slider(look, "Refraction", base.bend, 0, 25),
    light: slider(look, "Light", base.light, 0, 100),
    rim: slider(look, "Rim", base.rim, 0, 90),
    split: slider(look, "Dispersion", base.split, 0, 50),
    radius: slider(look, "Corners", base.radius, 14, 32),
  };
  const optics = () => ({ start: start.value, end: end.value, angle: +angle.value, gradient: gradient.checked, tint: tint.value, ...Object.fromEntries(Object.entries(optic).map(([k, n]) => [k, +n.value])) });
  look.addEventListener("input", reflect);
  mat.onchange = () => {
    const p = PRESETS[mat.value];
    tint.value = p.tint;
    for (const k in optic) {
      optic[k].value = p[k];
      optic[k].dispatchEvent(new Event("input"));
    }
    material(mat.value, optics());
  };

  const cap = group(prefs, "Capture & privacy");
  const ocr = select(cap, "OCR engine", ["Auto", "Windows", "GPU"], s.ocr || "Auto", (x) => ({ Auto: "Auto (fastest local)", Windows: "Windows OCR", GPU: "GPU (DirectML)" })[x]);
  const block = input(cap, "Never capture apps or sites (comma separated)", "block", (s.block || []).join(", "), "text", true);
  el(cap, "div", "Password managers, banking, wallets and private windows are always skipped.", "note wide");
  const paused = check(cap, "Pause capture", s.paused);

  const brain = group(prefs, "Local reasoning");
  const model = input(brain, "Ollama model", "model", s.model || "llama3.1:8b", "text", true);
  const health = el(brain, "div", "Checking local engines…", "note wide");
  send({ type: "status" }).then((st) => {
    if (!st) return;
    health.textContent = [
      st.llm?.online ? (st.llm.ready ? "Ollama ready" : "Ollama on, model missing") : "Ollama offline",
      st.voice ? "Voice ready" : "Voice loading",
      st.ears ? "Whisper ready" : "Whisper loading",
      st.gpu ? "GPU OCR ready" : "GPU OCR warming",
    ].join(" · ");
  });

  const profile = group(prefs, "Form profile", v.open === "profile");
  const labels = { name: "Full name", first: "First name", last: "Last name", email: "Email", phone: "Phone", team: "Company / college", role: "Role", city: "City", country: "Country", website: "Website / LinkedIn" };
  const prof = {};
  for (const k in labels) prof[k] = input(profile, labels[k], k, s.profile?.[k] || "");

  const conn = group(prefs, "Connections (Composio)");
  const key = input(conn, "Composio API key", "key", "", "password", true);
  key.placeholder = s.composioConfigured ? "Saved — leave blank to keep" : "From dashboard.composio.dev";
  const user = input(conn, "Composio user ID", "user", s.composioUser || "");
  const repo = input(conn, "GitHub repo for issues", "repo", s.repo || "");
  const simulate = check(conn, "Simulation mode — preview writes, send nothing", s.simulate);
  el(conn, "div", "Connect GitHub and Google Calendar in your Composio project. Every write still waits for your Confirm.", "note wide");

  const data = group(prefs, "Data");
  const login = check(data, "Start Lucia when Windows starts", s.launchAtLogin);
  const clear = btn(data, "Clear capture history", () => {
    if (clear.dataset.armed) return send({ type: "clear-history" });
    clear.dataset.armed = "1";
    clear.textContent = "Tap again to erase every capture";
  }, "ghost danger");
  clear.style.gridColumn = "1 / -1";

  const row = el(form, "div", "", "row");
  el(row, "span", "Stored encrypted on this PC only", "note grow");
  btn(row, "Cancel", () => {
    material(s.glass, s.optics);
    act("back");
  });
  const save = el(row, "button", "Save", "primary");
  save.type = "submit";
  form.onsubmit = (e) => {
    e.preventDefault();
    send({
      type: "save",
      settings: {
        voice: chosen,
        speed: +speed.value,
        speak: speak.checked,
        glass: mat.value,
        optics: optics(),
        ocr: ocr.value,
        block: block.value.split(",").map((x) => x.trim()).filter(Boolean),
        paused: paused.checked,
        model: model.value.trim() || "llama3.1:8b",
        profile: Object.fromEntries(Object.entries(prof).map(([k, n]) => [k, n.value.trim()])),
        composioKey: key.value.trim(),
        composioUser: user.value.trim(),
        repo: repo.value.trim(),
        simulate: simulate.checked,
        launchAtLogin: login.checked,
      },
    });
  };
}

// ------------------------------------------------------------------ wiring
window.lucia.onView((v) => {
  view = v;
  main.hidden = false;
  main.className = v.mode + (v.mode === "capture" ? " pulse" : "");
  section.replaceChildren();
  header(v);
  (views[v.mode] || views.welcome)(v);
  material(v.glass, v.optics);
  section.scrollTop = 0;
  requestAnimationFrame(resize);
});

window.lucia.onStream((text) => {
  if (view.mode !== "working") return;
  let card = $(".card", section);
  if (!card) card = el(section, "div", "", "card");
  rich(card, text, true);
  card.scrollTop = card.scrollHeight;
});

let toastTimer;
window.lucia.onToast((text) => {
  const t = $(".toast");
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 1800);
});

window.lucia.onLevel((value) => {
  main.style.setProperty("--level", value);
});

window.lucia.onSpeech((state) => main.classList.toggle("speaking", state === "speaking"));

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") send({ type: "close" });
});

// ------------------------------------------------------------------ pinned card & snip overlay
if (kind === "pin") document.body.classList.add("pin");

if (kind === "snip") {
  document.body.className = "snip";
  main.remove();
  const box = $("#selection");
  $("#snip-hint").hidden = false;
  let start = null;
  const rect = (e) => ({ x: Math.min(start.x, e.clientX), y: Math.min(start.y, e.clientY), width: Math.abs(start.x - e.clientX), height: Math.abs(start.y - e.clientY) });
  document.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return send({ type: "close" });
    start = { x: e.clientX, y: e.clientY };
    document.body.setPointerCapture(e.pointerId);
  });
  document.addEventListener("pointermove", (e) => {
    if (!start) return;
    const r = rect(e);
    document.body.classList.add("drawing");
    box.hidden = false;
    Object.assign(box.style, { left: r.x + "px", top: r.y + "px", width: r.width + "px", height: r.height + "px" });
  });
  document.addEventListener("pointerup", (e) => {
    if (!start) return;
    const r = rect(e);
    start = null;
    if (r.width > 10 && r.height > 10) send({ type: "crop", ...r });
    else {
      box.hidden = true;
      document.body.classList.remove("drawing");
    }
  });
  document.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    send({ type: "close" });
  });
}
