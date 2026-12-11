import { api } from '../api.js';
import { html, render, $, confirmDialog, toastError, errorBox, empty } from '../ui.js';
import { go, state } from '../app.js';

function message(m) {
  return html`<div class="msg ${m.role}">${m.content}${m.role === 'assistant' && m.citations.length ? html`<div class="cites">Sources: ${m.citations.map((c, i) => html`${i ? '; ' : ''}<a href="#/materials/${c.materialId}">[C${c.id}] ${c.file}, ${c.location}</a>`)}</div>`
    : m.role === 'assistant' && !m.grounded ? html`<div class="cites">General knowledge – not taken from your materials.</div>` : ''}</div>`;
}

export async function assistant({ main, params }) {
  if (!state.aiEnabled) {
    render(main, html`<div class="container narrow"><h1>Study assistant</h1><div class="card">${empty('The study assistant is not enabled', 'This server has no AI provider configured. Courses, examinations, notebooks and everything else work as usual.')}</div></div>`);
    return;
  }
  let convs, courses, conv = null;
  try { [convs, courses] = await Promise.all([api.get('/conversations'), api.get('/courses')]); } catch (e) { render(main, errorBox(e)); return; }
  if (params.id) { try { conv = await api.get(`/conversations/${params.id}`); } catch (e) { render(main, errorBox(e)); return; } }

  const draw = () => {
    render(main, html`<div class="container">
      <div class="page-head"><div><h1>Study assistant</h1><p>Answers use your uploaded materials first and cite the page or slide. Anything not in your materials is marked as general knowledge.</p></div></div>
      <div class="split">
        <aside class="card"><form id="newConv" class="stack"><label for="ncCourse">New conversation about</label><select id="ncCourse"><option value="">All my courses</option>${courses.map(c => html`<option value="${c.id}">${c.title}</option>`)}</select><button class="btn block">Start conversation</button></form>
          <hr><nav class="conv-list">${convs.length ? convs.map(c => html`<a href="#/assistant/${c.id}" class="${conv?.id === c.id ? 'active' : ''}">${c.title}<div class="small muted">${c.courseTitle || 'All courses'}</div></a>`) : html`<p class="small muted">No conversations yet.</p>`}</nav></aside>
        <section class="card">${conv ? html`<div class="chat">
            <div class="row between"><strong>${conv.title}</strong><button class="link-btn danger small" id="delConv">Delete conversation</button></div>
            <div class="messages" id="msgs">${conv.messages.length ? conv.messages.map(message) : html`<p class="muted">Ask about a concept from your slides, request an explanation of a calculation, a revision plan or extra practice questions.</p>`}</div>
            <form class="composer" id="composer"><label class="sr-only" for="msgIn">Message</label><textarea id="msgIn" maxlength="4000" placeholder="Ask a question… (Enter to send, Shift+Enter for a new line)" required></textarea><button class="btn" type="submit">Send</button></form>
          </div>` : empty('Choose or start a conversation', 'Pick a course so the assistant searches the right materials.')}</section>
      </div></div>`);
    const m = $('#msgs', main); if (m) m.scrollTop = m.scrollHeight;
  };
  draw();

  main.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (e.target.id === 'newConv') {
      const courseId = Number($('#ncCourse', main).value) || undefined;
      try { const c = await api.post('/conversations', { courseId }); go(`#/assistant/${c.id}`); } catch (err) { toastError(err); }
    }
    if (e.target.id === 'composer') send();
  });
  main.addEventListener('keydown', (e) => { if (e.target.id === 'msgIn' && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
  main.addEventListener('click', async (e) => {
    if (e.target.id === 'delConv' && await confirmDialog('Delete this conversation?', { danger: true, confirmLabel: 'Delete' })) {
      try { await api.del(`/conversations/${conv.id}`); go('#/assistant'); } catch (err) { toastError(err); }
    }
  });

  let sending = false;
  async function send() {
    const input = $('#msgIn', main);
    const text = input.value.trim();
    if (!text || sending) return;
    sending = true;
    const btn = $('#composer button', main); btn.disabled = true; btn.textContent = 'Thinking…';
    const msgs = $('#msgs', main);
    if (!conv.messages.length) msgs.innerHTML = '';
    const pendingEl = document.createElement('div'); pendingEl.className = 'msg user'; pendingEl.textContent = text; msgs.appendChild(pendingEl);
    const wait = document.createElement('div'); wait.className = 'loading'; wait.textContent = 'The assistant is reading your materials…'; msgs.appendChild(wait);
    msgs.scrollTop = msgs.scrollHeight;
    input.value = '';
    try {
      const r = await api.post(`/conversations/${conv.id}/messages`, { content: text });
      conv.messages.push(...r.messages);
      if (conv.title === 'New conversation') { conv.title = text.slice(0, 60); const c = convs.find(x => x.id === conv.id); if (c) c.title = conv.title; }
      sending = false;
      draw();
      $('#msgIn', main)?.focus();
    } catch (err) {
      sending = false;
      pendingEl.remove(); wait.remove();
      input.value = text; // nothing is lost: the question goes back into the box
      btn.disabled = false; btn.textContent = 'Send';
      toastError(err);
    }
  }
}
