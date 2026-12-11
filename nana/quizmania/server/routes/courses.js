'use strict';
const courses = require('../services/courses');
const materials = require('../services/materials');
const storage = require('../services/storage');
const config = require('../config');
const db = require('../db');
const { jsonBody, readBody } = require('../http/core');
const { t, validate } = require('../http/validate');
const { requireUser, limit, created } = require('../app');
const { sendFile } = require('./users');
const { activity } = require('../services/audit');

const COURSE = {
  title: t.string({ required: true, max: 120, label: 'Course title' }),
  code: t.string({ max: 30, label: 'Course code' }),
  description: t.string({ max: 2000, label: 'Description' }),
  semester: t.string({ max: 40, label: 'Semester' }),
};

module.exports = (r) => {
  r.get('/api/v1/courses', requireUser, (ctx) => courses.list(ctx.user.id));
  r.post('/api/v1/courses', requireUser, limit('course-create', 60, 3600000), async (ctx) => {
    const c = courses.create(ctx.user.id, validate(COURSE, await jsonBody(ctx)));
    activity(ctx.user.id, `Created course ${c.title}`, `#/courses/${c.id}`);
    return created(c);
  });
  r.get('/api/v1/courses/:id', requireUser, (ctx) => courses.get(ctx.user.id, ctx.params.id));
  r.patch('/api/v1/courses/:id', requireUser, async (ctx) => courses.update(ctx.user.id, ctx.params.id, validate(COURSE, await jsonBody(ctx), { partial: true })));
  r.delete('/api/v1/courses/:id', requireUser, (ctx) => { courses.remove(ctx.user.id, ctx.params.id, storage); return { deleted: true }; });

  r.post('/api/v1/courses/:id/topics', requireUser, async (ctx) => {
    const { title } = validate({ title: t.string({ required: true, max: 120, label: 'Topic' }) }, await jsonBody(ctx));
    return created(courses.addTopic(ctx.user.id, ctx.params.id, title));
  });
  r.patch('/api/v1/courses/:id/topics/:topicId', requireUser, async (ctx) => {
    const { title } = validate({ title: t.string({ required: true, max: 120, label: 'Topic' }) }, await jsonBody(ctx));
    return courses.renameTopic(ctx.user.id, ctx.params.id, ctx.params.topicId, title);
  });
  r.delete('/api/v1/courses/:id/topics/:topicId', requireUser, (ctx) => { courses.removeTopic(ctx.user.id, ctx.params.id, ctx.params.topicId); return { deleted: true }; });

  r.get('/api/v1/courses/:id/materials', requireUser, (ctx) => materials.list(ctx.user.id, ctx.params.id));

  // Raw upload: the file is the request body; its name is sent in the X-File-Name header (URI-encoded).
  r.put('/api/v1/courses/:id/materials', requireUser, limit('upload', 60, 3600000, 'Upload limit reached (60 files per hour).'), async (ctx) => {
    courses.ownCourse(ctx.user.id, ctx.params.id); // check before reading the body
    let filename = 'upload';
    try { filename = decodeURIComponent(String(ctx.req.headers['x-file-name'] || 'upload')); } catch { /* keep default */ }
    const topicId = ctx.req.headers['x-topic-id'] ? Number(ctx.req.headers['x-topic-id']) : null;
    const buffer = await readBody(ctx.req, config.maxUploadBytes);
    return created(materials.upload(ctx.user.id, { courseId: ctx.params.id, topicId: Number.isInteger(topicId) && topicId > 0 ? topicId : null, filename, buffer }));
  });

  r.get('/api/v1/materials/:id', requireUser, (ctx) => materials.detail(ctx.user.id, ctx.params.id));
  r.patch('/api/v1/materials/:id', requireUser, async (ctx) => {
    const b = validate({ title: t.string({ max: 200, min: 1, label: 'Title' }), topicId: t.int({ min: 1, nullable: true }) }, await jsonBody(ctx), { partial: true });
    return materials.update(ctx.user.id, ctx.params.id, b);
  });
  r.post('/api/v1/materials/:id/retry', requireUser, (ctx) => materials.retry(ctx.user.id, ctx.params.id));
  r.delete('/api/v1/materials/:id', requireUser, (ctx) => { materials.remove(ctx.user.id, ctx.params.id); return { deleted: true }; });
  r.get('/api/v1/materials/:id/file', requireUser, (ctx) => {
    const m = materials.ownMaterial(ctx.user.id, ctx.params.id);
    sendFile(ctx, db.get('SELECT * FROM files WHERE id = ?', m.file_id));
  });
};
