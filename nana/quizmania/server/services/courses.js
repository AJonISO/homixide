'use strict';
// Courses and topics. Every query is scoped by user_id so a student can only reach their own data.
const db = require('../db');
const { now } = require('../util');
const { notFound, conflict } = require('../http/errors');

function ownCourse(userId, courseId) {
  const c = db.get('SELECT * FROM courses WHERE id = ? AND user_id = ?', courseId, userId);
  if (!c) throw notFound('Course');
  return c;
}

function shape(c) {
  return { id: c.id, title: c.title, code: c.code, description: c.description, semester: c.semester, createdAt: c.created_at, updatedAt: c.updated_at };
}

function list(userId) {
  const rows = db.all(`
    SELECT c.*,
      (SELECT COUNT(*) FROM materials m WHERE m.course_id = c.id AND m.deleted_at IS NULL) AS material_count,
      (SELECT COUNT(*) FROM topics t WHERE t.course_id = c.id) AS topic_count,
      (SELECT COUNT(*) FROM exams e WHERE e.course_id = c.id) AS exam_count,
      (SELECT ROUND(AVG(a.score * 100.0 / a.max_score)) FROM attempts a JOIN exams e ON e.id = a.exam_id
         WHERE e.course_id = c.id AND a.user_id = c.user_id AND a.status = 'submitted' AND a.max_score > 0) AS avg_percent
    FROM courses c WHERE c.user_id = ? ORDER BY c.semester DESC, c.title COLLATE NOCASE`, userId);
  return rows.map(r => ({ ...shape(r), materialCount: r.material_count, topicCount: r.topic_count, examCount: r.exam_count, averagePercent: r.avg_percent }));
}

function get(userId, courseId) {
  const c = ownCourse(userId, courseId);
  const topics = db.all('SELECT id, title, position FROM topics WHERE course_id = ? ORDER BY position, id', courseId);
  return { ...shape(c), topics };
}

function create(userId, data) {
  const t = now();
  const r = db.run('INSERT INTO courses (user_id, title, code, description, semester, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    userId, data.title, data.code ?? '', data.description ?? '', data.semester ?? '', t, t);
  return get(userId, Number(r.lastInsertRowid));
}

function update(userId, courseId, data) {
  const c = ownCourse(userId, courseId);
  db.run('UPDATE courses SET title = ?, code = ?, description = ?, semester = ?, updated_at = ? WHERE id = ?',
    data.title ?? c.title, data.code ?? c.code, data.description ?? c.description, data.semester ?? c.semester, now(), courseId);
  return get(userId, courseId);
}

function remove(userId, courseId, storage) {
  ownCourse(userId, courseId);
  // Collect stored files first; delete rows in one transaction, then the files.
  const keys = db.all('SELECT f.storage_key, f.id FROM materials m JOIN files f ON f.id = m.file_id WHERE m.course_id = ?', courseId);
  db.tx(() => {
    db.run('DELETE FROM courses WHERE id = ? AND user_id = ?', courseId, userId);
    for (const k of keys) db.run('DELETE FROM files WHERE id = ?', k.id);
  });
  for (const k of keys) storage.remove(k.storage_key);
}

function ownTopic(userId, courseId, topicId) {
  ownCourse(userId, courseId);
  const t = db.get('SELECT * FROM topics WHERE id = ? AND course_id = ?', topicId, courseId);
  if (!t) throw notFound('Topic');
  return t;
}

function addTopic(userId, courseId, title) {
  ownCourse(userId, courseId);
  const pos = db.get('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM topics WHERE course_id = ?', courseId).p;
  try {
    const r = db.run('INSERT INTO topics (course_id, title, position, created_at) VALUES (?, ?, ?, ?)', courseId, title, pos, now());
    return { id: Number(r.lastInsertRowid), title, position: pos };
  } catch (e) {
    if (/UNIQUE/.test(e.message)) throw conflict('This course already has a topic with that name.');
    throw e;
  }
}

function renameTopic(userId, courseId, topicId, title) {
  ownTopic(userId, courseId, topicId);
  try { db.run('UPDATE topics SET title = ? WHERE id = ?', title, topicId); }
  catch (e) { if (/UNIQUE/.test(e.message)) throw conflict('This course already has a topic with that name.'); throw e; }
  return { id: topicId, title };
}

function removeTopic(userId, courseId, topicId) {
  ownTopic(userId, courseId, topicId);
  db.run('DELETE FROM topics WHERE id = ?', topicId);
}

module.exports = { ownCourse, ownTopic, list, get, create, update, remove, addTopic, renameTopic, removeTopic };
