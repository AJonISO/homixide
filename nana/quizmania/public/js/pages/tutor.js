// "Become a Tutor" (kept from the original QuizMania). Applications are stored on the server and reviewed by staff.
import { api } from '../api.js';
import { html, render, $, formValues, showErrors, busy, fmtDate, statusBadge } from '../ui.js';
import { state, go } from '../app.js';

const SUBJECTS = ['Mathematics', 'Science', 'History', 'Geography', 'English', 'Technology', 'Chemistry', 'Pharmacy'];

export async function tutor({ main }) {
  const u = state.user;
  let mine = [];
  if (u) { try { mine = await api.get('/tutor-applications/mine'); } catch { /* optional */ } }
  render(main, html`<div class="container narrow">
    <div class="page-head"><div><h1>Become a Tutor</h1><p>Share what you know, help other learners and build your teaching profile.</p></div></div>
    <div class="card"><ul class="mb0"><li><strong>Help learners</strong> who are stuck on a topic.</li><li><strong>Suggest questions</strong> and study material for your subject.</li><li><strong>Build a reputation</strong> as a trusted tutor.</li></ul></div>
    ${mine.length ? html`<div class="card"><h2>Your applications</h2><ul class="list-plain">${mine.map(a => html`<li class="row between"><span>${a.subjects.join(', ')} <span class="small muted">· ${fmtDate(a.createdAt)}</span></span>${statusBadge(a.status)}</li>`)}</ul></div>` : ''}
    <div class="card"><h2>Apply</h2>
      ${u ? html`<form id="tf" novalidate><div class="alert error form-error" hidden></div><div id="tDone"></div>
        <div class="form-row"><div class="field"><label for="tn">Full name</label><input id="tn" name="name" maxlength="100" value="${u.displayName}" required></div>
        <div class="field"><label for="te">Email</label><input id="te" name="email" type="email" value="${u.email}" required></div></div>
        <fieldset><legend>Subjects you can teach</legend><div class="check-grid">${SUBJECTS.map(s => html`<label class="check"><input type="checkbox" name="subjects" value="${s}" data-array> ${s}</label>`)}</div></fieldset>
        <div class="field"><label for="ta">Tell us about your experience</label><textarea id="ta" name="about" rows="5" minlength="20" maxlength="3000" required></textarea></div>
        <button class="btn" type="submit">Submit application</button></form>`
        : html`<p>Log in or create an account to apply.</p><div class="row"><a class="btn" href="#/login?next=%2Ftutor">Log in</a><a class="btn secondary" href="#/signup?next=%2Ftutor">Sign up</a></div>`}
    </div></div>`);
  const f = $('#tf', main);
  f?.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(f.querySelector('button[type=submit]'), async () => {
      showErrors(f, null);
      const v = formValues(f);
      if (!v.subjects?.length) { showErrors(f, { code: 'bad_request', message: 'Choose at least one subject.' }); return; }
      try { await api.post('/tutor-applications', v); go('#/tutor'); } catch (err) { showErrors(f, err); }
    });
  });
}
