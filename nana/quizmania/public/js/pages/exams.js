import { api } from '../api.js';
import { html, render, $, $$, formValues, showErrors, busy, toast, toastError, fmtDate, statusBadge, confirmDialog, errorBox, empty } from '../ui.js';
import { go } from '../app.js';

export async function list({ main }) {
  let exams;
  try { exams = await api.get('/exams'); } catch (e) { render(main, errorBox(e)); return; }
  render(main, html`<div class="container">
    <div class="page-head"><div><h1>Examinations</h1><p>Your practice examinations and challenge quizzes.</p></div><a class="btn" href="#/exams/new">New examination</a></div>
    ${exams.length ? html`<div class="card table-wrap"><table class="table"><thead><tr><th>Examination</th><th>Source</th><th class="num">Questions</th><th class="num">Time</th><th>Status</th><th class="num">Best</th><th>Created</th></tr></thead><tbody>
      ${exams.map(e => html`<tr><td><a href="#/exams/${e.id}">${e.title}</a>${e.isChallenge ? html` <span class="badge info">Challenge</span>` : ''}${e.openAttemptId ? html` <span class="badge warn">In progress</span>` : ''}</td>
        <td>${e.source === 'ai' ? 'Your materials (AI)' : 'Question bank'}</td><td class="num">${e.questionCount}</td><td class="num">${e.durationMinutes} min</td><td>${statusBadge(e.status)}</td>
        <td class="num">${e.bestPercent !== null ? e.bestPercent + '%' : '–'}</td><td class="nowrap">${fmtDate(e.createdAt)}</td></tr>`)}
    </tbody></table></div>` : html`<div class="card">${empty('No examinations yet', 'Create one from a question bank or from your own uploaded materials.', html`<a class="btn" href="#/exams/new">New examination</a>`)}</div>`}
  </div>`);
}

