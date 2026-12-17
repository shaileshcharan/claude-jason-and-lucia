"use strict";
// Local PII & secret shield. Runs on OCR text before anything is stored, spoken,
// shown in history or sent to a model. Screenshots never leave the Windows worker.

const SECRET = "secret";
const PII = "pii";

function luhn(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = +digits[digits.length - 1 - i];
    if (i % 2) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

// Order matters: the most specific patterns run first.
const rules = [
  { kind: SECRET, label: "private key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g },
  { kind: SECRET, label: "token", re: /\b(?:sk-[ \t]*(?:(?:proj|ant)[ \t]*-[ \t]*)?|sk_live_|sk_test_|rk_live_|pk_live_|gh[pousr]_|github_pat_|glpat-|xox[abprs]-|AIza|AKIA|ASIA|hf_|ya29\.|npm_)[A-Za-z0-9_\-]{10,}/g },
  { kind: SECRET, label: "jwt", re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}/g },
  { kind: SECRET, label: "bearer", re: /\b(?:bearer|basic)\s+[A-Za-z0-9+/=._-]{12,}/gi },
  { kind: SECRET, label: "url credentials", re: /\b([a-z][a-z0-9+.-]*:\/\/)[^\s:/@]+:[^\s@/]+@/gi, keep: (m, scheme) => scheme + "[hidden]@" },
  {
    kind: SECRET,
    label: "assignment",
    re: /(\b[\w.-]*(?:secret|token|passw(?:or)?d|pwd|api[_ -]?key|apikey|access[_ -]?key|auth(?:orization)?|private[_ -]?key|client[_ -]?secret|connection[_ -]?string|credential)s?[\w.-]*["']?\s*[:=]\s*)(?:"[^"\r\n]+"?|'[^'\r\n]+'?|[^\s"',;]{3,})/gi,
    keep: (m, prefix) => prefix + "[hidden]",
  },
  { kind: SECRET, label: "env", re: /^(\s*(?:export\s+)?[A-Z][A-Z0-9_]{2,}=)(?!\[hidden\])\S.*$/gm, keep: (m, prefix) => prefix + "[hidden]" },
  { kind: PII, label: "email", re: /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b/gi },
  {
    kind: PII,
    label: "card",
    re: /\b(?:\d[ -]?){13,19}\b/g,
    test: (m) => luhn(m.replace(/\D/g, "")) && m.replace(/\D/g, "").length >= 13,
  },
  { kind: PII, label: "aadhaar/ssn", re: /(?<!\d[ -]?)\b(?:\d{4}[ -]\d{4}[ -]\d{4}|\d{3}-\d{2}-\d{4})\b(?![ -]?\d)/g },
  { kind: PII, label: "phone", re: /(?<![\w./:-])\+?\(?\d{1,4}\)?(?:[ .-]?\(?\d{2,5}\)?){2,4}(?![\w/:])/g, test: (m) => !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(m) && m.replace(/\D/g, "").length >= 10 && m.replace(/\D/g, "").length <= 15 && /[ +().-]|^\d{10}$/.test(m) },
];

function redact(input) {
  let text = String(input || "");
  const found = { secrets: 0, pii: 0, labels: [] };
  for (const rule of rules) {
    text = text.replace(rule.re, (...args) => {
      const match = args[0];
      if (rule.test && !rule.test(match)) return match;
      if (match.includes("[hidden]")) return match; // already masked by a more specific rule
      found[rule.kind === SECRET ? "secrets" : "pii"]++;
      found.labels.push(rule.label);
      return rule.keep ? rule.keep(...args) : "[hidden]";
    });
  }
  return { text, count: found.secrets + found.pii, secrets: found.secrets, pii: found.pii, labels: found.labels };
}

function badge({ secrets = 0, pii = 0 }) {
  const parts = [];
  if (secrets) parts.push(secrets + (secrets === 1 ? " SECRET" : " SECRETS"));
  if (pii) parts.push(pii + " PII");
  return parts.length ? parts.join(" · ") + " REDACTED" : "";
}

module.exports = { redact, badge, luhn };
