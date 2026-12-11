// Application shell: session state, hash router, header and sidebar.
import { api, onUnauthorized } from './api.js';
import { html, render, $, $$, avatar, toast, timeAgo } from './ui.js';

export const state = { user: null, aiEnabled: false };

// Route table: pattern -> [module, export, options]
const ROUTES = [
  ['/', 'home', 'home', { public: true }],
  ['/login', 'auth', 'login', { public: true, guestOnly: true }],
  ['/signup', 'auth', 'signup', { public: true, guestOnly: true }],
  ['/forgot-password', 'auth', 'forgot', { public: true }],
  ['/reset-password', 'auth', 'reset', { public: true }],
  ['/verify-email', 'auth', 'verify', { public: true }],
  ['/tutor', 'tutor', 'tutor', { public: true }],
  ['/practice', 'practice', 'list', { public: true }],
  ['/study/:id', 'practice', 'study'],
  ['/dashboard', 'dashboard', 'dashboard'],
  ['/courses', 'courses', 'list'],
  ['/courses/:id', 'courses', 'detail'],
  ['/materials/:id', 'courses', 'material'],
  ['/exams', 'exams', 'list'],
  ['/exams/new', 'exams', 'create'],
  ['/exams/:id', 'exams', 'detail'],
  ['/attempts/:id', 'take', 'take', { focus: true }],
  ['/results/:id', 'results', 'results'],
  ['/notebooks', 'notebooks', 'list'],
  ['/notebooks/:id', 'notebooks', 'notebook'],
  ['/assistant', 'assistant', 'assistant'],
  ['/assistant/:id', 'assistant', 'assistant'],
  ['/resources', 'resources', 'list'],
  ['/resources/:id', 'resources', 'detail'],
  ['/friends', 'friends', 'friends'],
  ['/users/:id', 'profile', 'publicProfile'],
  ['/leaderboard', 'leaderboard', 'leaderboard'],
  ['/analytics', 'analytics', 'analytics'],
  ['/profile', 'profile', 'profile'],
  ['/search', 'search', 'search'],
  ['/admin', 'admin', 'admin'],
];

function match(path) {
  for (const [pattern, mod, fn, opts = {}] of ROUTES) {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
    const m = re.exec(path);
    if (m) {
      const params = {};
      keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
      return { mod, fn, opts, params };
    }
  }
  return null;
}

let cleanup = null;
let navToken = 0;

export function go(hash) { if (location.hash === hash) router(); else location.hash = hash; }

