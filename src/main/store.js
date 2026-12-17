"use strict";
// Local memory, encrypted with Windows user credentials (Electron safeStorage / DPAPI).
// Holds capture text (already redacted), settings, profile and the action audit trail.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const DEFAULTS = {
  voice: "Lucía",
  speed: 1.0,
  speak: true,
  glass: "frosted",
  optics: {},
  ocr: "Auto",
  model: "llama3.1:8b",
  block: [],
  profile: {},
  composioKey: "",
  composioUser: "",
  simulate: true,
  repo: "Sanjyit-S/jason-and-lucia",
  launchAtLogin: false,
  paused: false,
};

class Store {
  constructor(dir, crypto) {
    this.file = path.join(dir, "lucia-memory.bin");
    this.crypto = crypto;
    this.db = { items: [], audit: [], settings: { ...DEFAULTS } };
    try {
      if (fs.existsSync(this.file)) {
        const raw = fs.readFileSync(this.file);
        const json = crypto.isEncryptionAvailable() ? crypto.decryptString(raw) : raw.toString("utf8");
        const data = JSON.parse(json);
        this.db = { items: data.items || [], audit: data.audit || [], settings: { ...DEFAULTS, ...Object.fromEntries(Object.entries(data.settings || {}).filter(([key]) => Object.hasOwn(DEFAULTS, key))) } };
      }
    } catch (error) {
      console.error("Memory unreadable, starting fresh:", error.message);
      try {
        fs.renameSync(this.file, this.file + ".corrupt-" + Date.now());
      } catch {}
    }
    this.timer = null;
  }
  get settings() {
    return this.db.settings;
  }
  get items() {
    return this.db.items;
  }
  get audit() {
    return this.db.audit;
  }
  save(now = false) {
    clearTimeout(this.timer);
    const write = () => {
      const json = JSON.stringify(this.db);
      const data = this.crypto.isEncryptionAvailable() ? this.crypto.encryptString(json) : Buffer.from(json);
      const tmp = this.file + ".tmp";
      fs.writeFileSync(tmp, data);
      fs.renameSync(tmp, this.file);
    };
    if (now) write();
    else this.timer = setTimeout(write, 150);
  }
  addItem(item) {
    this.db.items.unshift(item);
    this.db.items = this.db.items.slice(0, 3000);
    this.save();
  }
  log(action, detail = "", undo = null) {
    const entry = { id: randomUUID(), time: Date.now(), action, detail: String(detail).slice(0, 300), undo };
    this.db.audit.unshift(entry);
    this.db.audit = this.db.audit.slice(0, 500);
    this.save();
    return entry;
  }
  update(settings) {
    this.db.settings = { ...this.db.settings, ...settings };
    this.save();
  }
  clearHistory() {
    this.db.items = [];
    this.save(true);
  }
}

module.exports = { Store, DEFAULTS };
