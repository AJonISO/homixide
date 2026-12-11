// Practice banks (the original QuizMania subjects and PHMD 111) and the Study Room.
import { api } from '../api.js';
import { html, render, $, $$, limitedHtml, openDialog, formValues, showErrors, busy, toast, errorBox, debounce } from '../ui.js';
import { go, state } from '../app.js';

export async function list({ main }) {
  let banks;
  try { banks = await api.get('/banks'); } catch (e) { render(main, errorBox(e)); return; }
  render(main, html`<div class="container">
    <div class="page-head"><div><h1>Practice banks</h1><p>Ready-made question banks. Take a timed quiz or study the questions with worked explanations.</p></div></div>
    ${banks.map(b => html`<div class="card"><div class="card-head"><div><h2>${b.title}</h2><p class="muted mb0">${b.description}</p></div></div>
      <table class="table"><thead><tr><th>Topic</th><th class="num">Questions</th><th class="right">Practice</th></tr></thead><tbody>
      ${b.topics.map(t => html`<tr><td>${t.name}</td><td class="num">${t.questionCount}</td><td class="right nowrap"><button class="link-btn" data-quiz="${b.id}" data-topic="${t.id}">Quiz</button> · <a href="#/study/${b.id}?topic=${t.id}">Study</a></td></tr>`)}
      </tbody></table>
      <div class="form-actions"><button class="btn" data-quiz="${b.id}">Quiz on all topics</button><a class="btn secondary" href="#/study/${b.id}">Open Study Room</a></div>
    </div>`)}
  </div>`);

  main.addEventListener('click', (e) => {
    const b = e.target.closest('[data-quiz]');
    if (!b) return;
    if (!state.user) { go(`#/login?next=${encodeURIComponent('/practice')}`); return; }
    const bank = banks.find(x => String(x.id) === b.dataset.quiz);
    const topic = b.dataset.topic ? bank.topics.find(t => String(t.id) === b.dataset.topic) : null;
    const max = topic ? topic.questionCount : bank.questionCount;
    const dlg = openDialog({
      title: `Quiz: ${topic ? topic.name : bank.title}`,
      body: html`<form id="qf" novalidate><div class="alert error form-error" hidden></div>
        <div class="form-row"><div class="field"><label for="qc">Questions</label><input id="qc" name="questionCount" type="number" min="1" max="${max}" value="${Math.min(10, max)}"></div>
        <div class="field"><label for="qm">Minutes</label><input id="qm" name="durationMinutes" type="number" min="1" max="600" value="${Math.min(10, max) * 1.5 | 0 || 1}"></div></div>
        <div class="field"><label for="qn">Negative marking</label><select id="qn" name="negativeMarking" data-num><option value="0">None</option><option value="0.25">−25% for a wrong answer</option></select></div></form>
        <p class="small muted mb0">10 leaderboard points for each new question you answer correctly on your first attempt.</p>`,
      actions: html`<button class="btn secondary" data-close>Cancel</button><button class="btn" id="qStart" data-busy-label="Starting…">Start quiz</button>`,
    });
    $('#qStart', dlg.el).addEventListener('click', (ev) => busy(ev.target, async () => {
      const f = $('#qf', dlg.el);
      try {
        const v = formValues(f);
        const exam = await api.post('/exams/from-bank', { bankId: bank.id, topicIds: topic ? [topic.id] : [], ...v });
        const { attemptId } = await api.post(`/exams/${exam.id}/attempts`);
        dlg.close();
        go(`#/attempts/${attemptId}`);
      } catch (err) { showErrors(f, err); }
    }));
  });
}

