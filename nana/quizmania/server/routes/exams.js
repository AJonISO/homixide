'use strict';
const exams = require('../services/exams');
const banks = require('../services/banks');
const materials = require('../services/materials');
const ai = require('../services/ai/provider');
const Q = require('../services/questions');
const { jsonBody } = require('../http/core');
const { t, validate } = require('../http/validate');
const { requireUser, limit, created } = require('../app');
const { badRequest } = require('../http/errors');
const { activity } = require('../services/audit');

module.exports = (r) => {
  r.get('/api/v1/banks', () => banks.list()); // public: the landing and practice pages list the banks
  r.get('/api/v1/banks/:id', requireUser, (ctx) => banks.get(ctx.params.id));
  r.get('/api/v1/banks/:id/questions', requireUser, (ctx) => {
    const topicId = Number(ctx.query.get('topicId')) || null;
    const offset = Math.max(0, Number(ctx.query.get('offset')) || 0);
    const lim = Math.min(100, Math.max(1, Number(ctx.query.get('limit')) || 50));
    return banks.questions(ctx.params.id, { topicId, q: String(ctx.query.get('q') || '').trim().slice(0, 100), offset, limit: lim });
  });

  r.get('/api/v1/exam-options', requireUser, () => ({
    styles: Object.entries(exams.STYLES).map(([value, label]) => ({ value, label })),
    types: Q.TYPES.map(type => ({ value: type, label: Q.TYPE_LABELS[type], defaultMarks: Q.DEFAULT_MARKS[type], objective: Q.OBJECTIVE.has(type) })),
    aiEnabled: ai.enabled(),
  }));

  r.get('/api/v1/exams', requireUser, (ctx) => exams.list(ctx.user.id, { courseId: Number(ctx.query.get('courseId')) || undefined, offset: Math.max(0, Number(ctx.query.get('offset')) || 0) }));

  r.post('/api/v1/exams/from-bank', requireUser, limit('exam-create', 120, 3600000), async (ctx) => {
    const s = validate({
      bankId: t.int({ required: true, min: 1 }), topicIds: t.array(t.int({ min: 1 }), { max: 50 }), courseId: t.int({ min: 1 }),
      questionCount: t.int({ required: true, min: 1, max: 200, label: 'Number of questions' }), durationMinutes: t.int({ required: true, min: 1, max: 600, label: 'Duration' }),
      negativeMarking: t.number({ min: 0, max: 1, default: 0, label: 'Negative marking' }), sections: t.int({ min: 1, max: 5, default: 1, label: 'Sections' }),
      marksPerQuestion: t.number({ min: 0.5, max: 20, default: 1, label: 'Marks per question' }), order: t.enum(['random', 'sequential'], { default: 'random' }),
      style: t.enum(Object.keys(exams.STYLES), { default: 'standard' }), title: t.string({ max: 200 }),
    }, await jsonBody(ctx));
    const id = exams.createFromBank(ctx.user.id, s);
    activity(ctx.user.id, 'Created a practice examination', `#/exams/${id}`);
    return created(exams.get(ctx.user.id, id));
  });

  r.post('/api/v1/exams/generate', requireUser, limit('exam-generate', 20, 3600000, 'You can generate up to 20 examinations per hour.'), async (ctx) => {
    const s = validate({
      courseId: t.int({ required: true, min: 1, label: 'Course' }), topicId: t.int({ min: 1 }), materialIds: t.array(t.int({ min: 1 }), { required: true, min: 1, max: 20, label: 'Source materials' }),
      questionCount: t.int({ required: true, min: 1, max: 60, label: 'Number of questions' }), durationMinutes: t.int({ required: true, min: 1, max: 600, label: 'Duration' }),
      difficulty: t.enum(['easy', 'medium', 'hard'], { required: true, label: 'Difficulty' }), types: t.array(t.enum(Q.TYPES), { required: true, min: 1, max: 10, label: 'Question formats' }),
      sections: t.int({ min: 1, max: 5, default: 1, label: 'Sections' }), negativeMarking: t.number({ min: 0, max: 1, default: 0 }),
      marksPerType: t.any(), style: t.enum(Object.keys(exams.STYLES), { default: 'standard' }), customInstructions: t.string({ max: 1000, label: 'Instructions' }), title: t.string({ max: 200 }),
    }, await jsonBody(ctx));
    s.types = [...new Set(s.types)];
    if (s.questionCount < s.types.length) throw badRequest('Ask for at least one question per selected format.');
    if (s.marksPerType !== undefined) {
      if (!s.marksPerType || typeof s.marksPerType !== 'object' || Array.isArray(s.marksPerType)) throw badRequest('Invalid marks allocation.');
      const clean = {};
      for (const type of s.types) {
        if (s.marksPerType[type] === undefined) continue;
        const m = Number(s.marksPerType[type]);
        if (!Number.isFinite(m) || m < 0.5 || m > 100) throw badRequest(`Marks for ${Q.TYPE_LABELS[type]} must be between 0.5 and 100.`);
        clean[type] = m;
      }
      s.marksPerType = clean;
    }
    const id = exams.createFromMaterials(ctx.user.id, s, materials, ai);
    return created(exams.get(ctx.user.id, id));
  });

  r.get('/api/v1/exams/:id', requireUser, (ctx) => exams.get(ctx.user.id, ctx.params.id));
  r.delete('/api/v1/exams/:id', requireUser, (ctx) => { exams.remove(ctx.user.id, ctx.params.id); return { deleted: true }; });
  r.post('/api/v1/exams/:id/attempts', requireUser, (ctx) => ({ attemptId: exams.startAttempt(ctx.user.id, ctx.params.id) }));

  r.get('/api/v1/attempts/:id', requireUser, (ctx) => exams.getAttempt(ctx.user.id, ctx.params.id));
  r.put('/api/v1/attempts/:id/answers/:questionId', requireUser, limit('answers', 1200, 60000), async (ctx) => {
    const b = await jsonBody(ctx);
    return exams.saveAnswer(ctx.user.id, ctx.params.id, ctx.params.questionId, { response: b.response, flagged: b.flagged === undefined ? undefined : !!b.flagged });
  });
  r.post('/api/v1/attempts/:id/submit', requireUser, (ctx) => exams.submit(ctx.user.id, ctx.params.id));
  r.get('/api/v1/attempts/:id/result', requireUser, (ctx) => exams.result(ctx.user.id, ctx.params.id));
};
