import { api } from '../api.js';
import { html, render, $ } from '../ui.js';

export async function home({ main }) {
  render(main, html`
    <section class="hero"><div class="container">
      <h1>Think fast. Learn more. <span>Beat your best.</span></h1>
      <p class="lead">Upload your lecture slides and notes, turn them into practice examinations, and see exactly which topics need more work.</p>
      <div class="row"><a class="btn" href="#/signup">Create a free account</a><a class="btn secondary" href="#/practice">Browse practice banks</a></div>
    </div></section>
    <section class="public-section"><div class="container">
      <h2>What you can do</h2>
      <div class="feature-list mt">
        <div><h3>Organise your courses</h3><p class="muted">Create courses and topics, and upload PDFs, PowerPoint slides, Word documents and text files. QuizMania extracts the text and keeps the page and slide numbers.</p></div>
        <div><h3>Practise like the real exam</h3><p class="muted">Timed examinations with question navigation, flagged questions and automatic submission. Your answers are saved as you go, even if the page closes.</p></div>
        <div><h3>Understand your mistakes</h3><p class="muted">Every result shows the correct answer and an explanation, your score per topic, and the topics to revise next.</p></div>
        <div><h3>Keep your notes together</h3><p class="muted">Notebooks with autosave and version history, linked to your courses and materials.</p></div>
        <div><h3>Study with AI help</h3><p class="muted">When enabled, generate examinations, flashcards and summaries from your own materials, and ask questions with answers that cite your slides.</p></div>
        <div><h3>Study with friends</h3><p class="muted">Add friends, challenge them to a quiz and compare scores on the leaderboard. You decide what others can see.</p></div>
      </div>
    </div></section>
    <section class="public-section"><div class="container">
      <h2>Practice banks available now</h2>
      <div id="banks">${html`<div class="loading">Loading…</div>`}</div>
    </div></section>
    <footer class="site-footer">&copy; ${new Date().getFullYear()} QuizMania. Practice results are estimates of your preparation, not predictions of real examination questions.</footer>`);
  try {
    const banks = await api.get('/banks');
    render($('#banks', main), html`<div class="grid grid-2">${banks.map(b => html`<div class="card"><h3>${b.title}</h3><p class="muted">${b.description}</p><p class="small mb0">${b.questionCount} questions · ${b.topics.length} topics</p></div>`)}</div>`);
  } catch (e) {
    render($('#banks', main), html`<p class="muted">${e.message}</p>`);
  }
}

export function notFound({ main }) {
  render(main, html`<div class="container"><div class="card empty"><h1>Page not found</h1><p>The page you were looking for does not exist.</p><a class="btn" href="#/">Go to the start page</a></div></div>`);
}