export async function create({ main, query }) {
  let opts, banks, courses, settings;
  try { [opts, banks, courses, settings] = await Promise.all([api.get('/exam-options'), api.get('/banks'), api.get('/courses'), api.get('/me/settings')]); }
  catch (e) { render(main, errorBox(e)); return; }
  const preCourse = Number(query.get('courseId')) || null;
  const preBank = Number(query.get('bankId')) || null;
  let tab = query.get('source') === 'bank' || preBank || !preCourse ? 'bank' : 'ai';
  if (!opts.aiEnabled && tab === 'ai') tab = 'bank';
  const minutes = settings.examDefaultMinutes;

  const styleSelect = html`<select id="style" name="style">${opts.styles.map(s => html`<option value="${s.value}">${s.label}</option>`)}</select>`;

  const bankForm = () => html`<form id="bankForm" novalidate>
    <div class="alert error form-error" hidden></div>
    <div class="form-row">
      <div class="field"><label for="bankId">Question bank</label><select id="bankId" name="bankId" data-num>${banks.map(b => html`<option value="${b.id}" ${b.id === preBank ? 'selected' : ''}>${b.title} (${b.questionCount})</option>`)}</select></div>
      <div class="field"><label for="bCourse">Link to course (optional)</label><select id="bCourse" name="courseId" data-num><option value="">None</option>${courses.map(c => html`<option value="${c.id}" ${c.id === preCourse ? 'selected' : ''}>${c.title}</option>`)}</select></div>
    </div>
    <fieldset><legend>Topics</legend><div class="check-grid" id="bankTopics"></div><div class="hint small muted">Leave all unticked to use every topic.</div></fieldset>
    <div class="form-row">
      <div class="field"><label for="bCount">Number of questions</label><input id="bCount" name="questionCount" type="number" min="1" max="200" value="20" required></div>
      <div class="field"><label for="bMin">Duration (minutes)</label><input id="bMin" name="durationMinutes" type="number" min="1" max="600" value="${minutes}" required></div>
      <div class="field"><label for="bMarks">Marks per question</label><input id="bMarks" name="marksPerQuestion" type="number" min="0.5" max="20" step="0.5" value="1"></div>
      <div class="field"><label for="bSections">Sections</label><input id="bSections" name="sections" type="number" min="1" max="5" value="1"></div>
    </div>
    <div class="form-row">
      <div class="field"><label for="bNeg">Negative marking</label><select id="bNeg" name="negativeMarking" data-num><option value="0">None</option><option value="0.25">−25% of the marks for a wrong answer</option><option value="0.5">−50% of the marks for a wrong answer</option></select></div>
      <div class="field"><label for="bOrder">Question order</label><select id="bOrder" name="order"><option value="random">Random selection</option><option value="sequential">In bank order</option></select></div>
      <div class="field"><label for="style">Style</label>${styleSelect}</div>
    </div>
    <div class="field"><label for="bTitle">Title (optional)</label><input id="bTitle" name="title" maxlength="200"></div>
    <button class="btn" type="submit" data-busy-label="Creating…">Create examination</button>
  </form>`;

  const aiForm = () => html`<form id="aiForm" novalidate>
    <div class="alert error form-error" hidden></div>
    ${!courses.length ? html`<div class="alert warn">Create a course and upload materials first. <a href="#/courses">Go to courses</a></div>` : ''}
    <div class="form-row">
      <div class="field"><label for="aCourse">Course</label><select id="aCourse" name="courseId" data-num>${courses.map(c => html`<option value="${c.id}" ${c.id === preCourse ? 'selected' : ''}>${c.title}</option>`)}</select></div>
      <div class="field"><label for="aTopic">Focus topic (optional)</label><select id="aTopic" name="topicId" data-num><option value="">Whole course</option></select></div>
    </div>
    <fieldset><legend>Source materials</legend><div id="aMaterials" class="stack"><span class="muted small">Loading…</span></div></fieldset>
    <fieldset><legend>Question formats</legend><div class="check-grid">${opts.types.map(t => html`<label class="check"><input type="checkbox" name="types" value="${t.value}" data-array ${t.value === 'mcq' ? 'checked' : ''}> ${t.label}</label>`)}</div></fieldset>
    <div class="form-row">
      <div class="field"><label for="aCount">Number of questions</label><input id="aCount" name="questionCount" type="number" min="1" max="60" value="10" required></div>
      <div class="field"><label for="aMin">Duration (minutes)</label><input id="aMin" name="durationMinutes" type="number" min="1" max="600" value="${minutes}" required></div>
      <div class="field"><label for="aDiff">Difficulty</label><select id="aDiff" name="difficulty"><option value="easy">Easy</option><option value="medium" selected>Medium</option><option value="hard">Hard</option></select></div>
      <div class="field"><label for="aSections">Sections</label><input id="aSections" name="sections" type="number" min="1" max="5" value="1"></div>
    </div>
    <details class="field"><summary>Marks allocation</summary><div class="form-row mt">${opts.types.map(t => html`<div class="field"><label for="mk-${t.value}">${t.label}</label><input id="mk-${t.value}" data-marks="${t.value}" type="number" min="0.5" max="100" step="0.5" value="${t.defaultMarks}"></div>`)}</div></details>
    <div class="form-row">
      <div class="field"><label for="aNeg">Negative marking</label><select id="aNeg" name="negativeMarking" data-num><option value="0">None</option><option value="0.25">−25% for a wrong objective answer</option><option value="0.5">−50% for a wrong objective answer</option></select></div>
      <div class="field"><label for="style">Style</label>${styleSelect}</div>
    </div>
    <div class="field"><label for="aInstr">Instructions for the generator (optional)</label><textarea id="aInstr" name="customInstructions" maxlength="1000" placeholder="e.g. Include calculations on lattice energy"></textarea></div>
    <div class="field"><label for="aTitle">Title (optional)</label><input id="aTitle" name="title" maxlength="200"></div>
    <p class="small muted">Questions are written only from the files you select and are checked before they are saved: answer keys, duplicates, ambiguous options, calculations and source references. Generated papers are practice material, not a prediction of your real examination.</p>
    <button class="btn" type="submit" data-busy-label="Starting…" ${courses.length ? '' : 'disabled'}>Generate examination</button>
  </form>`;

  const draw = () => {
    render(main, html`<div class="container narrow">
      <div class="breadcrumb"><a href="#/exams">Examinations</a></div>
      <h1>New examination</h1>
      <div class="tabs" role="tablist"><button role="tab" data-tab="bank" class="${tab === 'bank' ? 'active' : ''}">From a question bank</button><button role="tab" data-tab="ai" class="${tab === 'ai' ? 'active' : ''}">From my materials (AI)</button></div>
      <div class="card">${tab === 'bank' ? bankForm() : opts.aiEnabled ? aiForm() : html`<div class="alert info mb0">AI generation is not enabled on this server, so examinations can only be built from the question banks. Ask the administrator to configure an AI provider.</div>`}</div>
    </div>`);
    if (tab === 'bank') { drawBankTopics(); $('#bankId', main).addEventListener('change', drawBankTopics); }
    if (tab === 'ai' && opts.aiEnabled && courses.length) { loadCourse(); $('#aCourse', main).addEventListener('change', loadCourse); }
  };

  const drawBankTopics = () => {
    const b = banks.find(x => x.id === Number($('#bankId', main).value));
    render($('#bankTopics', main), b ? b.topics.map(t => html`<label class="check"><input type="checkbox" name="topicIds" value="${t.id}" data-array data-num> ${t.name} <span class="muted small">(${t.questionCount})</span></label>`) : '');
  };

  const loadCourse = async () => {
    const cid = Number($('#aCourse', main).value);
    const box = $('#aMaterials', main);
    try {
      const [c, mats] = await Promise.all([api.get(`/courses/${cid}`), api.get(`/courses/${cid}/materials`)]);
      render($('#aTopic', main), html`<option value="">Whole course</option>${c.topics.map(t => html`<option value="${t.id}">${t.title}</option>`)}`);
      const ready = mats.filter(m => m.status === 'completed' && m.charCount >= 50);
      render(box, ready.length ? html`<div class="check-grid">${ready.map(m => html`<label class="check"><input type="checkbox" name="materialIds" value="${m.id}" data-array data-num checked> ${m.title}</label>`)}</div>
        ${mats.length > ready.length ? html`<p class="small muted mb0">${mats.length - ready.length} file(s) are not listed because they are still processing or contain no readable text.</p>` : ''}`
        : html`<p class="muted mb0">This course has no processed text files yet. <a href="#/courses/${cid}">Upload materials</a>.</p>`);
    } catch (e) { render(box, html`<p class="alert error">${e.message}</p>`); }
  };

  draw();
  main.addEventListener('click', (e) => { const t = e.target.closest('[data-tab]'); if (t) { tab = t.dataset.tab; draw(); } });
  main.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target;
    busy(f.querySelector('button[type=submit]'), async () => {
      showErrors(f, null);
      const v = formValues(f);
      try {
        let exam;
        if (f.id === 'bankForm') {
          if (!v.courseId) delete v.courseId;
          if (!v.title) delete v.title;
          exam = await api.post('/exams/from-bank', v);
        } else {
          if (!v.topicId) delete v.topicId;
          if (!v.title) delete v.title;
          v.marksPerType = {};
          $$('[data-marks]', f).forEach(i => { if ((v.types || []).includes(i.dataset.marks)) v.marksPerType[i.dataset.marks] = Number(i.value); });
          exam = await api.post('/exams/generate', v);
        }
        go(`#/exams/${exam.id}`);
      } catch (err) { showErrors(f, err); }
    });
  });
}

