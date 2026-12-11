'use strict';
const crypto = require('node:crypto');

const now = () => new Date().toISOString();
const addMs = (ms, from = Date.now()) => new Date(from + ms).toISOString();
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
const json = (s, fallback) => { try { return s == null ? fallback : JSON.parse(s); } catch { return fallback; } };
const clampText = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Day key in UTC (YYYY-MM-DD)
const dayKey = (iso) => iso.slice(0, 10);

// Limited HTML used by imported question banks: only these tags, no attributes.
const ALLOWED_TAGS = new Set(['br', 'sup', 'sub', 'strong', 'em', 'p', 'b', 'i']);
function sanitizeLimitedHtml(html) {
  return String(html)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|iframe|object|embed)[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<\/?([a-zA-Z0-9]+)(\s[^>]*)?\s*\/?>/g, (m, tag) => {
      const t = tag.toLowerCase();
      if (!ALLOWED_TAGS.has(t)) return '';
      if (t === 'br') return '<br>';
      return m.startsWith('</') ? `</${t}>` : `<${t}>`;
    })
    .replace(/<(?![/a-z])/gi, '&lt;');
}
const stripHtml = (html) => String(html).replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

module.exports = { now, addMs, sha256, randomToken, json, clampText, escapeHtml, dayKey, sanitizeLimitedHtml, stripHtml };
