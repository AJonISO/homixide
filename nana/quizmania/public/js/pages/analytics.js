import { api } from '../api.js';
import { html, render, $, pct, barClass, fmtDate, errorBox } from '../ui.js';

export async function analytics({ main, query }) {
  let courses;
  try { courses = await api.get('/courses'); } catch (e) { render(main, errorBox(e)); return; }
  let courseId = Number(query.get('courseId')) || '';
  render(main, html`<div class="container">
    <div class="page-head"><div><h1>Learning analytics</h1><p>Based only on your submitted examinations.</p></div>
      <div><label class="sr-only" for="ac">Course</label><select id="ac"><option value="">All examinations</option>${courses.map(c => html`<option value="${c.id}" ${c.id === courseId ? 'selected' : ''}>${c.title}</option>`)}</select></div></div>
    <div id="out"></div></div>`);

  const bar = (p) => (p === null ? html`<span class="muted small">not enough data</span>` : html`<div class="row"><div class="bar grow ${barClass(p)}"><span data-w="${p}"></span></div><span class="small nowrap">${p}%</span></div>`);

  const load = async () => {
    const out = $('#out', main);
    render(out, html`<div class="loading">Loading…</div>`);
    try {
      const a = await api.get(`/analytics${courseId ? `?courseId=${courseId}` : ''}`);
      render(out, html`
        ${!a.enoughData ? html`<div class="alert info">Complete at least ${a.minAttempts} examinations${courseId ? ' in this course' : ''} to see averages and trends. You have completed ${a.attempts}.</div>` : ''}
        <div class="grid grid-4">
          <div class="card"><div class="stat">${a.attempts}</div><div class="stat-label">Examinations completed</div></div>
          <div class="card"><div class="stat">${pct(a.averagePercent)}</div><div class="stat-label">Average score</div></div>
          <div class="card"><div class="stat">${a.improvement === null ? '–' : (a.improvement > 0 ? '+' : '') + a.improvement + ' pts'}</div><div class="stat-label">Change: recent half vs earlier half${a.improvement === null ? ' (needs 6 exams)' : ''}</div></div>
          <div class="card"><div class="stat">${a.consistency.activeDaysLast28}</div><div class="stat-label">Days with an examination in the last 4 weeks · streak ${a.consistency.streak}</div></div>
        </div>
        ${a.trend.length ? html`<div class="card"><h2>Recent scores</h2><div class="trend" role="img" aria-label="Scores of your last ${a.trend.length} examinations">${a.trend.map(t => html`<div class="col" title="${t.title}: ${t.percent}% on ${fmtDate(t.date)}"><small>${t.percent}</small><span data-h="${t.percent}"></span></div>`)}</div>
          <p class="small muted mt mb0">Oldest on the left, newest on the right. Percentages of the marked questions in each examination.</p></div>` : ''}
        <div class="grid grid-2">
          <div class="card"><h2>Topic mastery</h2>${a.byTopic.length ? html`<table class="table"><thead><tr><th>Topic</th><th class="num">Questions</th><th>Score</th><th>Level</th></tr></thead><tbody>${a.byTopic.map(t => html`<tr><td>${t.topic}</td><td class="num">${t.questions}</td><td>${bar(t.percent)}</td><td class="small">${t.mastery}</td></tr>`)}</tbody></table><p class="small muted mb0">A score appears after 5 marked questions in a topic.</p>` : html`<p class="muted mb0">No marked questions yet.</p>`}</div>
          <div class="card"><h2>Accuracy by question type</h2>${a.byType.length ? html`<table class="table"><thead><tr><th>Type</th><th class="num">Questions</th><th>Score</th></tr></thead><tbody>${a.byType.map(t => html`<tr><td>${t.label}</td><td class="num">${t.questions}</td><td>${bar(t.percent)}</td></tr>`)}</tbody></table>` : html`<p class="muted mb0">No marked questions yet.</p>`}</div>
        </div>
        ${a.weakTopics.length ? html`<div class="card"><h2>Recommended revision</h2><p>These topics are below 60%. Revise them, then take a topic-focused examination:</p><ul>${a.weakTopics.map(t => html`<li>${t}</li>`)}</ul></div>` : ''}
        ${a.courseProgress ? html`<div class="card"><h2>Course progress</h2>${a.courseProgress.length ? html`<table class="table"><thead><tr><th>Course</th><th class="num">Topics</th><th class="num">Topics practised</th><th class="num">Examinations</th></tr></thead><tbody>${a.courseProgress.map(c => html`<tr><td><a href="#/courses/${c.courseId}">${c.title}</a></td><td class="num">${c.topics}</td><td class="num">${c.practisedTopics}</td><td class="num">${c.attempts}</td></tr>`)}</tbody></table>` : html`<p class="muted mb0">No courses yet.</p>`}</div>` : ''}`);
    } catch (e) { render(out, errorBox(e)); }
  };
  $('#ac', main).addEventListener('change', (e) => { courseId = Number(e.target.value) || ''; load(); });
  await load();
}
