'use strict';
// Examinations: creation (from a question bank or generated from materials), attempts with
// server-authoritative timing, answer persistence, idempotent submission and marking.
const db = require('../db');
const jobs = require('./jobs');
const Q = require('./questions');
const courses = require('./courses');
const { now, json, addMs, stripHtml } = require('../util');
const { notFound, badRequest, conflict } = require('../http/errors');
const { activity } = require('./audit');
const scoring = require('./scoring');

const GRACE_MS = 5000; // network allowance after the deadline for saves already in flight

const STYLES = {
  standard: 'Standard practice examination', lecturer: 'Lecturer-style examination', past_question: 'Past-question-inspired examination',
  topic_focused: 'Topic-focused examination', comprehensive: 'Comprehensive examination', difficult: 'Difficult examination', timed_mock: 'Timed mock examination',
};

function examRow(id) { return db.get('SELECT * FROM exams WHERE id = ?', id); }

function challengeFor(userId, examId) {
  return db.get("SELECT * FROM challenges WHERE exam_id = ? AND (challenger_id = ? OR opponent_id = ?)", examId, userId, userId);
}

// Owner, or an opponent who accepted a challenge on this exam.
function accessibleExam(userId, examId) {
  const e = examRow(examId);
  if (!e) throw notFound('Examination');
  if (e.user_id === userId) return e;
  const ch = challengeFor(userId, examId);
  if (ch && ch.opponent_id === userId && ['accepted', 'completed'].includes(ch.status)) return e;
  throw notFound('Examination');
}

function shape(e, extra = {}) {
  const settings = json(e.settings, {});
  return {
    id: e.id, title: e.title, source: e.source, style: e.style, styleLabel: STYLES[e.style] || e.style, difficulty: e.difficulty,
    durationMinutes: e.duration_minutes, negativeMarking: e.negative_marking, instructions: e.instructions, status: e.status,
    statusDetail: e.status_detail, totalMarks: e.total_marks, courseId: e.course_id, bankId: e.bank_id, createdAt: e.created_at,
    questionCount: db.get('SELECT COUNT(*) AS n FROM questions WHERE exam_id = ?', e.id).n,
    isChallenge: !!settings.challenge, ...extra,
  };
}

const DEFAULT_INSTRUCTIONS = (minutes, negative) => [
  `You have ${minutes} minute${minutes === 1 ? '' : 's'}. The timer is kept by the server and continues if you close the page.`,
  'Your answers are saved as you go. You can leave and come back to an attempt that is still open.',
  'The examination is submitted automatically when time runs out.',
  negative > 0 ? `Negative marking: a wrong multiple-choice or true/false answer loses ${Math.round(negative * 100)}% of that question's marks. Unanswered questions lose nothing.` : 'There is no negative marking.',
].join('\n');

