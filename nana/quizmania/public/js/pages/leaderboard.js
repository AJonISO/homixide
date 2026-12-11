import { api } from '../api.js';
import { html, render, $, errorBox } from '../ui.js';

export async function leaderboard({ main, query }) {
  const st = { scope: query.get('scope') || 'global', period: query.get('period') || 'week', bankId: query.get('bankId') || '', page: 1 };
  let banks = [];
  try { banks = await api.get('/banks'); } catch { /* the filter is optional */ }

  render(main, html`<div class="container">
    <div class="page-head"><div><h1>Leaderboard</h1><p>Points come only from examinations and challenges, checked on the server.</p></div></div>
    <div class="card row between">
      <div class="seg" role="group" aria-label="Who">${[['global', 'Everyone'], ['friends', 'Friends']].map(([v, l]) => html`<button data-scope="${v}" class="${st.scope === v ? 'active' : ''}">${l}</button>`)}</div>
      <div class="seg" role="group" aria-label="Period">${[['week', 'This week'], ['month', 'This month'], ['all', 'All time']].map(([v, l]) => html`<button data-period="${v}" class="${st.period === v ? 'active' : ''}">${l}</button>`)}</div>
      <div><label class="sr-only" for="lbBank">Course</label><select id="lbBank"><option value="">All courses</option>${banks.map(b => html`<option value="${b.id}" ${String(b.id) === st.bankId ? 'selected' : ''}>${b.title}</option>`)}</select></div>
    </div>
    <div class="card" id="board"></div>
    <div class="card" id="rules"></div>
  </div>`);

  const load = async () => {
    const box = $('#board', main);
    render(box, html`<div class="loading">Loading…</div>`);
    try {
      const qs = new URLSearchParams({ scope: st.scope, period: st.period, page: String(st.page) });
      if (st.bankId) qs.set('bankId', st.bankId);
      const r = await api.get(`/leaderboard?${qs}`);
      const pages = Math.max(1, Math.ceil(r.total / r.pageSize));
      render(box, html`
        ${r.hiddenByPrivacy ? html`<div class="alert info">You are hidden from the public leaderboard. Change this in <a href="#/profile">Profile &amp; settings</a>.</div>` : ''}
        ${r.items.length ? html`<div class="table-wrap"><table class="table"><thead><tr><th class="num">Rank</th><th>Student</th><th class="num">Examinations</th><th class="num">Points</th></tr></thead><tbody>
          ${r.items.map(x => html`<tr class="${x.me ? 'me' : ''}"><td class="num">${x.rank}</td><td><a href="#/users/${x.userId}">${x.displayName}</a>${x.me ? ' (you)' : ''}</td><td class="num">${x.exams}</td><td class="num">${x.points}</td></tr>`)}
          </tbody></table></div>
          <div class="row between mt"><span class="small muted">${r.me ? `Your rank: ${r.me.rank} of ${r.total}` : 'You have no points in this view yet.'}</span>
          <span class="row"><button class="btn secondary small" data-page="-1" ${st.page <= 1 ? 'disabled' : ''}>Previous</button><span class="small">Page ${st.page} of ${pages}</span><button class="btn secondary small" data-page="1" ${st.page >= pages ? 'disabled' : ''}>Next</button></span></div>`
          : html`<p class="muted mb0">No points have been earned in this view yet.</p>`}`);
      render($('#rules', main), html`<h2>How points work</h2><ul class="mb0">
        <li>${r.rules.pointsPerCorrect} points for each correctly answered objective question on your first attempt at an examination.</li>
        <li>An examination needs at least ${r.rules.minObjectiveQuestions} objective questions to earn points.</li>
        <li>Questions from a practice bank earn points only the first time you answer them correctly.</li>
        <li>At most ${r.rules.dailyCap} examination points per day. Winning a challenge earns ${r.rules.challengeWin} points.</li></ul>`);
    } catch (e) { render(box, errorBox(e)); }
  };
  main.addEventListener('click', (e) => {
    const t = e.target;
    if (t.dataset.scope) { st.scope = t.dataset.scope; st.page = 1; main.querySelectorAll('[data-scope]').forEach(b => b.classList.toggle('active', b === t)); load(); }
    if (t.dataset.period) { st.period = t.dataset.period; st.page = 1; main.querySelectorAll('[data-period]').forEach(b => b.classList.toggle('active', b === t)); load(); }
    if (t.dataset.page) { st.page += Number(t.dataset.page); load(); }
  });
  $('#lbBank', main).addEventListener('change', (e) => { st.bankId = e.target.value; st.page = 1; load(); });
  await load();
}
