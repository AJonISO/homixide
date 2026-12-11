import { api } from '../api.js';
import { html, render, $, pct, fmtDate, timeAgo, toast, toastError, busy, errorBox } from '../ui.js';
import { state } from '../app.js';

export async function dashboard({ main }) {
  let d;
  try { d = await api.get('/dashboard'); } catch (e) { render(main, html`<div class="container">${errorBox(e)}</div>`); return; }
  const u = state.user;
  const draw = () => render(main, html`<div class="container">
    <div class="page-head"><div><h1>Welcome, ${d.displayName.split(' ')[0]}</h1>
      <p>${d.streak.current ? `You have studied ${d.streak.current} day${d.streak.current === 1 ? '' : 's'} in a row${d.streak.studiedToday ? '' : ' – study today to keep it going'}.` : 'Start a study streak by practising today.'}</p></div>
      <div class="row"><a class="btn" href="#/exams/new">New examination</a><a class="btn secondary" href="#/courses">My courses</a></div>
    </div>

    ${!u.emailVerified ? html`<div class="alert warn">Please confirm your email address. <button class="link-btn" id="resend">Send the confirmation email again</button></div>` : ''}
    ${d.openAttempts.length ? html`<div class="alert info"><strong>Examination in progress:</strong> ${d.openAttempts.map((a, i) => html`${i ? ', ' : ''}<a href="#/attempts/${a.attemptId}">${a.title}</a> (ends ${fmtDate(a.deadlineAt, true)})`)}</div>` : ''}

    <div class="grid grid-4">
      <div class="card"><div class="stat">${d.stats.attempts}</div><div class="stat-label">Examinations completed</div></div>
      <div class="card"><div class="stat">${d.stats.enoughData ? pct(d.stats.averagePercent) : '–'}</div><div class="stat-label">${d.stats.enoughData ? 'Average score' : 'Average score (after 3 examinations)'}</div></div>
      <div class="card"><div class="stat">${d.streak.current}</div><div class="stat-label">Day study streak</div></div>
      <div class="card"><div class="stat">${d.stats.points}</div><div class="stat-label">Leaderboard points</div></div>
    </div>

    <div class="grid grid-2">
      <div class="card"><div class="card-head"><h2>Courses</h2><a href="#/courses" class="small">All courses</a></div>
        ${d.courses.length ? html`<ul class="list-plain">${d.courses.map(c => html`<li><a href="#/courses/${c.id}">${c.code ? c.code + ' – ' : ''}${c.title}</a></li>`)}</ul>`
          : html`<p class="muted">You have no courses yet.</p><a class="btn secondary" href="#/courses">Create your first course</a>`}
      </div>
      <div class="card"><div class="card-head"><h2>Recent examinations</h2><a href="#/exams" class="small">All examinations</a></div>
        ${d.recentExams.length ? html`<ul class="list-plain">${d.recentExams.map(r => html`<li class="row between"><a href="#/results/${r.attemptId}">${r.title}</a><span class="nowrap">${r.score}/${r.maxScore}${r.pendingMarks ? ' *' : ''} <span class="muted small">${timeAgo(r.submittedAt)}</span></span></li>`)}</ul>
          ${d.recentExams.some(r => r.pendingMarks) ? html`<p class="small muted mb0">* some written answers are not marked yet</p>` : ''}`
          : html`<p class="muted">No examinations yet.</p><a class="btn secondary" href="#/practice">Try a practice quiz</a>`}
      </div>
      <div class="card"><div class="card-head"><h2>Study goals</h2></div>
        <form id="goalForm" class="row"><label class="sr-only" for="goalTitle">New goal</label><input id="goalTitle" name="title" maxlength="200" placeholder="e.g. Revise periodic trends" required><label class="sr-only" for="goalDue">Due date</label><input id="goalDue" name="dueDate" type="date"><button class="btn secondary" type="submit">Add</button></form>
        ${d.goals.length ? html`<ul class="list-plain mt">${d.goals.map(g => html`<li><label class="check mb0"><input type="checkbox" data-goal="${g.id}"> <span>${g.title}${g.dueDate ? html` <span class="muted small">· due ${fmtDate(g.dueDate)}</span>` : ''}</span></label></li>`)}</ul>` : html`<p class="muted mt mb0">No open goals.</p>`}
      </div>
      <div class="card"><div class="card-head"><h2>Topics to revise</h2><a href="#/analytics" class="small">Analytics</a></div>
        ${d.weakTopics.length ? html`<ul>${d.weakTopics.map(t => html`<li>${t}</li>`)}</ul><p class="small muted mb0">Based on topics where you scored under 60% (at least 5 questions answered).</p>`
          : html`<p class="muted mb0">Weak topics appear here once you have answered at least 5 questions in a topic.</p>`}
      </div>
    </div>

    <div class="grid grid-2">
      <div class="card"><h2>Quick access</h2>
        <div class="row"><a class="btn secondary" href="#/notebooks">Notebooks</a><a class="btn secondary" href="#/assistant">Study assistant</a><a class="btn secondary" href="#/resources">Learning resources</a><a class="btn secondary" href="#/practice">Practice banks</a></div>
        ${d.notebooks.length ? html`<p class="small muted mt mb0">Recent notebooks: ${d.notebooks.map((n, i) => html`${i ? ', ' : ''}<a href="#/notebooks/${n.id}">${n.title}</a>`)}</p>` : ''}
        ${!state.aiEnabled ? html`<p class="small muted mt mb0">AI tools are not enabled on this server. Everything else works normally.</p>` : ''}
      </div>
      <div class="card"><h2>${d.friendsActivity.length ? 'Friends’ activity' : 'Your recent activity'}</h2>
        ${(d.friendsActivity.length ? d.friendsActivity : d.recentActivity).length
          ? html`<ul class="list-plain">${(d.friendsActivity.length ? d.friendsActivity : d.recentActivity).map(a => html`<li>${a.displayName ? html`<strong>${a.displayName}</strong>: ` : ''}${a.text} <span class="muted small">${timeAgo(a.createdAt)}</span></li>`)}</ul>`
          : html`<p class="muted mb0">Nothing yet. Upload a file or take a quiz to get started.</p>`}
      </div>
    </div>
  </div>`);

  draw();
  main.addEventListener('click', async (e) => {
    if (e.target.id === 'resend') {
      busy(e.target, async () => { try { await api.post('/auth/resend-verification'); toast('Confirmation email sent.', 'success'); } catch (err) { toastError(err); } });
    }
  });
  main.addEventListener('change', async (e) => {
    const id = e.target.dataset?.goal;
    if (!id) return;
    try { await api.patch(`/goals/${id}`, { done: true }); d.goals = d.goals.filter(g => String(g.id) !== id); toast('Goal completed.', 'success'); draw(); }
    catch (err) { e.target.checked = false; toastError(err); }
  });
  main.addEventListener('submit', async (e) => {
    if (e.target.id !== 'goalForm') return;
    e.preventDefault();
    const title = $('#goalTitle', main).value.trim(); const due = $('#goalDue', main).value;
    if (!title) return;
    try { const g = await api.post('/goals', { title, dueDate: due || undefined }); d.goals.push(g); draw(); }
    catch (err) { toastError(err); }
  });
}
