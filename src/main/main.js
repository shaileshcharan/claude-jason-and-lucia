"use strict";
// Lucia — ambient screen-aware "second brain" co-pilot for Windows.
const { app, BrowserWindow, Tray, Menu, screen, clipboard, globalShortcut, nativeImage, ipcMain, safeStorage, dialog, shell } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const { sidecar } = require("./sidecar");
const { Store } = require("./store");
const { Agent } = require("./agent");
const llm = require("../services/llm");

const ROOT = path.join(__dirname, "..", "..");
const RENDERER = path.join(ROOT, "renderer");
const ICON = path.join(ROOT, "assets", "lucia.png");
const TEST = process.env.LUCIA_TEST === "1";

app.setName("Lucia");
app.setAppUserModelId("Lucia.CoPilot");
if (process.env.LUCIA_USER_DATA) app.setPath("userData", process.env.LUCIA_USER_DATA);
if (!TEST && !app.requestSingleInstanceLock()) app.quit();

let store, agent, worker, voice, ears, hud, snipWin, tray;
const pins = new Map(); // audit entry id -> BrowserWindow
let quitting = false;
let shown = false;
let previousView;
let hudFocusable = false;

// Electron's setFocusable(false) also deactivates the window and toggles its taskbar entry,
// which can hand the foreground to another app. Only touch it when the value really changes.
function setHudFocusable(value) {
  if (value === hudFocusable) return;
  hudFocusable = value;
  hud.setFocusable(value);
}
let dragStart = null;
let manualPosition = false;
let readyResolve;
const ready = new Promise((r) => (readyResolve = r));

// ------------------------------------------------------------------ windows
function makeWindow(kind, bounds, extra = {}) {
  const win = new BrowserWindow({
    ...bounds,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    focusable: false,
    backgroundColor: "#00000000",
    icon: ICON,
    webPreferences: {
      preload: path.join(RENDERER, "preload.js"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      spellcheck: false,
    },
    ...extra,
  });
  win.setAlwaysOnTop(true, "screen-saver");
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.loadFile(path.join(RENDERER, "index.html"), { query: { kind } });
  return win;
}

let hudWidth = 388;
let hudHeight = 120;

function placeHud() {
  if (manualPosition) return;
  const point = screen.getCursorScreenPoint();
  const work = screen.getDisplayNearestPoint(point).workArea;
  const x = Math.min(Math.max(work.x + 4, point.x + 14), work.x + work.width - hudWidth - 4);
  let y = point.y + 18;
  if (y + hudHeight > work.y + work.height) y = Math.max(work.y + 4, point.y - hudHeight - 12);
  hud.setBounds({ x: Math.round(x), y: Math.round(y), width: hudWidth, height: hudHeight });
  manualPosition = false;
}

function fitHud(height) {
  hudHeight = Math.max(80, Math.min(760, Math.ceil(height)));
  const b = hud.getBounds();
  const work = screen.getDisplayMatching(b).workArea;
  const x = Math.min(b.x, work.x + work.width - hudWidth - 4);
  const y = Math.min(b.y, work.y + work.height - hudHeight - 4);
  hud.setBounds({ x: Math.max(work.x, x), y: Math.max(work.y, y), width: hudWidth, height: hudHeight });
}

const ui = {
  show(view, { focus = false, atCursor = false } = {}) {
    if (!hud || hud.isDestroyed()) return;
    if (view.mode !== "listening") previousView = { view, focus };
    hudWidth = ["capture", "welcome", "scanning", "listening"].includes(view.mode) ? 388 : 560;
    const s = store.settings;
    hud.webContents.send("view", { ...view, glass: s.glass, optics: s.optics, speak: s.speak, simulateMode: s.simulate });
    if (!shown || atCursor) placeHud();
    setHudFocusable(!!focus);
    if (focus) {
      hud.show();
      hud.focus();
    } else if (!hud.isVisible() || hud.isMinimized()) hud.showInactive();
    hud.setAlwaysOnTop(true, "screen-saver");
    shown = true;
  },
  restore() {
    if (previousView) ui.show(previousView.view, { focus: previousView.focus });
    else ui.hide();
  },
  stream(text) {
    hud?.webContents.send("stream", text);
  },
  toast(text) {
    hud?.webContents.send("toast", text);
  },
  level(value) {
    hud?.webContents.send("level", value);
  },
  hide({ keepState = false } = {}) {
    if (!keepState) agent?.cancel();
    if (hud && !hud.isDestroyed()) {
      hud.hide();
      setHudFocusable(false);
    }
    shown = false;
    previousView = null;
  },
  async snip(target) {
    if (snipWin && !snipWin.isDestroyed()) snipWin.close();
    const bounds = screen.screenToDipRect(null, { x: target.x, y: target.y, width: target.width, height: target.height });
    snipWin = makeWindow("snip", bounds, { focusable: true });
    snipWin.once("ready-to-show", () => {
      snipWin.show();
      snipWin.focus();
    });
    snipWin.on("closed", () => (snipWin = null));
  },
  pin(text, title, id) {
    const point = screen.getCursorScreenPoint();
    const win = makeWindow("pin", { x: point.x + 30, y: point.y + 30, width: 380, height: 260 });
    pins.set(id, win);
    win.webContents.once("did-finish-load", () => {
      win.webContents.send("view", { mode: "pin", text, title, id, glass: store.settings.glass, optics: store.settings.optics });
      win.showInactive();
      win.setAlwaysOnTop(true, "screen-saver");
    });
    win.on("closed", () => pins.delete(id));
  },
  unpin(id) {
    pins.get(id)?.close();
  },
  hasPin(id) {
    return pins.has(id) && !pins.get(id).isDestroyed();
  },
};

function speaker(text, options = store.settings) {
  speaker.active = true;
  if (voice?.ready) voice.send({ op: "say", text, voice: options.voice, speed: options.speed });
  else {
    speaker.fallback = true;
    clearTimeout(speaker.timer);
    speaker.timer = setTimeout(() => { speaker.active = false; }, 1000 + text.length * 85);
    worker?.run("speak", { text }).catch(() => {});
  }
}

speaker.stop = () => {
  const interrupted = speaker.active;
  speaker.active = false;
  clearTimeout(speaker.timer);
  voice?.send({ op: "stop" });
  hud?.webContents.send("speech", "done");
  if (speaker.fallback) worker?.run("speak", { text: "" }).catch(() => {});
  speaker.fallback = false;
  return interrupted;
};

function ownHandles() {
  return [hud, snipWin, ...pins.values()].filter((w) => w && !w.isDestroyed()).map((w) => w.getNativeWindowHandle().readUInt32LE());
}

// ------------------------------------------------------------------ sidecars
function python(venv) {
  const exe = path.join(ROOT, venv, "Scripts", "python.exe");
  return fs.existsSync(exe) ? exe : null;
}

function startWorker() {
  const ps = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(ROOT, "native", "worker.ps1")];
  if (TEST) args.push("-FixturePid", String(process.pid));
  worker = sidecar("windows", ps, args, {
    timeout: 20000,
    onEvent(event, message) {
      if (event === "ready") return readyResolve?.();
      if (event === "press" && !snipWin) return agent.onPress(message.handle);
      if (event === "release") return agent.onRelease(message.duration);
      if (event === "discard") return agent.onRelease(0, true);
      if (event === "hotkey-error") return ui.show({ mode: "error", text: "Ctrl + Shift could not be registered. Restart Lucia." });
      if (event === "exit" && !quitting) {
        agent?.cancel();
        console.error("Windows worker exited; restarting.");
        setTimeout(startWorker, 800);
      }
    },
  });
  if (agent) agent.worker = worker;
}

