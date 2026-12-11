'use strict';
const db = require('../db');
const ai = require('../services/ai/provider');
const features = require('../services/ai/features');
const courses = require('../services/courses');
const materials = require('../services/materials');
const jobs = require('../services/jobs');
const { jsonBody } = require('../http/core');
const { t, validate } = require('../http/validate');
const { requireUser, limit, created } = require('../app');
const { notFound, conflict, AppError } = require('../http/errors');
const { now, json } = require('../util');

function ownConversation(userId, id) {
  const c = db.get('SELECT * FROM ai_conversations WHERE id = ? AND user_id = ?', id, userId);
  if (!c) throw notFound('Conversation');
  return c;
}
const shapeMsg = (m) => ({ id: m.id, role: m.role, content: m.content, citations: json(m.citations, []), grounded: !!m.grounded, createdAt: m.created_at });

function ownResource(userId, id) {
  const r = db.get('SELECT * FROM generated_resources WHERE id = ? AND user_id = ?', id, userId);
  if (!r) throw notFound('Resource');
  return r;
}
function shapeResource(r, full = false) {
  const out = { id: r.id, courseId: r.course_id, kind: r.kind, kindLabel: features.RESOURCE_SPECS[r.kind].label, title: r.title, status: r.status, statusDetail: r.status_detail, instructions: r.instructions, materialIds: json(r.material_ids, []), createdAt: r.created_at, updatedAt: r.updated_at };
  if (full) out.content = json(r.content, null);
  return out;
}

function toMarkdown(r) {
  const c = json(r.content, {}); const idx = c.sourceIndex || {};
  const cite = (ids) => (ids?.length ? ` _(${ids.map(id => idx[id] ? `${idx[id].file}, ${idx[id].location}` : '').filter(Boolean).join('; ')})_` : '');
  const out = [`# ${r.title}`, ''];
  if (c.sections) for (const s of c.sections) { out.push(`## ${s.heading}${cite(s.sources)}`, '', ...s.points.map(p => `- ${p}`), ''); }
  if (c.cards) for (const k of c.cards) out.push(`**Q:** ${k.front}`, '', `**A:** ${k.back}${cite(k.sources)}`, '', '---', '');
  if (c.questions) c.questions.forEach((q, i) => out.push(`${i + 1}. ${q.question}`, '', `   Answer: ${q.answer}${cite(q.sources)}`, ''));
  if (c.slides) c.slides.forEach((s, i) => out.push(`## Slide ${i + 1}: ${s.title}`, '', ...s.bullets.map(b => `- ${b}`), '', s.notes ? `> Notes: ${s.notes}` : '', ''));
  if (c.segments) for (const s of c.segments) out.push(`## ${s.heading}`, '', s.script + cite(s.sources), '');
  return out.join('\n');
}

