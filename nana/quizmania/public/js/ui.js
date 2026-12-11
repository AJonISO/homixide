// UI helpers. Every value interpolated with html`` is escaped unless it is itself html`` output,
// so user content can never inject markup.

class SafeHtml { constructor(s) { this.s = s; } toString() { return this.s; } }

export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function piece(v) {
  if (v instanceof SafeHtml) return v.s;
  if (Array.isArray(v)) return v.map(piece).join('');
  if (v === null || v === undefined || v === false) return '';
  return esc(v);
}
export function html(strings, ...values) {
  let out = strings[0];
  values.forEach((v, i) => { out += piece(v) + strings[i + 1]; });
  return new SafeHtml(out);
}
export const raw = (s) => new SafeHtml(String(s));

export function render(el, content) {
  el.innerHTML = piece(content);
  applyWidths(el);
}
// Sets bar widths from data-w (inline style attributes are blocked by the Content Security Policy).
export function applyWidths(root = document) {
  root.querySelectorAll('[data-w]').forEach(e => { e.style.width = Math.max(0, Math.min(100, Number(e.dataset.w) || 0)) + '%'; });
  root.querySelectorAll('[data-h]').forEach(e => { e.style.height = Math.max(2, Math.min(100, Number(e.dataset.h) || 0)) + '%'; });
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ----- Limited HTML from question banks (sup, sub, strong, em, p, br) -----
const ALLOWED = new Set(['SUP', 'SUB', 'STRONG', 'EM', 'P', 'BR', 'B', 'I']);
export function limitedHtml(s) {
  const doc = new DOMParser().parseFromString(`<div>${s}</div>`, 'text/html');
  const clean = (node) => {
    let out = '';
    for (const c of node.childNodes) {
      if (c.nodeType === 3) out += esc(c.textContent);
      else if (c.nodeType === 1) {
        const inner = clean(c);
        if (c.tagName === 'BR') out += '<br>';
        else if (ALLOWED.has(c.tagName)) out += `<${c.tagName.toLowerCase()}>${inner}</${c.tagName.toLowerCase()}>`;
        else out += inner;
      }
    }
    return out;
  };
  return raw(clean(doc.body.firstChild));
}
export const richOrText = (text, isHtml) => (isHtml ? limitedHtml(text) : html`${text}`);
export const plain = (s) => new DOMParser().parseFromString(`<div>${s}</div>`, 'text/html').body.textContent;

// ----- Markdown for notebook pages (headings, emphasis, lists, code, math, images, links) -----
function inline(s) {
  // s is already escaped
  return s
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\$([^$\n]+)\$/g, (m, x) => `<span class="math">${x.replace(/\^\{([^}]*)\}|\^(\S)/g, (_, a, b) => `<sup>${a ?? b}</sup>`).replace(/_\{([^}]*)\}|_(\w)/g, (_, a, b) => `<sub>${a ?? b}</sub>`)}</span>`)
    .replace(/!\[([^\]]*)\]\((\/api\/v1\/files\/\d+)\)/g, '<img src="$2" alt="$1" loading="lazy">')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
}
export function markdown(src) {
  const lines = esc(src).split('\n');
  let out = ''; let list = null; let code = null; let para = [];
  const flushPara = () => { if (para.length) { out += `<p>${para.map(inline).join('<br>')}</p>`; para = []; } };
  const closeList = () => { if (list) { out += `</${list}>`; list = null; } };
  for (const line of lines) {
    if (code !== null) {
      if (/^```/.test(line)) { out += `<pre><code>${code.join('\n')}</code></pre>`; code = null; } else code.push(line);
      continue;
    }
    if (/^```/.test(line)) { flushPara(); closeList(); code = []; continue; }
    let m;
    if ((m = /^(#{1,3})\s+(.*)$/.exec(line))) { flushPara(); closeList(); const n = m[1].length + 1; out += `<h${n}>${inline(m[2])}</h${n}>`; continue; }
    if ((m = /^\s*[-*]\s+(.*)$/.exec(line))) { flushPara(); if (list !== 'ul') { closeList(); out += '<ul>'; list = 'ul'; } out += `<li>${inline(m[1])}</li>`; continue; }
    if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(line))) { flushPara(); if (list !== 'ol') { closeList(); out += '<ol>'; list = 'ol'; } out += `<li>${inline(m[1])}</li>`; continue; }
    if (!line.trim()) { flushPara(); closeList(); continue; }
    closeList(); para.push(line);
  }
  if (code !== null) out += `<pre><code>${code.join('\n')}</code></pre>`;
  flushPara(); closeList();
  return raw(out);
}

// ----- Toasts -----
export function toast(message, kind = '') {
  const box = $('#toasts');
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = message;
  box.appendChild(el);
  setTimeout(() => el.remove(), kind === 'error' ? 7000 : 4000);
}
export const toastError = (e) => toast(e?.message || 'Something went wrong.', 'error');

// ----- Dialogs (native <dialog>) -----
export function openDialog({ title, body, wide = false, actions = '' }) {
  const d = document.createElement('dialog');
  if (wide) d.classList.add('wide');
  d.innerHTML = piece(html`<div class="dialog-head"><h2>${title}</h2><button type="button" class="icon-btn" data-close aria-label="Close">Close</button></div>
    <div class="dialog-body">${body}</div>${actions ? html`<div class="dialog-foot">${actions}</div>` : ''}`);
  document.body.appendChild(d);
  applyWidths(d);
  const close = () => { if (d.open) d.close(); };
  d.addEventListener('close', () => d.remove());
  d.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', close));
  d.showModal();
  return { el: d, close };
}

export function confirmDialog(message, { title = 'Please confirm', confirmLabel = 'Confirm', danger = false } = {}) {
  return new Promise((resolve) => {
    let answered = false;
    const dlg = openDialog({ title, body: html`<p>${message}</p>`, actions: html`<button class="btn secondary" data-close>Cancel</button><button class="btn ${danger ? 'danger' : ''}" data-ok>${confirmLabel}</button>` });
    dlg.el.querySelector('[data-ok]').addEventListener('click', () => { answered = true; resolve(true); dlg.close(); });
    dlg.el.addEventListener('close', () => { if (!answered) resolve(false); });
  });
}

// ----- Forms -----
export function formValues(form) {
  const out = {};
  for (const el of form.elements) {
    if (!el.name || el.disabled) continue;
    if (el.type === 'checkbox') { if (el.dataset.array !== undefined) { out[el.name] ??= []; if (el.checked) out[el.name].push(el.dataset.num !== undefined ? Number(el.value) : el.value); } else out[el.name] = el.checked; }
    else if (el.type === 'radio') { if (el.checked) out[el.name] = el.value; }
    else if (el.type === 'number' || el.dataset.num !== undefined) { if (el.value !== '') out[el.name] = Number(el.value); }
    else out[el.name] = el.value;
  }
  return out;
}

export function showErrors(form, err) {
  form.querySelectorAll('.error-text').forEach(e => e.remove());
  form.querySelectorAll('[aria-invalid]').forEach(e => e.removeAttribute('aria-invalid'));
  const box = form.querySelector('.form-error');
  if (box) { box.hidden = true; box.textContent = ''; }
  if (!err) return;
  let placed = false;
  if (err.details && typeof err.details === 'object') {
    for (const [k, msg] of Object.entries(err.details)) {
      const input = form.querySelector(`[name="${CSS.escape(k)}"]`);
      if (!input || typeof msg !== 'string') continue;
      input.setAttribute('aria-invalid', 'true');
      const p = document.createElement('div'); p.className = 'error-text'; p.textContent = msg;
      (input.closest('.field') || input.parentElement).appendChild(p);
      placed = true;
    }
  }
  if (box && (!placed || err.code !== 'validation_failed')) { box.textContent = err.message; box.hidden = false; }
  else if (!box && !placed) toastError(err);
}

// Runs an async action while a button shows a busy state; prevents double submission.
export async function busy(button, fn) {
  if (!button) return fn();
  if (button.dataset.busy) return undefined;
  button.dataset.busy = '1';
  const label = button.textContent;
  button.disabled = true;
  button.textContent = button.dataset.busyLabel || 'Please wait…';
  try { return await fn(); }
  finally { delete button.dataset.busy; button.disabled = false; button.textContent = label; }
}

// ----- Formatting -----
export function fmtDate(iso, withTime = false) {
  if (!iso) return '';
  const d = new Date(iso);
  return withTime ? d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : d.toLocaleDateString(undefined, { dateStyle: 'medium' });
}
export function timeAgo(iso) {
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} d ago`;
  return fmtDate(iso);
}
export const fmtSize = (b) => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1048576).toFixed(1)} MB`);
export const pct = (v) => (v === null || v === undefined ? '–' : `${v}%`);
export function statusBadge(status) {
  const map = { completed: 'ok', ready: 'ok', accepted: 'ok', failed: 'err', declined: 'err', processing: 'info', generating: 'info', queued: 'info', uploaded: 'info', pending: 'warn', in_progress: 'warn', submitted: 'ok', new: 'info' };
  const label = { in_progress: 'In progress', generating: 'Generating' }[status] || status.charAt(0).toUpperCase() + status.slice(1);
  return html`<span class="badge ${map[status] || ''}">${label}</span>`;
}
export const barClass = (p) => (p === null || p === undefined ? '' : p >= 80 ? 'ok' : p >= 60 ? 'warn' : 'err');

export function debounce(fn, ms) {
  let t = null;
  const d = (...a) => { clearTimeout(t); t = setTimeout(() => { t = null; fn(...a); }, ms); };
  d.flush = (...a) => { if (t) { clearTimeout(t); t = null; fn(...a); } };
  d.pending = () => t !== null;
  return d;
}

export const loading = (text = 'Loading…') => html`<div class="loading">${text}</div>`;
export const errorBox = (e, retry = true) => html`<div class="alert error">${e?.message || 'Something went wrong.'} ${retry ? html`<button class="link-btn" data-action="reload">Try again</button>` : ''}</div>`;
export const empty = (title, text, action = '') => html`<div class="empty"><h3>${title}</h3><p>${text}</p>${action}</div>`;
export function initials(name) { return (name || '?').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase(); }
export const avatar = (user, cls = '') => (user?.avatarUrl ? html`<span class="avatar ${cls}"><img src="${user.avatarUrl}" alt=""></span>` : html`<span class="avatar ${cls}" aria-hidden="true">${initials(user?.displayName)}</span>`);
