// Examination engine. The server owns the clock and the answers; this page keeps a local backup of
// unsaved answers so nothing is lost during network problems or an accidental reload.
import { api } from '../api.js';
import { html, render, $, $$, richOrText, confirmDialog, toast, errorBox } from '../ui.js';
import { go } from '../app.js';

const TYPE_LABEL = { mcq: 'Multiple choice', true_false: 'True or false', short_answer: 'Short answer', long_answer: 'Long answer', fill_blank: 'Fill in the blank', matching: 'Matching', problem: 'Problem solving', numerical: 'Numerical', programming: 'Programming', essay: 'Essay' };

export async function take({ main, params }) {
  const attemptId = Number(params.id);
  const backupKey = `qm_attempt_${attemptId}`;
  let a;
  try { a = await api.get(`/attempts/${attemptId}`); } catch (e) { render(main, errorBox(e)); return; }
  if (a.status !== 'in_progress') { localStorage.removeItem(backupKey); go(`#/results/${attemptId}`); return; }

  const answers = a.answers; // questionId -> { response, flagged }
  const pending = new Map(); // questionId -> { response?, flagged? }
  let current = 0;
  let deadline = performance.now() + a.remainingSeconds * 1000;
  let saveState = 'saved';
  let retryDelay = 2000; let retryTimer = null; let flushing = false;
  let finished = false;   // attempt closed (submitted or expired): stop saving
  let submitting = false;
  let timerId = null;
  let textTimer = null;

  // Restore answers that were typed but not confirmed by the server (e.g. connection lost, page closed).
  try {
    const backup = JSON.parse(localStorage.getItem(backupKey) || '{}');
    for (const [qid, val] of Object.entries(backup)) {
      if (!a.questions.some(q => String(q.id) === qid)) continue;
      pending.set(Number(qid), val);
      answers[qid] = { ...(answers[qid] || {}), ...val };
    }
  } catch { /* ignore a damaged backup */ }
  const persistBackup = () => {
    try { pending.size ? localStorage.setItem(backupKey, JSON.stringify(Object.fromEntries(pending))) : localStorage.removeItem(backupKey); } catch { /* storage full or disabled */ }
  };

  const isAnswered = (q) => {
    const r = answers[q.id]?.response;
    if (r === null || r === undefined) return false;
    if (q.type === 'matching') return r.matches?.some(x => x !== null && x !== undefined);
    if ('text' in r) return !!String(r.text).trim();
    if ('value' in r) return r.value !== '' && r.value !== null;
    return r.choice !== undefined && r.choice !== null;
  };

  const shell = () => render(main, html`<div class="container">
    <div class="exam-top"><div><strong>${a.title}</strong><div class="save-state" id="saveState" aria-live="polite"></div></div>
      <div class="row"><span class="timer" id="timer" aria-live="off">--:--</span><button class="btn" id="submitBtn">Submit</button></div></div>
    <div class="exam-layout">
      <div class="card" id="qPanel"></div>
      <aside class="card"><h3>Questions</h3>
        ${a.sections.length > 1 ? a.sections.map(s => html`<div class="small muted mt">${s.title}</div><div class="qnav" data-section="${s.id}"></div>`) : html`<div class="qnav" data-section="all"></div>`}
        <div class="legend">Blue: answered · Orange line: flagged for review</div>
        <details class="mt"><summary>Instructions</summary><ul class="small">${a.instructions.split('\n').map(l => html`<li>${l}</li>`)}</ul></details>
      </aside>
    </div></div>`);

  const drawNav = () => {
    $$('.qnav', main).forEach(box => {
      const sec = box.dataset.section;
      const items = a.questions.map((q, i) => ({ q, i })).filter(({ q }) => sec === 'all' || String(q.sectionId) === sec);
      render(box, items.map(({ q, i }) => html`<button type="button" data-go="${i}" class="${[isAnswered(q) ? 'answered' : '', answers[q.id]?.flagged ? 'flagged' : '', i === current ? 'current' : ''].join(' ')}" aria-label="Question ${i + 1}${isAnswered(q) ? ', answered' : ''}${answers[q.id]?.flagged ? ', flagged' : ''}">${i + 1}</button>`));
    });
  };

  const input = (q) => {
    const r = answers[q.id]?.response || {};
    switch (q.type) {
      case 'mcq': return html`<div role="radiogroup">${q.data.options.map((o, i) => html`<label class="option ${r.choice === i ? 'selected' : ''}"><input type="radio" name="ans" value="${i}" ${r.choice === i ? 'checked' : ''}> <span><strong>${String.fromCharCode(65 + i)}.</strong> ${richOrText(o, q.stemIsHtml)}</span></label>`)}</div>
        <button class="link-btn small" data-clear>Clear answer</button>`;
      case 'true_false': return html`<div role="radiogroup">${[true, false].map(v => html`<label class="option ${r.value === v ? 'selected' : ''}"><input type="radio" name="ans" value="${v}" ${r.value === v ? 'checked' : ''}> ${v ? 'True' : 'False'}</label>`)}</div>
        <button class="link-btn small" data-clear>Clear answer</button>`;
      case 'fill_blank': return html`<label for="ansText">Your answer</label><input id="ansText" type="text" maxlength="500" autocomplete="off" value="${r.text || ''}">`;
      case 'numerical': return html`<label for="ansText">Your answer (number)</label><input id="ansText" type="text" inputmode="decimal" maxlength="60" autocomplete="off" value="${r.value || ''}"><div class="hint small muted">Numbers like 0.0125, 1.25e-2 or 1.25 × 10^-2 are accepted.</div>`;
      case 'matching': {
        const m = r.matches || q.data.left.map(() => null);
        return html`${q.data.left.map((l, i) => html`<div class="match-row"><label for="m${i}">${l}</label><select id="m${i}" data-match="${i}"><option value="">Choose…</option>${q.data.right.map((rt, j) => html`<option value="${j}" ${m[i] === j ? 'selected' : ''}>${rt}</option>`)}</select></div>`)}`;
      }
      default: return html`<label for="ansText">Your answer</label><textarea id="ansText" rows="${q.type === 'short_answer' ? 5 : 12}" maxlength="20000" ${q.type === 'programming' ? 'class=editor' : ''} spellcheck="${q.type === 'programming' ? 'false' : 'true'}">${r.text || ''}</textarea>`;
    }
  };

  const drawQuestion = () => {
    const q = a.questions[current];
    const sec = a.sections.find(s => s.id === q.sectionId);
    render($('#qPanel', main), html`
      <div class="q-head"><span>Question ${current + 1} of ${a.questions.length}${a.sections.length > 1 && sec ? ` · ${sec.title}` : ''} · ${TYPE_LABEL[q.type]}</span><span>${q.marks} mark${q.marks === 1 ? '' : 's'}</span></div>
      <div class="q-stem">${richOrText(q.stem, q.stemIsHtml)}</div>
      <div id="answerArea">${input(q)}</div>
      <hr>
      <div class="row between">
        <button class="btn secondary" data-prev ${current === 0 ? 'disabled' : ''}>Previous</button>
        <label class="check mb0"><input type="checkbox" id="flag" ${answers[q.id]?.flagged ? 'checked' : ''}> Flag for review</label>
        ${current < a.questions.length - 1 ? html`<button class="btn" data-next>Next</button>` : html`<button class="btn" data-finish>Review and submit</button>`}
      </div>`);
    drawNav();
  };

  const showSaveState = () => {
    const el = $('#saveState', main); if (!el) return;
    el.className = 'save-state' + (saveState === 'offline' || saveState === 'error' ? ' error' : '');
    el.textContent = { saved: pending.size ? 'Saving…' : 'All answers saved', saving: 'Saving…', offline: 'Connection problem – your answers are kept on this device and will be saved automatically', error: 'Some answers could not be saved' }[saveState];
  };

  const setAnswer = (q, response, { immediate = true } = {}) => {
    answers[q.id] = { ...(answers[q.id] || {}), response };
    pending.set(q.id, { ...(pending.get(q.id) || {}), response });
    persistBackup(); drawNav(); showSaveState();
    clearTimeout(textTimer);
    if (immediate) flush(); else textTimer = setTimeout(flush, 800);
  };

  async function flush() {
    if (flushing || finished) return;
    clearTimeout(retryTimer);
    flushing = true;
    try {
      while (pending.size) {
        const [qid, payload] = pending.entries().next().value;
        saveState = 'saving'; showSaveState();
        try {
          const r = await api.put(`/attempts/${attemptId}/answers/${qid}`, payload);
          if (pending.get(qid) === payload) pending.delete(qid);
          persistBackup();
          deadline = performance.now() + r.remainingSeconds * 1000; // re-sync with the server clock
          retryDelay = 2000;
        } catch (e) {
          if (e.code === 'attempt_closed') { finished = true; pending.clear(); persistBackup(); toast('Time is up. Your examination was submitted.'); go(`#/results/${attemptId}`); return; }
          if (e.status === 0 || e.status >= 500 || e.status === 429) {
            saveState = 'offline'; showSaveState();
            retryTimer = setTimeout(flush, retryDelay); retryDelay = Math.min(30000, retryDelay * 2);
            return;
          }
          pending.delete(qid); persistBackup();
          saveState = 'error'; showSaveState(); toast(e.message, 'error');
        }
      }
      saveState = 'saved'; showSaveState();
    } finally { flushing = false; }
  }

  const tick = () => {
    const left = Math.max(0, Math.round((deadline - performance.now()) / 1000));
    const el = $('#timer', main);
    if (el) {
      const h = Math.floor(left / 3600), m = Math.floor((left % 3600) / 60), s = left % 60;
      el.textContent = (h ? h + ':' + String(m).padStart(2, '0') : String(m).padStart(2, '0')) + ':' + String(s).padStart(2, '0');
      el.classList.toggle('low', left <= 60);
      if (left === 300 || left === 60) toast(`${left / 60} minute${left === 60 ? '' : 's'} left.`);
    }
    if (left <= 0 && !finished && !submitting) doSubmit(true);
  };

  async function doSubmit(timeUp = false) {
    if (finished || submitting) return;
    if (!timeUp) {
      const unanswered = a.questions.filter(q => !isAnswered(q)).length;
      const flagged = a.questions.filter(q => answers[q.id]?.flagged).length;
      const ok = await confirmDialog(`${unanswered ? `${unanswered} question${unanswered === 1 ? ' is' : 's are'} unanswered. ` : 'You have answered every question. '}${flagged ? `${flagged} flagged for review. ` : ''}Submit now? You cannot change your answers afterwards.`, { title: 'Submit examination', confirmLabel: 'Submit' });
      if (!ok || finished || submitting) return;
    }
    submitting = true;
    if (timeUp) clearInterval(timerId);
    const btn = $('#submitBtn', main); if (btn) { btn.disabled = true; btn.textContent = 'Submitting…'; }
    // Save anything outstanding first (the server accepts saves for a few seconds after the deadline).
    while (flushing) await new Promise(r => setTimeout(r, 100));
    await flush();
    if (finished) return; // the server reported the attempt closed and we already moved to the results
    if (pending.size && !timeUp) {
      submitting = false;
      if (btn) { btn.disabled = false; btn.textContent = 'Submit'; }
      toast('Some answers are not saved yet because of a connection problem. Try submitting again in a moment.', 'error');
      return;
    }
    clearInterval(timerId);
    finished = true;
    for (let i = 0; i < 5; i++) {
      try {
        await api.post(`/attempts/${attemptId}/submit`);
        localStorage.removeItem(backupKey);
        go(`#/results/${attemptId}`);
        return;
      } catch (e) {
        if (e.status && e.status < 500 && e.status !== 429) { toast(e.message, 'error'); go(`#/results/${attemptId}`); return; }
        await new Promise(r => setTimeout(r, 2000 * (i + 1)));
      }
    }
    // The server submits expired attempts on its own; show a clear message instead of failing silently.
    render(main, html`<div class="container narrow"><div class="alert error">We could not reach the server to submit. Your saved answers are safe, and the examination is submitted automatically when time runs out. <a href="#/results/${attemptId}">Check the result</a> when you are back online.</div></div>`);
  }

  shell();
  drawQuestion();
  showSaveState();
  tick();
  timerId = setInterval(tick, 500);
  if (pending.size) flush();

  main.addEventListener('click', (e) => {
    const t = e.target;
    const goBtn = t.closest('[data-go]');
    if (goBtn) { current = Number(goBtn.dataset.go); drawQuestion(); return; }
    if (t.closest('[data-prev]')) { current = Math.max(0, current - 1); drawQuestion(); }
    if (t.closest('[data-next]')) { current = Math.min(a.questions.length - 1, current + 1); drawQuestion(); }
    if (t.closest('[data-finish]') || t.id === 'submitBtn') doSubmit(false);
    if (t.closest('[data-clear]')) { setAnswer(a.questions[current], null); drawQuestion(); }
  });
  main.addEventListener('change', (e) => {
    const q = a.questions[current];
    const t = e.target;
    if (t.id === 'flag') {
      answers[q.id] = { ...(answers[q.id] || {}), flagged: t.checked };
      pending.set(q.id, { ...(pending.get(q.id) || {}), flagged: t.checked });
      persistBackup(); drawNav(); flush();
      return;
    }
    if (t.name === 'ans') {
      const response = q.type === 'mcq' ? { choice: Number(t.value) } : { value: t.value === 'true' };
      setAnswer(q, response);
      $$('.option', main).forEach(o => o.classList.toggle('selected', o.querySelector('input').checked));
    }
    if (t.dataset.match !== undefined) {
      const m = [...(answers[q.id]?.response?.matches || q.data.left.map(() => null))];
      m[Number(t.dataset.match)] = t.value === '' ? null : Number(t.value);
      setAnswer(q, { matches: m });
    }
  });
  main.addEventListener('input', (e) => {
    if (e.target.id !== 'ansText') return;
    const q = a.questions[current];
    const v = e.target.value;
    setAnswer(q, q.type === 'numerical' ? (v.trim() ? { value: v } : null) : (v.trim() ? { text: v } : null), { immediate: false });
  });

  const beforeUnload = (e) => { if (pending.size && !finished) { e.preventDefault(); e.returnValue = ''; } };
  const onOnline = () => { retryDelay = 2000; flush(); };
  window.addEventListener('beforeunload', beforeUnload);
  window.addEventListener('online', onOnline);

  return () => {
    clearInterval(timerId); clearTimeout(retryTimer);
    if (textTimer) { clearTimeout(textTimer); if (pending.size && !finished) flush(); }
    window.removeEventListener('beforeunload', beforeUnload);
    window.removeEventListener('online', onOnline);
  };
}