module.exports = (r) => {
  r.get('/api/v1/ai/status', requireUser, () => ({ enabled: ai.enabled() }));

  r.get('/api/v1/conversations', requireUser, (ctx) => db.all('SELECT c.id, c.title, c.course_id, c.updated_at, co.title AS course_title FROM ai_conversations c LEFT JOIN courses co ON co.id = c.course_id WHERE c.user_id = ? ORDER BY c.updated_at DESC LIMIT 100', ctx.user.id)
    .map(c => ({ id: c.id, title: c.title, courseId: c.course_id, courseTitle: c.course_title, updatedAt: c.updated_at })));
  r.post('/api/v1/conversations', requireUser, async (ctx) => {
    const b = validate({ courseId: t.int({ min: 1 }), title: t.string({ max: 120 }) }, await jsonBody(ctx));
    if (b.courseId) courses.ownCourse(ctx.user.id, b.courseId);
    const id = Number(db.run('INSERT INTO ai_conversations (user_id, course_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', ctx.user.id, b.courseId || null, b.title || 'New conversation', now(), now()).lastInsertRowid);
    return created({ id, title: b.title || 'New conversation', courseId: b.courseId || null, messages: [] });
  });
  r.get('/api/v1/conversations/:id', requireUser, (ctx) => {
    const c = ownConversation(ctx.user.id, ctx.params.id);
    return { id: c.id, title: c.title, courseId: c.course_id, messages: db.all('SELECT * FROM ai_messages WHERE conversation_id = ? ORDER BY id', c.id).map(shapeMsg) };
  });
  r.delete('/api/v1/conversations/:id', requireUser, (ctx) => { ownConversation(ctx.user.id, ctx.params.id); db.run('DELETE FROM ai_conversations WHERE id = ?', ctx.params.id); return { deleted: true }; });

  r.post('/api/v1/conversations/:id/messages', requireUser, limit('assistant', 30, 60000, 'You are sending messages too quickly. Wait a moment.'), async (ctx) => {
    const c = ownConversation(ctx.user.id, ctx.params.id);
    const { content } = validate({ content: t.string({ required: true, max: 4000, label: 'Message' }) }, await jsonBody(ctx));
    const history = db.all('SELECT role, content FROM ai_messages WHERE conversation_id = ? ORDER BY id', c.id);
    let reply;
    try { reply = await features.assistantReply(ctx.user.id, c, history, content); }
    catch (e) {
      if (e instanceof AppError) throw e;
      throw new AppError(502, 'ai_failed', `The assistant could not answer right now (${e.message}). Your message was not lost; send it again.`);
    }
    // Both messages are stored together only when the reply succeeded, so a retry never duplicates a question.
    const ids = db.tx(() => {
      const u = Number(db.run('INSERT INTO ai_messages (conversation_id, role, content, created_at) VALUES (?, ?, ?, ?)', c.id, 'user', content, now()).lastInsertRowid);
      const a = Number(db.run('INSERT INTO ai_messages (conversation_id, role, content, citations, grounded, created_at) VALUES (?, ?, ?, ?, ?, ?)', c.id, 'assistant', reply.text, JSON.stringify(reply.citations), reply.grounded ? 1 : 0, now()).lastInsertRowid);
      db.run('UPDATE ai_conversations SET updated_at = ?, title = CASE WHEN title = ? THEN ? ELSE title END WHERE id = ?', now(), 'New conversation', content.slice(0, 60), c.id);
      return [u, a];
    });
    return { messages: db.all(`SELECT * FROM ai_messages WHERE id IN (?, ?) ORDER BY id`, ids[0], ids[1]).map(shapeMsg) };
  });

  // ----- Generated learning resources
  r.get('/api/v1/resource-kinds', requireUser, () => Object.entries(features.RESOURCE_SPECS).map(([value, s]) => ({ value, label: s.label })));
  r.get('/api/v1/resources', requireUser, (ctx) => {
    const courseId = Number(ctx.query.get('courseId')) || null;
    return db.all(`SELECT * FROM generated_resources WHERE user_id = ? ${courseId ? 'AND course_id = ?' : ''} ORDER BY created_at DESC LIMIT 200`, ctx.user.id, ...(courseId ? [courseId] : [])).map(x => shapeResource(x));
  });
  r.post('/api/v1/resources', requireUser, limit('resource-generate', 30, 3600000, 'You can create up to 30 resources per hour.'), async (ctx) => {
    const b = validate({
      courseId: t.int({ required: true, min: 1, label: 'Course' }), kind: t.enum(Object.keys(features.RESOURCE_SPECS), { required: true, label: 'Type' }),
      materialIds: t.array(t.int({ min: 1 }), { required: true, min: 1, max: 20, label: 'Source materials' }), title: t.string({ max: 200 }), instructions: t.string({ max: 1000 }),
    }, await jsonBody(ctx));
    ai.assertAvailable(ctx.user.id);
    courses.ownCourse(ctx.user.id, b.courseId);
    const ids = materials.ownedMaterialIds(ctx.user.id, b.materialIds);
    const title = b.title || `${features.RESOURCE_SPECS[b.kind].label} – ${db.get('SELECT title FROM courses WHERE id = ?', b.courseId).title}`;
    const id = Number(db.run("INSERT INTO generated_resources (user_id, course_id, kind, title, material_ids, instructions, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?)",
      ctx.user.id, b.courseId, b.kind, title.slice(0, 200), JSON.stringify(ids), b.instructions || '', now(), now()).lastInsertRowid);
    jobs.enqueue('generate_resource', { resourceId: id }, { idempotencyKey: `generate_resource:${id}:0`, maxAttempts: 2 });
    return created(shapeResource(ownResource(ctx.user.id, id)));
  });
  r.get('/api/v1/resources/:id', requireUser, (ctx) => shapeResource(ownResource(ctx.user.id, ctx.params.id), true));
  // Students can edit generated content; the edited version replaces the stored one.
  r.patch('/api/v1/resources/:id', requireUser, async (ctx) => {
    const res = ownResource(ctx.user.id, ctx.params.id);
    const b = validate({ title: t.string({ min: 1, max: 200 }), content: t.any() }, await jsonBody(ctx), { partial: true });
    let content = res.content;
    if (b.content !== undefined) {
      if (res.status !== 'completed') throw conflict('This resource has not finished generating.');
      const old = json(res.content, {});
      const chunkIds = new Set(Object.keys(old.sourceIndex || {}).map(Number));
      let clean;
      try { clean = features.validateResource(res.kind, b.content, chunkIds); } catch (e) { throw new AppError(422, 'validation_failed', e.message); }
      content = JSON.stringify({ ...clean, sourceIndex: old.sourceIndex });
      if (content.length > 500000) throw new AppError(413, 'too_large', 'This resource is too large.');
    }
    db.run('UPDATE generated_resources SET title = ?, content = ?, updated_at = ? WHERE id = ?', b.title ?? res.title, content, now(), res.id);
    return shapeResource(ownResource(ctx.user.id, res.id), true);
  });
  r.post('/api/v1/resources/:id/regenerate', requireUser, limit('resource-generate', 30, 3600000, 'You can create up to 30 resources per hour.'), (ctx) => {
    const res = ownResource(ctx.user.id, ctx.params.id);
    if (['queued', 'processing'].includes(res.status)) throw conflict('This resource is already being generated.');
    ai.assertAvailable(ctx.user.id);
    materials.ownedMaterialIds(ctx.user.id, json(res.material_ids, []));
    db.run("UPDATE generated_resources SET status = 'queued', status_detail = '', updated_at = ? WHERE id = ?", now(), res.id);
    jobs.enqueue('generate_resource', { resourceId: res.id }, { idempotencyKey: `generate_resource:${res.id}:${Date.now()}`, maxAttempts: 2 });
    return shapeResource(ownResource(ctx.user.id, res.id));
  });
  r.delete('/api/v1/resources/:id', requireUser, (ctx) => { ownResource(ctx.user.id, ctx.params.id); db.run('DELETE FROM generated_resources WHERE id = ?', ctx.params.id); return { deleted: true }; });
  r.get('/api/v1/resources/:id/export', requireUser, (ctx) => {
    const res = ownResource(ctx.user.id, ctx.params.id);
    if (res.status !== 'completed') throw conflict('This resource has not finished generating.');
    const md = toMarkdown(res);
    ctx.res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': `attachment; filename="${res.title.replace(/[^\w\- ]/g, '_').slice(0, 80)}.md"` });
    ctx.res.end(md);
  });
};
