// AI-generated learning resources: notes, summaries, flashcards, practice questions, slides, audio lessons.
import { api } from '../api.js';
import { html, render, $, $$, formValues, showErrors, busy, toast, toastError, confirmDialog, fmtDate, statusBadge, errorBox, empty } from '../ui.js';
import { go, state } from '../app.js';

export async function list({ main, query }) {
  let resources, courses, kinds;
  try { [resources, courses, kinds] = await Promise.all([api.get('/resources'), api.get('/courses'), api.get('/resource-kinds')]); } catch (e) { render(main, errorBox(e)); return; }
  const pre = Number(query.get('courseId')) || courses[0]?.id;
  render(main, html`<div class="container">
    <div class="page-head"><div><h1>Learning resources</h1><p>Study notes, summaries, flashcards, practice questions, slides and audio lessons made from your own materials.</p></div></div>
    ${state.aiEnabled ? html`<div class="card"><h2>Create a resource</h2>
      ${courses.length ? html`<form id="rf" novalidate><div class="alert error form-error" hidden></div>
        <div class="form-row"><div class="field"><label for="rc">Course</label><select id="rc" name="courseId" data-num>${courses.map(c => html`<option value="${c.id}" ${c.id === pre ? 'selected' : ''}>${c.title}</option>`)}</select></div>
          <div class="field"><label for="rk">Type</label><select id="rk" name="kind">${kinds.map(k => html`<option value="${k.value}">${k.label}</option>`)}</select></div></div>
        <fieldset><legend>Source materials</legend><div id="rm"><span class="small muted">Loading…</span></div></fieldset>
        <div class="field"><label for="ri">Instructions (optional)</label><input id="ri" name="instructions" maxlength="1000" placeholder="e.g. Focus on ionisation energy exceptions"></div>
        <div class="field"><label for="rt">Title (optional)</label><input id="rt" name="title" maxlength="200"></div>
        <button class="btn" type="submit" data-busy-label="Starting…">Create</button></form>` : html`<p class="muted mb0">Create a course and upload materials first. <a href="#/courses">Go to courses</a></p>`}
    </div>` : html`<div class="alert info">AI tools are not enabled on this server, so new resources cannot be created. Existing resources stay available.</div>`}
    <div class="card"><h2>Your resources</h2>
      ${resources.length ? html`<table class="table"><thead><tr><th>Title</th><th>Type</th><th>Status</th><th>Created</th></tr></thead><tbody>${resources.map(r => html`<tr><td><a href="#/resources/${r.id}">${r.title}</a></td><td>${r.kindLabel}</td><td>${statusBadge(r.status)}</td><td>${fmtDate(r.createdAt)}</td></tr>`)}</tbody></table>`
        : empty('No resources yet', 'Generated resources appear here and stay linked to the files they came from.')}
    </div></div>`);

  const loadMaterials = async () => {
    const box = $('#rm', main); if (!box) return;
    try {
      const mats = (await api.get(`/courses/${$('#rc', main).value}/materials`)).filter(m => m.status === 'completed' && m.charCount >= 50);
      render(box, mats.length ? html`<div class="check-grid">${mats.map(m => html`<label class="check"><input type="checkbox" name="materialIds" value="${m.id}" data-array data-num checked> ${m.title}</label>`)}</div>` : html`<p class="small muted mb0">No processed text files in this course yet.</p>`);
    } catch (e) { render(box, html`<p class="alert error">${e.message}</p>`); }
  };
  if ($('#rc', main)) { loadMaterials(); $('#rc', main).addEventListener('change', loadMaterials); }
  $('#rf', main)?.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target;
    busy(f.querySelector('button[type=submit]'), async () => {
      showErrors(f, null);
      const v = formValues(f); if (!v.title) delete v.title;
      try { const r = await api.post('/resources', v); go(`#/resources/${r.id}`); } catch (err) { showErrors(f, err); }
    });
  });
}

const cite = (ids, idx) => (ids?.length ? html`<span class="sources"> (${ids.map((id, i) => html`${i ? '; ' : ''}${idx[id] ? html`<a href="#/materials/${idx[id].materialId}">${idx[id].file}, ${idx[id].location}</a>` : ''}`)})</span>` : '');

