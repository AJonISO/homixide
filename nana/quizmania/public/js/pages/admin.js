import { api } from '../api.js';
import { html, render, $, toast, toastError, fmtDate, statusBadge, errorBox } from '../ui.js';
import { state } from '../app.js';

export async function admin({ main }) {
  if (!['admin', 'moderator'].includes(state.user.role)) { render(main, html`<div class="container"><div class="alert error">You do not have access to this page.</div></div>`); return; }
  const isAdmin = state.user.role === 'admin';
  let ov, apps, users = [];
  try { [ov, apps] = await Promise.all([api.get('/admin/overview'), api.get('/admin/tutor-applications')]); if (isAdmin) users = await api.get('/admin/users'); }
  catch (e) { render(main, errorBox(e)); return; }
  const draw = () => render(main, html`<div class="container">
    <div class="page-head"><h1>Administration</h1></div>
    <div class="grid grid-4">
      <div class="card"><div class="stat">${ov.users}</div><div class="stat-label">Accounts</div></div>
      <div class="card"><div class="stat">${ov.attempts24h}</div><div class="stat-label">Examinations submitted (24 h)</div></div>
      <div class="card"><div class="stat">${ov.ai24h.calls}</div><div class="stat-label">AI requests (24 h), ${ov.ai24h.failed} failed</div></div>
      <div class="card"><div class="stat">${Math.round(ov.ai24h.avg_latency)} ms</div><div class="stat-label">Average AI latency · ${ov.ai24h.input_tokens + ov.ai24h.output_tokens} tokens</div></div>
    </div>
    <div class="card"><h2>Background jobs</h2>
      <table class="table"><thead><tr><th>Type</th><th>Status</th><th class="num">Count</th></tr></thead><tbody>${ov.jobs.counts.map(j => html`<tr><td>${j.type}</td><td>${statusBadge(j.status)}</td><td class="num">${j.n}</td></tr>`)}</tbody></table>
      ${ov.jobs.recentFailures.length ? html`<h3 class="mt">Recent failures</h3><ul class="list-plain">${ov.jobs.recentFailures.map(f => html`<li><strong>${f.type}</strong> #${f.id} after ${f.attempts} attempt(s), ${fmtDate(f.updated_at, true)}<div class="small muted">${f.last_error}</div></li>`)}</ul>` : ''}
    </div>
    <div class="card"><h2>Tutor applications</h2>${apps.length ? html`<table class="table"><thead><tr><th>Applicant</th><th>Subjects</th><th>Experience</th><th>Status</th></tr></thead><tbody>
      ${apps.map(a => html`<tr><td>${a.name}<div class="small muted">${a.email} · ${fmtDate(a.createdAt)}</div></td><td>${a.subjects.join(', ')}</td><td class="small">${a.about}</td>
        <td><select data-app="${a.id}">${['new', 'accepted', 'declined'].map(s => html`<option value="${s}" ${a.status === s ? 'selected' : ''}>${s}</option>`)}</select></td></tr>`)}</tbody></table>` : html`<p class="muted mb0">No applications.</p>`}</div>
    ${isAdmin ? html`<div class="card"><h2>Accounts</h2><form id="uf" class="row"><input id="uq" type="search" placeholder="Email or username"><button class="btn secondary">Search</button></form>
      <table class="table mt"><thead><tr><th>Account</th><th>Joined</th><th>Role</th></tr></thead><tbody>${users.map(u => html`<tr><td>${u.displayName} <span class="muted small">@${u.username} · ${u.email}</span>${u.emailVerified ? '' : html` <span class="badge warn">unconfirmed</span>`}</td><td>${fmtDate(u.createdAt)}</td>
        <td><select data-user="${u.id}" ${u.id === state.user.id ? 'disabled' : ''}>${['student', 'moderator', 'admin'].map(r => html`<option value="${r}" ${u.role === r ? 'selected' : ''}>${r}</option>`)}</select></td></tr>`)}</tbody></table></div>` : ''}
  </div>`);
  draw();
  main.addEventListener('change', async (e) => {
    const t = e.target;
    try {
      if (t.dataset.app) { await api.patch(`/admin/tutor-applications/${t.dataset.app}`, { status: t.value }); toast('Application updated.', 'success'); }
      if (t.dataset.user) { await api.patch(`/admin/users/${t.dataset.user}`, { role: t.value }); toast('Role updated.', 'success'); }
    } catch (err) { toastError(err); }
  });
  main.addEventListener('submit', async (e) => {
    if (e.target.id !== 'uf') return;
    e.preventDefault();
    try { users = await api.get(`/admin/users?q=${encodeURIComponent($('#uq', main).value.trim())}`); draw(); } catch (err) { toastError(err); }
  });
}
