"use strict";
function firstSentence(text, max = 220) {
  const clean = String(text || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[`*_#>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const end = clean.search(/[.!?](\s|$)/);
  return (end > 20 ? clean.slice(0, end + 1) : clean).slice(0, max);
}

module.exports = { firstSentence };
