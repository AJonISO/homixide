'use strict';
// Structured JSON logging. Sensitive keys are redacted before anything is written.
const SENSITIVE = /pass(word)?|token|secret|authorization|cookie|api[_-]?key/i;

function redact(v, depth = 0) {
  if (v === null || typeof v !== 'object' || depth > 4) return v;
  if (v instanceof Error) return { name: v.name, message: v.message, code: v.code, stack: v.stack };
  if (Array.isArray(v)) return v.map(x => redact(x, depth + 1));
  const out = {};
  for (const [k, val] of Object.entries(v)) out[k] = SENSITIVE.test(k) ? '[redacted]' : redact(val, depth + 1);
  return out;
}

let silent = process.env.NODE_ENV === 'test';
function write(level, msg, fields) {
  if (silent && level !== 'error') return;
  const line = JSON.stringify({ t: new Date().toISOString(), level, msg, ...redact(fields || {}) });
  (level === 'error' ? process.stderr : process.stdout).write(line + '\n');
}

module.exports = {
  info: (m, f) => write('info', m, f),
  warn: (m, f) => write('warn', m, f),
  error: (m, f) => write('error', m, f),
  setSilent: (s) => { silent = s; },
  redact,
};
