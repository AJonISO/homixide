'use strict';
// Notebooks: folders -> notebooks -> pages. Pages autosave with optimistic concurrency
// (a version number), and every save keeps a version in history so edits can be recovered.
const db = require('../db');
const courses = require('./courses');
const { now } = require('../util');
const { notFound, conflict, badRequest } = require('../http/errors');

const MAX_VERSIONS = 30;
const VERSION_INTERVAL_MS = 5 * 60000; // autosaves within 5 minutes update the latest history entry

function ownNotebook(userId, id) {
  const n = db.get('SELECT * FROM notebooks WHERE id = ? AND user_id = ?', id, userId);
  if (!n) throw notFound('Notebook');
  return n;
}
function ownPage(userId, pageId) {
  const p = db.get('SELECT p.*, n.user_id FROM notebook_pages p JOIN notebooks n ON n.id = p.notebook_id WHERE p.id = ? AND n.user_id = ? AND p.deleted_at IS NULL', pageId, userId);
  if (!p) throw notFound('Page');
  return p;
}
function ownFolder(userId, id) {
  const f = db.get('SELECT * FROM notebook_folders WHERE id = ? AND user_id = ?', id, userId);
  if (!f) throw notFound('Folder');
  return f;
}

const shapeNb = (n) => ({ id: n.id, title: n.title, folderId: n.folder_id, courseId: n.course_id, createdAt: n.created_at, updatedAt: n.updated_at, pageCount: n.page_count ?? undefined, courseTitle: n.course_title ?? undefined });
const shapePage = (p) => ({ id: p.id, notebookId: p.notebook_id, title: p.title, content: p.content, topicId: p.topic_id, version: p.version, createdAt: p.created_at, updatedAt: p.updated_at });

function overview(userId) {
  const folders = db.all('SELECT id, name FROM notebook_folders WHERE user_id = ? ORDER BY name COLLATE NOCASE', userId);
  const notebooks = db.all(`SELECT n.*, c.title AS course_title, (SELECT COUNT(*) FROM notebook_pages p WHERE p.notebook_id = n.id AND p.deleted_at IS NULL) AS page_count
    FROM notebooks n LEFT JOIN courses c ON c.id = n.course_id WHERE n.user_id = ? ORDER BY n.updated_at DESC`, userId).map(shapeNb);
  return { folders, notebooks };
}

function createFolder(userId, name) {
  try { return { id: Number(db.run('INSERT INTO notebook_folders (user_id, name, created_at) VALUES (?, ?, ?)', userId, name, now()).lastInsertRowid), name }; }
  catch (e) { if (/UNIQUE/.test(e.message)) throw conflict('You already have a folder with that name.'); throw e; }
}
function renameFolder(userId, id, name) {
  ownFolder(userId, id);
  try { db.run('UPDATE notebook_folders SET name = ? WHERE id = ?', name, id); } catch (e) { if (/UNIQUE/.test(e.message)) throw conflict('You already have a folder with that name.'); throw e; }
  return { id, name };
}
function deleteFolder(userId, id) { ownFolder(userId, id); db.run('DELETE FROM notebook_folders WHERE id = ?', id); } // notebooks move to "No folder"

function createNotebook(userId, { title, folderId, courseId }) {
  if (folderId) ownFolder(userId, folderId);
  if (courseId) courses.ownCourse(userId, courseId);
  const t = now();
  return db.tx(() => {
    const id = Number(db.run('INSERT INTO notebooks (user_id, folder_id, course_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', userId, folderId || null, courseId || null, title, t, t).lastInsertRowid);
    db.run('INSERT INTO notebook_pages (notebook_id, title, content, position, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)', id, 'Page 1', '', t, t);
    return getNotebook(userId, id);
  });
}

function getNotebook(userId, id) {
  const n = ownNotebook(userId, id);
  const pages = db.all('SELECT id, title, topic_id, version, updated_at, position FROM notebook_pages WHERE notebook_id = ? AND deleted_at IS NULL ORDER BY position, id', id)
    .map(p => ({ id: p.id, title: p.title, topicId: p.topic_id, version: p.version, updatedAt: p.updated_at }));
  const deleted = db.all('SELECT id, title, deleted_at FROM notebook_pages WHERE notebook_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 20', id).map(p => ({ id: p.id, title: p.title, deletedAt: p.deleted_at }));
  return { ...shapeNb(n), pages, deletedPages: deleted };
}

function updateNotebook(userId, id, { title, folderId, courseId }) {
  const n = ownNotebook(userId, id);
  if (folderId) ownFolder(userId, folderId);
  if (courseId) courses.ownCourse(userId, courseId);
  db.run('UPDATE notebooks SET title = ?, folder_id = ?, course_id = ?, updated_at = ? WHERE id = ?', title ?? n.title, folderId === undefined ? n.folder_id : folderId, courseId === undefined ? n.course_id : courseId, now(), id);
  return getNotebook(userId, id);
}
function deleteNotebook(userId, id) { ownNotebook(userId, id); db.run('DELETE FROM notebooks WHERE id = ?', id); }

function createPage(userId, notebookId, title) {
  ownNotebook(userId, notebookId);
  const pos = db.get('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM notebook_pages WHERE notebook_id = ?', notebookId).p;
  const t = now();
  const id = Number(db.run('INSERT INTO notebook_pages (notebook_id, title, content, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', notebookId, title || `Page ${pos + 1}`, '', pos, t, t).lastInsertRowid);
  db.run('UPDATE notebooks SET updated_at = ? WHERE id = ?', t, notebookId);
  return getPage(userId, id);
}

