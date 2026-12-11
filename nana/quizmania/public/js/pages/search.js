import { api } from '../api.js';
import { html, render, $, errorBox } from '../ui.js';

export async function search({ main, query }) {
  const q = (query.get('q') || '').trim();
  render(main, html`<div class="container">
    <div class="page-head"><h1>Search</h1></div>
    <div class="card"><form id="sf" class="row"><label class="sr-only" for="sq">Search</label><input id="sq" type="search" value="${q}" placeholder="Courses, notes, material text, practice questions" minlength="2"><button class="btn">Search</button></form></div>
    <div id="out"></div></div>`);
  $('#sf', main).addEventListener('submit', (e) => { e.preventDefault(); const v = $('#sq', main).value.trim(); if (v.length >= 2) location.hash = `#/search?q=${encodeURIComponent(v)}`; });
  if (q.length < 2) return;
  const out = $('#out', main);
  render(out, html`<div class="loading">Searching…</div>`);
  try {
    const r = await api.get(`/search?q=${encodeURIComponent(q)}`);
    const none = !r.courses.length && !r.passages.length && !r.notes.length && !r.bankQuestions.length;
    render(out, none ? html`<div class="card"><p class="mb0">No results for "${q}". Try a different word.</p></div>` : html`
      ${r.courses.length ? html`<div class="card"><h2>Courses</h2><ul class="list-plain">${r.courses.map(c => html`<li><a href="#/courses/${c.id}">${c.code ? c.code + ' – ' : ''}${c.title}</a></li>`)}</ul></div>` : ''}
      ${r.passages.length ? html`<div class="card"><h2>In your materials</h2><ul class="list-plain">${r.passages.map(p => html`<li><a href="#/materials/${p.materialId}">${p.file}</a> <span class="muted small">${p.location}</span><div class="small">${p.snippet}…</div></li>`)}</ul></div>` : ''}
      ${r.notes.length ? html`<div class="card"><h2>In your notes</h2><ul class="list-plain">${r.notes.map(n => html`<li><a href="#/notebooks/${n.notebookId}?page=${n.pageId}">${n.title}</a> <span class="muted small">in ${n.notebookTitle}</span><div class="small">${n.snippet}</div></li>`)}</ul></div>` : ''}
      ${r.bankQuestions.length ? html`<div class="card"><h2>Practice questions</h2><ul class="list-plain">${r.bankQuestions.map(b => html`<li><a href="#/study/${b.bankId}">${b.bankTitle}, question ${b.number}</a> <span class="muted small">${b.topic}</span><div class="small">${b.stem}</div></li>`)}</ul></div>` : ''}`);
  } catch (e) { render(out, errorBox(e)); }
}