function startVoice() {
  const exe = python(".venv");
  if (!exe || !fs.existsSync(path.join(ROOT, "models", "kokoro.onnx"))) return;
  voice = sidecar("voice", exe, ["-X", "utf8", path.join(ROOT, "python", "voice.py")], {
    onEvent(event) {
      if (["done", "failed", "exit"].includes(event)) speaker.active = false;
      if (["speaking", "done"].includes(event)) hud?.webContents.send("speech", event);
      if (event === "exit" && !quitting) setTimeout(startVoice, 1500);
    },
  });
}

function startEars() {
  const exe = python(".venv");
  if (!exe) return;
  ears = sidecar("ears", exe, ["-X", "utf8", path.join(ROOT, "python", "ears.py")], {
    onEvent(event, message) {
      if (message.session && message.session !== agent.listening?.session) return;
      if (event === "level") return ui.level(message.value);
      if (event === "heard") return agent.onHeard(message.text, message.session);
      if (event === "error" || (event === "exit" && agent.listening && !quitting)) {
        agent.cancel();
        if (event === "exit") setTimeout(startEars, 1500);
        return ui.show({ mode: "error", text: "Microphone: " + (message.error || "Disconnected. Try again.") });
      }
      if (event === "exit" && !quitting) setTimeout(startEars, 1500);
    },
  });
}

const earsApi = {
  start(session) {
    if (!ears?.ready) return false;
    ears.send({ op: "start", session });
    return true;
  },
  cancel() {
    ears?.send({ op: "cancel" });
  },
  stop() {
    ears?.send({ op: "stop" });
  },
};

