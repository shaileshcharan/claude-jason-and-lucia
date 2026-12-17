"use strict";
// End-to-end check inside Electron: real Windows capture + OCR + routing + every view.
// Run: npm run smoke   (screenshots land in test-output/)
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
process.env.LUCIA_TEST = "1";
process.env.LUCIA_USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lucia-smoke-"));
const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
// Fixture windows must keep presenting frames even when Chromium thinks they are covered.
app.disableHardwareAcceleration();
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
const lucia = require("../src/main/main");

const OUT = path.join(__dirname, "..", "test-output");
fs.mkdirSync(OUT, { recursive: true });
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const ok = (name, extra = "") => {
  results.push(name);
  console.log("  ✓ " + name + (extra ? "  " + extra : ""));
};

async function page(html, title) {
  const win = new BrowserWindow({ width: 900, height: 560, x: 80, y: 80, show: false, title, backgroundColor: "#ffffff", webPreferences: { backgroundThrottling: false } });
  await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(`<title>${title}</title><body style="font:22px Consolas,monospace;padding:28px;margin:0;color:#111;background:#fff">${html}</body>`));
  win.show();
  win.focus();
  // A just-shown window can still be unpainted; give Chromium time to present real frames.
  win.webContents.invalidate();
  await delay(1500);
  await win.webContents.capturePage().catch(() => win.webContents.invalidate());
  await delay(250);
  return win;
}

