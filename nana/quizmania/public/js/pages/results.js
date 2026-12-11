import { api } from '../api.js';
import { html, render, richOrText, pct, barClass, fmtDate, errorBox } from '../ui.js';
import { go } from '../app.js';

const METHOD = {
  deterministic: html`<span class="badge">Marked automatically</span>`,
  ai: html`<span class="badge info">AI-assisted marking</span>`,
  pending: html`<span class="badge warn">Not marked yet</span>`,
};
const OUTCOME = { correct: ['ok', 'Correct'], partial: ['warn', 'Partly correct'], incorrect: ['err', 'Incorrect'], unanswered: ['', 'Not answered'], pending: ['warn', 'Awaiting marking'] };

function yourAnswer(q) {
  const r = q.response;
  if (!r) return html`<span class="muted">No answer</span>`;
  switch (q.type) {
    case 'mcq': return html`${String.fromCharCode(65 + r.choice)}. ${richOrText(q.data.options[r.choice], q.stemIsHtml)}`;
    case 'true_false': return r.value ? 'True' : 'False';
    case 'numerical': return r.value;
    case 'matching': return html`<ul class="mb0">${q.data.left.map((l, i) => html`<li>${l} → ${r.matches?.[i] !== null && r.matches?.[i] !== undefined ? q.data.right[r.matches[i]] : '—'}</li>`)}</ul>`;
    default: return r.text;
  }
}

function correctAnswer(q) {
  const k = q.answerKey;
  switch (q.type) {
    case 'mcq': return html`${k.correct.map((c, i) => html`${i ? ' or ' : ''}${String.fromCharCode(65 + c)}. ${richOrText(q.data.options[c], q.stemIsHtml)}`)}`;
    case 'true_false': return k.value ? 'True' : 'False';
    case 'fill_blank': return k.accepted.join(' / ');
    case 'numerical': return `${k.value}${k.unit ? ' ' + k.unit : ''} (accepted within ±${+k.tolerance.toPrecision(3)})`;
    case 'matching': return html`<ul class="mb0">${q.data.left.map((l, i) => html`<li>${l} → ${q.data.right[k.pairs[i]]}</li>`)}</ul>`;
    default: return html`${k.modelAnswer}${k.rubric?.length ? html`<div class="small muted mt">Marking guide: ${k.rubric.map(r => `${r.criterion} (${r.marks})`).join('; ')}</div>` : ''}`;
  }
}

function sources(q) {
  if (q.support === 'bank') return q.sourceRefs.length ? html`<div class="sources">Source: ${q.sourceRefs[0].bank}, question ${q.sourceRefs[0].number}</div>` : '';
  if (!q.sourceRefs.length) return '';
  return html`<div class="sources">${q.support === 'direct' ? 'Stated in' : 'Inferred from'}: ${q.sourceRefs.map((s, i) => html`${i ? '; ' : ''}<a href="#/materials/${s.materialId}">${s.file}</a>, ${s.location}`)}</div>`;
}

export async function results({ main, params }) {
  let r; let timer = null;
  const load = async () => { r = await api.get(`/attempts/${params.id}/result`); };
  try { await load(); } catch (e) {
    if (e.code === 'attempt_open') { go(`#/attempts/${params.id}`); return; }
    render(main, errorBox(e)); return;
  }
  const draw = () => {
    render(main, html`<div class="container">
      <div class="breadcrumb"><a href="#/exams">Examinations</a> / <a href="#/exams/${r.examId}">${r.title}</a></div>
      <div class="page-head"><div><h1>Results</h1><p>${r.title} · attempt ${r.attemptNo} · submitted ${fmtDate(r.submittedAt, true)}${r.submitReason === 'time_expired' ? ' (time ran out)' : ''}</p></div>
        <div class="row"><a class="btn secondary" href="#/exams/${r.examId}">Back to examination</a></div></div>
      <div class="grid grid-4">
        <div class="card"><div class="stat">${r.score} / ${r.maxScore}</div><div class="stat-label">Score</div></div>
        <div class="card"><div class="stat">${pct(r.percent)}</div><div class="stat-label">${r.pendingMarks ? 'Of the marked questions' : 'Percentage'}</div></div>
        <div class="card"><div class="stat">${r.counts.correct}</div><div class="stat-label">Correct${r.counts.partial ? ` (+${r.counts.partial} partly)` : ''}</div></div>
        <div class="card"><div class="stat">${r.counts.incorrect} / ${r.counts.unanswered}</div><div class="stat-label">Incorrect / unanswered</div></div>
      </div>
      ${r.pendingMarks ? html`<div class="alert warn">${r.pendingMarks} marks for written answers are not marked yet. ${r.counts.pending ? 'If AI marking is available this page updates by itself; otherwise compare your answers with the model answers below.' : ''}</div>` : ''}
      <div class="grid grid-2">
        <div class="card"><h2>Performance by topic</h2>
          <table class="table"><thead><tr><th>Topic</th><th class="num">Questions</th><th>Score</th></tr></thead><tbody>
          ${r.topics.map(t => html`<tr><td>${t.topic}</td><td class="num">${t.questions}</td><td>${t.percent === null ? html`<span class="muted">not marked</span>` : html`<div class="row"><div class="bar grow ${barClass(t.percent)}"><span data-w="${t.percent}"></span></div><span class="small nowrap">${t.percent}%</span></div>`}</td></tr>`)}
          </tbody></table></div>
        <div class="card"><h2>What to revise</h2>
          ${r.weakTopics.length ? html`<p>You scored under 60% in:</p><ul>${r.weakTopics.map(t => html`<li>${t}</li>`)}</ul><p class="small muted mb0">Review the explanations below, then try a topic-focused examination on these areas.</p>`
            : html`<p class="mb0">No topic scored under 60% in this attempt. Keep practising to confirm it.</p>`}
        </div>
      </div>
      <div class="card"><h2>Question review</h2>
        ${r.questions.map(q => {
          const [cls, label] = OUTCOME[q.outcome];
          return html`<div class="result-q">
            <div class="row between"><strong>Question ${q.position}</strong><span class="row"><span class="badge ${cls}">${label}</span> ${METHOD[q.method]} <span class="small nowrap">${q.awarded} / ${q.marks}</span></span></div>
            <div class="small muted">${q.typeLabel}${q.topic ? ' · ' + q.topic : ''}</div>
            <div class="mt">${richOrText(q.stem, q.stemIsHtml)}</div>
            <div class="small muted mt">Your answer</div><div class="answer-box">${yourAnswer(q)}</div>
            <div class="small muted">${['short_answer', 'long_answer', 'essay', 'problem', 'programming'].includes(q.type) ? 'Model answer' : 'Correct answer'}</div><div class="answer-box">${correctAnswer(q)}</div>
            ${q.feedback ? html`<div class="explain"><strong>Feedback:</strong> ${q.feedback}</div>` : ''}
            ${q.explanation ? html`<div class="explain">${richOrText(q.explanation, q.explanationIsHtml)}</div>` : ''}
            ${sources(q)}
          </div>`;
        })}
      </div>
    </div>`);
    clearTimeout(timer);
    if (r.counts.pending) timer = setTimeout(async () => { try { await load(); draw(); } catch { /* keep current view */ } }, 6000);
  };
  draw();
  return () => clearTimeout(timer);
}