export async function study({ main, params, query }) {
  const bankId = Number(params.id);
  let bank;
  try { bank = await api.get(`/banks/${bankId}`); } catch (e) { render(main, errorBox(e)); return; }
  const st = { topicId: Number(query.get('topic')) || null, q: '', items: [], total: 0, selfTest: false, mode: 'list' };
  let focusTimer = null; let secs = 1500;

  render(main, html`<div class="container">
    <div class="breadcrumb"><a href="#/practice">Practice banks</a></div>
    <div class="page-head"><div><h1>Study Room</h1><p>${bank.title}</p></div>
      <div class="card mb0 center"><div class="small muted">Focus timer</div><div class="focus-timer" id="ft">25:00</div><div class="row"><button class="btn small" id="ftStart">Start</button><button class="btn secondary small" id="ftReset">Reset</button></div></div></div>
    <div class="card">
      <div class="form-row">
        <div class="field"><label for="sq">Search</label><input id="sq" type="search" placeholder="e.g. lattice energy, Balmer, 500 nm"></div>
        <div class="field"><label for="st">Topic</label><select id="st"><option value="">All topics</option>${bank.topics.map(t => html`<option value="${t.id}" ${t.id === st.topicId ? 'selected' : ''}>${t.name} (${t.questionCount})</option>`)}</select></div>
        <div class="field"><label for="sj">Jump to question</label><input id="sj" type="number" min="1" placeholder="Number"></div>
      </div>
      <div class="row between"><div class="seg" role="group" aria-label="View"><button data-mode="list" class="active">Questions</button><button data-mode="cards">Flashcards</button></div>
        <label class="check mb0"><input type="checkbox" id="selfTest"> Self-test mode (hide answers until revealed)</label></div>
    </div>
    <div class="small muted" id="status"></div>
    <div class="card" id="out"></div>
  </div>`);

  const load = async (append = false) => {
    const qs = new URLSearchParams({ limit: '50', offset: String(append ? st.items.length : 0) });
    if (st.topicId) qs.set('topicId', st.topicId);
    if (st.q) qs.set('q', st.q);
    try {
      const r = await api.get(`/banks/${bankId}/questions?${qs}`);
      st.items = append ? st.items.concat(r.items) : r.items; st.total = r.total;
      draw();
    } catch (e) { render($('#out', main), errorBox(e)); }
  };

  const draw = () => {
    $('#status', main).textContent = `Showing ${st.items.length} of ${st.total} questions`;
    const out = $('#out', main);
    out.classList.toggle('self-test', st.selfTest);
    if (!st.items.length) { render(out, html`<p class="muted mb0">No questions match.</p>`); return; }
    if (st.mode === 'cards') {
      render(out, html`<p class="small muted">Click a card to see the answer.</p><div class="flashcards">${st.items.map(q => html`<button class="flashcard" data-card><span class="side-label">Question ${q.number}</span><span class="front">${limitedHtml(q.stem)}</span><span class="back" hidden><strong>${q.answer.map(a => String.fromCharCode(65 + a)).join(' or ')}.</strong> ${limitedHtml(q.options[q.answer[0]])}</span></button>`)}</div>
        ${st.items.length < st.total ? html`<div class="center mt"><button class="btn secondary" id="more">Load more</button></div>` : ''}`);
      return;
    }
    render(out, html`${st.items.map(q => html`<div class="study-q" id="q-${q.number}">
      <div class="small muted">Question ${q.number} · ${q.topic}</div>
      <div class="mt">${limitedHtml(q.stem)}</div>
      <ol type="A" class="mt">${q.options.map((o, i) => html`<li class="opt ${q.answer.includes(i) ? 'correct' : ''}">${limitedHtml(o)}</li>`)}</ol>
      ${st.selfTest ? html`<button class="btn secondary small reveal-btn" data-reveal>Show answer</button>` : ''}
      <div class="answer-line small"><strong>Answer: ${q.answer.map(a => String.fromCharCode(65 + a)).join(' or ')}</strong></div>
      ${q.explanation ? html`<details class="explain" ${st.selfTest ? '' : ''}><summary>Explanation</summary>${limitedHtml(q.explanation)}</details>` : ''}
    </div>`)}
    ${st.items.length < st.total ? html`<div class="center mt"><button class="btn secondary" id="more">Load more</button></div>` : ''}`);
  };

  const reload = debounce(() => load(false), 300);
  $('#sq', main).addEventListener('input', (e) => { st.q = e.target.value.trim(); reload(); });
  $('#st', main).addEventListener('change', (e) => { st.topicId = Number(e.target.value) || null; load(false); });
  $('#selfTest', main).addEventListener('change', (e) => { st.selfTest = e.target.checked; draw(); });
  $('#sj', main).addEventListener('change', async (e) => {
    const n = Number(e.target.value);
    if (!n) return;
    st.topicId = null; st.q = ''; $('#sq', main).value = ''; $('#st', main).value = '';
    st.items = []; st.total = 0;
    // load enough pages to include question n
    while (true) {
      await load(st.items.length > 0);
      if (st.items.some(q => q.number === n) || st.items.length >= st.total) break;
    }
    const el = document.getElementById(`q-${n}`);
    if (el) el.scrollIntoView({ block: 'start' }); else toast(`There is no question ${n}.`);
  });
  main.addEventListener('click', (e) => {
    const m = e.target.closest('[data-mode]');
    if (m) { st.mode = m.dataset.mode; $$('[data-mode]', main).forEach(b => b.classList.toggle('active', b === m)); draw(); }
    if (e.target.id === 'more') load(true);
    const rv = e.target.closest('[data-reveal]');
    if (rv) { const q = rv.closest('.study-q'); q.classList.toggle('revealed'); rv.textContent = q.classList.contains('revealed') ? 'Hide answer' : 'Show answer'; }
    const card = e.target.closest('[data-card]');
    if (card) { card.classList.toggle('flipped'); card.querySelector('.front').hidden = card.classList.contains('flipped'); card.querySelector('.back').hidden = !card.classList.contains('flipped'); }
    if (e.target.id === 'ftStart') {
      const btn = e.target;
      if (focusTimer) { clearInterval(focusTimer); focusTimer = null; btn.textContent = 'Resume'; return; }
      btn.textContent = 'Pause';
      focusTimer = setInterval(() => {
        secs--; drawTimer();
        if (secs <= 0) { clearInterval(focusTimer); focusTimer = null; secs = 1500; drawTimer(); btn.textContent = 'Start'; toast('Focus session complete. Take a short break.', 'success'); }
      }, 1000);
    }
    if (e.target.id === 'ftReset') { clearInterval(focusTimer); focusTimer = null; secs = 1500; drawTimer(); $('#ftStart', main).textContent = 'Start'; }
  });
  const drawTimer = () => { $('#ft', main).textContent = `${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}`; };
  await load(false);
  return () => clearInterval(focusTimer);
}