async function router() {
  const raw = location.hash.slice(1) || '/';
  const [path, qs] = raw.split('?');
  const query = new URLSearchParams(qs || '');
  const token = ++navToken;
  if (typeof cleanup === 'function') { try { cleanup(); } catch { /* ignore */ } }
  cleanup = null;
  document.body.classList.remove('nav-open');
  $('#menuToggle').setAttribute('aria-expanded', 'false');

  let route = match(path);
  if (!route) { route = { mod: 'home', fn: 'notFound', opts: { public: true }, params: {} }; }
  if (!route.opts.public && !state.user) { go(`#/login?next=${encodeURIComponent(raw)}`); return; }
  if (route.opts.guestOnly && state.user) { go('#/dashboard'); return; }
  if (path === '/' && state.user) { go('#/dashboard'); return; }

  layout();
  // Each page renders into a fresh element, so listeners from the previous page are discarded with it.
  const host = $('#main');
  const main = document.createElement('div');
  host.replaceChildren(main);
  render(main, html`<div class="loading">Loading…</div>`);
  try {
    const mod = await import(`./pages/${route.mod}.js`);
    if (token !== navToken) return;
    cleanup = await mod[route.fn]({ main, params: route.params, query, path }) || null;
  } catch (e) {
    if (token !== navToken) return;
    console.error(e);
    render(main, html`<div class="container"><div class="alert error">${e.message || 'This page could not be loaded.'} <button class="link-btn" data-action="reload">Try again</button></div></div>`);
  }
  $$('.sidebar nav a, .public-nav a').forEach(a => {
    const href = a.getAttribute('href').slice(1);
    a.classList.toggle('active', href === path || (href !== '/' && href.length > 1 && path.startsWith(href + '/')));
  });
  const h1 = main.querySelector('h1');
  document.title = (h1 ? h1.textContent.trim() + ' | ' : '') + 'QuizMania';
  host.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

function layout() {
  const signedIn = !!state.user;
  $('#sidebar').hidden = !signedIn;
  $('#menuToggle').hidden = !signedIn;
  $('#headerSearch').hidden = !signedIn;
  $('#publicNav').hidden = signedIn;
  $('#adminLink').hidden = !(signedIn && ['admin', 'moderator'].includes(state.user.role));
  renderHeaderActions();
}

let notifTimer = null;
function renderHeaderActions() {
  const box = $('#headerActions');
  if (!state.user) {
    render(box, html`<a class="btn secondary" href="#/login">Log in</a><a class="btn" href="#/signup">Sign up</a>`);
    clearInterval(notifTimer); notifTimer = null;
    return;
  }
  if (box.dataset.user === String(state.user.id) && box.dataset.avatar === String(state.user.avatarUrl)) return;
  box.dataset.user = state.user.id; box.dataset.avatar = state.user.avatarUrl;
  render(box, html`
    <button class="icon-btn" id="notifBtn" aria-haspopup="true" aria-expanded="false">Notifications<span class="count-badge" id="notifCount" hidden></span></button>
    <button class="icon-btn row" id="userBtn" aria-haspopup="true" aria-expanded="false">${avatar(state.user)}<span class="sr-only">Account menu</span></button>`);
  $('#notifBtn').addEventListener('click', toggleNotifications);
  $('#userBtn').addEventListener('click', toggleUserMenu);
  refreshNotifications();
  clearInterval(notifTimer);
  notifTimer = setInterval(refreshNotifications, 60000);
}

let notifData = { unread: 0, items: [] };
async function refreshNotifications() {
  if (!state.user) return;
  try {
    notifData = await api.get('/notifications');
    const c = $('#notifCount');
    if (c) { c.hidden = !notifData.unread; c.textContent = notifData.unread > 99 ? '99+' : notifData.unread; }
  } catch { /* the next poll retries */ }
}

function closeDropdowns() { $$('.dropdown').forEach(d => d.remove()); $$('#notifBtn, #userBtn').forEach(b => b.setAttribute('aria-expanded', 'false')); }

function dropdown(btn, content) {
  const open = btn.getAttribute('aria-expanded') === 'true';
  closeDropdowns();
  if (open) return null;
  btn.setAttribute('aria-expanded', 'true');
  const d = document.createElement('div');
  d.className = 'dropdown';
  render(d, content);
  document.body.appendChild(d);
  return d;
}

async function toggleNotifications(e) {
  e.stopPropagation();
  await refreshNotifications();
  const d = dropdown($('#notifBtn'), html`
    <div class="dropdown-head"><strong>Notifications</strong>${notifData.unread ? html`<button class="link-btn small" id="markRead">Mark all as read</button>` : ''}</div>
    ${notifData.items.length ? notifData.items.map(n => html`<a class="item ${n.read ? '' : 'unread'}" href="${n.link || '#/dashboard'}">${n.text}<small>${timeAgo(n.createdAt)}</small></a>`) : html`<div class="item muted">No notifications yet.</div>`}`);
  d?.querySelector('#markRead')?.addEventListener('click', async (ev) => {
    ev.stopPropagation();
    try { await api.post('/notifications/read-all'); await refreshNotifications(); closeDropdowns(); } catch (err) { toast(err.message, 'error'); }
  });
}

function toggleUserMenu(e) {
  e.stopPropagation();
  const d = dropdown($('#userBtn'), html`
    <div class="dropdown-head"><span><strong>${state.user.displayName}</strong><br><span class="small muted">@${state.user.username}</span></span></div>
    <div class="menu-list"><a href="#/profile">Profile &amp; settings</a><a href="#/users/${state.user.id}">View my public profile</a><button id="logoutBtn">Log out</button></div>`);
  d?.querySelector('#logoutBtn')?.addEventListener('click', logout);
}

export async function logout() {
  try { await api.post('/auth/logout'); } catch { /* the session cookie is cleared either way */ }
  state.user = null;
  $('#headerActions').dataset.user = '';
  closeDropdowns();
  go('#/');
}

export function setUser(user) {
  state.user = user;
  const box = $('#headerActions');
  if (box) box.dataset.user = '';
  if (user) layout();
}

async function boot() {
  try {
    const me = await api.get('/auth/me');
    state.user = me.user; state.aiEnabled = me.ai.enabled;
  } catch (e) {
    render($('#main'), html`<div class="container"><div class="alert error">${e.message} <button class="link-btn" data-action="reload">Try again</button></div></div>`);
    return;
  }
  window.addEventListener('hashchange', router);
  router();
}

onUnauthorized(() => {
  if (!state.user) return;
  state.user = null;
  toast('Your session has ended. Please log in again.');
  go(`#/login?next=${encodeURIComponent(location.hash.slice(1))}`);
});

document.addEventListener('click', (e) => {
  if (!e.target.closest('.dropdown') && !e.target.closest('#notifBtn, #userBtn')) closeDropdowns();
  if (e.target.closest('[data-action="reload"]')) router();
  if (e.target.closest('.dropdown a')) closeDropdowns();
  if (e.target.closest('.sidebar nav a')) document.body.classList.remove('nav-open');
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeDropdowns(); document.body.classList.remove('nav-open'); } });
$('#menuToggle').addEventListener('click', () => {
  const open = document.body.classList.toggle('nav-open');
  $('#menuToggle').setAttribute('aria-expanded', String(open));
});
$('#headerSearch').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = $('#headerSearchInput').value.trim();
  if (q.length >= 2) go(`#/search?q=${encodeURIComponent(q)}`);
});

boot();
