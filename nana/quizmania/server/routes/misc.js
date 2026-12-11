'use strict';
const db = require('../db');
const analytics = require('../services/analytics');
const materials = require('../services/materials');
const notebooks = require('../services/notebooks');
const courses = require('../services/courses');
const { jsonBody } = require('../http/core');
const { t, validate } = require('../http/validate');
const { requireUser, limit, created } = require('../app');
const { notFound, badRequest } = require('../http/errors');
const { now, stripHtml } = require('../util');

module.exports = (r) => {
  // Liveness: the process is up. Readiness: the database answers.
  r.get('/health', () => ({ status: 'ok' }));
  r.get('/health/ready', () => {
    db.ping();
    const q = db.get("SELECT COUNT(*) AS n FROM jobs WHERE status IN ('queued','processing')").n;
    return { status: 'ready', queueDepth: q };
  });

  r.get('/api/v1/dashboard', requireUser, (ctx) => analytics.dashboard(ctx.user.id));
  r.get('/api/v1/analytics', requireUser, (ctx) => analytics.overview(ctx.user.id, { courseId: Number(ctx.query.get('courseId')) || undefined }));

  r.get('/api/v1/goals', requireUser, (ctx) => db.all('SELECT * FROM goals WHERE user_id = ? ORDER BY done_at IS NOT NULL, due_date IS NULL, due_date, id', ctx.user.id)
    .map(g => ({ id: g.id, title: g.title, dueDate: g.due_date, courseId: g.course_id, done: !!g.done_at })));
  r.post('/api/v1/goals', requireUser, async (ctx) => {
    const b = validate({ title: t.string({ required: true, max: 200, label: 'Goal' }), dueDate: t.date({ label: 'Due date' }), courseId: t.int({ min: 1 }) }, await jsonBody(ctx));
    if (b.courseId) courses.ownCourse(ctx.user.id, b.courseId);
    const id = Number(db.run('INSERT INTO goals (user_id, course_id, title, due_date, created_at) VALUES (?, ?, ?, ?, ?)', ctx.user.id, b.courseId || null, b.title, b.dueDate || null, now()).lastInsertRowid);
    return created({ id, title: b.title, dueDate: b.dueDate || null, courseId: b.courseId || null, done: false });
  });
  r.patch('/api/v1/goals/:id', requireUser, async (ctx) => {
    const g = db.get('SELECT * FROM goals WHERE id = ? AND user_id = ?', ctx.params.id, ctx.user.id);
    if (!g) throw notFound('Goal');
    const b = validate({ title: t.string({ min: 1, max: 200 }), dueDate: t.date({ nullable: true }), done: t.bool() }, await jsonBody(ctx), { partial: true });
    db.run('UPDATE goals SET title = ?, due_date = ?, done_at = ? WHERE id = ?', b.title ?? g.title, b.dueDate === undefined ? g.due_date : b.dueDate, b.done === undefined ? g.done_at : (b.done ? now() : null), g.id);
    return { updated: true };
  });
  r.delete('/api/v1/goals/:id', requireUser, (ctx) => {
    if (!db.run('DELETE FROM goals WHERE id = ? AND user_id = ?', ctx.params.id, ctx.user.id).changes) throw notFound('Goal');
    return { deleted: true };
  });

  r.get('/api/v1/notifications', requireUser, (ctx) => ({
    unread: db.get('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', ctx.user.id).n,
    items: db.all('SELECT id, text, link, read_at, created_at FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 30', ctx.user.id).map(n => ({ id: n.id, text: n.text, link: n.link, read: !!n.read_at, createdAt: n.created_at })),
  }));
  r.post('/api/v1/notifications/read-all', requireUser, (ctx) => { db.run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', now(), ctx.user.id); return { ok: true }; });

  // Search across the student's courses, materials, notes and the shared question banks.
  r.get('/api/v1/search', requireUser, limit('search', 60, 60000), (ctx) => {
    const q = String(ctx.query.get('q') || '').trim().slice(0, 100);
    if (q.length < 2) throw badRequest('Type at least 2 characters.');
    const like = `%${q.replace(/[\\%_]/g, c => '\\' + c)}%`;
    const courseHits = db.all("SELECT id, title, code FROM courses WHERE user_id = ? AND (title LIKE ? ESCAPE '\\' OR code LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\') LIMIT 10", ctx.user.id, like, like, like);
    const passages = materials.search(ctx.user.id, { query: q, limit: 10 }).map(p => ({ materialId: p.material_id, file: p.material_title, location: p.location, snippet: p.text.slice(0, 240) }));
    const bankHits = db.all(`SELECT bq.id, bq.number, bq.stem, b.id AS bank_id, b.title AS bank_title, t.name AS topic FROM bank_questions bq JOIN banks b ON b.id = bq.bank_id JOIN bank_topics t ON t.id = bq.topic_id
      WHERE bq.stem LIKE ? ESCAPE '\\' OR t.name LIKE ? ESCAPE '\\' ORDER BY b.id, bq.number LIMIT 20`, like, like)
      .map(x => ({ bankId: x.bank_id, bankTitle: x.bank_title, number: x.number, topic: x.topic, stem: stripHtml(x.stem).slice(0, 200) }));
    return { courses: courseHits, passages, notes: notebooks.search(ctx.user.id, q), bankQuestions: bankHits };
  });

  // "Become a Tutor" applications (kept from the original QuizMania).
  r.post('/api/v1/tutor-applications', requireUser, limit('tutor', 5, 86400000, 'You can submit at most 5 applications per day.'), async (ctx) => {
    const b = validate({
      name: t.string({ required: true, max: 100, label: 'Full name' }), email: t.email({ required: true, label: 'Email' }),
      subjects: t.array(t.string({ max: 80 }), { required: true, min: 1, max: 20, label: 'Subjects' }), about: t.string({ required: true, min: 20, max: 3000, label: 'Experience' }),
    }, await jsonBody(ctx));
    db.run('INSERT INTO tutor_applications (user_id, name, email, subjects, about, created_at) VALUES (?, ?, ?, ?, ?, ?)', ctx.user.id, b.name, b.email, JSON.stringify(b.subjects), b.about, now());
    return created({ received: true });
  });
  r.get('/api/v1/tutor-applications/mine', requireUser, (ctx) => db.all('SELECT id, subjects, status, created_at FROM tutor_applications WHERE user_id = ? ORDER BY id DESC', ctx.user.id)
    .map(a => ({ id: a.id, subjects: JSON.parse(a.subjects), status: a.status, createdAt: a.created_at })));

  r.get('/api/v1/jobs/summary', requireUser, (ctx) => ({ pending: db.get("SELECT COUNT(*) AS n FROM materials WHERE user_id = ? AND status IN ('uploaded','queued','processing') AND deleted_at IS NULL", ctx.user.id).n }));
};
