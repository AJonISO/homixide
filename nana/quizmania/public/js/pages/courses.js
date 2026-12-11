import { api, upload } from '../api.js';
import { html, render, $, openDialog, confirmDialog, formValues, showErrors, busy, toast, toastError, fmtDate, fmtSize, statusBadge, pct, errorBox, empty } from '../ui.js';
import { go, state } from '../app.js';

function courseForm(c) {
  c = c || {};
  return html`<form id="courseForm" novalidate>
    <div class="alert error form-error" hidden></div>
    <div class="field"><label for="cTitle">Course title</label><input id="cTitle" name="title" maxlength="120" required value="${c.title || ''}"></div>
    <div class="form-row">
      <div class="field"><label for="cCode">Course code</label><input id="cCode" name="code" maxlength="30" placeholder="e.g. PHMD 111" value="${c.code || ''}"></div>
      <div class="field"><label for="cSem">Semester</label><input id="cSem" name="semester" maxlength="40" placeholder="e.g. 2026/27 Semester 1" value="${c.semester || ''}"></div>
    </div>
    <div class="field"><label for="cDesc">Description</label><textarea id="cDesc" name="description" maxlength="2000">${c.description || ''}</textarea></div>
  </form>`;
}

function editCourse(existing, onSaved) {
  const dlg = openDialog({ title: existing ? 'Edit course' : 'New course', body: courseForm(existing), actions: html`<button class="btn secondary" data-close>Cancel</button><button class="btn" id="saveCourse">Save</button>` });
  const f = $('#courseForm', dlg.el);
  const save = () => busy($('#saveCourse', dlg.el), async () => {
    try {
      const c = existing ? await api.patch(`/courses/${existing.id}`, formValues(f)) : await api.post('/courses', formValues(f));
      dlg.close(); onSaved(c);
    } catch (err) { showErrors(f, err); }
  });
  $('#saveCourse', dlg.el).addEventListener('click', save);
  f.addEventListener('submit', (e) => { e.preventDefault(); save(); });
}

export async function list({ main }) {
  let courses;
  try { courses = await api.get('/courses'); } catch (e) { render(main, errorBox(e)); return; }
  const bySem = {};
  for (const c of courses) (bySem[c.semester || 'No semester'] ??= []).push(c);
  render(main, html`<div class="container">
    <div class="page-head"><div><h1>Courses</h1><p>Each course holds its topics, uploaded materials, examinations and notes.</p></div><button class="btn" id="newCourse">New course</button></div>
    ${courses.length ? Object.entries(bySem).map(([sem, list]) => html`<h2 class="mt">${sem}</h2>
      <div class="table-wrap card"><table class="table"><thead><tr><th>Course</th><th class="num">Topics</th><th class="num">Materials</th><th class="num">Examinations</th><th class="num">Average</th></tr></thead>
      <tbody>${list.map(c => html`<tr><td><a href="#/courses/${c.id}">${c.code ? c.code + ' – ' : ''}${c.title}</a></td><td class="num">${c.topicCount}</td><td class="num">${c.materialCount}</td><td class="num">${c.examCount}</td><td class="num">${pct(c.averagePercent)}</td></tr>`)}</tbody></table></div>`)
      : html`<div class="card">${empty('No courses yet', 'Create a course, then upload your lecture slides and notes to it.', html`<button class="btn" id="newCourse2">Create a course</button>`)}</div>`}
  </div>`);
  const open = () => editCourse(null, (c) => { toast('Course created.', 'success'); go(`#/courses/${c.id}`); });
  $('#newCourse', main).addEventListener('click', open);
  $('#newCourse2', main)?.addEventListener('click', open);
}

const TYPE_LABEL = { pdf: 'PDF', docx: 'Word', pptx: 'PowerPoint', txt: 'Text', png: 'Image', jpg: 'Image', gif: 'Image', webp: 'Image', mp3: 'Audio', wav: 'Audio', m4a: 'Audio', mp4: 'Video', webm: 'Video' };

