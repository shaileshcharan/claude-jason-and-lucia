# Lucía — ambient, screen-aware second brain for Windows

Press **Ctrl + Shift** once to capture the active window silently. The draggable bar has a microphone, a region screenshot tool, search, settings and close. Click Lucia’s name or logo after a capture to see what she read and the suggested actions.

## Start

```powershell
.\Lucia.cmd
```

On first run it installs Node packages and the Electron runtime. For voice, speech commands and GPU OCR, run the setup once:

```powershell
powershell -ExecutionPolicy Bypass -File setup.ps1
```

For the local model, install [Ollama](https://ollama.com) and pull `llama3.1:8b`. Without it screen capture, navigation, speech recognition, search and the graph still work.

## Controls

| Gesture | What happens |
|---|---|
| Tap **Ctrl + Shift** | Interrupt speech immediately. When idle, silently capture the foreground window. |
| Double-tap **Ctrl + Shift** | Start listening. Double-tap again to finish and process the entire request. Pauses do not end recording. |
| Microphone / stop | Start or finish recording with the same toggle |
| Screenshot | Drag a rectangle in the foreground window. Esc cancels. |
| Search or **Ctrl + Shift + Space** | Search earlier captures by text or time |
| Drag the header | Move Lucia. The position lasts for this session. |
| **Esc** or × | Hide the bar and discard any recording. Esc works while the bar has focus. |
| Tray menu | Open the concept graph, audit trail, settings or pause capture |

Try “open Google Chrome”, “open YouTube”, “go to desktop”, “what tabs are open?” or “what’s on my screen?”. Navigation uses fixed Windows actions. YouTube opens its homepage in Chrome without selecting a video.

Lucia keeps up to 3,000 redacted text captures on this PC. Linking considers the last 24 captures within two hours. A voice question can use relevant history, a fresh capture and accessible window and browser tab titles. Only the active window or chosen region is read for content. Inactive pages are never opened to inspect them. Windows accessibility support varies by app.

## Features

| # | Feature | Code |
|---|---|---|
| 1 | Cross-window context stitcher: a crash in VS Code, then Slack/Gmail → "Drafting a message about that KeyError? Insert root cause & fix" | `src/core/router.js` `stitch()` |
| 2 | Visual time-machine search with time phrases ("20 minutes ago", "this morning") | `src/core/memory.js` `search()` |
| 3 | Suggested actions in capture details | `src/core/router.js` `CHIPS` |
| 4 | Auto-linked concept graph | `src/core/memory.js` `graph()`, graph view in `renderer/hud.js` |
| 5 | Stack-trace auto-healer + GitHub issue | `src/core/fastpath.js`, `issue` action → Composio |
| 6 | Calendar conflict negotiator: check free/busy, book or draft a reschedule | `src/core/meeting.js`, `src/services/composio.js` |
| 7 | Ghost form auto-filler from your saved profile (UI Automation; never touches password fields) | `native/Desktop.cs` `Fill()` |
| 8 | Tone-matched replies | `reply` / `short` tasks in `src/services/llm.js` |
| 9 | Chrome, YouTube and show desktop commands | `src/core/commands.js`, `native/worker.ps1` |
| 10 | Live doc-grounded explainer (PyPI, npm, MDN, man7, Wikipedia) | `src/services/docs.js` |
| 11 | Cursor-spawned glass pill with a 0.5 s scan pulse; never steals focus | `src/main/main.js`, `renderer/hud.css` |
| 12 | Pin-to-screen cards (always on top, draggable) | `pin` in `src/main/main.js` |
| 13 | Precision region snip | snip overlay in `renderer/hud.js`, `Desktop.Capture(area)` |
| 14 | Double-tap voice input (local Whisper) | `python/ears.py`, `src/core/commands.js` |
| 15 | Local PII & secret redaction | `src/core/redact.js` |
| 16 | App-aware privacy blacklist (password managers, banking, incognito, `.env`, keys) | `Get-Target` in `native/worker.ps1` + your block list |
| 17 | Local-first fast path | GPU OCR raced against Windows OCR in `native/worker.ps1` |
| 18 | Action audit trail with one-click undo and confirmation gates | `store.log`, `agent.undo()`, review view |

## Voice

Lucía speaks offline with Kokoro-82M. Preview each voice in Settings.

- **Lucía** blends English and Spanish voices and pronounces her name *lu-SEE-a*.
- **Isabel** sounds bright and clear.
- **Elena** has a soft British accent.

Speech commands use faster-whisper `base.en` locally.

## Privacy and safety

- Local history and settings use Electron safeStorage with Windows DPAPI when available.
- Local patterns mask recognized secrets and personal data before storing OCR text. OCR can miss sensitive information.
- Lucia checks app and window names and available browser information against a block list. Add entries in Settings → Capture & privacy.
- Every outward action (GitHub issue, calendar event, form fill) shows a preview first and needs your confirm. Each one is logged with an undo.
- **Simulation mode is on by default**: confirms are recorded but nothing is written to GitHub or Calendar. Turn it off in Settings → Connections once you've added your Composio API key and connected those apps in Composio.

## Liquid glass

The pill's material uses the WebGL2 engine from [bilalgursen/liquid-glass](https://github.com/bilalgursen/liquid-glass) (vendored, MIT). In Settings → Liquid glass choose one of four solid colors or customize both gradient colors and the angle. Adjust the glass material, refraction, frost and rim. The lens refracts the painted backing inside the overlay.

## Tests

```powershell
npm test
```

```powershell
npm run smoke
```

`npm test` runs the core unit tests. `npm run smoke` launches real Electron windows (a traceback, Slack, Gmail, a pricing table, a bank page, a sign-up form), captures them through the Windows worker, drives every view, and saves screenshots to `test-output/`.

## Layout

```
src/core       routing, redaction, meeting parsing, memory, commands (pure JS, unit tested)
src/services   Ollama, docs lookup, Composio
src/main       Electron main process, agent, encrypted store, sidecar bridge
renderer       the pill UI, liquid-glass optics
native         PowerShell worker + C# helper: gesture hook, PrintWindow capture, OCR, UI Automation
python         Kokoro voice, Whisper ears, GPU OCR (RapidOCR + DirectML)
docs           Skydive AI research notes
```
