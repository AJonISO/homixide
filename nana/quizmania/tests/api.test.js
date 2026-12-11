'use strict';
// Integration tests through the HTTP API: authentication, security, data isolation, courses,
// uploads, the examination engine, scoring, social features and notebooks.
const { boot, shutdown, Client, newUser, fixture, until, dir } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const db = require('../server/db');
const rateLimit = require('../server/http/rateLimit');

test.before(boot);
test.after(shutdown);

const outboxLink = (email, kind) => {
  const files = fs.readdirSync(path.join(dir, 'outbox')).sort().reverse();
  for (const f of files) {
    const raw = fs.readFileSync(path.join(dir, 'outbox', f), 'utf8');
    if (!raw.includes(`To: ${email}`)) continue;
    const body = Buffer.from(raw.split('\r\n\r\n')[1].replace(/\s/g, ''), 'base64').toString('utf8');
    const m = new RegExp(`#/${kind}\\?token=([\\w-]+)`).exec(body);
    if (m) return m[1];
  }
  return null;
};

test('registration, login, logout and session handling', async () => {
  const c = new Client();
  const weak = await c.post('/api/v1/auth/register', { email: 'kofi@example.com', username: 'kofi', displayName: 'Kofi', password: 'short' });
  assert.equal(weak.status, 422);
  assert.ok(weak.error.details.password);
  const r = await c.post('/api/v1/auth/register', { email: 'Kofi@Example.com', username: 'kofi', displayName: 'Kofi Asante', password: 'a-strong-password-1' });
  assert.equal(r.status, 201);
  assert.equal(r.data.user.email, 'kofi@example.com');
  assert.match(r.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
  const dup = await new Client().post('/api/v1/auth/register', { email: 'kofi@example.com', username: 'kofi2', displayName: 'K', password: 'a-strong-password-1' });
  assert.equal(dup.status, 409);
  assert.equal((await c.get('/api/v1/auth/me')).data.user.username, 'kofi');
  await c.post('/api/v1/auth/logout');
  assert.equal((await c.get('/api/v1/auth/me')).data.user, null);
  assert.equal((await c.get('/api/v1/courses')).status, 401);
  assert.equal((await c.post('/api/v1/auth/login', { email: 'kofi@example.com', password: 'wrong-password' })).status, 401);
  assert.equal((await c.post('/api/v1/auth/login', { email: 'kofi@example.com', password: 'a-strong-password-1' })).status, 200);
  const row = db.get('SELECT password_hash FROM users WHERE email = ?', 'kofi@example.com');
  assert.match(row.password_hash, /^scrypt\$/);
  assert.ok(!row.password_hash.includes('a-strong-password-1'));
});

test('email verification and password reset through emailed links', async () => {
  const c = await newUser('verify');
  const token = outboxLink(c.user.email, 'verify-email');
  assert.ok(token, 'verification email written to outbox');
  assert.equal((await c.post('/api/v1/auth/verify-email', { token })).status, 200);
  assert.equal((await c.get('/api/v1/auth/me')).data.user.emailVerified, true);
  assert.equal((await c.post('/api/v1/auth/verify-email', { token })).status, 400, 'tokens are single-use');

  const anon = new Client();
  const unknown = await anon.post('/api/v1/auth/forgot-password', { email: 'nobody@example.com' });
  const known = await anon.post('/api/v1/auth/forgot-password', { email: c.user.email });
  assert.equal(unknown.data.message, known.data.message, 'same answer whether or not the account exists');
  const reset = outboxLink(c.user.email, 'reset-password');
  assert.equal((await anon.post('/api/v1/auth/reset-password', { token: reset, password: 'another-password-2' })).status, 200);
  assert.equal((await c.get('/api/v1/courses')).status, 401, 'old sessions are revoked after a reset');
  assert.equal((await anon.post('/api/v1/auth/login', { email: c.user.email, password: 'another-password-2' })).status, 200);
});

test('brute-force protection locks the account temporarily', async () => {
  const c = await newUser('brute');
  const anon = new Client();
  for (let i = 0; i < 5; i++) await anon.post('/api/v1/auth/login', { email: c.user.email, password: 'wrong-password-' + i });
  const locked = await anon.post('/api/v1/auth/login', { email: c.user.email, password: 'a-strong-password-1' });
  assert.equal(locked.status, 429);
  db.run('UPDATE users SET locked_until = NULL WHERE email = ?', c.user.email);
  rateLimit.reset();
});

test('CSRF protection and security headers', async () => {
  const c = await newUser('csrf');
  const noHeader = await c.req('POST', '/api/v1/courses', { body: { title: 'X' }, csrf: false });
  assert.equal(noHeader.status, 403);
  const crossSite = await c.req('POST', '/api/v1/courses', { body: { title: 'X' }, headers: { Origin: 'https://evil.example' } });
  assert.equal(crossSite.status, 403);
  const page = await c.get('/');
  assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  const traversal = await c.get('/../server/config.js');
  assert.ok(!traversal.text.includes('loadEnvFile'));
});

test('students cannot reach each other’s data', async () => {
  const a = await newUser('alice'); const b = await newUser('bob');
  const course = (await a.post('/api/v1/courses', { title: 'Organic Chemistry' })).data;
  const up = await a.req('PUT', `/api/v1/courses/${course.id}/materials`, { raw: fixture('sample.pptx'), headers: { 'X-File-Name': 'slides.pptx' } });
  assert.equal(up.status, 201);
  const nb = (await a.post('/api/v1/notebooks', { title: 'Private notes' })).data;
  for (const [m, u] of [['GET', `/api/v1/courses/${course.id}`], ['PATCH', `/api/v1/courses/${course.id}`], ['DELETE', `/api/v1/courses/${course.id}`], ['GET', `/api/v1/materials/${up.data.id}`],
    ['GET', `/api/v1/materials/${up.data.id}/file`], ['GET', `/api/v1/notebooks/${nb.id}`], ['GET', `/api/v1/pages/${nb.pages[0].id}`]]) {
    const r = await b.req(m, u, m === 'PATCH' ? { body: { title: 'hacked' } } : {});
    assert.equal(r.status, 404, `${m} ${u}`);
  }
  const bad = await b.req('PUT', `/api/v1/courses/${course.id}/materials`, { raw: fixture('sample.pdf'), headers: { 'X-File-Name': 'x.pdf' } });
  assert.equal(bad.status, 404);
  assert.equal((await a.get(`/api/v1/courses/${course.id}`)).data.title, 'Organic Chemistry');
});

test('document pipeline: validation, processing, duplicates and retrieval', async () => {
  const c = await newUser('docs');
  const course = (await c.post('/api/v1/courses', { title: 'General Chemistry', code: 'PHMD 111' })).data;
  const topic = (await c.post(`/api/v1/courses/${course.id}/topics`, { title: 'Atomic structure' })).data;
  const upload = (buf, name, extra = {}) => c.req('PUT', `/api/v1/courses/${course.id}/materials`, { raw: buf, headers: { 'X-File-Name': encodeURIComponent(name), ...extra } });

  const exe = await upload(Buffer.from('MZ\x90\x00 executable'), 'notes.pdf');
  assert.equal(exe.status, 415);
  const empty = await upload(Buffer.alloc(0), 'empty.txt');
  assert.equal(empty.status, 400);
  const sneaky = await upload(fixture('sample.docx'), '../../etc/passwd.docx', { 'X-Topic-Id': String(topic.id) });
  assert.equal(sneaky.status, 201);
  assert.ok(!sneaky.data.title.includes('/'));
  const pdf = await upload(fixture('lo-pptx.pdf'), 'Periodic trends.pdf');
  const txt = await upload(Buffer.from('Lattice energy\n\nLattice energy is defined as the energy released when gaseous ions combine to form one mole of an ionic solid.'), 'lattice.txt');
  assert.equal((await upload(fixture('lo-pptx.pdf'), 'copy.pdf')).status, 409, 'duplicate detected');

  const done = await until(async () => {
    const list = (await c.get(`/api/v1/courses/${course.id}/materials`)).data;
    return list.every(m => ['completed', 'failed'].includes(m.status)) && list;
  });
  assert.ok(done.every(m => m.status === 'completed'), JSON.stringify(done.map(m => [m.title, m.status, m.statusDetail])));
  const detail = (await c.get(`/api/v1/materials/${sneaky.data.id}`)).data;
  assert.ok(detail.chunks.length >= 2);
  assert.ok(detail.items.some(i => i.kind === 'definition'));
  assert.equal(detail.topicId, topic.id);
  const s = (await c.get('/api/v1/search?q=lattice energy')).data;
  assert.ok(s.passages.some(p => p.materialId === txt.data.id));
  assert.ok(s.passages.length >= 1);
  const pdfDetail = (await c.get(`/api/v1/materials/${pdf.data.id}`)).data;
  assert.equal(pdfDetail.chunks[0].location, 'Page 1');

  const file = await c.get(`/api/v1/materials/${pdf.data.id}/file`);
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('content-type'), 'application/pdf');

  assert.equal((await c.del(`/api/v1/materials/${txt.data.id}`)).status, 200);
  assert.equal((await c.get(`/api/v1/materials/${txt.data.id}`)).status, 404);
  const again = (await c.get('/api/v1/search?q=lattice energy')).data;
  assert.ok(!again.passages.some(p => p.materialId === txt.data.id), 'deleted material no longer searchable');
});

