'use strict';
// Learning analytics computed from real attempts. Where there is too little data, the response
// says so instead of showing a misleading figure.
const db = require('../db');
const Q = require('./questions');
const scoring = require('./scoring');
const exams = require('./exams');
const social = require('./social');
const courses = require('./courses');

const MIN_ATTEMPTS = 3;    // before showing averages and trends
const MIN_QUESTIONS = 5;   // per topic / question type before showing accuracy

function overview(userId, { courseId } = {}) {
  if (courseId) courses.ownCourse(userId, courseId);
  const courseFilter = courseId ? 'AND e.course_id = ?' : '';
  const p = courseId ? [courseId] : [];
  const attempts = db.all(`SELECT a.id, a.score, a.max_score, a.pending_marks, a.submitted_at, e.title FROM attempts a JOIN exams e ON e.id = a.exam_id
    WHERE a.user_id = ? AND a.status = 'submitted' ${courseFilter} ORDER BY a.submitted_at`, userId, ...p);
  const pct = (a) => (a.max_score - a.pending_marks > 0 ? a.score * 100 / (a.max_score - a.pending_marks) : null);
  const valid = attempts.filter(a => pct(a) !== null);
  const enough = valid.length >= MIN_ATTEMPTS;
  const avg = enough ? Math.round(valid.reduce((s, a) => s + pct(a), 0) / valid.length) : null;
  let improvement = null;
  if (valid.length >= 6) {
    const half = Math.floor(valid.length / 2);
    const first = valid.slice(0, half).reduce((s, a) => s + pct(a), 0) / half;
    const last = valid.slice(-half).reduce((s, a) => s + pct(a), 0) / half;
    improvement = Math.round(last - first);
  }
  const trend = enough ? valid.slice(-15).map(a => ({ attemptId: a.id, title: a.title, date: a.submitted_at, percent: Math.round(pct(a)) })) : [];

  const results = db.all(`SELECT q.type, q.topic, r.outcome, r.awarded, r.max_marks FROM question_results r JOIN questions q ON q.id = r.question_id
    JOIN attempts a ON a.id = r.attempt_id JOIN exams e ON e.id = a.exam_id WHERE a.user_id = ? AND r.method <> 'pending' ${courseFilter}`, userId, ...p);
  const group = (keyFn) => {
    const g = {};
    for (const r of results) {
      const k = keyFn(r); g[k] ??= { key: k, questions: 0, correct: 0, awarded: 0, max: 0 };
      g[k].questions++; if (r.outcome === 'correct') g[k].correct++; g[k].awarded += Math.max(0, r.awarded); g[k].max += r.max_marks;
    }
    return Object.values(g).map(x => ({ ...x, percent: x.questions >= MIN_QUESTIONS && x.max > 0 ? Math.round(x.awarded * 100 / x.max) : null }));
  };
  const byType = group(r => r.type).map(x => ({ type: x.key, label: Q.TYPE_LABELS[x.key], questions: x.questions, percent: x.percent })).sort((a, b) => b.questions - a.questions);
  const byTopic = group(r => r.topic || 'General').map(x => ({ topic: x.key, questions: x.questions, percent: x.percent }))
    .sort((a, b) => (a.percent ?? 999) - (b.percent ?? 999));
  const mastery = (pctv) => (pctv === null ? 'Not enough data' : pctv >= 80 ? 'Strong' : pctv >= 60 ? 'Developing' : 'Needs work');

  const activeDays = new Set(attempts.filter(a => Date.parse(a.submitted_at) > Date.now() - 28 * 86400000).map(a => a.submitted_at.slice(0, 10))).size;
  return {
    attempts: attempts.length,
    enoughData: enough,
    minAttempts: MIN_ATTEMPTS,
    averagePercent: avg,
    improvement,
    trend,
    byType,
    byTopic: byTopic.map(t => ({ ...t, mastery: mastery(t.percent) })),
    weakTopics: byTopic.filter(t => t.percent !== null && t.percent < 60).slice(0, 5).map(t => t.topic),
    consistency: { activeDaysLast28: activeDays, streak: scoring.streak(userId).current },
    courseProgress: courseId ? null : courseProgressAll(userId),
  };
}

function courseProgressAll(userId) {
  return db.all(`SELECT c.id, c.title, c.code,
      (SELECT COUNT(*) FROM topics t WHERE t.course_id = c.id) AS topics,
      (SELECT COUNT(DISTINCT q.topic) FROM questions q JOIN exams e ON e.id = q.exam_id JOIN attempts a ON a.exam_id = e.id
         WHERE e.course_id = c.id AND a.user_id = c.user_id AND a.status = 'submitted' AND q.topic <> '') AS practised_topics,
      (SELECT COUNT(*) FROM attempts a JOIN exams e ON e.id = a.exam_id WHERE e.course_id = c.id AND a.user_id = c.user_id AND a.status = 'submitted') AS attempts
    FROM courses c WHERE c.user_id = ? ORDER BY c.title COLLATE NOCASE`, userId)
    .map(c => ({ courseId: c.id, title: c.title, code: c.code, topics: c.topics, practisedTopics: c.practised_topics, attempts: c.attempts }));
}

function dashboard(userId) {
  const user = db.get('SELECT display_name FROM users WHERE id = ?', userId);
  const recentCourses = db.all(`SELECT c.id, c.title, c.code, MAX(COALESCE(a.submitted_at, ''), COALESCE(m.created_at, ''), c.updated_at) AS last
    FROM courses c LEFT JOIN exams e ON e.course_id = c.id LEFT JOIN attempts a ON a.exam_id = e.id AND a.user_id = c.user_id LEFT JOIN materials m ON m.course_id = c.id AND m.deleted_at IS NULL
    WHERE c.user_id = ? GROUP BY c.id ORDER BY last DESC LIMIT 6`, userId).map(c => ({ id: c.id, title: c.title, code: c.code }));
  const goals = db.all('SELECT id, title, due_date, course_id FROM goals WHERE user_id = ? AND done_at IS NULL ORDER BY due_date IS NULL, due_date, id LIMIT 5', userId)
    .map(g => ({ id: g.id, title: g.title, dueDate: g.due_date, courseId: g.course_id }));
  const a = overview(userId);
  const openAttempts = db.all("SELECT a.id, e.title, a.deadline_at FROM attempts a JOIN exams e ON e.id = a.exam_id WHERE a.user_id = ? AND a.status = 'in_progress' AND a.deadline_at > ?", userId, new Date().toISOString())
    .map(r => ({ attemptId: r.id, title: r.title, deadlineAt: r.deadline_at }));
  const notebooks = db.all('SELECT id, title FROM notebooks WHERE user_id = ? ORDER BY updated_at DESC LIMIT 4', userId);
  return {
    displayName: user.display_name,
    courses: recentCourses,
    recentExams: exams.recentAttempts(userId, 5),
    openAttempts,
    goals,
    streak: scoring.streak(userId),
    stats: { attempts: a.attempts, averagePercent: a.averagePercent, enoughData: a.enoughData, points: scoring.totalPoints(userId) },
    weakTopics: a.weakTopics,
    notebooks,
    friendsActivity: social.friendsActivity(userId, 6),
    recentActivity: db.all('SELECT text, link, created_at FROM activities WHERE user_id = ? ORDER BY id DESC LIMIT 5', userId).map(r => ({ text: r.text, link: r.link, createdAt: r.created_at })),
  };
}

module.exports = { overview, dashboard, MIN_ATTEMPTS };