function insertQuestions(examId, list, sectionCount) {
  const sections = [];
  const n = Math.max(1, Math.min(sectionCount || 1, list.length));
  for (let i = 0; i < n; i++) {
    sections.push(Number(db.run('INSERT INTO exam_sections (exam_id, title, position) VALUES (?, ?, ?)', examId, `Section ${String.fromCharCode(65 + i)}`, i).lastInsertRowid));
  }
  const per = Math.ceil(list.length / n);
  let total = 0;
  list.forEach((q, i) => {
    db.run(`INSERT INTO questions (exam_id, section_id, position, type, stem, stem_is_html, data, answer_key, explanation, explanation_is_html, marks, topic, support, source_refs, bank_question_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      examId, sections[Math.min(n - 1, Math.floor(i / per))], i + 1, q.type, q.stem, q.stemIsHtml ? 1 : 0, JSON.stringify(q.data || {}), JSON.stringify(q.answerKey),
      q.explanation || '', q.explanationIsHtml ? 1 : 0, q.marks, q.topic || '', q.support, JSON.stringify(q.sourceRefs || []), q.bankQuestionId || null);
    total += q.marks;
  });
  db.run('UPDATE exams SET total_marks = ? WHERE id = ?', total, examId);
}

function shuffleInPlace(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// Builds an exam from a shared question bank. Works without any AI provider.
function createFromBank(userId, s) {
  const bank = db.get('SELECT * FROM banks WHERE id = ?', s.bankId);
  if (!bank) throw notFound('Question bank');
  if (s.courseId) courses.ownCourse(userId, s.courseId);
  const where = ['bank_id = ?']; const params = [bank.id];
  if (s.topicIds?.length) { where.push(`topic_id IN (${s.topicIds.map(() => '?').join(',')})`); params.push(...s.topicIds); }
  const pool = db.all(`SELECT bq.*, t.name AS topic FROM bank_questions bq JOIN bank_topics t ON t.id = bq.topic_id WHERE ${where.map(w => 'bq.' + w).join(' AND ')}`, ...params);
  if (!pool.length) throw badRequest('No questions match the selected topics.');
  const picked = (s.order === 'sequential' ? pool.sort((a, b) => a.number - b.number) : shuffleInPlace(pool)).slice(0, s.questionCount);
  const marks = s.marksPerQuestion || 1;
  const list = picked.map(bq => {
    const options = json(bq.options, []); const answer = json(bq.answer, []);
    const checked = Q.checkQuestion({ type: 'mcq', stem: bq.stem, data: { options }, answerKey: { correct: answer }, explanation: bq.explanation });
    return { ...checked, stemIsHtml: true, explanationIsHtml: true, marks, topic: bq.topic, support: 'bank', bankQuestionId: bq.id, sourceRefs: [{ bank: bank.title, number: bq.number }] };
  });
  const title = s.title || `${bank.title}${s.topicIds?.length === 1 ? ' – ' + db.get('SELECT name FROM bank_topics WHERE id = ?', s.topicIds[0]).name : ''}`;
  return db.tx(() => {
    const r = db.run(`INSERT INTO exams (user_id, course_id, bank_id, title, source, style, difficulty, duration_minutes, negative_marking, instructions, status, settings, created_at)
      VALUES (?, ?, ?, ?, 'bank', ?, 'medium', ?, ?, ?, 'ready', ?, ?)`, userId, s.courseId || null, bank.id, title.slice(0, 200), s.style || 'standard', s.durationMinutes, s.negativeMarking || 0,
      DEFAULT_INSTRUCTIONS(s.durationMinutes, s.negativeMarking || 0), JSON.stringify({ challenge: !!s.challenge }), now());
    const id = Number(r.lastInsertRowid);
    insertQuestions(id, list, s.sections || 1);
    return id;
  });
}

// Creates an exam record and queues AI generation from the student's own materials.
function createFromMaterials(userId, s, materialsSvc, ai) {
  ai.assertAvailable(userId);
  courses.ownCourse(userId, s.courseId);
  if (s.topicId) courses.ownTopic(userId, s.courseId, s.topicId);
  const materialIds = materialsSvc.ownedMaterialIds(userId, s.materialIds);
  const marksPerType = { ...Q.DEFAULT_MARKS, ...(s.marksPerType || {}) };
  const settings = { materialIds, types: s.types, questionCount: s.questionCount, sections: s.sections || 1, marksPerType, customInstructions: s.customInstructions || '', topicId: s.topicId || null };
  const topicName = s.topicId ? db.get('SELECT title FROM topics WHERE id = ?', s.topicId).title : '';
  const course = db.get('SELECT title, code FROM courses WHERE id = ?', s.courseId);
  const title = s.title || `${course.code || course.title}${topicName ? ' – ' + topicName : ''} (${STYLES[s.style] || 'Practice'})`;
  const id = db.tx(() => Number(db.run(`INSERT INTO exams (user_id, course_id, title, source, style, difficulty, duration_minutes, negative_marking, instructions, status, status_detail, settings, created_at)
    VALUES (?, ?, ?, 'ai', ?, ?, ?, ?, ?, 'generating', 'Waiting to start', ?, ?)`, userId, s.courseId, title.slice(0, 200), s.style, s.difficulty, s.durationMinutes, s.negativeMarking || 0,
    DEFAULT_INSTRUCTIONS(s.durationMinutes, s.negativeMarking || 0), JSON.stringify(settings), now()).lastInsertRowid));
  jobs.enqueue('generate_exam', { examId: id }, { idempotencyKey: `generate_exam:${id}`, maxAttempts: 2 });
  return id;
}

function list(userId, { courseId, limit = 50, offset = 0 } = {}) {
  const where = ['(e.user_id = ? OR e.id IN (SELECT exam_id FROM challenges WHERE opponent_id = ? AND status IN (\'accepted\',\'completed\')))']; const params = [userId, userId];
  if (courseId) { where.push('e.course_id = ?'); params.push(courseId); }
  const rows = db.all(`SELECT e.*,
      (SELECT COUNT(*) FROM attempts a WHERE a.exam_id = e.id AND a.user_id = ? AND a.status = 'submitted') AS attempts,
      (SELECT MAX(a.score * 100.0 / NULLIF(a.max_score - a.pending_marks, 0)) FROM attempts a WHERE a.exam_id = e.id AND a.user_id = ? AND a.status = 'submitted') AS best,
      (SELECT a.id FROM attempts a WHERE a.exam_id = e.id AND a.user_id = ? AND a.status = 'in_progress') AS open_attempt
    FROM exams e WHERE ${where.join(' AND ')} ORDER BY e.created_at DESC LIMIT ? OFFSET ?`, userId, userId, userId, ...params, limit, offset);
  return rows.map(e => shape(e, { attempts: e.attempts, bestPercent: e.best === null ? null : Math.round(e.best), openAttemptId: e.open_attempt, owned: e.user_id === userId }));
}

function get(userId, examId) {
  const e = accessibleExam(userId, examId);
  const sections = db.all('SELECT id, title, position FROM exam_sections WHERE exam_id = ? ORDER BY position', examId);
  const typeCounts = db.all('SELECT type, COUNT(*) AS n, SUM(marks) AS marks FROM questions WHERE exam_id = ? GROUP BY type', examId).map(r => ({ type: r.type, label: Q.TYPE_LABELS[r.type], count: r.n, marks: r.marks }));
  const attempts = db.all("SELECT id, status, score, max_score, pending_marks, started_at, submitted_at, attempt_no FROM attempts WHERE exam_id = ? AND user_id = ? ORDER BY attempt_no DESC", examId, userId)
    .map(a => ({ id: a.id, status: a.status, score: a.score, maxScore: a.max_score, pendingMarks: a.pending_marks, startedAt: a.started_at, submittedAt: a.submitted_at, attemptNo: a.attempt_no }));
  const ch = challengeFor(userId, examId);
  return shape(e, { sections, typeCounts, attempts, owned: e.user_id === userId, challenge: ch ? { id: ch.id, status: ch.status } : null });
}

function remove(userId, examId) {
  const e = examRow(examId);
  if (!e || e.user_id !== userId) throw notFound('Examination');
  if (db.get("SELECT 1 FROM challenges WHERE exam_id = ? AND status IN ('pending','accepted')", examId)) throw conflict('This examination is part of an open challenge and cannot be deleted yet.');
  if (db.get("SELECT 1 FROM attempts WHERE exam_id = ? AND status = 'submitted'", examId)) throw conflict('This examination has submitted attempts. Its results are kept as a permanent record.');
  db.run('DELETE FROM exams WHERE id = ?', examId);
}

// ----- Attempts -----

function startAttempt(userId, examId) {
  const e = accessibleExam(userId, examId);
  if (e.status !== 'ready') throw conflict(e.status === 'generating' ? 'This examination is still being generated.' : 'This examination could not be generated.');
  const ch = challengeFor(userId, examId);
  if (ch && ch.status === 'pending') throw conflict('Your friend has not accepted this challenge yet.');
  if (ch && ch.status === 'declined') throw conflict('This challenge was declined.');
  return db.tx(() => {
    const open = db.get("SELECT * FROM attempts WHERE exam_id = ? AND user_id = ? AND status = 'in_progress'", examId, userId);
    if (open) {
      if (Date.parse(open.deadline_at) + GRACE_MS > Date.now()) return open.id; // resume
      finalize(open.id, 'time_expired');
    }
    if (ch && db.get("SELECT 1 FROM attempts WHERE exam_id = ? AND user_id = ? AND status = 'submitted'", examId, userId)) throw conflict('Each player gets one attempt in a challenge.');
    const no = db.get('SELECT COALESCE(MAX(attempt_no), 0) + 1 AS n FROM attempts WHERE exam_id = ? AND user_id = ?', examId, userId).n;
    const started = Date.now();
    const r = db.run("INSERT INTO attempts (exam_id, user_id, started_at, deadline_at, status, attempt_no) VALUES (?, ?, ?, ?, 'in_progress', ?)",
      examId, userId, new Date(started).toISOString(), addMs(e.duration_minutes * 60000, started), no);
    return Number(r.lastInsertRowid);
  });
}

function ownAttempt(userId, attemptId) {
  const a = db.get('SELECT * FROM attempts WHERE id = ? AND user_id = ?', attemptId, userId);
  if (!a) throw notFound('Attempt');
  return a;
}

// Submits any attempt whose time has run out. Called on every read of an attempt and by a periodic sweep.
function expireIfDue(a) {
  if (a.status === 'in_progress' && Date.parse(a.deadline_at) + GRACE_MS <= Date.now()) {
    db.tx(() => { const fresh = db.get('SELECT status FROM attempts WHERE id = ?', a.id); if (fresh.status === 'in_progress') finalize(a.id, 'time_expired'); });
    return db.get('SELECT * FROM attempts WHERE id = ?', a.id);
  }
  return a;
}

function sweepExpired() {
  const due = db.all("SELECT * FROM attempts WHERE status = 'in_progress' AND deadline_at < ?", new Date(Date.now() - GRACE_MS).toISOString());
  for (const a of due) expireIfDue(a);
  return due.length;
}

function getAttempt(userId, attemptId) {
  let a = ownAttempt(userId, attemptId);
  a = expireIfDue(a);
  const e = examRow(a.exam_id);
  const questions = db.all('SELECT * FROM questions WHERE exam_id = ? ORDER BY position', a.exam_id);
  const answers = Object.fromEntries(db.all('SELECT question_id, response, flagged FROM attempt_answers WHERE attempt_id = ?', a.id).map(r => [r.question_id, { response: json(r.response, null), flagged: !!r.flagged }]));
  const sections = db.all('SELECT id, title FROM exam_sections WHERE exam_id = ? ORDER BY position', a.exam_id);
  return {
    id: a.id, examId: a.exam_id, title: e.title, instructions: e.instructions, status: a.status, startedAt: a.started_at, deadlineAt: a.deadline_at,
    serverNow: now(), remainingSeconds: Math.max(0, Math.floor((Date.parse(a.deadline_at) - Date.now()) / 1000)), negativeMarking: e.negative_marking,
    sections, questions: questions.map(Q.forStudent), answers,
  };
}

function checkResponse(type, data, response) {
  if (response === null || response === undefined) return null;
  if (typeof response !== 'object' || Array.isArray(response)) throw badRequest('Invalid answer format.');
  switch (type) {
    case 'mcq': if (response.choice === null) return null; if (!Number.isInteger(response.choice) || response.choice < 0 || response.choice >= data.options.length) throw badRequest('Choose one of the options.'); return { choice: response.choice };
    case 'true_false': if (response.value === null) return null; if (typeof response.value !== 'boolean') throw badRequest('Answer true or false.'); return { value: response.value };
    case 'matching': {
      const m = response.matches;
      if (!Array.isArray(m) || m.length !== data.left.length || m.some(x => x !== null && (!Number.isInteger(x) || x < 0 || x >= data.right.length))) throw badRequest('Invalid matching answer.');
      return { matches: m };
    }
    case 'numerical': { const v = String(response.value ?? '').slice(0, 60); return v.trim() ? { value: v } : null; }
    default: { const t = String(response.text ?? ''); if (t.length > 20000) throw badRequest('This answer is too long (20,000 characters maximum).'); return t.trim() ? { text: t } : null; }
  }
}

function saveAnswer(userId, attemptId, questionId, { response, flagged }) {
  const a = expireIfDue(ownAttempt(userId, attemptId));
  if (a.status !== 'in_progress') throw conflict('This attempt has already been submitted, so answers can no longer change.', 'attempt_closed');
  const q = db.get('SELECT type, data FROM questions WHERE id = ? AND exam_id = ?', questionId, a.exam_id);
  if (!q) throw notFound('Question');
  const existing = db.get('SELECT response, flagged FROM attempt_answers WHERE attempt_id = ? AND question_id = ?', attemptId, questionId);
  const clean = response === undefined ? json(existing?.response, null) : checkResponse(q.type, json(q.data, {}), response);
  const flag = flagged === undefined ? (existing?.flagged || 0) : (flagged ? 1 : 0);
  db.run(`INSERT INTO attempt_answers (attempt_id, question_id, response, flagged, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(attempt_id, question_id) DO UPDATE SET response = excluded.response, flagged = excluded.flagged, updated_at = excluded.updated_at`,
    attemptId, questionId, clean === null ? null : JSON.stringify(clean), flag, now());
  return { saved: true, savedAt: now(), remainingSeconds: Math.max(0, Math.floor((Date.parse(a.deadline_at) - Date.now()) / 1000)) };
}

// Marks and closes an attempt. Must run inside a transaction.
function finalize(attemptId, reason) {
  const a = db.get('SELECT * FROM attempts WHERE id = ?', attemptId);
  if (a.status === 'submitted') return false;
  const e = examRow(a.exam_id);
  const questions = db.all('SELECT * FROM questions WHERE exam_id = ? ORDER BY position', a.exam_id);
  const answers = Object.fromEntries(db.all('SELECT question_id, response FROM attempt_answers WHERE attempt_id = ?', attemptId).map(r => [r.question_id, json(r.response, null)]));
  let score = 0, max = 0, pending = 0; let needsAi = false;
  for (const q of questions) {
    max += q.marks;
    const resp = answers[q.id];
    let res = Q.markDeterministic(q.type, json(q.answer_key, {}), resp, q.marks, e.negative_marking);
    if (!res) {
      if (!resp || !String(resp.text ?? '').trim()) res = { method: 'deterministic', outcome: 'unanswered', awarded: 0, feedback: '' };
      else { res = { method: 'pending', outcome: 'pending', awarded: 0, feedback: '' }; pending += q.marks; needsAi = true; }
    }
    score += res.awarded;
    db.run('INSERT INTO question_results (attempt_id, question_id, method, outcome, awarded, max_marks, feedback) VALUES (?, ?, ?, ?, ?, ?, ?)',
      attemptId, q.id, res.method, res.outcome, res.awarded, q.marks, res.feedback);
  }
  score = Math.max(0, Math.round(score * 100) / 100);
  db.run("UPDATE attempts SET status = 'submitted', submitted_at = ?, submit_reason = ?, score = ?, max_score = ?, pending_marks = ? WHERE id = ?", now(), reason, score, max, pending, attemptId);
  scoring.onAttemptSubmitted(attemptId);
  if (needsAi) {
    const ai = require('./ai/provider');
    if (ai.enabled()) jobs.enqueue('mark_attempt', { attemptId }, { idempotencyKey: `mark_attempt:${attemptId}`, maxAttempts: 3 });
  }
  activity(a.user_id, `Completed "${e.title}" (${score}/${max}${pending ? ', some answers awaiting marking' : ''})`, `#/results/${attemptId}`);
  return true;
}

function submit(userId, attemptId) {
  const a = ownAttempt(userId, attemptId);
  db.tx(() => {
    const fresh = db.get('SELECT status, deadline_at FROM attempts WHERE id = ?', attemptId);
    if (fresh.status === 'submitted') return; // idempotent: a repeated submit returns the same result
    finalize(attemptId, Date.parse(fresh.deadline_at) + GRACE_MS <= Date.now() ? 'time_expired' : 'manual');
  });
  return result(userId, a.id);
}

function result(userId, attemptId) {
  let a = ownAttempt(userId, attemptId);
  a = expireIfDue(a);
  if (a.status !== 'submitted') throw conflict('This attempt is still in progress.', 'attempt_open');
  const e = examRow(a.exam_id);
  const rows = db.all(`SELECT q.*, r.method, r.outcome, r.awarded, r.max_marks, r.feedback, aa.response FROM questions q
    JOIN question_results r ON r.question_id = q.id AND r.attempt_id = ? LEFT JOIN attempt_answers aa ON aa.question_id = q.id AND aa.attempt_id = ? WHERE q.exam_id = ? ORDER BY q.position`, a.id, a.id, a.exam_id);
  const counts = { correct: 0, partial: 0, incorrect: 0, unanswered: 0, pending: 0 };
  const topics = {};
  for (const r of rows) {
    counts[r.outcome]++;
    const t = r.topic || 'General';
    topics[t] ??= { topic: t, awarded: 0, marked: 0, questions: 0 };
    topics[t].questions++;
    if (r.method !== 'pending') { topics[t].awarded += Math.max(0, r.awarded); topics[t].marked += r.max_marks; }
  }
  const topicList = Object.values(topics).map(t => ({ ...t, percent: t.marked ? Math.round(t.awarded * 100 / t.marked) : null })).sort((x, y) => (x.percent ?? 101) - (y.percent ?? 101));
  const markedMax = a.max_score - a.pending_marks;
  return {
    attemptId: a.id, examId: e.id, title: e.title, status: a.status, submittedAt: a.submitted_at, submitReason: a.submit_reason, attemptNo: a.attempt_no,
    score: a.score, maxScore: a.max_score, pendingMarks: a.pending_marks, percent: markedMax > 0 ? Math.round(a.score * 100 / markedMax) : null,
    counts, topics: topicList,
    weakTopics: topicList.filter(t => t.percent !== null && t.percent < 60).map(t => t.topic),
    questions: rows.map(r => ({
      id: r.id, position: r.position, type: r.type, typeLabel: Q.TYPE_LABELS[r.type], stem: r.stem, stemIsHtml: !!r.stem_is_html, data: json(r.data, {}),
      answerKey: json(r.answer_key, {}), explanation: r.explanation, explanationIsHtml: !!r.explanation_is_html, marks: r.marks, topic: r.topic, support: r.support,
      sourceRefs: json(r.source_refs, []), response: json(r.response, null), method: r.method, outcome: r.outcome, awarded: r.awarded, feedback: r.feedback,
    })),
  };
}

function recentAttempts(userId, limit = 10) {
  return db.all(`SELECT a.id, a.score, a.max_score, a.pending_marks, a.submitted_at, e.title, e.id AS exam_id FROM attempts a JOIN exams e ON e.id = a.exam_id
    WHERE a.user_id = ? AND a.status = 'submitted' ORDER BY a.submitted_at DESC LIMIT ?`, userId, limit)
    .map(r => ({ attemptId: r.id, examId: r.exam_id, title: r.title, score: r.score, maxScore: r.max_score, pendingMarks: r.pending_marks, submittedAt: r.submitted_at,
      percent: r.max_score - r.pending_marks > 0 ? Math.round(r.score * 100 / (r.max_score - r.pending_marks)) : null }));
}

module.exports = { STYLES, createFromBank, createFromMaterials, insertQuestions, list, get, remove, startAttempt, getAttempt, saveAnswer, submit, result, recentAttempts, sweepExpired, accessibleExam, examRow, GRACE_MS, stripHtml };
