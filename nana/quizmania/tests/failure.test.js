'use strict';
// Failure tests: server restarts during processing, interrupted jobs and data surviving restarts.
const { boot, shutdown, newUser, until, fixture } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../server/db');
const jobs = require('../server/services/jobs');

test('jobs interrupted by a restart are picked up again, and open attempts survive', async () => {
  await boot();
  const c = await newUser('restart');
  const course = (await c.post('/api/v1/courses', { title: 'Restart course' })).data;
  // Stop the worker so the upload stays queued, then mark the job as if a crash happened mid-processing.
  await jobs.stop();
  const up = (await c.req('PUT', `/api/v1/courses/${course.id}/materials`, { raw: fixture('sample.pptx'), headers: { 'X-File-Name': 'slides.pptx' } })).data;
  db.run("UPDATE jobs SET status = 'processing', attempts = 1, locked_at = ? WHERE type = 'process_material'", new Date().toISOString());
  db.run("UPDATE materials SET status = 'processing' WHERE id = ?", up.id);
  const bank = (await c.get('/api/v1/banks')).data[0];
  const exam = (await c.post('/api/v1/exams/from-bank', { bankId: bank.id, questionCount: 5, durationMinutes: 30 })).data;
  const { attemptId } = (await c.post(`/api/v1/exams/${exam.id}/attempts`)).data;
  const a = (await c.get(`/api/v1/attempts/${attemptId}`)).data;
  await c.put(`/api/v1/attempts/${attemptId}/answers/${a.questions[0].id}`, { response: { choice: 2 } });
  const cookie = c.cookie;
  await shutdown();

  await boot();
  c.cookie = cookie;
  const m = await until(async () => { const x = (await c.get(`/api/v1/materials/${up.id}`)).data; return x.status === 'completed' && x; });
  assert.ok(m.chunks.length > 0);
  const resumed = (await c.get(`/api/v1/attempts/${attemptId}`)).data;
  assert.equal(resumed.status, 'in_progress');
  assert.deepEqual(resumed.answers[a.questions[0].id].response, { choice: 2 });
  assert.ok(resumed.remainingSeconds > 1700, 'the server clock kept running during the restart');
  await shutdown();
});