function getPage(userId, pageId) {
  const p = ownPage(userId, pageId);
  const attached = db.all('SELECT m.id, m.title, m.file_type FROM page_materials pm JOIN materials m ON m.id = pm.material_id WHERE pm.page_id = ? AND m.deleted_at IS NULL', pageId)
    .map(m => ({ id: m.id, title: m.title, fileType: m.file_type }));
  const nb = db.get('SELECT course_id FROM notebooks WHERE id = ?', p.notebook_id);
  return { ...shapePage(p), materials: attached, courseId: nb.course_id };
}

// Saves a page if the client's base version matches; otherwise reports a conflict with the current text.
function savePage(userId, pageId, { title, content, topicId, baseVersion }) {
  return db.tx(() => {
    const p = ownPage(userId, pageId);
    if (baseVersion !== undefined && baseVersion !== p.version) {
      const e = conflict('This page was changed somewhere else (another tab or device). Your text was kept; choose which version to keep.', 'version_conflict');
      e.details = { current: shapePage(p) };
      throw e;
    }
    if (topicId) {
      const nb = db.get('SELECT course_id FROM notebooks WHERE id = ?', p.notebook_id);
      if (!nb.course_id) throw badRequest('Link the notebook to a course before choosing a topic.');
      courses.ownTopic(userId, nb.course_id, topicId);
    }
    const newTitle = title ?? p.title; const newContent = content ?? p.content;
    const t = now();
    const version = p.version + 1;
    db.run('UPDATE notebook_pages SET title = ?, content = ?, topic_id = ?, version = ?, updated_at = ? WHERE id = ?', newTitle, newContent, topicId === undefined ? p.topic_id : topicId, version, t, pageId);
    db.run('UPDATE notebooks SET updated_at = ? WHERE id = ?', t, p.notebook_id);
    const last = db.get('SELECT id, created_at FROM page_versions WHERE page_id = ? ORDER BY version DESC LIMIT 1', pageId);
    if (last && Date.now() - Date.parse(last.created_at) < VERSION_INTERVAL_MS) {
      db.run('UPDATE page_versions SET title = ?, content = ?, version = ? WHERE id = ?', newTitle, newContent, version, last.id);
    } else {
      db.run('INSERT INTO page_versions (page_id, version, title, content, created_at) VALUES (?, ?, ?, ?, ?)', pageId, version, newTitle, newContent, t);
      db.run(`DELETE FROM page_versions WHERE page_id = ? AND id NOT IN (SELECT id FROM page_versions WHERE page_id = ? ORDER BY version DESC LIMIT ${MAX_VERSIONS})`, pageId, pageId);
    }
    return { version, updatedAt: t };
  });
}

function versions(userId, pageId) {
  ownPage(userId, pageId);
  return db.all('SELECT id, version, title, created_at, length(content) AS size FROM page_versions WHERE page_id = ? ORDER BY version DESC', pageId)
    .map(v => ({ id: v.id, version: v.version, title: v.title, createdAt: v.created_at, size: v.size }));
}
function versionContent(userId, pageId, versionId) {
  ownPage(userId, pageId);
  const v = db.get('SELECT * FROM page_versions WHERE id = ? AND page_id = ?', versionId, pageId);
  if (!v) throw notFound('Version');
  return { id: v.id, version: v.version, title: v.title, content: v.content, createdAt: v.created_at };
}

function deletePage(userId, pageId) { ownPage(userId, pageId); db.run('UPDATE notebook_pages SET deleted_at = ? WHERE id = ?', now(), pageId); }
function restorePage(userId, pageId) {
  const p = db.get('SELECT p.id FROM notebook_pages p JOIN notebooks n ON n.id = p.notebook_id WHERE p.id = ? AND n.user_id = ? AND p.deleted_at IS NOT NULL', pageId, userId);
  if (!p) throw notFound('Page');
  db.run('UPDATE notebook_pages SET deleted_at = NULL WHERE id = ?', pageId);
  return getPage(userId, pageId);
}

function attachMaterial(userId, pageId, materialId, materialsSvc) {
  ownPage(userId, pageId); materialsSvc.ownMaterial(userId, materialId);
  db.run('INSERT OR IGNORE INTO page_materials (page_id, material_id) VALUES (?, ?)', pageId, materialId);
  return getPage(userId, pageId);
}
function detachMaterial(userId, pageId, materialId) { ownPage(userId, pageId); db.run('DELETE FROM page_materials WHERE page_id = ? AND material_id = ?', pageId, materialId); return getPage(userId, pageId); }

function search(userId, q) {
  const like = `%${q.replace(/[\\%_]/g, c => '\\' + c)}%`;
  return db.all(`SELECT p.id, p.title, p.notebook_id, n.title AS notebook_title, substr(p.content, 1, 4000) AS content FROM notebook_pages p JOIN notebooks n ON n.id = p.notebook_id
    WHERE n.user_id = ? AND p.deleted_at IS NULL AND (p.title LIKE ? ESCAPE '\\' OR p.content LIKE ? ESCAPE '\\') ORDER BY p.updated_at DESC LIMIT 30`, userId, like, like)
    .map(r => {
      const i = r.content.toLowerCase().indexOf(q.toLowerCase());
      const snippet = i >= 0 ? r.content.slice(Math.max(0, i - 60), i + 120) : r.content.slice(0, 160);
      return { pageId: r.id, title: r.title, notebookId: r.notebook_id, notebookTitle: r.notebook_title, snippet };
    });
}

module.exports = { overview, createFolder, renameFolder, deleteFolder, createNotebook, getNotebook, updateNotebook, deleteNotebook, createPage, getPage, savePage, versions, versionContent, deletePage, restorePage, attachMaterial, detachMaterial, search };
