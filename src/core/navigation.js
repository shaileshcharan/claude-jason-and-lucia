"use strict";

const NAVIGATION = new Set(["chrome", "youtube", "desktop", "google", "openai", "chatgpt", "news", "video", "music", "volume", "sequence"]);

// Only an explicit spoken imperative can launch a browser. Keep the search
// payload separate from navigation grammar so "C++" and "node.js" survive.
function navigation(raw) {
  const words = String(raw || "").trim().replace(/’/g, "'")
    .replace(/\s+/g, " ").replace(/[.!?,]+$/, "")
    .replace(/^(?:hey |ok(?:ay)? )?(?:luc[ií]a|lucy|lusia)[,. ]+/i, "")
    .replace(/^(?:(?:can|could|would) you |please |i (?:want|need) you to |hey |okay |first )+/i, "")
    .replace(/(?:,? please| for me)$/i, "").trim();
  if (!words || /^(?:don't|do not|never|stop|cancel)\b/i.test(words)) return null;
  const cleaned = words.replace(/[,.\s]+(?:(?:and|but) )?(?:please )?(?:do not|don't|dont|without|not) (?:play|playing|start)(?: any)? (?:music|videos?)$/i, "");
  const parts = cleaned
    .replace(/^open (?:the )?you ?tube music(?:,? and|,| then) (?:then )?play /i, "play ")
    .replace(/\bopen and click\b/gi, "open")
    .split(/(?:[,.;]\s*|\s+(?:(?:and|then|next|after that|और)\s+)+)(?=(?:(?:and|then|please|now|finally) )*(?:open |launch |show |go |switch |take me |play |start |search |google |increase |decrease |turn |raise |lower ))/i)
    .map(part => part.replace(/^(?:(?:and|then|please|now|finally) )+/i, "").trim());
  // YouTube's search and first result are a single operation.
  const steps = [];
  for (let part of parts) {
    const last = steps.at(-1);
    if (last?.action === "youtube" && /^(?:search|type)\b/i.test(part)) {
      steps.pop();
      part = "open youtube and " + part;
    }
    if (steps.at(-1)?.action === "video" && /^(?:open|play|click(?: on)?) (?:the )?(?:first|1st) (?:video|result|one)$/i.test(part)) continue;
    const step = parseStep(part);
    if (!step) return null;
    // The browser operation itself launches Chrome. Avoid an extra blank tab.
    if (steps.at(-1)?.action === "chrome" && ["youtube", "google", "music", "video", "openai", "chatgpt", "news"].includes(step.action)) steps.pop();
    steps.push(step);
  }
  if (steps.length > 5 || steps.slice(0, -1).some(step => step.action === "desktop")) return null;
  return steps.length === 1 ? steps[0] : { action: "sequence", steps };
}

function parseStep(part) {
  const text = part.replace(/\b(?:you tube|y ?t|why tee)\b/gi, "YouTube")
    .replace(/(?:,? please| for me)$/i, "").trim();
  if (/^(?:go (?:back )?to|show|take me to|switch to|open) (?:(?:my|the) )?desk ?top$/i.test(text)) return { action: "desktop" };
  if (/^(?:open|launch|start)(?: up)? (?:google )?chrome(?: browser)?$/i.test(text)) return { action: "chrome" };
  if (/^(?:open|launch|go to|take me to)(?: up)? (?:(?:google )?chrome (?:and )?)?youtube(?: (?:in|on) (?:google )?chrome)?$/i.test(text)) return { action: "youtube" };

  if (/^(?:open|launch|go to|take me to) chat ?gpt$/i.test(text)) return { action: "chatgpt" };
  if (/^(?:open ?a\.?i|(?:open|launch|go to|take me to) open ?a\.?i)(?: website| homepage)?$/i.test(text)) return { action: "openai" };
  if (/^(?:bring (?:up|back)|show|restore|switch to|bring) (?:the )?(?:google )?chrome(?: window)?(?: to (?:the )?front)?$/i.test(text)) return { action: "chrome" };

  let m = text.match(/^(?:open|launch|go to) youtube[,. ]+(?:(?:and|then) )*(?:type(?: in)?|search(?: for)?) (.+)$/i)
    || text.match(/^search (?:on )?youtube (?:for )?(.+)$/i)
    || text.match(/^(?:search(?: for)?|play) (.+?) on youtube$/i);
  if (m) {
    const query = m[1].replace(/[,.\s]+(?:(?:and|then|open|click|on|play) )+(?:the )?(?:first|1st) (?:video|result|one)$/i, "");
    if (/\b(?:don't|do not|without|never)\b/i.test(query)) return null;
    return { action: "video", query };
  }
  const volume = text.match(/^(increase|decrease|raise|lower|turn up|turn down) (?:(?:the|my|system|computer|speaker) )*(?:sound|volume|audio)(?: level)?$/i)
    || text.match(/^(?:turn )?(?:(?:the|my) )?(?:volume|sound|audio) (up|down)$/i)
    || text.match(/^(?:make (?:it|the sound) )?(louder|quieter|softer)$/i);
  if (volume) return { action: "volume", delta: /^(increase|raise|turn up|up|louder)$/i.test(volume[1]) ? 5 : -5 };
  if (/^(?:play|start|put on) (?:(?:some|any|my|the|liked|favorite) )*(?:music|songs|tracks|playlist)(?: playlist)?(?: (?:on|from|using) (?:(?:my|the) )?(?:liked (?:music|songs)|youtube music)(?: playlist)?)?$/i.test(text)
    || /^play (?:my )?likes$/i.test(text)) return { action: "music" };
  m = text.match(/^play (.+?) (?:on|from|using) youtube music$/i) || text.match(/^play (?:some )?(.+? music)$/i);
  if (m) return { action: "music", query: m[1] };
  m = text.match(/^(?:search(?: (?:on |in )?google)?(?: for)?|google(?: search)?(?: for)?) (.+)$/i);
  if (m && !/^(?:my )?(?:history|captures|screenshots|memory)\b/i.test(m[1])) {
    return { action: "google", query: m[1].replace(/ (?:on|in|using) (?:google(?: chrome)?|chrome)$/i, "") };
  }
  return null;
}

module.exports = { navigation, NAVIGATION };
