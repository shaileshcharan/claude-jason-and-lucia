# Lucia live showcase

Hold **Ctrl + Shift** while speaking. Release either key to send. Double-tap the shortcut to select a screen region silently.

## Before the demo

- Start Lucia and check that Ollama has loaded `llama3.1:8b`. Test the mic with “What is AI?”
- Open this guide in a separate window. Zoom in until the sample traceback and table are easy to read. Use only sample content during screen sharing.
- In **Settings → Connections**, enable simulation mode. Keep the issue at the preview step. The patch demo replaces clipboard text.
- Check internet access and Chrome. Keep the sample window handy so you can return to it with **Alt + Tab**.

## Three-minute presentation

> Lucia reads the window I’m working in, remembers what I capture and helps me act on it. I’ll show you how that works across a browser, a code editor and a document.

| Time | Say or do | What the audience should see |
|---|---|---|
| 0:00–0:20 | Double-tap **Ctrl + Shift** and drag over the pricing table below. | Lucia silently saves the selected text. Mention that you’ll retrieve it later. |
| 0:20–0:40 | “Open Chrome, open YouTube and go to desktop.” | Chrome opens directly on YouTube, then Windows minimizes the apps. |
| 0:40–1:00 | “What’s happening in the world?” | Chrome comes forward with current Google News results. |
| 1:00–1:30 | Switch to the traceback. Say “What’s wrong here?” then “Copy the patch.” | Lucia identifies the missing key and line number. Paste the suggested fix into an empty editor for inspection. |
| 1:30–1:50 | Return to the traceback. Say “File a GitHub issue.” | Show the issue preview and cancel it. |
| 1:50–2:15 | Switch to the meeting notes. Say “Summarize this.” | A short summary of the visible notes. |
| 2:15–2:35 | Switch windows. Say “Search my captures for the API limit table.” | Open the earlier result and point out the Pro limit of 600 requests per minute. |
| 2:35–2:50 | “What is AI?” then “Give me an everyday example.” | The second answer keeps the topic. If time permits, say “Translate it into Telugu.” |
| 2:50–3:00 | “Go to desktop.” | The windows minimize. |

> With one shortcut, I found a bug, prepared a fix, and retrieved information I’d seen in a different window.

## Sample material

### API limit table

| Plan | API limit per minute | Monthly price |
|---|---:|---:|
| Free | 60 | $0 |
| Pro | 600 | $20 |
| Team | 3,000 | $99 |

### Checkout traceback

```text
Traceback (most recent call last):
  File "checkout.py", line 24, in total
    return item["price"] * quantity
KeyError: 'price'
```

### Meeting notes

The team agreed to release the checkout update on Friday after testing. Maya will add a test for a missing price by Wednesday. Dev will review the error message on Thursday. The release depends on both checks passing.

## Extra voice commands

| Say | Expected result |
|---|---|
| “Open Chrome.” | A fresh Chrome window comes to the front. |
| “Increase the sound.” / “Decrease the sound.” | Windows volume changes by five percentage points. |
| “Play my liked music.” | Lucia attempts to start Liked Music in the signed-in YouTube Music account. |
| “Open YouTube and type artificial intelligence.” | Lucia searches and opens the first accessible regular video. |
| “Explain quantum computing like I’m ten.” | A plain-language explanation. |
| “Make it shorter.” | A shorter version of the last answer. |
| “Compare machine learning and deep learning.” | A spoken comparison. |
| “What’s the latest news about artificial intelligence?” | Current AI headlines in Chrome. |
| “What’s the weather in Hyderabad today?” | Live Google results. |
| “Search for upcoming hackathons in India.” | Google search results. |
| “Search Google for the current Bitcoin price.” | Current market search results. |
| “What’s on my screen?” | Readable text from the active window. |
| “Explain this in simple words.” | An explanation of the visible content. |
| “Extract tasks.” | A checklist from the meeting notes. |
| “What tabs are open?” | Window and tab titles Windows makes available. |
| “Pin this.” | A floating card with the current result or captured text. |

Open **Session graph** from the tray after capturing related material. If voice search misses a word, use **Ctrl + Shift + Space** to search capture history manually.

These are rehearsal targets. Try them on the presentation machine first. Browser sign-in, consent prompts, audio settings and page layout can affect playback.