test('a damaged file fails processing with a reason and can be retried', async () => {
  const c = await newUser('broken');
  const course = (await c.post('/api/v1/courses', { title: 'Physics' })).data;
  const bad = Buffer.from('%PDF-1.4\nthis is not really a pdf');
  const up = await c.req('PUT', `/api/v1/courses/${course.id}/materials`, { raw: bad, headers: { 'X-File-Name': 'bad.pdf' } });
  assert.equal(up.status, 201);
  const m = await until(async () => { const x = (await c.get(`/api/v1/materials/${up.data.id}`)).data; return x.status === 'failed' && x; });
  assert.ok(m.statusDetail.length > 5);
  assert.equal((await c.post(`/api/v1/materials/${up.data.id}/retry`)).data.status, 'queued');
});

async function bankExam(c, extra = {}) {
  const banks = (await c.get('/api/v1/banks')).data;
  const phmd = banks.find(b => b.slug === 'phmd-111');
  const r = await c.post('/api/v1/exams/from-bank', { bankId: phmd.id, questionCount: 6, durationMinutes: 10, order: 'sequential', ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.data;
}
const correctChoice = (bankNumber) => JSON.parse(db.get("SELECT answer FROM bank_questions WHERE number = ? AND bank_id = (SELECT id FROM banks WHERE slug = 'phmd-111')", bankNumber).answer)[0];

test('examination engine: start, resume, save, submit once, and immutable results', async () => {
  const c = await newUser('exam');
  const exam = await bankExam(c);
  assert.equal(exam.questionCount, 6);
  const { attemptId } = (await c.post(`/api/v1/exams/${exam.id}/attempts`)).data;
  assert.equal((await c.post(`/api/v1/exams/${exam.id}/attempts`)).data.attemptId, attemptId, 'starting again resumes the open attempt');

  const a = (await c.get(`/api/v1/attempts/${attemptId}`)).data;
  assert.ok(a.remainingSeconds > 590 && a.remainingSeconds <= 600);
  assert.ok(!JSON.stringify(a.questions).includes('answer_key') && a.questions.every(q => !('answerKey' in q)), 'answer keys are not sent during the attempt');

  // Answer the first 4 correctly, the 5th wrongly, leave the 6th blank.
  for (let i = 0; i < 5; i++) {
    const choice = i < 4 ? correctChoice(i + 1) : (correctChoice(i + 1) + 1) % 5;
    const r = await c.put(`/api/v1/attempts/${attemptId}/answers/${a.questions[i].id}`, { response: { choice } });
    assert.equal(r.status, 200);
  }
  await c.put(`/api/v1/attempts/${attemptId}/answers/${a.questions[0].id}`, { response: { choice: correctChoice(1) }, flagged: true }); // idempotent re-save
  assert.equal((await c.put(`/api/v1/attempts/${attemptId}/answers/${a.questions[1].id}`, { response: { choice: 99 } })).status, 400);
  const reloaded = (await c.get(`/api/v1/attempts/${attemptId}`)).data;
  assert.equal(reloaded.answers[a.questions[0].id].flagged, true, 'answers survive a page reload');

  const [s1, s2] = await Promise.all([c.post(`/api/v1/attempts/${attemptId}/submit`), c.post(`/api/v1/attempts/${attemptId}/submit`)]);
  assert.equal(s1.status, 200); assert.equal(s2.status, 200);
  assert.equal(s1.data.score, 4); assert.equal(s2.data.score, 4);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM question_results WHERE attempt_id = ?', attemptId).n, 6, 'no duplicate results');
  assert.deepEqual(s1.data.counts, { correct: 4, partial: 0, incorrect: 1, unanswered: 1, pending: 0 });
  assert.ok(s1.data.questions[0].explanation.length > 20);
  assert.ok(s1.data.questions.every(q => q.method === 'deterministic'));

  const late = await c.put(`/api/v1/attempts/${attemptId}/answers/${a.questions[5].id}`, { response: { choice: 0 } });
  assert.equal(late.status, 409);
  assert.throws(() => db.run("UPDATE attempt_answers SET response = '{\"choice\":1}' WHERE attempt_id = ?", attemptId), /submitted/);
  assert.throws(() => db.run("UPDATE question_results SET awarded = 100 WHERE attempt_id = ?", attemptId), /final/);

  const other = await newUser('peeker');
  assert.equal((await other.get(`/api/v1/attempts/${attemptId}/result`)).status, 404);
  assert.equal((await other.post(`/api/v1/attempts/${attemptId}/submit`)).status, 404);
  assert.equal((await other.post(`/api/v1/exams/${exam.id}/attempts`)).status, 404);
});

test('server-side timing: an expired attempt is submitted automatically', async () => {
  const c = await newUser('timer');
  const exam = await bankExam(c, { durationMinutes: 1 });
  const { attemptId } = (await c.post(`/api/v1/exams/${exam.id}/attempts`)).data;
  const a = (await c.get(`/api/v1/attempts/${attemptId}`)).data;
  await c.put(`/api/v1/attempts/${attemptId}/answers/${a.questions[0].id}`, { response: { choice: correctChoice(1) } });
  db.run('UPDATE attempts SET deadline_at = ? WHERE id = ?', new Date(Date.now() - 60000).toISOString(), attemptId); // simulate time passing
  const after = (await c.get(`/api/v1/attempts/${attemptId}`)).data;
  assert.equal(after.status, 'submitted');
  const res = (await c.get(`/api/v1/attempts/${attemptId}/result`)).data;
  assert.equal(res.submitReason, 'time_expired');
  assert.equal(res.score, 1);
  assert.equal((await c.put(`/api/v1/attempts/${attemptId}/answers/${a.questions[1].id}`, { response: { choice: 0 } })).status, 409);
});

test('negative marking never drives the total below zero', async () => {
  const c = await newUser('neg');
  const exam = await bankExam(c, { negativeMarking: 0.5 });
  const { attemptId } = (await c.post(`/api/v1/exams/${exam.id}/attempts`)).data;
  const a = (await c.get(`/api/v1/attempts/${attemptId}`)).data;
  await c.put(`/api/v1/attempts/${attemptId}/answers/${a.questions[0].id}`, { response: { choice: correctChoice(1) } });
  for (let i = 1; i < 4; i++) await c.put(`/api/v1/attempts/${attemptId}/answers/${a.questions[i].id}`, { response: { choice: (correctChoice(i + 1) + 1) % 5 } });
  const r = (await c.post(`/api/v1/attempts/${attemptId}/submit`)).data;
  assert.equal(r.score, 0); // 1 - 3 * 0.5 = -0.5 -> 0
  const d = await bankExam(c, { negativeMarking: 0.25 });
  const at = (await c.post(`/api/v1/exams/${d.id}/attempts`)).data.attemptId;
  const q = (await c.get(`/api/v1/attempts/${at}`)).data.questions;
  await c.put(`/api/v1/attempts/${at}/answers/${q[0].id}`, { response: { choice: correctChoice(1) } });
  await c.put(`/api/v1/attempts/${at}/answers/${q[1].id}`, { response: { choice: correctChoice(2) } });
  await c.put(`/api/v1/attempts/${at}/answers/${q[2].id}`, { response: { choice: (correctChoice(3) + 1) % 5 } });
  assert.equal((await c.post(`/api/v1/attempts/${at}/submit`)).data.score, 1.75);
});

test('leaderboard points follow the published rules and cannot be farmed', async () => {
  const c = await newUser('scorer');
  const answerAll = async (exam) => {
    const { attemptId } = (await c.post(`/api/v1/exams/${exam.id}/attempts`)).data;
    const a = (await c.get(`/api/v1/attempts/${attemptId}`)).data;
    for (let i = 0; i < a.questions.length; i++) await c.put(`/api/v1/attempts/${attemptId}/answers/${a.questions[i].id}`, { response: { choice: correctChoice(i + 1) } });
    return (await c.post(`/api/v1/attempts/${attemptId}/submit`)).data;
  };
  const e1 = await bankExam(c);
  await answerAll(e1);
  const points = () => db.get('SELECT COALESCE(SUM(points), 0) AS p FROM score_events WHERE user_id = ?', c.user.id).p;
  assert.equal(points(), 60);
  await answerAll(e1);            // second attempt of the same exam
  assert.equal(points(), 60);
  await answerAll(await bankExam(c)); // a new exam with the same bank questions
  assert.equal(points(), 60);
  const small = await bankExam(c, { questionCount: 3 });
  await answerAll(small);         // fewer than 5 objective questions
  assert.equal(points(), 60);
  const lb = (await c.get('/api/v1/leaderboard?scope=global&period=all')).data;
  assert.ok(lb.items.some(x => x.userId === c.user.id && x.points === 60));
  assert.equal(lb.me.points, 60);
  await c.patch('/api/v1/me/settings', { showOnLeaderboard: false });
  const hidden = (await new Client().get('/api/v1/leaderboard')).status;
  assert.equal(hidden, 401);
  const lb2 = (await c.get('/api/v1/leaderboard?scope=global&period=all')).data;
  assert.ok(!lb2.items.some(x => x.userId === c.user.id));
  assert.equal(lb2.hiddenByPrivacy, true);
  const ach = (await c.get('/api/v1/me/achievements')).data.map(a => a.code);
  assert.ok(ach.includes('first_exam') && ach.includes('perfect_score'));
});

test('friends, privacy settings and challenges', async () => {
  const a = await newUser('ama'); const k = await newUser('kwame');
  assert.equal((await a.get(`/api/v1/users/${k.user.id}`)).data.restricted, true, 'profiles default to friends-only');
  const found = (await a.get(`/api/v1/users?q=${k.user.username}`)).data;
  assert.equal(found[0].relation, 'none');
  await a.post('/api/v1/friends/requests', { userId: k.user.id });
  assert.equal((await a.post('/api/v1/friends/requests', { userId: k.user.id })).status, 409);
  const inc = (await k.get('/api/v1/friends')).data.incoming;
  assert.equal(inc.length, 1);
  assert.equal((await a.post(`/api/v1/friends/requests/${inc[0].friendshipId}/accept`)).status, 404, 'only the addressee can accept');
  await k.post(`/api/v1/friends/requests/${inc[0].friendshipId}/accept`);
  const prof = (await a.get(`/api/v1/users/${k.user.id}`)).data;
  assert.equal(prof.restricted, false);
  await k.patch('/api/v1/me/settings', { profileVisibility: 'nobody' });
  assert.equal((await a.get(`/api/v1/users/${k.user.id}`)).data.restricted, true);

  const bank = (await a.get('/api/v1/banks')).data.find(b => b.slug === 'phmd-111');
  const ch = (await a.post('/api/v1/challenges', { opponentId: k.user.id, bankId: bank.id, questionCount: 5, durationMinutes: 5 })).data;
  assert.equal((await a.post(`/api/v1/exams/${ch.examId}/attempts`)).status, 409, 'cannot start before acceptance');
  assert.equal((await k.post(`/api/v1/exams/${ch.examId}/attempts`)).status, 404);
  await k.post(`/api/v1/challenges/${ch.id}/accept`);
  const play = async (c, right) => {
    const { attemptId } = (await c.post(`/api/v1/exams/${ch.examId}/attempts`)).data;
    const at = (await c.get(`/api/v1/attempts/${attemptId}`)).data;
    for (let i = 0; i < right; i++) {
      const bq = db.get('SELECT bank_question_id FROM questions WHERE id = ?', at.questions[i].id).bank_question_id;
      const ans = JSON.parse(db.get('SELECT answer FROM bank_questions WHERE id = ?', bq).answer)[0];
      await c.put(`/api/v1/attempts/${attemptId}/answers/${at.questions[i].id}`, { response: { choice: ans } });
    }
    return (await c.post(`/api/v1/attempts/${attemptId}/submit`)).data;
  };
  await play(a, 2);
  await play(k, 4);
  assert.equal((await k.post(`/api/v1/exams/${ch.examId}/attempts`)).status, 409, 'one attempt per player');
  const list = (await a.get('/api/v1/challenges')).data;
  assert.equal(list[0].status, 'completed');
  assert.equal(list[0].winnerId, k.user.id);
  assert.ok(db.get("SELECT 1 FROM score_events WHERE user_id = ? AND kind = 'challenge_win'", k.user.id));

  const stranger = await newUser('stranger');
  assert.equal((await stranger.post('/api/v1/challenges', { opponentId: a.user.id, bankId: bank.id, questionCount: 5, durationMinutes: 5 })).status, 403);
});

test('notebooks: autosave versions, conflicts, history, recovery and search', async () => {
  const c = await newUser('notes');
  const nb = (await c.post('/api/v1/notebooks', { title: 'Chemistry notes' })).data;
  const pageId = nb.pages[0].id;
  const s1 = (await c.put(`/api/v1/pages/${pageId}`, { title: 'Atoms', content: '# Atoms\nAn isotope has a different number of neutrons.', baseVersion: 1 })).data;
  assert.equal(s1.version, 2);
  const stale = await c.put(`/api/v1/pages/${pageId}`, { content: 'from another tab', baseVersion: 1 });
  assert.equal(stale.status, 409);
  assert.equal(stale.error.code, 'version_conflict');
  assert.match(stale.error.details.current.content, /isotope/);
  db.run("UPDATE page_versions SET created_at = '2020-01-01T00:00:00.000Z' WHERE page_id = ?", pageId); // make the next save a new history entry
  await c.put(`/api/v1/pages/${pageId}`, { content: 'Second draft', baseVersion: 2 });
  const versions = (await c.get(`/api/v1/pages/${pageId}/versions`)).data;
  assert.equal(versions.length, 2);
  const old = (await c.get(`/api/v1/pages/${pageId}/versions/${versions[1].id}`)).data;
  assert.match(old.content, /isotope/);
  const hits = (await c.get('/api/v1/search?q=Second draft')).data.notes;
  assert.equal(hits[0].pageId, pageId);
  await c.del(`/api/v1/pages/${pageId}`);
  assert.equal((await c.get(`/api/v1/pages/${pageId}`)).status, 404);
  assert.equal((await c.post(`/api/v1/pages/${pageId}/restore`)).data.content, 'Second draft');
});

test('AI features report clearly when no provider is configured, and the rest keeps working', async () => {
  const c = await newUser('noai');
  const course = (await c.post('/api/v1/courses', { title: 'Biology' })).data;
  const gen = await c.post('/api/v1/exams/generate', { courseId: course.id, materialIds: [1], questionCount: 5, durationMinutes: 10, difficulty: 'easy', types: ['mcq'] });
  assert.equal(gen.status, 503);
  assert.equal(gen.error.code, 'ai_disabled');
  const conv = (await c.post('/api/v1/conversations', { courseId: course.id })).data;
  assert.equal((await c.post(`/api/v1/conversations/${conv.id}/messages`, { content: 'Explain osmosis' })).status, 503);
  assert.equal((await c.get(`/api/v1/conversations/${conv.id}`)).data.messages.length, 0, 'no half-written conversation is stored');
  assert.equal((await c.get('/api/v1/dashboard')).status, 200);
});

test('account deletion removes the user’s records and stored files', async () => {
  const c = await newUser('leaver');
  const course = (await c.post('/api/v1/courses', { title: 'To delete' })).data;
  const up = (await c.req('PUT', `/api/v1/courses/${course.id}/materials`, { raw: fixture('sample.docx'), headers: { 'X-File-Name': 'x.docx' } })).data;
  const key = db.get('SELECT f.storage_key FROM materials m JOIN files f ON f.id = m.file_id WHERE m.id = ?', up.id).storage_key;
  assert.ok(fs.existsSync(path.join(dir, 'storage', key)));
  assert.equal((await c.post('/api/v1/me/delete', { password: 'wrong', confirm: 'DELETE' })).status, 400);
  assert.equal((await c.post('/api/v1/me/delete', { password: 'a-strong-password-1', confirm: 'DELETE' })).status, 200);
  assert.ok(!fs.existsSync(path.join(dir, 'storage', key)));
  assert.equal(db.get('SELECT COUNT(*) AS n FROM courses WHERE user_id = ?', c.user.id).n, 0);
  assert.equal((await c.get('/api/v1/courses')).status, 401);
});

test('health checks and unknown routes', async () => {
  const c = new Client();
  assert.equal((await c.get('/health')).data.status, 'ok');
  assert.equal((await c.get('/health/ready')).data.status, 'ready');
  assert.equal((await c.get('/api/v1/nope')).status, 404);
  assert.equal((await c.req('DELETE', '/api/v1/banks')).status, 405);
  const bad = await c.req('POST', '/api/v1/auth/login', { raw: '{bad json', headers: { 'Content-Type': 'application/json' } });
  assert.equal(bad.status, 400);
});