async function main() {
  await app.whenReady();
  await lucia.start();
  await lucia.ready;
  const hud = lucia.hud;
  const agent = lucia.agent;
  if (process.env.LUCIA_TEST_OCR) lucia.store.update({ ocr: process.env.LUCIA_TEST_OCR });
  let clip = "";
  agent.clipboard = { read: async () => [], readText: async () => clip, writeText: async text => { clip = text; } };
  assert.equal(await lucia.worker.run("youtube"), "https://www.youtube.com/");
  assert.equal(await lucia.worker.run("chrome"), "chrome://newtab/");
  assert.equal(await lucia.worker.run("desktop"), "Desktop");
  assert.equal(await lucia.worker.run("google", {query:"C++ & AI"}), "https://www.google.com/search?q=C%2B%2B%20%26%20AI");
  assert.equal(await lucia.worker.run("music"), "https://music.youtube.com/playlist?list=LM");
  assert.equal(await lucia.worker.run("video", {query:"AI"}), "https://www.youtube.com/results?search_query=AI");
  assert.equal(await lucia.worker.run("news", { query: "latest world news today" }), "https://www.google.com/search?q=latest%20world%20news%20today&tbm=nws");
  assert.equal(await lucia.worker.run("openai"), "https://openai.com/");
  assert.equal(await lucia.worker.run("chatgpt"), "https://chatgpt.com/");
  ok("fixed Chrome, Google, News, ChatGPT, OpenAI and YouTube destinations");
  hud.webContents.on("console-message", (e) => e.level === "error" && console.error("renderer:", e.message));
  const text = () => hud.webContents.executeJavaScript("document.querySelector('main').innerText");
  const waitFor = async (fn, label, ms = 20000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await fn()) return;
      await delay(120);
    }
    throw Error("Timeout waiting for " + label + "\n" + (await text()));
  };
  const mode = () => hud.webContents.executeJavaScript("document.querySelector('main').className");
  const shot = async (name) => {
    await delay(350);
    fs.writeFileSync(path.join(OUT, name + ".png"), (await hud.webContents.capturePage()).toPNG());
  };

  // 1-3, 11, 15, 17: capture a stack trace without stealing focus
  const editor = await page(
    `<pre>Traceback (most recent call last):
  File "C:\\shop\\cart.py", line 24, in total
    return item["price"] * qty
KeyError: 'price'

DB_PASSWORD=SampleOnly123
api_key = "sk-proj-abcdefghijklmnop1234"</pre>`,
    "cart.py - Visual Studio Code",
  );
  const handle = editor.getNativeWindowHandle().readUInt32LE();
  const focusedBefore = editor.isFocused();
  const t0 = Date.now();
  const item = await agent.capture({ handle });
  assert.ok(item, "capture returned an item");
  assert.equal(item.type, "STACK_TRACE", "OCR text:\n" + item.text + "\n" + JSON.stringify(item.telemetry));
  assert.ok(item.redacted.secrets >= 2, "secrets redacted in test fixture: " + item.text);
  assert.doesNotMatch(item.text, /SampleOnly|abcdefghijklmnop/);
  assert.equal(editor.isFocused(), focusedBefore, "capture did not change the source window's focus");
  assert.ok(!hud.isFocused(), "Lucia did not take focus");
  await waitFor(async () => (await mode()).includes("capture"), "capture view");
  const body = await text();
  assert.equal(body.trim(), "Lucia");
  assert.equal(await hud.webContents.executeJavaScript("document.querySelectorAll('nav button').length"), 5);
  ok("capture + OCR + routing + redaction", `${item.telemetry.ocr} ${item.telemetry.ocrMs}ms, total ${item.telemetry.totalMs}ms, wall ${Date.now() - t0}ms`);
  await shot("01-capture-stack-trace");

  // 5: diagnose (fast path + local model if running) and terminal patch
  await agent.act("diagnose");
  await waitFor(async () => (await mode()).startsWith("result"), "diagnosis", 90000);
  assert.match(await text(), /KeyError in cart\.py, line 24/);
  ok("stack-trace diagnosis");
  await shot("02-diagnose");
  await agent.act("patch");
  await waitFor(async () => (await mode()).startsWith("result"), "patch", 90000);
  const patch = await agent.clipboard.readText();
  assert.match(patch, /item\.get\("price"\)/, "grounded patch copied: " + patch);
  ok("patch copied", JSON.stringify(patch.split("\n")[0]));

  // 5: GitHub issue gate (simulation)
  await agent.act("issue");
  await waitFor(async () => (await mode()).startsWith("review"), "issue review", 90000);
  assert.match(await text(), /SIMULATION/);
  await shot("03-issue-review");
  const token = agent.review.token;
  await agent.confirm(token);
  await waitFor(async () => /Simulated/.test(await text()), "simulated issue");
  ok("issue preview → confirm gate (simulated)");

  // 1: cross-window stitcher
  const chat = await page(`<div>Slack · #checkout</div><p><b>Maya</b> 10:42 AM<br>Hey, checkout is failing for some users right now. Any idea what's going on?</p><p>Message #checkout</p>`, "Slack | checkout");
  const msg = await agent.capture({ handle: chat.getNativeWindowHandle().readUInt32LE() });
  assert.equal(msg.chips[0].id, "stitch", "stitch chip offered: " + JSON.stringify(msg.chips));
  await agent.act("inspect");
  await waitFor(async () => (await mode()).startsWith("inspect"), "capture details");
  assert.match(await text(), /Drafting a message about that KeyError/);
  ok("cross-window context stitcher");
  await shot("04-stitch");

  // 6: meeting
  const invite = await page(`<p><b>Arjun</b> 9:15 AM</p><p>Can we meet tomorrow at 4pm for 30 min to review the demo? Let me know if that works.</p>`, "Inbox - Gmail");
  const mtg = await agent.capture({ handle: invite.getNativeWindowHandle().readUInt32LE() });
  assert.equal(mtg.type, "MEETING");
  assert.match(mtg.facts.start, /T16:00$/);
  await agent.act("calendar");
  await waitFor(async () => (await mode()).startsWith("meeting"), "meeting form");
  await shot("05-meeting");
  await agent.act("availability", { start: mtg.facts.start, minutes: 30, book: true, title: "Demo review" });
  await waitFor(async () => (await mode()).startsWith("review"), "event review");
  ok("meeting detected → calendar check → booking gate", mtg.facts.label);

  // Table recognition and history
  const tablePage = await page(`<table cellpadding=8 style="font:20px Segoe UI"><tr><th>Plan</th><th>API limit</th><th>Price</th></tr><tr><td>Free</td><td>60/min</td><td>$0</td></tr><tr><td>Pro</td><td>600/min</td><td>$20</td></tr><tr><td>Team</td><td>3000/min</td><td>$99</td></tr></table>`, "Pricing - API limits");
  const tbl = await agent.capture({ handle: tablePage.getNativeWindowHandle().readUInt32LE() });
  assert.equal(tbl.type, "TABLE", "table routed: " + tbl.type + "\n" + tbl.text);
  assert.deepEqual(tbl.chips.map(c => c.id), ["summarize", "explain", "pin"]);

  // 2: time machine
  agent.history("API limit table");
  await waitFor(async () => (await mode()).startsWith("history"), "history");
  await delay(300);
  assert.match(await text(), /Pricing|API limit/);
  ok("screen time-machine search");
  await shot("07-history");

  // 4: concept graph
  await agent.act("graph");
  await waitFor(async () => (await mode()).startsWith("graph"), "graph");
  ok("concept graph", (await hud.webContents.executeJavaScript("document.querySelectorAll('.graph-map circle').length")) + " nodes");
  await shot("08-graph");

  // 18: activity & undo
  await agent.act("activity");
  await waitFor(async () => (await mode()).startsWith("activity"), "activity");
  assert.match(await text(), /Copied code patch/);
  ok("activity trail with undo", (await hud.webContents.executeJavaScript("document.querySelectorAll('.log button').length")) + " undoable");
  await shot("09-activity");
  const copied = lucia.store.audit.find(e => e.undo?.kind === "clipboard");
  await agent.undo(copied.id);
  assert.equal(clip, "");
  ok("undo restores the test clipboard");

  // 12: pin
  agent.pin("pip install opencv-python", "Terminal patch");
  await delay(900);
  const pins = BrowserWindow.getAllWindows().filter((w) => w !== hud && w.webContents.getURL().includes("kind=pin"));
  assert.equal(pins.length, 1);
  assert.ok(pins[0].isAlwaysOnTop());
  fs.writeFileSync(path.join(OUT, "10-pin.png"), (await pins[0].webContents.capturePage()).toPNG());
  ok("pinned always-on-top card");

  // settings
  await agent.act("settings");
  await waitFor(async () => (await mode()).startsWith("settings"), "settings");
  assert.match(await text(), /Lucía[\s\S]*Isabel[\s\S]*Elena/);
  ok("settings with three voices");
  await shot("11-settings");

  await hud.webContents.executeJavaScript(`document.querySelector(".palette").closest("details").open = true;
    document.querySelector(".palette button:nth-child(2)").click();
    document.querySelector(".palette").scrollIntoView();`);
  assert.equal(await hud.webContents.executeJavaScript("JSON.parse(document.querySelector('main').dataset.optics).start"), "#123d60");
  await shot("11-solid");
  await hud.webContents.executeJavaScript(`document.querySelector("[name=end]").closest(".fields").querySelector("[type=checkbox]").click();`);
  assert.equal(await hud.webContents.executeJavaScript("JSON.parse(document.querySelector('main').dataset.optics).gradient"), true);
  await shot("11-gradient");
  ok("solid and custom gradient previews");

  // 16: privacy blacklist
  const bank = await page(`<h1>HDFC NetBanking</h1><p>Account balance 1,20,000</p>`, "HDFC Bank - NetBanking");
  const blocked = await agent.capture({ handle: bank.getNativeWindowHandle().readUInt32LE() });
  assert.equal(blocked, null);
  assert.match(await text(), /banking or payments window/);
  ok("privacy blacklist refuses banking window");
  await shot("12-blocked");

  // 13: region snip (crop path)
  agent.source = { ...agent.source, handle: editor.getNativeWindowHandle().readUInt32LE() };
  const target = await lucia.worker.run("target", { handle: editor.getNativeWindowHandle().readUInt32LE() });
  agent.source = { ...target };
  const region = await agent.crop({ x: 0, y: 0, width: Math.round(target.width), height: Math.round(target.height / 4) });
  assert.ok(region && region.area, "region captured");
  ok("precision region snip", JSON.stringify(region.text.split("\n")[0]));

  // 7: form inspection on a real form
  const form = await page(`<form style="display:grid;gap:10px;width:420px"><label>First name <input aria-label="First name"></label><label>Last name <input aria-label="Last name"></label><label>Email <input aria-label="Email"></label><label>Company <input aria-label="Company"></label><button>Sign up</button></form>`, "Register - Hackathon");
  const fi = await agent.capture({ handle: form.getNativeWindowHandle().readUInt32LE() });
  assert.equal(fi.type, "FORM");
  lucia.store.update({ profile: { first: "Ana", last: "Rivera", email: "ana@example.com", team: "Team Lucia" } });
  await agent.act("fill");
  await waitFor(async () => (await mode()).startsWith("review") || (await mode()).startsWith("error"), "fill review", 20000);
  const fillView = await text();
  assert.match(fillView, /First name → Ana[\s\S]*Email → ana@example\.com/, "fill review lists fields: " + fillView);
  ok("ghost form auto-filler review", "4 fields matched");
  await shot("13-fill-review");
  if (agent.review) {
    form.focus();
    await delay(300);
    await agent.confirm(agent.review.token);
    await delay(800);
    const values = await form.webContents.executeJavaScript("[...document.querySelectorAll('input')].map(i=>i.value)");
    assert.deepEqual(values, ["Ana", "Rivera", "ana@example.com", "Team Lucia"]);
    ok("form filled", JSON.stringify(values));
    const entry = lucia.store.audit.find(e => e.undo?.kind === "restoreForm");
    await agent.undo(entry.id);
    await agent.confirm(agent.review.token);
    const cleared = await form.webContents.executeJavaScript("[...document.querySelectorAll('input')].map(i=>i.value)");
    assert.deepEqual(cleared, ["", "", "", ""]);
    ok("form undo");
  }

  console.log(`\nSmoke passed: ${results.length} checks. Screenshots in ${OUT}`);
}

main()
  .then(() => app.exit(0))
  .catch((error) => {
    console.error("SMOKE FAILED:", error);
    app.exit(1);
  });
