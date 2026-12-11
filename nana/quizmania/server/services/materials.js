'use strict';
// Upload pipeline: validate -> store original -> queue -> extract -> chunk -> identify items.
// Uploads are never silently discarded: every failure is recorded on the material with a reason.
const db = require('../db');
const config = require('../config');
const storage = require('./storage');
const jobs = require('./jobs');
const courses = require('./courses');
const { extractUnits, chunkUnits, identifyItems } = require('./extract');
const { now, sha256 } = require('../util');
const { badRequest, notFound, conflict, AppError } = require('../http/errors');
const { activity } = require('./audit');

const MATERIAL_TYPES = new Set(['pdf', 'docx', 'pptx', 'txt', 'png', 'jpg', 'gif', 'webp', 'mp3', 'wav', 'm4a', 'mp4', 'webm']);
const TEXT_TYPES = new Set(['pdf', 'docx', 'pptx', 'txt']);

function shape(m) {
  return {
    id: m.id, courseId: m.course_id, topicId: m.topic_id, title: m.title, fileType: m.file_type, status: m.status,
    statusDetail: m.status_detail, pageCount: m.page_count, charCount: m.char_count, createdAt: m.created_at,
    processedAt: m.processed_at, size: m.size ?? undefined, originalName: m.original_name ?? undefined,
  };
}

function ownMaterial(userId, id) {
  const m = db.get('SELECT m.*, f.size, f.original_name, f.storage_key, f.mime FROM materials m JOIN files f ON f.id = m.file_id WHERE m.id = ? AND m.user_id = ? AND m.deleted_at IS NULL', id, userId);
  if (!m) throw notFound('Material');
  return m;
}

