"use strict";
// Keep desktop commands explicit. Never pass a transcript to the shell.

const LANGS = "telugu|hindi|tamil|kannada|malayalam|marathi|bengali|gujarati|punjabi|urdu|spanish|french|german|italian|portuguese|japanese|korean|chinese|mandarin|arabic|russian|turkish|dutch|english";

function parseCommand(raw) {
  const text = String(raw || "")
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/\b(hey |ok |okay )?luc[ií]a,?\s*/g, "")
    .replace(/[.,!?]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return { action: "none" };
  const request = text
    .replace(/^(?:(?:can|could|would) you |please |i (?:want|need) you to |hey |okay )+/, "")
    .replace(/\bplease\s*/g, "").trim();
  const launch = request.replace(/ (?:and |but )?(?:do not|don't|dont|without|not) (?:play|playing|start)(?: any)? (?:music|videos?)$/, "").replace(/ for me$/, "");
  if (/^(?:go (?:back )?to|show|take me to|switch to|open) (?:(?:my|the) )?desktop$/.test(launch)) return { action: "desktop" };
  if (/^(?:open|launch|start)(?: up)? (?:google )?chrome$/.test(launch)) return { action: "chrome" };
  if (/^(?:open|launch|go to|take me to)(?: up)? (?:(?:google )?chrome (?:and |then )*(?:open |go to )?)?(?:you ?tube|y ?t|why tee)(?: (?:in|on) (?:google )?chrome)?$/.test(launch)) return { action: "youtube" };
  if (/^(?:what(?:'s| is) running|what do i have open|show my open tabs|list all my tabs)$/.test(request)) return { action: "workspace" };
  if (/^(?:what|which|show|list|tell me)\b.*\b(?:tabs?|apps?|applications?|windows?)\b.*\b(?:running|open|active)\b|^(?:show|list) (?:my |the |all )*(?:open |running )?(?:apps|applications|tabs|windows)$/.test(request)) return { action: "workspace" };
  if (/^(?:what(?:'s| is) (?:currently )?(?:running )?on (?:my |the )?screen|what (?:do|can) you see)$/.test(request)) return { action: "screen" };
  let m;
  if (/^(cancel|never ?mind|stop|close|dismiss|go away)\b/.test(text)) return { action: "dismiss" };
  if ((m = text.match(new RegExp(`\\b(?:translate|say|convert)\\b.*?\\b(?:to|into|in)\\s+(${LANGS})\\b`)))) return { action: "translate", language: cap(m[1]) };
  if ((m = text.match(new RegExp(`^(?:in\\s+)?(${LANGS})$`)))) return { action: "translate", language: cap(m[1]) };
  if (/\b(shorter|shorten|make it short|tl;?dr|condense|trim it)\b/.test(text)) return { action: "shorter" };
  if (/\b(longer|expand|more detail|elaborate)\b/.test(text)) return { action: "longer" };
  if (/\b(more formal|formal|professional)\b/.test(text)) return { action: "formal" };
  if (/\b(casual|friendlier|less formal|informal)\b/.test(text)) return { action: "casual" };
  if (/\b(summar|sum up|gist)\w*/.test(text)) return { action: "summarize" };
  if (/\b(reply|respond|answer (?:him|her|them)|write back)\b/.test(text)) return { action: "reply" };
  if (/\b(diagnose|debug|fix (?:it|this|the)|what'?s wrong|find the (?:error|bug)|why (?:is it|does it) (?:fail|crash))\b/.test(text)) return { action: "diagnose" };
  if (/\b(patch|fix command)\b/.test(text)) return { action: "patch" };
  if (/\b(issue|ticket|bug report)\b/.test(text)) return { action: "issue" };
  if (/\b(tasks?|to-?dos?|action items|checklist)\b/.test(text)) return { action: "tasks" };
  if (/\b(explain|what does (?:this|it) mean|eli5|simplify)\b/.test(text)) return { action: "explain" };
  if (/\b(docs|documentation|look it up|definition)\b/.test(text)) return { action: "docs" };
  if (/\b(calendar|am i free|availability|book|schedule)\b/.test(text)) return { action: /\bbook|schedule\b/.test(text) ? "book" : "calendar" };
  if (/\b(fill|autofill|auto-fill)\b/.test(text)) return { action: "fill" };
  if (/\bpin\b/.test(text)) return { action: "pin" };
  if (/\bcopy\b/.test(text)) return { action: "copy" };
  if (/\b(read (?:it |this )?(?:aloud|out)|read it)\b/.test(text)) return { action: "read" };
  if ((m = text.match(/^(?:search|find|where (?:was|is|did i see))\s+(?:for\s+)?(.+)/))) return { action: "search", query: m[1] };
  if (/\b(snip|crop|region|select)\b/.test(text)) return { action: "snip" };
  return { action: "ask", question: String(raw).trim() };
}

function cap(word) {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

module.exports = { parseCommand };
