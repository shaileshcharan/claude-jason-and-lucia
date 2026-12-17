"use strict";
const { redact } = require("./redact");

// Keep private and screen-dependent questions out of automatic web searches.
const CONTEXT = /\b(?:on (?:my |the )?screen|this (?:screen|window|tab|page|document|article|code|email|message|file|chart|table|error|image|photo|form|thread|meeting|capture)|my (?:calendar|meetings?|schedule|files?|messages?|emails?|inbox|tabs?|history|screen|captures?|notes?|account|last screenshot|last capture|computer|desktop|contacts|passwords?)|earlier capture|did i (?:see|read|capture)|what i (?:saw|captured))\b/i;
const PRIVATE = /\b(?:my|mine|me at|our|i live|this|these|shown|selected|screen|screenshot|clipboard|offline|locally|do not search|don't search|without searching|password|passcode|token|private|confidential|secret|api key|address|credit card|bank account|otp|pin code)\b|(?:https?:\/\/|[\\@])/i;

function canSearch(question) {
  return question.length <= 512 && !CONTEXT.test(question) && !PRIVATE.test(question) && !redact(question).count;
}

// Route unambiguous live requests immediately. The local model handles
// less explicit questions without being given access to browser actions.
function questionIntent(request, raw) {
  const question = String(raw).trim();
  if (CONTEXT.test(request)) return null;
  if (/^what (?:time|date) is it(?: now| today)?$/.test(request) || /^(?:what(?:'s| is)|tell me) (?:the )?(?:current |local )?(?:time|date)(?: now| today)?$/.test(request)) {
    return { action: "clock", date: request.includes("date") };
  }
  const world = /^(?:(?:tell|show|give) me )?(?:what(?:'s|s| is| has been) (?:happening|going on|new|trending|up)|what happened)(?: (?:in|around|across) (?:the )?(?:world|globe)| worldwide| globally)(?: today| right now| now| lately| recently)?$/i;
  if (world.test(request)) return { action: "news", query: "latest world news today" };
  const news = /\b(?:headlines|(?:breaking|latest|current|world|today's|top|daily|recent|international) news|news (?:about|on|from|today)|current events)\b|^(?:what(?:'s| is) (?:going on|happening) (?:in|around|with)|(?:the )?news$)/i;
  const fresh = /\b(?:today|yesterday|tomorrow|tonight|right now|at the moment|currently|latest|this week|this month|upcoming|forecast|live score|stock price|exchange rate|traffic near|open now|recently|near me|who won|who is winning)\b/i;
  const ask = /^(?:what|when|where|why|who|which|how|is|are|can|could|does|do|will|did|has|was|should|would|tell me|show me|give me|explain|compare|help me understand|teach me|describe|define|list|name|write|suggest|recommend|plan|calculate|solve)\b/i;
  if (news.test(request) && canSearch(question)) return { action: "news", query: request };
  if (canSearch(question) && ((fresh.test(request) && ask.test(request))
      || /^(?:weather\b|will it (?:rain|snow)\b|(?:what|how).*\bweather (?:like|in|today)|(?:check|show|look up) (?:the )?(?:weather|score|price)|look up |find out )/i.test(request))) {
    return { action: "google", query: request };
  }
  if (!ask.test(request)) return null;
  if (/\b(?:this|these|here|above|selected|visible|highlighted|screenshot|clipboard|him|her|them)\b|^what'?s wrong|^what is wrong|^where (?:was|did i see)|^am i free|^what (?:do|does) (?:it|that) mean/i.test(request)) return null;
  if (/^(?:write|give me|show me) (?:a |the )?(?:reply|response|summary|tasks|patch|checklist)\b/i.test(request)) return null;
  return { action: "answer", question };
}

function generalSpeech(raw) {
  // Free-form requests outside the explicit command grammar also go to
  // the local assistant. Preserve references to screen and capture history.
  return !CONTEXT.test(raw) && !/\b(?:it|this|here|these|highlighted|visible|selected|on screen|above|error|stack trace|window|tab|capture|screenshot|clipboard)\b/i.test(raw)
    && !/^(?:don['’]t|do not|never|open|launch|go to|cancel)\b/i.test(raw);
}

module.exports = { questionIntent, canSearch, generalSpeech };