function upload(userId, { courseId, topicId, filename, buffer }) {
  courses.ownCourse(userId, courseId);
  if (topicId) courses.ownTopic(userId, courseId, topicId);
  if (!buffer.length) throw badRequest('The file is empty.');
  if (buffer.length > config.maxUploadBytes) throw new AppError(413, 'too_large', `Files can be at most ${Math.round(config.maxUploadBytes / 1048576)} MB.`);
  const safeName = String(filename || 'upload').replace(/[\\/\0\r\n]/g, '_').slice(0, 200) || 'upload';
  const type = storage.sniff(buffer, safeName);
  if (!type || !MATERIAL_TYPES.has(type)) throw new AppError(415, 'unsupported_file', 'This file type is not supported. Upload PDF, PowerPoint (.pptx), Word (.docx), text, image, audio or video files.');
  const hash = sha256(buffer);
  const dup = db.get('SELECT id, title FROM materials WHERE user_id = ? AND course_id = ? AND sha256 = ? AND deleted_at IS NULL', userId, courseId, hash);
  if (dup) throw conflict(`This file is already in the course as "${dup.title}".`, 'duplicate_file');

  const key = storage.put(buffer);
  let materialId;
  try {
    materialId = db.tx(() => {
      const t = now();
      const f = db.run('INSERT INTO files (user_id, storage_key, original_name, mime, size, sha256, kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        userId, key, safeName, storage.TYPES[type].mime, buffer.length, hash, 'material', t);
      const title = safeName.replace(/\.[^.]+$/, '').slice(0, 200) || 'Untitled';
      const m = db.run('INSERT INTO materials (user_id, course_id, topic_id, file_id, title, file_type, status, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        userId, courseId, topicId || null, Number(f.lastInsertRowid), title, type, 'uploaded', hash, t);
      return Number(m.lastInsertRowid);
    });
  } catch (e) {
    storage.remove(key); // keep storage consistent with the database
    if (/UNIQUE/.test(e.message)) throw conflict('This file is already in the course.', 'duplicate_file');
    throw e;
  }
  queueProcessing(materialId);
  activity(userId, `Uploaded ${safeName}`, `#/courses/${courseId}`);
  return shape(ownMaterial(userId, materialId));
}

function queueProcessing(materialId) {
  db.run("UPDATE materials SET status = 'queued', status_detail = '' WHERE id = ?", materialId);
  jobs.enqueue('process_material', { materialId }, { idempotencyKey: `process_material:${materialId}:${Date.now()}`, maxAttempts: 3 });
}

async function processMaterial({ materialId }) {
  const m = db.get('SELECT m.*, f.storage_key FROM materials m JOIN files f ON f.id = m.file_id WHERE m.id = ?', materialId);
  if (!m || m.deleted_at) return; // deleted while queued
  db.run("UPDATE materials SET status = 'processing', status_detail = '' WHERE id = ?", materialId);
  if (!storage.exists(m.storage_key)) throw new jobs.PermanentError('The stored file is missing.');
  const buf = storage.read(m.storage_key);
  if (sha256(buf) !== m.sha256) throw new jobs.PermanentError('The stored file failed its integrity check.');

  if (!TEXT_TYPES.has(m.file_type)) {
    db.run("UPDATE materials SET status = 'completed', status_detail = ?, processed_at = ? WHERE id = ?",
      'Stored. Text is not extracted from images, audio or video, so this file is not used for questions or the assistant.', now(), materialId);
    return;
  }
  let units;
  try { units = extractUnits(m.file_type, buf); }
  catch (e) { throw new jobs.PermanentError(e.message || 'The file could not be read.'); }
  const chunks = chunkUnits(units || []);
  const chars = chunks.reduce((a, c) => a + c.text.length, 0);
  const items = identifyItems(chunks);
  db.tx(() => {
    db.run('DELETE FROM material_chunks WHERE material_id = ?', materialId);
    db.run('DELETE FROM content_items WHERE material_id = ?', materialId);
    const ids = chunks.map((c, i) => Number(db.run('INSERT INTO material_chunks (material_id, seq, location, heading, text) VALUES (?, ?, ?, ?, ?)', materialId, i, c.location, c.heading.slice(0, 300), c.text).lastInsertRowid));
    for (const it of items) db.run('INSERT INTO content_items (material_id, chunk_id, kind, text) VALUES (?, ?, ?, ?)', materialId, ids[it.chunkIndex], it.kind, it.text);
    const detail = chars < 50
      ? 'No readable text was found. If this is a scanned document, upload a version with selectable text.'
      : `Extracted ${chars.toLocaleString('en')} characters from ${units.length} ${(m.file_type === 'pptx' ? 'slide' : m.file_type === 'pdf' ? 'page' : 'section') + (units.length === 1 ? '' : 's')}.`;
    db.run("UPDATE materials SET status = 'completed', status_detail = ?, page_count = ?, char_count = ?, processed_at = ? WHERE id = ?", detail, units.length, chars, now(), materialId);
  });
}

function processingFailed({ materialId }, message) {
  db.run("UPDATE materials SET status = 'failed', status_detail = ? WHERE id = ?", String(message).slice(0, 500), materialId);
}

function list(userId, courseId) {
  courses.ownCourse(userId, courseId);
  return db.all('SELECT m.*, f.size, f.original_name FROM materials m JOIN files f ON f.id = m.file_id WHERE m.course_id = ? AND m.user_id = ? AND m.deleted_at IS NULL ORDER BY m.created_at DESC', courseId, userId).map(shape);
}

function detail(userId, id) {
  const m = ownMaterial(userId, id);
  const items = db.all('SELECT ci.kind, ci.text, mc.location FROM content_items ci LEFT JOIN material_chunks mc ON mc.id = ci.chunk_id WHERE ci.material_id = ? ORDER BY ci.id LIMIT 400', id);
  const chunks = db.all('SELECT id, seq, location, heading, text FROM material_chunks WHERE material_id = ? ORDER BY seq LIMIT 500', id);
  return { ...shape(m), items, chunks };
}

function update(userId, id, { title, topicId }) {
  const m = ownMaterial(userId, id);
  if (topicId) courses.ownTopic(userId, m.course_id, topicId);
  db.run('UPDATE materials SET title = ?, topic_id = ? WHERE id = ?', title ?? m.title, topicId === undefined ? m.topic_id : topicId, id);
  return shape(ownMaterial(userId, id));
}

function retry(userId, id) {
  const m = ownMaterial(userId, id);
  if (m.status !== 'failed') throw conflict('Only failed files can be processed again.');
  queueProcessing(id);
  return shape(ownMaterial(userId, id));
}

// Soft delete: hidden at once; the stored file is purged by a background job after 7 days.
function remove(userId, id) {
  ownMaterial(userId, id);
  db.run('UPDATE materials SET deleted_at = ? WHERE id = ?', now(), id);
}

function purgeDeleted() {
  const cutoff = new Date(Date.now() - 7 * 86400000).toISOString();
  const rows = db.all('SELECT m.id, f.id AS file_id, f.storage_key FROM materials m JOIN files f ON f.id = m.file_id WHERE m.deleted_at IS NOT NULL AND m.deleted_at < ?', cutoff);
  for (const r of rows) { db.run('DELETE FROM files WHERE id = ?', r.file_id); storage.remove(r.storage_key); }
  return rows.length;
}

// Full-text retrieval over a student's own materials (BM25 ranking).
function search(userId, { courseId, materialIds, query, limit = 8 }) {
  const terms = String(query || '').toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || [];
  const stop = new Set(['the', 'and', 'for', 'are', 'what', 'which', 'with', 'that', 'this', 'from', 'how', 'why', 'does', 'explain', 'about', 'into', 'can', 'you', 'please', 'give', 'me', 'is', 'of', 'to', 'in', 'a', 'an', 'on', 'it', 'be', 'as', 'by', 'or']);
  const useful = [...new Set(terms.filter(t => !stop.has(t)))].slice(0, 20);
  const where = ['m.user_id = ?', 'm.deleted_at IS NULL'];
  const params = [userId];
  if (courseId) { where.push('m.course_id = ?'); params.push(courseId); }
  if (materialIds?.length) { where.push(`m.id IN (${materialIds.map(() => '?').join(',')})`); params.push(...materialIds); }
  if (!useful.length) return [];
  const match = useful.map(t => `"${t.replace(/"/g, '')}"`).join(' OR ');
  return db.all(`SELECT mc.id, mc.location, mc.heading, mc.text, m.id AS material_id, m.title AS material_title, bm25(chunks_fts) AS rank
    FROM chunks_fts JOIN material_chunks mc ON mc.id = chunks_fts.rowid JOIN materials m ON m.id = mc.material_id
    WHERE chunks_fts MATCH ? AND ${where.join(' AND ')} ORDER BY rank LIMIT ?`, match, ...params, limit);
}

// Chunks for generation: either the best matches for a focus query, or an even spread across the materials.
function chunksForGeneration(userId, materialIds, focus, maxChars = 24000) {
  let rows = focus ? search(userId, { materialIds, query: focus, limit: 30 }) : [];
  if (rows.length < 4) {
    const all = db.all(`SELECT mc.id, mc.location, mc.heading, mc.text, m.id AS material_id, m.title AS material_title FROM material_chunks mc JOIN materials m ON m.id = mc.material_id
      WHERE m.user_id = ? AND m.deleted_at IS NULL AND m.id IN (${materialIds.map(() => '?').join(',')}) ORDER BY m.id, mc.seq`, userId, ...materialIds);
    const seen = new Set(rows.map(r => r.id));
    const total = all.reduce((a, c) => a + c.text.length, 0);
    const step = total > maxChars ? Math.max(1, Math.round(total / maxChars)) : 1;
    rows = rows.concat(all.filter((c, i) => !seen.has(c.id) && i % step === 0));
  }
  const out = []; let size = 0;
  for (const r of rows) { if (size + r.text.length > maxChars) break; out.push(r); size += r.text.length; }
  return out;
}

function ownedMaterialIds(userId, ids) {
  const uniq = [...new Set(ids)];
  if (!uniq.length) return [];
  const rows = db.all(`SELECT id, status, char_count FROM materials WHERE user_id = ? AND deleted_at IS NULL AND id IN (${uniq.map(() => '?').join(',')})`, userId, ...uniq);
  if (rows.length !== uniq.length) throw notFound('Material');
  const notReady = rows.filter(r => r.status !== 'completed' || r.char_count < 50);
  if (notReady.length) throw badRequest('Some selected files have no extracted text yet. Wait for processing to finish, or choose other files.');
  return uniq;
}

module.exports = { upload, processMaterial, processingFailed, list, detail, update, retry, remove, purgeDeleted, search, chunksForGeneration, ownedMaterialIds, ownMaterial, TEXT_TYPES };