// ------------------------------------------------------------------ IPC
async function handle(event, message = {}) {
  const win = BrowserWindow.fromWebContents(event.sender);
  const { type } = message;
  if (win && win === snipWin) {
    if (type === "crop") {
      if (!agent.source) return snipWin.close();
      const b = snipWin.getContentBounds();
      const sx = agent.source.width / b.width;
      const sy = agent.source.height / b.height;
      const rect = { x: Math.round(message.x * sx), y: Math.round(message.y * sy), width: Math.round(message.width * sx), height: Math.round(message.height * sy) };
      snipWin.close();
      return agent.crop(rect);
    }
    if (type === "close") { snipWin.close(); return agent.showCapture(); }
    return;
  }
  for (const [id, pin] of pins) {
    if (pin === win) {
      if (type === "close") return pin.close();
      // Fit the window to the card: transparent space below it would still block clicks.
      if (type === "size") return pin.setBounds({ ...pin.getBounds(), height: Math.max(90, Math.min(640, Math.round(Number(message.height) || 0))) });
      if (type === "copy") return void clipboard.writeText(String(message.text || "")).catch(() => {});
      if (type === "drag-start") return (dragStart = { win: pin, pos: pin.getPosition() });
      if (type === "drag" && dragStart?.win === pin) return pin.setPosition(Math.round(dragStart.pos[0] + message.dx), Math.round(dragStart.pos[1] + message.dy));
      return;
    }
  }
  if (win !== hud) return;
  switch (type) {
    case "size":
      return fitHud(message.height);
    case "drag-start":
      dragStart = { win: hud, pos: hud.getPosition() };
      return;
    case "drag":
      if (dragStart?.win === hud) {
        const work = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
        const x = Math.max(work.x, Math.min(work.x + work.width - hudWidth, dragStart.pos[0] + message.dx));
        const y = Math.max(work.y, Math.min(work.y + work.height - hudHeight, dragStart.pos[1] + message.dy));
        hud.setPosition(Math.round(x), Math.round(y));
        manualPosition = true;
      }
      return;
    case "close":
      return ui.hide();
    case "act":
      return agent.act(message.action, message.options || {});
    case "confirm":
      return agent.confirm(message.token);
    case "undo":
      return agent.undo(message.id).catch((e) => ui.show({ mode: "error", text: e.message }));
    case "search":
      return require("../core/memory").search(store.items, message.query || "");
    case "save": {
      agent.saveSettings(message.settings || {});
      if (!TEST) app.setLoginItemSettings({ openAtLogin: !!store.settings.launchAtLogin });
      ui.toast("Settings saved");
      return agent.showCapture();
    }
    case "test-voice":
      speaker("Hi, I'm Lucía. Hold Control Shift to talk to me.", message);
      return;
    case "clear-history":
      store.clearHistory();
      agent.conversation = [];
      agent.current = agent.result = agent.source = null;
      store.log("Cleared capture history");
      return agent.showCapture();
    case "status":
      return { voice: !!voice?.ready, ears: !!ears?.ready, gpu: await worker.run("gpu").then((g) => g.ready).catch(() => false), llm: await llm.status() };
    case "open-url":
      if (/^https:\/\//.test(message.url)) shell.openExternal(message.url);
      return;
  }
}

// ------------------------------------------------------------------ lifecycle
async function start() {
  store = new Store(app.getPath("userData"), safeStorage);
  llm.setModel(store.settings.model);
  hud = makeWindow("hud", { width: hudWidth, height: hudHeight });
  hud.on("closed", () => (hud = null));
  startWorker();
  agent = new Agent({ store, worker, ui, clipboard, speaker, ears: earsApi, isOwnWindow: (h) => ownHandles().includes(Number(h)) });
  ipcMain.handle("lucia", (event, message) =>
    handle(event, message).catch((error) => {
      if (error.name !== "AbortError") ui.show({ mode: "error", text: error.message });
    }),
  );
  if (!TEST || process.env.LUCIA_AUDIO_TEST === "1") {
    startVoice();
    startEars();
    llm.status().then((s) => s.ready && llm.warm());
  }
  const image = nativeImage.createFromPath(ICON).resize({ width: 32, height: 32 });
  tray = new Tray(image);
  tray.setToolTip("Lucia · Hold Ctrl + Shift to speak · Double-tap to snip");
  const menu = () =>
    Menu.buildFromTemplate([
      { label: "Show Lucia", click: () => agent.showCapture() },
      { label: "Search captures   Ctrl+Shift+Space", click: () => agent.act("history") },
      { label: "Session graph", click: () => agent.act("graph") },
      { label: "Activity & undo", click: () => agent.act("activity") },
      { label: "Settings", click: () => agent.act("settings") },
      { type: "separator" },
      { label: store.settings.paused ? "Resume capture" : "Pause capture", click: () => { agent.cancel(); store.update({ paused: !store.settings.paused }); ui.hide(); tray.setContextMenu(menu()); } },
      { label: "Quit Lucia", click: () => app.quit() },
    ]);
  tray.setContextMenu(menu());
  tray.on("click", () => agent.showCapture());
  globalShortcut.register("Control+Shift+Space", () => { agent.onRelease(0, true); agent.act("history"); });
  await ready;
  if (!TEST) agent.showCapture();
}

app.on("second-instance", () => agent?.showCapture());
app.on("window-all-closed", (e) => e.preventDefault?.());
app.on("before-quit", () => {
  quitting = true;
  globalShortcut.unregisterAll();
  store?.save(true);
  for (const s of [worker, voice, ears]) s?.stop();
});

if (!TEST)
  app.whenReady().then(start).catch((error) => {
    dialog.showErrorBox("Lucia", error.stack || error.message);
    app.quit();
  });

module.exports = { start, ready, get agent() { return agent; }, get hud() { return hud; }, get store() { return store; }, get worker() { return worker; }, ui };