export async function detail({ main, params }) {
  const id = Number(params.id);
  let course, materials, exams, resources;
  const load = async () => {
    [course, materials, exams, resources] = await Promise.all([api.get(`/courses/${id}`), api.get(`/courses/${id}/materials`), api.get(`/exams?courseId=${id}`), api.get(`/resources?courseId=${id}`)]);
  };
  try { await load(); } catch (e) { render(main, errorBox(e)); return; }
  let pollTimer = null;
  const topicName = (tid) => course.topics.find(t => t.id === tid)?.title || '';

  const draw = () => {
    render(main, html`<div class="container">
      <div class="breadcrumb"><a href="#/courses">Courses</a></div>
      <div class="page-head"><div><h1>${course.code ? course.code + ' – ' : ''}${course.title}</h1><p>${course.semester || ''}${course.description ? html`${course.semester ? ' · ' : ''}${course.description}` : ''}</p></div>
        <div class="row"><a class="btn" href="#/exams/new?courseId=${id}">New examination</a><button class="btn secondary" id="editCourse">Edit</button><button class="btn danger" id="deleteCourse">Delete</button></div></div>

      <div class="card"><div class="card-head"><h2>Materials</h2></div>
        <form id="uploadForm" class="row">
          <label class="sr-only" for="files">Files</label><input id="files" type="file" multiple accept=".pdf,.pptx,.docx,.txt,.md,.csv,.png,.jpg,.jpeg,.gif,.webp,.mp3,.wav,.m4a,.mp4,.webm">
          <label class="sr-only" for="upTopic">Topic</label><select id="upTopic"><option value="">No topic</option>${course.topics.map(t => html`<option value="${t.id}">${t.title}</option>`)}</select>
          <button class="btn" type="submit">Upload</button>
        </form>
        <p class="small muted">PDF, PowerPoint (.pptx), Word (.docx) and text files are read so you can generate questions and ask the assistant about them. Images, audio and video are stored with the course. Maximum 25 MB per file.</p>
        <div id="uploads"></div>
        ${materials.length ? html`<div class="table-wrap"><table class="table"><thead><tr><th>File</th><th>Type</th><th>Topic</th><th>Status</th><th class="right">Actions</th></tr></thead><tbody>
          ${materials.map(m => html`<tr><td><a href="#/materials/${m.id}">${m.title}</a><div class="small muted">${fmtSize(m.size)} · ${fmtDate(m.createdAt)}</div></td><td>${TYPE_LABEL[m.fileType] || m.fileType}</td><td>${topicName(m.topicId)}</td>
            <td>${statusBadge(m.status)}${m.statusDetail ? html`<div class="small muted">${m.statusDetail}</div>` : ''}</td>
            <td class="right nowrap">${m.status === 'failed' ? html`<button class="link-btn" data-retry="${m.id}">Retry</button> · ` : ''}<a href="/api/v1/materials/${m.id}/file" target="_blank" rel="noopener">Open</a> · <button class="link-btn danger" data-del-material="${m.id}">Delete</button></td></tr>`)}
        </tbody></table></div>` : html`<p class="muted">No materials yet. Upload your lecture slides, handouts or notes.</p>`}
      </div>

      <div class="grid grid-2">
        <div class="card"><div class="card-head"><h2>Topics</h2></div>
          <form id="topicForm" class="row"><label class="sr-only" for="topicTitle">New topic</label><input id="topicTitle" maxlength="120" placeholder="New topic, e.g. Atomic structure" required><button class="btn secondary" type="submit">Add topic</button></form>
          ${course.topics.length ? html`<ul class="list-plain mt">${course.topics.map(t => html`<li class="row between"><span>${t.title}</span><span class="nowrap"><button class="link-btn" data-rename-topic="${t.id}">Rename</button> · <button class="link-btn danger" data-del-topic="${t.id}">Delete</button></span></li>`)}</ul>`
            : html`<p class="muted mt mb0">Topics help organise materials and show where you are strong or weak.</p>`}
        </div>
        <div class="card"><div class="card-head"><h2>Examinations</h2><a class="small" href="#/exams/new?courseId=${id}">New</a></div>
          ${exams.length ? html`<ul class="list-plain">${exams.slice(0, 8).map(e => html`<li class="row between"><a href="#/exams/${e.id}">${e.title}</a><span>${e.status === 'ready' ? (e.bestPercent !== null ? html`best ${e.bestPercent}%` : html`<span class="muted small">not taken</span>`) : statusBadge(e.status)}</span></li>`)}</ul>`
            : html`<p class="muted mb0">No examinations for this course yet.</p>`}
        </div>
      </div>
      <div class="card"><div class="card-head"><h2>Learning resources</h2><a class="small" href="#/resources?courseId=${id}">Create</a></div>
        ${resources.length ? html`<ul class="list-plain">${resources.map(r => html`<li class="row between"><a href="#/resources/${r.id}">${r.title}</a>${statusBadge(r.status)}</li>`)}</ul>`
          : html`<p class="muted mb0">${state.aiEnabled ? 'Create notes, flashcards, summaries or slides from this course’s materials.' : 'AI tools are not enabled on this server.'}</p>`}
      </div>
    </div>`);
    schedulePoll();
  };

  const schedulePoll = () => {
    clearTimeout(pollTimer);
    if (materials.some(m => ['uploaded', 'queued', 'processing'].includes(m.status))) {
      pollTimer = setTimeout(async () => {
        try { materials = await api.get(`/courses/${id}/materials`); draw(); } catch { schedulePoll(); }
      }, 2500);
    }
  };

  draw();

  main.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (e.target.id === 'topicForm') {
      const input = $('#topicTitle', main);
      try { const t = await api.post(`/courses/${id}/topics`, { title: input.value }); course.topics.push(t); draw(); toast('Topic added.', 'success'); }
      catch (err) { toastError(err); }
    }
    if (e.target.id === 'uploadForm') {
      const files = [...$('#files', main).files];
      if (!files.length) { toast('Choose one or more files first.'); return; }
      const topicId = $('#upTopic', main).value;
      const box = $('#uploads', main);
      const btn = e.target.querySelector('button');
      btn.disabled = true;
      for (const file of files) {
        const row = document.createElement('div');
        row.className = 'alert info';
        row.textContent = `Uploading ${file.name}… 0%`;
        box.appendChild(row);
        try {
          await upload(`/courses/${id}/materials`, file, {
            headers: { 'X-File-Name': encodeURIComponent(file.name), ...(topicId ? { 'X-Topic-Id': topicId } : {}) },
            onProgress: (p) => { row.textContent = `Uploading ${file.name}… ${Math.round(p * 100)}%`; },
          });
          row.className = 'alert success'; row.textContent = `${file.name} uploaded. Processing has started.`;
        } catch (err) { row.className = 'alert error'; row.textContent = `${file.name}: ${err.message}`; }
      }
      btn.disabled = false;
      try { materials = await api.get(`/courses/${id}/materials`); } catch { /* keep the old list */ }
      const notes = [...box.children];
      draw();
      notes.forEach(n => $('#uploads', main).appendChild(n));
    }
  });

  main.addEventListener('click', async (e) => {
    const t = e.target;
    if (t.id === 'editCourse') editCourse(course, (c) => { course = c; draw(); toast('Saved.', 'success'); });
    if (t.id === 'deleteCourse') {
      if (await confirmDialog(`Delete "${course.title}" with all its topics, materials and uploaded files? Examination results are kept. This cannot be undone.`, { danger: true, confirmLabel: 'Delete course' })) {
        try { await api.del(`/courses/${id}`); toast('Course deleted.'); go('#/courses'); } catch (err) { toastError(err); }
      }
    }
    if (t.dataset.retry) { try { await api.post(`/materials/${t.dataset.retry}/retry`); materials = await api.get(`/courses/${id}/materials`); draw(); } catch (err) { toastError(err); } }
    if (t.dataset.delMaterial) {
      if (await confirmDialog('Delete this file from the course? It will no longer be used for questions or the assistant.', { danger: true, confirmLabel: 'Delete' })) {
        try { await api.del(`/materials/${t.dataset.delMaterial}`); materials = materials.filter(m => String(m.id) !== t.dataset.delMaterial); draw(); } catch (err) { toastError(err); }
      }
    }
    if (t.dataset.delTopic) {
      if (await confirmDialog('Delete this topic? Materials in it stay in the course without a topic.', { danger: true, confirmLabel: 'Delete' })) {
        try { await api.del(`/courses/${id}/topics/${t.dataset.delTopic}`); course.topics = course.topics.filter(x => String(x.id) !== t.dataset.delTopic); draw(); } catch (err) { toastError(err); }
      }
    }
    if (t.dataset.renameTopic) {
      const topic = course.topics.find(x => String(x.id) === t.dataset.renameTopic);
      const dlg = openDialog({ title: 'Rename topic', body: html`<form id="rf"><div class="alert error form-error" hidden></div><div class="field"><label for="rt">Topic name</label><input id="rt" name="title" maxlength="120" value="${topic.title}" required></div></form>`, actions: html`<button class="btn secondary" data-close>Cancel</button><button class="btn" id="rtSave">Save</button>` });
      const f = $('#rf', dlg.el);
      const save = () => busy($('#rtSave', dlg.el), async () => { try { const r = await api.patch(`/courses/${id}/topics/${topic.id}`, formValues(f)); topic.title = r.title; dlg.close(); draw(); } catch (err) { showErrors(f, err); } });
      $('#rtSave', dlg.el).addEventListener('click', save);
      f.addEventListener('submit', (ev) => { ev.preventDefault(); save(); });
    }
  });

  return () => clearTimeout(pollTimer);
}

