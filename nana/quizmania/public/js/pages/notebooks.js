// Notebooks with autosave, conflict detection, version history and recovery.
import { api, upload } from '../api.js';
import { html, render, $, markdown, openDialog, confirmDialog, formValues, showErrors, busy, toast, toastError, fmtDate, timeAgo, errorBox, empty } from '../ui.js';
import { go } from '../app.js';

export async function list({ main }) {
  let data, courses;
  try { [data, courses] = await Promise.all([api.get('/notebooks'), api.get('/courses')]); } catch (e) { render(main, errorBox(e)); return; }
  const draw = () => {
    const groups = [...data.folders.map(f => ({ ...f, items: data.notebooks.filter(n => n.folderId === f.id) })), { id: null, name: 'Not in a folder', items: data.notebooks.filter(n => !n.folderId) }];
    render(main, html`<div class="container">
      <div class="page-head"><div><h1>Notebooks</h1><p>Your notes, organised in folders and linked to courses.</p></div>
        <div class="row"><button class="btn" id="newNb">New notebook</button><button class="btn secondary" id="newFolder">New folder</button></div></div>
      <div class="card"><form id="searchNotes" class="row"><label class="sr-only" for="ns">Search notes</label><input id="ns" type="search" placeholder="Search all your notes" minlength="2"><button class="btn secondary">Search</button></form><div id="searchOut"></div></div>
      ${data.notebooks.length || data.folders.length ? groups.filter(g => g.id !== null || g.items.length).map(g => html`<div class="card"><div class="card-head"><h2>${g.name}</h2>${g.id ? html`<span class="small"><button class="link-btn" data-rename-folder="${g.id}">Rename</button> · <button class="link-btn danger" data-del-folder="${g.id}">Delete folder</button></span>` : ''}</div>
        ${g.items.length ? html`<ul class="list-plain">${g.items.map(n => html`<li class="row between"><span><a href="#/notebooks/${n.id}">${n.title}</a>${n.courseTitle ? html` <span class="badge">${n.courseTitle}</span>` : ''}</span><span class="small muted">${n.pageCount} page${n.pageCount === 1 ? '' : 's'} · edited ${timeAgo(n.updatedAt)}</span></li>`)}</ul>` : html`<p class="muted mb0">Empty folder.</p>`}</div>`)
        : html`<div class="card">${empty('No notebooks yet', 'Create a notebook for each course or topic.', '')}</div>`}
    </div>`);
  };
  draw();

  const nbDialog = () => {
    const dlg = openDialog({ title: 'New notebook', body: html`<form id="nf" novalidate><div class="alert error form-error" hidden></div>
      <div class="field"><label for="nt">Title</label><input id="nt" name="title" maxlength="120" required></div>
      <div class="form-row"><div class="field"><label for="nfo">Folder</label><select id="nfo" name="folderId" data-num><option value="">No folder</option>${data.folders.map(f => html`<option value="${f.id}">${f.name}</option>`)}</select></div>
      <div class="field"><label for="nc">Course</label><select id="nc" name="courseId" data-num><option value="">No course</option>${courses.map(c => html`<option value="${c.id}">${c.title}</option>`)}</select></div></div></form>`,
      actions: html`<button class="btn secondary" data-close>Cancel</button><button class="btn" id="nSave">Create</button>` });
    const f = $('#nf', dlg.el);
    const save = () => busy($('#nSave', dlg.el), async () => { try { const n = await api.post('/notebooks', formValues(f)); dlg.close(); go(`#/notebooks/${n.id}`); } catch (err) { showErrors(f, err); } });
    $('#nSave', dlg.el).addEventListener('click', save); f.addEventListener('submit', (e) => { e.preventDefault(); save(); });
  };
  const folderDialog = (folder) => {
    const dlg = openDialog({ title: folder ? 'Rename folder' : 'New folder', body: html`<form id="ff" novalidate><div class="alert error form-error" hidden></div><div class="field"><label for="fn">Folder name</label><input id="fn" name="name" maxlength="80" value="${folder?.name || ''}" required></div></form>`,
      actions: html`<button class="btn secondary" data-close>Cancel</button><button class="btn" id="fSave">Save</button>` });
    const f = $('#ff', dlg.el);
    const save = () => busy($('#fSave', dlg.el), async () => {
      try {
        if (folder) { const r = await api.patch(`/notebook-folders/${folder.id}`, formValues(f)); folder.name = r.name; }
        else data.folders.push(await api.post('/notebook-folders', formValues(f)));
        dlg.close(); draw();
      } catch (err) { showErrors(f, err); }
    });
    $('#fSave', dlg.el).addEventListener('click', save); f.addEventListener('submit', (e) => { e.preventDefault(); save(); });
  };

  main.addEventListener('click', async (e) => {
    const t = e.target;
    if (t.id === 'newNb') nbDialog();
    if (t.id === 'newFolder') folderDialog(null);
    if (t.dataset.renameFolder) folderDialog(data.folders.find(f => String(f.id) === t.dataset.renameFolder));
    if (t.dataset.delFolder && await confirmDialog('Delete this folder? Its notebooks are kept and moved out of the folder.', { danger: true, confirmLabel: 'Delete folder' })) {
      try { await api.del(`/notebook-folders/${t.dataset.delFolder}`); data = await api.get('/notebooks'); draw(); } catch (err) { toastError(err); }
    }
  });
  main.addEventListener('submit', async (e) => {
    if (e.target.id !== 'searchNotes') return;
    e.preventDefault();
    const q = $('#ns', main).value.trim();
    if (q.length < 2) return;
    try {
      const r = await api.get(`/search?q=${encodeURIComponent(q)}`);
      render($('#searchOut', main), r.notes.length ? html`<ul class="list-plain mt">${r.notes.map(n => html`<li><a href="#/notebooks/${n.notebookId}?page=${n.pageId}">${n.title}</a> <span class="muted small">in ${n.notebookTitle}</span><div class="small muted">${n.snippet}</div></li>`)}</ul>` : html`<p class="muted mt mb0">No notes contain "${q}".</p>`);
    } catch (err) { toastError(err); }
  });
}