function view(r, ui) {
  const c = r.content; const idx = c.sourceIndex || {};
  if (c.sections) return c.sections.map(s => html`<h2>${s.heading}</h2><ul>${s.points.map(p => html`<li>${p}</li>`)}</ul>${cite(s.sources, idx)}`);
  if (c.cards) return html`<p class="small muted">Click a card to turn it over.</p><div class="flashcards">${c.cards.map(k => html`<button class="flashcard" data-card><span class="side-label">Question</span><span class="front">${k.front}</span><span class="back" hidden>${k.back}</span></button>`)}</div>`;
  if (c.questions) return c.questions.map((q, i) => html`<div class="study-q"><strong>${i + 1}.</strong> ${q.question}<details class="mt"><summary>Show answer</summary><div class="answer-box">${q.answer}</div>${cite(q.sources, idx)}</details></div>`);
  if (c.slides) {
    const s = c.slides[ui.slide];
    return html`<div class="row between"><span class="muted">Slide ${ui.slide + 1} of ${c.slides.length}</span><span class="row"><button class="btn secondary small" data-slide="-1" ${ui.slide === 0 ? 'disabled' : ''}>Previous</button><button class="btn secondary small" data-slide="1" ${ui.slide === c.slides.length - 1 ? 'disabled' : ''}>Next</button></span></div>
      <div class="slide mt"><h2>${s.title}</h2><ul>${s.bullets.map(b => html`<li>${b}</li>`)}</ul></div>
      ${s.notes ? html`<div class="explain"><strong>Speaker notes:</strong> ${s.notes}</div>` : ''}${cite(s.sources, idx)}`;
  }
  if (c.segments) return html`${'speechSynthesis' in window ? html`<div class="row"><button class="btn" id="play">Play lesson</button><button class="btn secondary" id="stop">Stop</button><span class="small muted">Read aloud by your browser's built-in voice.</span></div>` : html`<p class="alert info">Your browser cannot read text aloud. You can still read the script below.</p>`}
    ${c.segments.map(s => html`<h2>${s.heading}</h2><p>${s.script}</p>${cite(s.sources, idx)}`)}`;
  return '';
}

// Simple structured editor: every text field becomes an input; items can be added or removed.
function editor(r) {
  const c = r.content;
  const lines = (a) => a.join('\n');
  if (c.sections) return html`${c.sections.map((s, i) => html`<fieldset data-item="${i}"><legend>Section ${i + 1}</legend><div class="field"><label>Heading</label><input data-f="heading" value="${s.heading}"></div><div class="field"><label>Points (one per line)</label><textarea data-f="points" rows="5">${lines(s.points)}</textarea></div><button type="button" class="link-btn danger" data-remove="${i}">Remove section</button></fieldset>`)}<button type="button" class="btn secondary small" data-add>Add section</button>`;
  if (c.cards) return html`${c.cards.map((k, i) => html`<fieldset data-item="${i}"><legend>Card ${i + 1}</legend><div class="field"><label>Front</label><input data-f="front" value="${k.front}"></div><div class="field"><label>Back</label><textarea data-f="back" rows="2">${k.back}</textarea></div><button type="button" class="link-btn danger" data-remove="${i}">Remove card</button></fieldset>`)}<button type="button" class="btn secondary small" data-add>Add card</button>`;
  if (c.questions) return html`${c.questions.map((q, i) => html`<fieldset data-item="${i}"><legend>Question ${i + 1}</legend><div class="field"><label>Question</label><textarea data-f="question" rows="2">${q.question}</textarea></div><div class="field"><label>Answer</label><textarea data-f="answer" rows="3">${q.answer}</textarea></div><button type="button" class="link-btn danger" data-remove="${i}">Remove question</button></fieldset>`)}<button type="button" class="btn secondary small" data-add>Add question</button>`;
  if (c.slides) return html`${c.slides.map((s, i) => html`<fieldset data-item="${i}"><legend>Slide ${i + 1}</legend><div class="field"><label>Title</label><input data-f="title" value="${s.title}"></div><div class="field"><label>Bullets (one per line)</label><textarea data-f="bullets" rows="4">${lines(s.bullets)}</textarea></div><div class="field"><label>Speaker notes</label><textarea data-f="notes" rows="2">${s.notes}</textarea></div><button type="button" class="link-btn danger" data-remove="${i}">Remove slide</button></fieldset>`)}<button type="button" class="btn secondary small" data-add>Add slide</button>`;
  if (c.segments) return html`${c.segments.map((s, i) => html`<fieldset data-item="${i}"><legend>Segment ${i + 1}</legend><div class="field"><label>Heading</label><input data-f="heading" value="${s.heading}"></div><div class="field"><label>Script</label><textarea data-f="script" rows="5">${s.script}</textarea></div><button type="button" class="link-btn danger" data-remove="${i}">Remove segment</button></fieldset>`)}<button type="button" class="btn secondary small" data-add>Add segment</button>`;
  return '';
}

function readEditor(box, r) {
  const key = ['sections', 'cards', 'questions', 'slides', 'segments'].find(k => r.content[k]);
  const items = $$('[data-item]', box).map(fs => {
    const old = r.content[key][Number(fs.dataset.item)] || {};
    const val = (f) => fs.querySelector(`[data-f="${f}"]`)?.value ?? '';
    const split = (f) => val(f).split('\n').map(s => s.trim()).filter(Boolean);
    switch (key) {
      case 'sections': return { heading: val('heading'), points: split('points'), sources: old.sources || [] };
      case 'cards': return { front: val('front'), back: val('back'), sources: old.sources || [] };
      case 'questions': return { question: val('question'), answer: val('answer'), sources: old.sources || [] };
      case 'slides': return { title: val('title'), bullets: split('bullets'), notes: val('notes'), sources: old.sources || [] };
      default: return { heading: val('heading'), script: val('script'), sources: old.sources || [] };
    }
  });
  return { key, content: { [key]: items } };
}

export async function detail({ main, params }) {
  let r; let timer = null; const ui = { slide: 0, editing: false };
  const load = async () => { r = await api.get(`/resources/${params.id}`); };
  try { await load(); } catch (e) { render(main, errorBox(e)); return; }

  const draw = () => {
    render(main, html`<div class="container narrow">
      <div class="breadcrumb"><a href="#/resources">Learning resources</a></div>
      <div class="page-head"><div><h1>${r.title}</h1><p>${r.kindLabel} · created ${fmtDate(r.createdAt)}${r.updatedAt !== r.createdAt ? ` · updated ${fmtDate(r.updatedAt)}` : ''}</p></div>
        <div class="row">${r.status === 'completed' ? html`<button class="btn secondary" id="edit">${ui.editing ? 'Cancel editing' : 'Edit'}</button><a class="btn secondary" href="/api/v1/resources/${r.id}/export">Export (Markdown)</a>` : ''}
          ${['completed', 'failed'].includes(r.status) && state.aiEnabled ? html`<button class="btn secondary" id="regen">Regenerate</button>` : ''}<button class="btn danger" id="del">Delete</button></div></div>
      ${['queued', 'processing'].includes(r.status) ? html`<div class="alert info">Creating this resource from your materials… This page updates by itself.</div>` : ''}
      ${r.status === 'failed' ? html`<div class="alert error">Generation failed: ${r.statusDetail}. Your materials are unchanged.</div>` : ''}
      ${r.status === 'completed' && r.content ? html`<div class="card ${ui.editing ? '' : 'prose'}" id="body">${ui.editing ? html`<form id="ef">${editor(r)}<div class="form-actions"><button class="btn" type="submit">Save changes</button></div></form>` : view(r, ui)}</div>
        <p class="small muted">Generated by AI from your materials. Check important facts against the original files linked above.</p>` : ''}
    </div>`);
    clearTimeout(timer);
    if (['queued', 'processing'].includes(r.status)) timer = setTimeout(async () => { try { await load(); } catch { /* retry */ } draw(); }, 3000);
  };
  draw();

  main.addEventListener('click', async (e) => {
    const t = e.target;
    const card = t.closest('[data-card]');
    if (card) { card.classList.toggle('flipped'); const f = card.classList.contains('flipped'); card.querySelector('.front').hidden = f; card.querySelector('.back').hidden = !f; card.querySelector('.side-label').textContent = f ? 'Answer' : 'Question'; }
    if (t.dataset.slide) { ui.slide = Math.max(0, Math.min(r.content.slides.length - 1, ui.slide + Number(t.dataset.slide))); draw(); }
    if (t.id === 'play') {
      speechSynthesis.cancel();
      for (const s of r.content.segments) { const u = new SpeechSynthesisUtterance(`${s.heading}. ${s.script}`); u.rate = 0.95; speechSynthesis.speak(u); }
    }
    if (t.id === 'stop') speechSynthesis.cancel();
    if (t.id === 'edit') { ui.editing = !ui.editing; draw(); }
    if (t.dataset.remove !== undefined) { const { key, content } = readEditor($('#ef', main), r); content[key].splice(Number(t.dataset.remove), 1); r.content = { ...r.content, ...content }; draw(); }
    if (t.dataset.add !== undefined) {
      const { key, content } = readEditor($('#ef', main), r);
      const blank = { sections: { heading: 'New section', points: ['New point'], sources: [] }, cards: { front: 'Question', back: 'Answer', sources: [] }, questions: { question: 'Question', answer: 'Answer', sources: [] }, slides: { title: 'New slide', bullets: [], notes: '', sources: [] }, segments: { heading: 'New segment', script: 'Script', sources: [] } }[key];
      content[key].push(blank); r.content = { ...r.content, ...content }; draw();
    }
    if (t.id === 'regen' && await confirmDialog('Generate this resource again from the same materials? Your current version, including edits, will be replaced.', { confirmLabel: 'Regenerate' })) {
      try { r = { ...r, ...(await api.post(`/resources/${r.id}/regenerate`)) }; ui.editing = false; draw(); } catch (err) { toastError(err); }
    }
    if (t.id === 'del' && await confirmDialog('Delete this resource?', { danger: true, confirmLabel: 'Delete' })) {
      try { await api.del(`/resources/${r.id}`); go('#/resources'); } catch (err) { toastError(err); }
    }
  });
  main.addEventListener('submit', async (e) => {
    if (e.target.id !== 'ef') return;
    e.preventDefault();
    const { content } = readEditor(e.target, r);
    busy(e.target.querySelector('button[type=submit]'), async () => {
      try { r = await api.patch(`/resources/${r.id}`, { content }); ui.editing = false; ui.slide = 0; toast('Saved.', 'success'); draw(); } catch (err) { toastError(err); }
    });
  });
  return () => { clearTimeout(timer); if ('speechSynthesis' in window) speechSynthesis.cancel(); };
}