const KIND_LABEL = { heading: 'Headings', definition: 'Definitions', formula: 'Formulas', example: 'Examples', objective: 'Learning objectives', table: 'Tables' };

export async function material({ main, params }) {
  let m, course;
  try { m = await api.get(`/materials/${params.id}`); course = await api.get(`/courses/${m.courseId}`); } catch (e) { render(main, errorBox(e)); return; }
  const groups = {};
  for (const it of m.items) (groups[it.kind] ??= []).push(it);
  render(main, html`<div class="container">
    <div class="breadcrumb"><a href="#/courses">Courses</a> / <a href="#/courses/${course.id}">${course.title}</a></div>
    <div class="page-head"><div><h1>${m.title}</h1><p>${m.originalName} · ${fmtSize(m.size)} · uploaded ${fmtDate(m.createdAt)}</p></div>
      <div class="row"><a class="btn secondary" href="/api/v1/materials/${m.id}/file" target="_blank" rel="noopener">Open original</a></div></div>
    <div class="card"><div class="row">${statusBadge(m.status)} <span class="muted">${m.statusDetail}</span></div>
      <form id="mf" class="form-row mt"><div class="field"><label for="mt">Title</label><input id="mt" name="title" maxlength="200" value="${m.title}"></div>
        <div class="field"><label for="mtopic">Topic</label><select id="mtopic" name="topicId"><option value="">No topic</option>${course.topics.map(t => html`<option value="${t.id}" ${t.id === m.topicId ? 'selected' : ''}>${t.title}</option>`)}</select></div>
        <div class="field"><label>&nbsp;</label><button class="btn secondary" type="submit">Save</button></div></form>
    </div>
    ${m.items.length ? html`<div class="card"><h2>Identified content</h2><p class="small muted">Found automatically by pattern matching. Use it as a guide; the original file is the authority.</p>
      ${Object.entries(groups).map(([k, items]) => html`<details ${k !== 'heading' ? 'open' : ''}><summary><strong>${KIND_LABEL[k] || k}</strong> (${items.length})</summary><ul>${items.map(i => html`<li>${i.text} <span class="muted small">– ${i.location || ''}</span></li>`)}</ul></details>`)}
    </div>` : ''}
    ${m.chunks.length ? html`<div class="card"><h2>Extracted text</h2>${m.chunks.map(c => html`<details><summary>${c.location}${c.heading ? ' – ' + c.heading : ''}</summary><div class="answer-box">${c.text}</div></details>`)}</div>` : ''}
  </div>`);
  $('#mf', main).addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = formValues(e.target);
    try { await api.patch(`/materials/${m.id}`, { title: v.title, topicId: v.topicId ? Number(v.topicId) : null }); toast('Saved.', 'success'); }
    catch (err) { toastError(err); }
  });
}
