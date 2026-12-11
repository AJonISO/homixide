import { api } from '../api.js';
import { html, render, $, openDialog, formValues, showErrors, busy, toast, toastError, confirmDialog, fmtDate, statusBadge, errorBox } from '../ui.js';
import { go, state } from '../app.js';

export async function friends({ main }) {
  let f, challenges, banks;
  const load = async () => { [f, challenges] = await Promise.all([api.get('/friends'), api.get('/challenges')]); };
  try { await load(); banks = await api.get('/banks'); } catch (e) { render(main, errorBox(e)); return; }
  let results = null;

  const relBtn = (u) => ({
    none: html`<button class="btn small" data-add="${u.id}">Add friend</button>`,
    friend: html`<span class="badge ok">Friend</span>`,
    request_sent: html`<span class="badge">Request sent</span>`,
    request_received: html`<button class="btn small" data-add="${u.id}">Accept request</button>`,
  }[u.relation]);

  const scoreLine = (c) => html`${c.challenger.name}: ${c.challenger.score ?? '–'} · ${c.opponent.name}: ${c.opponent.score ?? '–'}`;
  const challengeAction = (c) => {
    if (c.status === 'pending') return c.mine ? html`<span class="muted small">Waiting for ${c.opponent.name}</span>` : html`<button class="btn small" data-accept="${c.id}">Accept</button> <button class="btn secondary small" data-decline="${c.id}">Decline</button>`;
    if (c.status === 'accepted') { const mine = c.mine ? c.challenger.score : c.opponent.score; return mine === null ? html`<a class="btn small" href="#/exams/${c.examId}">Play</a>` : html`<span class="muted small">Waiting for the other player</span>`; }
    if (c.status === 'completed') return c.winnerId ? html`<strong>${c.winnerId === state.user.id ? 'You won' : 'You lost'}</strong>` : html`<strong>Draw</strong>`;
    return '';
  };

  const draw = () => render(main, html`<div class="container">
    <div class="page-head"><div><h1>Friends &amp; challenges</h1><p>Find classmates, challenge them to a quiz and compare results.</p></div></div>
    <div class="grid grid-2">
      <div class="card"><h2>Find students</h2>
        <form id="sf" class="row"><label class="sr-only" for="sq">Name or username</label><input id="sq" type="search" minlength="2" placeholder="Name or username"><button class="btn secondary">Search</button></form>
        ${results ? (results.length ? html`<ul class="list-plain mt">${results.map(u => html`<li class="row between"><span><a href="#/users/${u.id}">${u.displayName}</a> <span class="muted small">@${u.username}</span></span>${relBtn(u)}</li>`)}</ul>` : html`<p class="muted mt mb0">No students found.</p>`) : ''}
      </div>
      <div class="card"><h2>Friend requests</h2>
        ${f.incoming.length ? html`<ul class="list-plain">${f.incoming.map(r => html`<li class="row between"><a href="#/users/${r.userId}">${r.displayName}</a><span><button class="btn small" data-accept-friend="${r.friendshipId}">Accept</button> <button class="btn secondary small" data-decline-friend="${r.friendshipId}">Decline</button></span></li>`)}</ul>` : html`<p class="muted">No requests waiting for you.</p>`}
        ${f.outgoing.length ? html`<h3 class="mt">Sent</h3><ul class="list-plain">${f.outgoing.map(r => html`<li class="row between"><span>${r.displayName}</span><button class="link-btn" data-remove="${r.friendshipId}">Cancel</button></li>`)}</ul>` : ''}
      </div>
    </div>
    <div class="card"><h2>Friends (${f.friends.length})</h2>
      ${f.friends.length ? html`<table class="table"><tbody>${f.friends.map(x => html`<tr><td><a href="#/users/${x.userId}">${x.displayName}</a> <span class="muted small">@${x.username}</span></td><td class="small muted">friends since ${fmtDate(x.since)}</td>
        <td class="right nowrap"><button class="btn small" data-challenge="${x.userId}" data-name="${x.displayName}">Challenge</button> <button class="link-btn danger" data-remove="${x.friendshipId}">Remove</button></td></tr>`)}</tbody></table>`
        : html`<p class="muted mb0">Search for classmates above to add friends.</p>`}
    </div>
    <div class="card"><h2>Challenges</h2>
      ${challenges.length ? html`<table class="table"><thead><tr><th>Quiz</th><th>Players and scores</th><th>Status</th><th class="right"></th></tr></thead><tbody>
        ${challenges.map(c => html`<tr><td>${c.title}<div class="small muted">${fmtDate(c.createdAt)} · ${c.totalMarks} marks</div></td><td>${scoreLine(c)}</td><td>${statusBadge(c.status)}</td><td class="right">${challengeAction(c)}</td></tr>`)}
      </tbody></table><p class="small muted mb0">Both players answer the same questions, and only each player's single attempt counts. The winner earns 20 leaderboard points.</p>` : html`<p class="muted mb0">No challenges yet.</p>`}
    </div>
  </div>`);
  draw();

  const refresh = async () => { try { await load(); draw(); } catch (e) { toastError(e); } };

  main.addEventListener('submit', async (e) => {
    if (e.target.id !== 'sf') return;
    e.preventDefault();
    const q = $('#sq', main).value.trim();
    if (q.length < 2) { toast('Type at least 2 characters.'); return; }
    try { results = await api.get(`/users?q=${encodeURIComponent(q)}`); draw(); $('#sq', main).value = q; } catch (err) { toastError(err); }
  });
  main.addEventListener('click', async (e) => {
    const t = e.target;
    if (t.dataset.add) { try { await api.post('/friends/requests', { userId: Number(t.dataset.add) }); const u = results.find(x => String(x.id) === t.dataset.add); if (u) u.relation = u.relation === 'request_received' ? 'friend' : 'request_sent'; await refresh(); } catch (err) { toastError(err); } }
    if (t.dataset.acceptFriend) { try { await api.post(`/friends/requests/${t.dataset.acceptFriend}/accept`); toast('Friend added.', 'success'); refresh(); } catch (err) { toastError(err); } }
    if (t.dataset.declineFriend) { try { await api.post(`/friends/requests/${t.dataset.declineFriend}/decline`); refresh(); } catch (err) { toastError(err); } }
    if (t.dataset.remove && await confirmDialog('Remove this friend or request?', { confirmLabel: 'Remove', danger: true })) { try { await api.del(`/friends/${t.dataset.remove}`); refresh(); } catch (err) { toastError(err); } }
    if (t.dataset.accept) { try { const r = await api.post(`/challenges/${t.dataset.accept}/accept`); go(`#/exams/${r.examId}`); } catch (err) { toastError(err); } }
    if (t.dataset.decline) { try { await api.post(`/challenges/${t.dataset.decline}/decline`); refresh(); } catch (err) { toastError(err); } }
    if (t.dataset.challenge) challengeDialog(Number(t.dataset.challenge), t.dataset.name);
  });

  const challengeDialog = (opponentId, name) => {
    const dlg = openDialog({ title: `Challenge ${name}`, body: html`<form id="cf" novalidate><div class="alert error form-error" hidden></div>
      <div class="field"><label for="cb">Question bank</label><select id="cb" name="bankId" data-num>${banks.map(b => html`<option value="${b.id}">${b.title}</option>`)}</select></div>
      <div class="field"><label for="ct">Topic</label><select id="ct" name="topic"></select></div>
      <div class="form-row"><div class="field"><label for="cn">Questions</label><input id="cn" name="questionCount" type="number" min="5" max="50" value="10"></div>
      <div class="field"><label for="cm">Minutes</label><input id="cm" name="durationMinutes" type="number" min="1" max="120" value="10"></div></div></form>`,
      actions: html`<button class="btn secondary" data-close>Cancel</button><button class="btn" id="cSend">Send challenge</button>` });
    const topics = () => { const b = banks.find(x => x.id === Number($('#cb', dlg.el).value)); render($('#ct', dlg.el), html`<option value="">All topics</option>${b.topics.map(t => html`<option value="${t.id}">${t.name}</option>`)}`); };
    topics(); $('#cb', dlg.el).addEventListener('change', topics);
    $('#cSend', dlg.el).addEventListener('click', (e) => busy(e.target, async () => {
      const form = $('#cf', dlg.el); const v = formValues(form);
      try {
        await api.post('/challenges', { opponentId, bankId: v.bankId, topicIds: v.topic ? [Number(v.topic)] : [], questionCount: v.questionCount, durationMinutes: v.durationMinutes });
        dlg.close(); toast(`Challenge sent to ${name}.`, 'success'); refresh();
      } catch (err) { showErrors(form, err); }
    }));
  };
}