export async function detail({ main, params }) {
  const id = Number(params.id);
  let e; let timer = null;
  const load = async () => { e = await api.get(`/exams/${id}`); };
  try { await load(); } catch (err) { render(main, errorBox(err)); return; }

  const draw = () => {
    const open = e.attempts.find(a => a.status === 'in_progress');
    const submitted = e.attempts.filter(a => a.status === 'submitted');
    const canStart = e.status === 'ready' && !(e.challenge && submitted.length) && !(e.challenge && e.challenge.status === 'pending');
    render(main, html`<div class="container narrow">
      <div class="breadcrumb"><a href="#/exams">Examinations</a></div>
      <div class="page-head"><div><h1>${e.title}</h1><p>${e.styleLabel} · ${e.source === 'ai' ? 'generated from your materials' : 'from a question bank'}${e.source === 'ai' ? ` · ${e.difficulty}` : ''}</p></div>
        ${e.owned && !e.isChallenge ? html`<button class="btn danger" id="del">Delete</button>` : ''}</div>
      ${e.status === 'generating' ? html`<div class="alert info">Generating questions: ${e.statusDetail || 'working'}… This page updates by itself. You can leave and come back.</div>` : ''}
      ${e.status === 'failed' ? html`<div class="alert error">${e.statusDetail} <a href="#/exams/new?courseId=${e.courseId || ''}">Try again with different settings</a></div>` : ''}
      ${e.status === 'ready' && e.statusDetail && e.source === 'ai' ? html`<div class="alert ${e.statusDetail.startsWith('Generated ' + e.questionCount + ' questions') ? 'success' : 'warn'}">${e.statusDetail}</div>` : ''}
      ${e.challenge?.status === 'pending' ? html`<div class="alert info">This is a challenge. You can start once your friend accepts it.</div>` : ''}
      ${e.status === 'ready' ? html`<div class="card"><h2>Overview</h2>
        <div class="grid grid-3"><div><div class="stat">${e.questionCount}</div><div class="stat-label">Questions</div></div><div><div class="stat">${e.totalMarks}</div><div class="stat-label">Total marks</div></div><div><div class="stat">${e.durationMinutes} min</div><div class="stat-label">Time allowed</div></div></div>
        <hr><h3>Question formats</h3><ul>${e.typeCounts.map(t => html`<li>${t.label}: ${t.count} question${t.count === 1 ? '' : 's'}, ${t.marks} marks</li>`)}</ul>
        ${e.sections.length > 1 ? html`<p>Sections: ${e.sections.map(s => s.title).join(', ')}</p>` : ''}
        <h3>Instructions</h3><ul>${e.instructions.split('\n').map(l => html`<li>${l}</li>`)}</ul>
        <div class="form-actions">${open ? html`<a class="btn" href="#/attempts/${open.id}">Resume attempt</a>` : canStart ? html`<button class="btn" id="start" data-busy-label="Starting…">Start examination</button>` : ''}</div>
      </div>` : ''}
      ${submitted.length ? html`<div class="card"><h2>Your attempts</h2><table class="table"><thead><tr><th>Attempt</th><th>Submitted</th><th class="num">Score</th><th></th></tr></thead><tbody>
        ${submitted.map(a => html`<tr><td>#${a.attemptNo}</td><td>${fmtDate(a.submittedAt, true)}</td><td class="num">${a.score}/${a.maxScore}${a.pendingMarks ? ' (partly unmarked)' : ''}</td><td class="right"><a href="#/results/${a.id}">View results</a></td></tr>`)}
      </tbody></table></div>` : ''}
    </div>`);
    clearTimeout(timer);
    if (e.status === 'generating') timer = setTimeout(async () => { try { await load(); } catch { /* retry next tick */ } draw(); }, 3000);
  };
  draw();

  main.addEventListener('click', async (ev) => {
    if (ev.target.id === 'start') {
      busy(ev.target, async () => {
        try { const { attemptId } = await api.post(`/exams/${id}/attempts`); go(`#/attempts/${attemptId}`); } catch (err) { toastError(err); }
      });
    }
    if (ev.target.id === 'del') {
      if (await confirmDialog('Delete this examination?', { danger: true, confirmLabel: 'Delete' })) {
        try { await api.del(`/exams/${id}`); toast('Examination deleted.'); go('#/exams'); } catch (err) { toastError(err); }
      }
    }
  });
  return () => clearTimeout(timer);
}