export async function notebook({ main, params, query }) {
  const nbId = Number(params.id);
  let nb, courses, page = null, topics = [], courseMaterials = [];
  let mode = 'write'; let saveTimer = null; let saving = false; let dirty = false; let lastError = null;
  try { [nb, courses] = await Promise.all([api.get(`/notebooks/${nbId}`), api.get('/courses')]); } catch (e) { render(main, errorBox(e)); return; }
  const draftKey = (pid) => `qm_page_draft_${pid}`;

  const loadCourseData = async () => {
    topics = []; courseMaterials = [];
    if (!nb.courseId) return;
    try { const [c, m] = await Promise.all([api.get(`/courses/${nb.courseId}`), api.get(`/courses/${nb.courseId}/materials`)]); topics = c.topics; courseMaterials = m; } catch { /* course may have been deleted */ }
  };

  const openPage = async (pid) => {
    if (dirty) await saveNow();
    try { page = await api.get(`/pages/${pid}`); } catch (e) { toastError(e); return; }
    // Recover a local draft that never reached the server (e.g. the browser closed while offline).
    try {
      const d = JSON.parse(localStorage.getItem(draftKey(pid)) || 'null');
      if (d && d.baseVersion === page.version && (d.content !== page.content || d.title !== page.title)) {
        if (await confirmDialog('This page has unsaved changes from a previous session on this device. Restore them?', { title: 'Restore unsaved changes', confirmLabel: 'Restore' })) {
          page.content = d.content; page.title = d.title; dirty = true;
        } else localStorage.removeItem(draftKey(pid));
      }
    } catch { /* ignore */ }
    drawEditor();
    if (dirty) scheduleSave();
  };

  const status = () => {
    const el = $('#saveStatus', main); if (!el) return;
    el.className = 'small ' + (lastError ? 'save-state error' : 'muted');
    el.textContent = lastError ? lastError : saving ? 'Saving…' : dirty ? 'Unsaved changes' : page ? `Saved · version ${page.version}` : '';
  };

  const drawShell = () => {
    render(main, html`<div class="container">
      <div class="breadcrumb"><a href="#/notebooks">Notebooks</a></div>
      <div class="page-head"><div><h1>${nb.title}</h1><p>${nb.courseId ? html`Course: ${courses.find(c => c.id === nb.courseId)?.title || ''}` : 'Not linked to a course'}</p></div>
        <div class="row"><button class="btn secondary" id="nbSettings">Notebook settings</button><button class="btn danger" id="nbDelete">Delete notebook</button></div></div>
      <div class="nb-layout">
        <aside class="card"><div class="card-head"><h3>Pages</h3><button class="btn small" id="addPage">Add</button></div>
          <nav class="page-list" id="pageList"></nav>
          ${nb.deletedPages.length ? html`<details class="mt small"><summary>Recently deleted</summary><ul class="list-plain">${nb.deletedPages.map(p => html`<li class="row between"><span>${p.title}</span><button class="link-btn" data-restore="${p.id}">Restore</button></li>`)}</ul></details>` : ''}
        </aside>
        <section class="card" id="editor"></section>
      </div></div>`);
    drawPageList();
  };
  const drawPageList = () => render($('#pageList', main), nb.pages.map(p => html`<a href="#/notebooks/${nbId}?page=${p.id}" data-page="${p.id}" class="${page?.id === p.id ? 'active' : ''}">${p.title}</a>`));

  const drawEditor = () => {
    const box = $('#editor', main);
    if (!page) { render(box, empty('No page selected', 'Add a page to start writing.')); return; }
    render(box, html`
      <div class="row between"><label class="sr-only" for="pTitle">Page title</label><input id="pTitle" type="text" maxlength="200" value="${page.title}" class="page-title-input">
        <span id="saveStatus" class="small muted nowrap"></span></div>
      <div class="row between mt">
        <div class="seg" role="group" aria-label="Editor mode"><button data-mode="write" class="${mode === 'write' ? 'active' : ''}">Write</button><button data-mode="preview" class="${mode === 'preview' ? 'active' : ''}">Preview</button></div>
        <div class="row small">${topics.length ? html`<label class="mb0" for="pTopic">Topic</label><select id="pTopic"><option value="">None</option>${topics.map(t => html`<option value="${t.id}" ${t.id === page.topicId ? 'selected' : ''}>${t.title}</option>`)}</select>` : ''}
          <button class="link-btn" id="history">History</button> · <button class="link-btn danger" id="delPage">Delete page</button></div>
      </div>
      <div class="mt">${mode === 'write' ? html`
        <div class="toolbar" role="toolbar" aria-label="Formatting">
          <button data-md="h">Heading</button><button data-md="b">Bold</button><button data-md="i">Italic</button><button data-md="ul">List</button><button data-md="ol">Numbered</button>
          <button data-md="code">Code</button><button data-md="math">Math</button><button id="imgBtn">Image</button><input type="file" id="imgFile" accept="image/png,image/jpeg,image/gif,image/webp" hidden>
        </div>
        <label class="sr-only" for="pContent">Page content</label><textarea id="pContent" class="editor" spellcheck="true">${page.content}</textarea>
        <p class="small muted">Formatting: # heading, **bold**, *italic*, - list, 1. numbered list, \`code\`, \`\`\` code block, $E = mc^{2}$ for maths (^ superscript, _ subscript).</p>`
        : html`<div class="preview prose">${page.content.trim() ? markdown(page.content) : html`<p class="muted">Nothing written yet.</p>`}</div>`}</div>
      <div class="mt"><h3>Attached materials</h3>
        ${page.materials.length ? html`<ul class="list-plain">${page.materials.map(m => html`<li class="row between"><a href="#/materials/${m.id}">${m.title}</a><button class="link-btn danger" data-detach="${m.id}">Remove</button></li>`)}</ul>` : html`<p class="small muted">None.</p>`}
        ${nb.courseId ? (courseMaterials.length ? html`<div class="row"><label class="sr-only" for="attachSel">Material</label><select id="attachSel">${courseMaterials.filter(m => !page.materials.some(x => x.id === m.id)).map(m => html`<option value="${m.id}">${m.title}</option>`)}</select><button class="btn secondary small" id="attach">Attach</button></div>` : html`<p class="small muted">The linked course has no materials yet.</p>`)
          : html`<p class="small muted">Link this notebook to a course (Notebook settings) to attach its materials.</p>`}
      </div>`);
    drawPageList(); status();
  };

  const collect = () => {
    const t = $('#pTitle', main); const c = $('#pContent', main);
    if (t) page.title = t.value.trim() || 'Untitled';
    if (c) page.content = c.value;
  };

  const keepDraft = () => { try { localStorage.setItem(draftKey(page.id), JSON.stringify({ baseVersion: page.version, title: page.title, content: page.content })); } catch { /* storage unavailable */ } };
  const scheduleSave = () => { dirty = true; keepDraft(); status(); clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 1200); };

  async function saveNow() {
    clearTimeout(saveTimer);
    if (!page || !dirty) return;
    if (saving) { saveTimer = setTimeout(saveNow, 500); return; }
    saving = true; lastError = null; status();
    const snapshot = { title: page.title, content: page.content };
    try {
      const r = await api.put(`/pages/${page.id}`, { ...snapshot, baseVersion: page.version });
      page.version = r.version;
      if (page.title === snapshot.title && page.content === snapshot.content) { dirty = false; localStorage.removeItem(draftKey(page.id)); }
      const item = nb.pages.find(p => p.id === page.id); if (item && item.title !== snapshot.title) { item.title = snapshot.title; drawPageList(); }
    } catch (e) {
      if (e.code === 'version_conflict') { saving = false; resolveConflict(e.details.current); return; }
      lastError = e.status === 0 ? 'Offline – changes are kept on this device and will be saved when you are back online' : `Not saved: ${e.message}`;
      if (e.status === 0 || e.status >= 500) saveTimer = setTimeout(saveNow, 5000);
    } finally { saving = false; status(); }
    if (dirty && !saveTimer) scheduleSave();
  }

  const resolveConflict = (current) => {
    const dlg = openDialog({ title: 'This page changed somewhere else', wide: true,
      body: html`<p>Another tab or device saved a newer version (version ${current.version}) while you were editing. Choose which text to keep. The other one stays available in the page history.</p>
        <div class="grid grid-2"><div><h3>Your text</h3><div class="answer-box">${page.content.slice(0, 3000)}</div></div><div><h3>Saved version</h3><div class="answer-box">${current.content.slice(0, 3000)}</div></div></div>`,
      actions: html`<button class="btn secondary" id="keepTheirs">Use the saved version</button><button class="btn" id="keepMine">Keep my text</button>` });
    $('#keepMine', dlg.el).addEventListener('click', () => { page.version = current.version; dlg.close(); dirty = true; saveNow(); });
    $('#keepTheirs', dlg.el).addEventListener('click', () => { Object.assign(page, { title: current.title, content: current.content, version: current.version }); dirty = false; localStorage.removeItem(draftKey(page.id)); dlg.close(); drawEditor(); });
  };

  const wrap = (before, after = before, placeholder = 'text') => {
    const ta = $('#pContent', main); if (!ta) return;
    const s = ta.selectionStart, e = ta.selectionEnd;
    const sel = ta.value.slice(s, e) || placeholder;
    ta.setRangeText(before + sel + after, s, e, 'select');
    ta.focus(); collect(); scheduleSave();
  };
  const linePrefix = (prefix) => {
    const ta = $('#pContent', main); if (!ta) return;
    const s = ta.value.lastIndexOf('\n', ta.selectionStart - 1) + 1;
    ta.setRangeText(prefix, s, s, 'end'); ta.focus(); collect(); scheduleSave();
  };

  drawShell();
  await loadCourseData();
  const first = Number(query.get('page')) || nb.pages[0]?.id;
  if (first) await openPage(first); else drawEditor();

  main.addEventListener('input', (e) => { if (e.target.id === 'pContent' || e.target.id === 'pTitle') { collect(); scheduleSave(); } });
  main.addEventListener('change', async (e) => {
    if (e.target.id === 'pTopic') { try { const r = await api.put(`/pages/${page.id}`, { topicId: e.target.value ? Number(e.target.value) : null, baseVersion: page.version }); page.version = r.version; page.topicId = Number(e.target.value) || null; status(); } catch (err) { toastError(err); } }
    if (e.target.id === 'imgFile' && e.target.files[0]) {
      try { const r = await upload('/images', e.target.files[0]); wrap(`![${e.target.files[0].name.replace(/[[\]()]/g, '')}](${r.url})`, '', ''); }
      catch (err) { toastError(err); }
      e.target.value = '';
    }
  });
  main.addEventListener('click', async (e) => {
    const t = e.target;
    const pl = t.closest('[data-page]');
    if (pl) { e.preventDefault(); history.replaceState(null, '', `#/notebooks/${nbId}?page=${pl.dataset.page}`); openPage(Number(pl.dataset.page)); return; }
    const md = t.dataset.md;
    if (md === 'h') linePrefix('## ');
    if (md === 'b') wrap('**');
    if (md === 'i') wrap('*');
    if (md === 'ul') linePrefix('- ');
    if (md === 'ol') linePrefix('1. ');
    if (md === 'code') wrap('`');
    if (md === 'math') wrap('$', '$', 'x^{2}');
    if (t.id === 'imgBtn') $('#imgFile', main).click();
    if (t.dataset.mode) { collect(); mode = t.dataset.mode; drawEditor(); }
    if (t.id === 'addPage') {
      try { await saveNow(); const p = await api.post(`/notebooks/${nbId}/pages`, {}); nb.pages.push({ id: p.id, title: p.title, version: p.version }); openPage(p.id); } catch (err) { toastError(err); }
    }
    if (t.id === 'delPage' && await confirmDialog('Delete this page? You can restore it from "Recently deleted".', { danger: true, confirmLabel: 'Delete page' })) {
      try { await api.del(`/pages/${page.id}`); dirty = false; nb = await api.get(`/notebooks/${nbId}`); page = null; drawShell(); if (nb.pages[0]) openPage(nb.pages[0].id); else drawEditor(); } catch (err) { toastError(err); }
    }
    if (t.dataset.restore) { try { const p = await api.post(`/pages/${t.dataset.restore}/restore`); nb = await api.get(`/notebooks/${nbId}`); drawShell(); openPage(p.id); toast('Page restored.', 'success'); } catch (err) { toastError(err); } }
    if (t.id === 'attach') { try { page = await api.post(`/pages/${page.id}/materials`, { materialId: Number($('#attachSel', main).value) }); drawEditor(); } catch (err) { toastError(err); } }
    if (t.dataset.detach) { try { page = await api.del(`/pages/${page.id}/materials/${t.dataset.detach}`); drawEditor(); } catch (err) { toastError(err); } }
    if (t.id === 'history') showHistory();
    if (t.id === 'nbSettings') settingsDialog();
    if (t.id === 'nbDelete' && await confirmDialog(`Delete "${nb.title}" and all its pages? This cannot be undone.`, { danger: true, confirmLabel: 'Delete notebook' })) {
      try { dirty = false; await api.del(`/notebooks/${nbId}`); toast('Notebook deleted.'); go('#/notebooks'); } catch (err) { toastError(err); }
    }
  });

  const showHistory = async () => {
    await saveNow();
    let versions; try { versions = await api.get(`/pages/${page.id}/versions`); } catch (e) { toastError(e); return; }
    const dlg = openDialog({ title: 'Page history', wide: true, body: html`<div class="split"><ul class="list-plain">${versions.map(v => html`<li><button class="link-btn" data-v="${v.id}">Version ${v.version}</button><div class="small muted">${fmtDate(v.createdAt, true)}</div></li>`)}</ul><div id="vOut" class="muted">Choose a version to preview it.</div></div>` });
    dlg.el.addEventListener('click', async (e) => {
      const id = e.target.dataset?.v; if (!id) return;
      try {
        const v = await api.get(`/pages/${page.id}/versions/${id}`);
        render($('#vOut', dlg.el), html`<h3>${v.title}</h3><div class="preview prose">${markdown(v.content)}</div><div class="form-actions"><button class="btn" id="restoreV">Restore this version</button></div>`);
        $('#restoreV', dlg.el).addEventListener('click', () => { page.title = v.title; page.content = v.content; dlg.close(); drawEditor(); scheduleSave(); toast('Version restored. Saving…'); });
      } catch (err) { toastError(err); }
    });
  };

  const settingsDialog = () => {
    const dlg = openDialog({ title: 'Notebook settings', body: html`<form id="sf" novalidate><div class="alert error form-error" hidden></div>
      <div class="field"><label for="st">Title</label><input id="st" name="title" maxlength="120" value="${nb.title}"></div>
      <div class="field"><label for="sc">Course</label><select id="sc" name="courseId"><option value="">No course</option>${courses.map(c => html`<option value="${c.id}" ${c.id === nb.courseId ? 'selected' : ''}>${c.title}</option>`)}</select></div></form>`,
      actions: html`<button class="btn secondary" data-close>Cancel</button><button class="btn" id="sSave">Save</button>` });
    const f = $('#sf', dlg.el);
    $('#sSave', dlg.el).addEventListener('click', (e) => busy(e.target, async () => {
      const v = formValues(f);
      try {
        const r = await api.patch(`/notebooks/${nbId}`, { title: v.title, courseId: v.courseId ? Number(v.courseId) : null });
        nb = r; dlg.close(); await loadCourseData(); drawShell(); drawEditor();
      } catch (err) { showErrors(f, err); }
    }));
  };

  const beforeUnload = (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
  window.addEventListener('beforeunload', beforeUnload);
  const onOnline = () => { if (dirty) saveNow(); };
  window.addEventListener('online', onOnline);
  return () => { window.removeEventListener('beforeunload', beforeUnload); window.removeEventListener('online', onOnline); if (dirty) saveNow(); };
}
