'use strict';
// Leaderboard points, achievements and challenge results. All scoring happens on the server
// when an attempt is submitted; the browser can never award points.
//
// Scoring rules (also shown on the Leaderboard page):
//  - 10 points per correctly answered objective question, first attempt of an exam only.
//  - Exams need at least 5 objective questions to earn points.
//  - A question-bank question earns points only the first time you answer it correctly,
//    so regenerating the same practice exam does not farm points.
//  - At most 300 exam points per day (UTC).
//  - Winning a challenge: 20 points.
const db = require('../db');
const { now } = require('../util');
const { notify, activity } = require('./audit');

const POINTS_PER_CORRECT = 10;
const MIN_OBJECTIVE = 5;
const DAILY_CAP = 300;
const CHALLENGE_WIN = 20;
const RULES = { pointsPerCorrect: POINTS_PER_CORRECT, minObjectiveQuestions: MIN_OBJECTIVE, dailyCap: DAILY_CAP, challengeWin: CHALLENGE_WIN };
const OBJ = "('mcq','true_false','fill_blank','matching','numerical')";

const ACHIEVEMENTS = {
  first_exam: 'First examination completed',
  ten_exams: 'Ten examinations completed',
  perfect_score: 'Perfect score on an examination of 5+ questions',
  streak_7: 'Studied seven days in a row',
  challenge_winner: 'Won a challenge',
};

function award(userId, code) {
  const r = db.run('INSERT OR IGNORE INTO user_achievements (user_id, code, earned_at) VALUES (?, ?, ?)', userId, code, now());
  if (r.changes) notify(userId, `Achievement unlocked: ${ACHIEVEMENTS[code]}`, '#/profile');
}

function onAttemptSubmitted(attemptId) {
  const a = db.get('SELECT a.*, e.bank_id FROM attempts a JOIN exams e ON e.id = a.exam_id WHERE a.id = ?', attemptId);
  const objective = db.get(`SELECT COUNT(*) AS n FROM questions WHERE exam_id = ? AND type IN ${OBJ}`, a.exam_id).n;
  if (a.attempt_no === 1 && objective >= MIN_OBJECTIVE) {
    const correct = db.get(`SELECT COUNT(*) AS n FROM question_results r JOIN questions q ON q.id = r.question_id
      WHERE r.attempt_id = ? AND r.outcome = 'correct' AND q.type IN ${OBJ}
      AND (q.bank_question_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM question_results r2 JOIN questions q2 ON q2.id = r2.question_id JOIN attempts a2 ON a2.id = r2.attempt_id
        WHERE a2.user_id = ? AND a2.id <> ? AND a2.status = 'submitted' AND q2.bank_question_id = q.bank_question_id AND r2.outcome = 'correct'))`, attemptId, a.user_id, attemptId).n;
    const dayStart = now().slice(0, 10) + 'T00:00:00.000Z';
    const today = db.get("SELECT COALESCE(SUM(points), 0) AS p FROM score_events WHERE user_id = ? AND kind = 'exam' AND created_at >= ?", a.user_id, dayStart).p;
    const points = Math.max(0, Math.min(correct * POINTS_PER_CORRECT, DAILY_CAP - today));
    if (points > 0) db.run("INSERT OR IGNORE INTO score_events (user_id, kind, ref_id, points, bank_id, created_at) VALUES (?, 'exam', ?, ?, ?, ?)", a.user_id, attemptId, points, a.bank_id, now());
  }
  const done = db.get("SELECT COUNT(*) AS n FROM attempts WHERE user_id = ? AND status = 'submitted'", a.user_id).n;
  award(a.user_id, 'first_exam');
  if (done >= 10) award(a.user_id, 'ten_exams');
  const qn = db.get('SELECT COUNT(*) AS n FROM questions WHERE exam_id = ?', a.exam_id).n;
  const fresh = db.get('SELECT score, max_score, pending_marks FROM attempts WHERE id = ?', attemptId);
  if (qn >= 5 && fresh.pending_marks === 0 && fresh.max_score > 0 && fresh.score >= fresh.max_score) award(a.user_id, 'perfect_score');
  if (streak(a.user_id).current >= 7) award(a.user_id, 'streak_7');
  completeChallenge(a.exam_id);
}

function completeChallenge(examId) {
  const ch = db.get("SELECT * FROM challenges WHERE exam_id = ? AND status = 'accepted'", examId);
  if (!ch) return;
  const first = (uid) => db.get("SELECT score FROM attempts WHERE exam_id = ? AND user_id = ? AND status = 'submitted' ORDER BY attempt_no LIMIT 1", examId, uid);
  const s1 = first(ch.challenger_id), s2 = first(ch.opponent_id);
  if (!s1 || !s2) return;
  const winner = s1.score === s2.score ? null : (s1.score > s2.score ? ch.challenger_id : ch.opponent_id);
  db.run("UPDATE challenges SET status = 'completed', winner_id = ?, completed_at = ? WHERE id = ?", winner, now(), ch.id);
  if (winner) {
    db.run("INSERT OR IGNORE INTO score_events (user_id, kind, ref_id, points, created_at) VALUES (?, 'challenge_win', ?, ?, ?)", winner, ch.id, CHALLENGE_WIN, now());
    award(winner, 'challenge_winner');
  }
  const names = Object.fromEntries(db.all('SELECT id, display_name FROM users WHERE id IN (?, ?)', ch.challenger_id, ch.opponent_id).map(u => [u.id, u.display_name]));
  const text = winner ? `Challenge finished: ${names[winner]} won (${s1.score} – ${s2.score}).` : `Challenge finished in a draw (${s1.score} – ${s2.score}).`;
  for (const uid of [ch.challenger_id, ch.opponent_id]) { notify(uid, text, '#/friends'); activity(uid, text, '#/friends'); }
}

// Consecutive study days (UTC) ending today or yesterday.
function streak(userId) {
  const days = new Set(db.all(`
    SELECT substr(submitted_at, 1, 10) AS d FROM attempts WHERE user_id = ? AND status = 'submitted'
    UNION SELECT substr(pv.created_at, 1, 10) FROM page_versions pv JOIN notebook_pages p ON p.id = pv.page_id JOIN notebooks n ON n.id = p.notebook_id WHERE n.user_id = ?
    UNION SELECT substr(m.created_at, 1, 10) FROM ai_messages m JOIN ai_conversations c ON c.id = m.conversation_id WHERE c.user_id = ? AND m.role = 'user'
    UNION SELECT substr(created_at, 1, 10) FROM materials WHERE user_id = ?`, userId, userId, userId, userId).map(r => r.d));
  const key = (t) => new Date(t).toISOString().slice(0, 10);
  let t = Date.now();
  if (!days.has(key(t))) t -= 86400000;
  let current = 0;
  while (days.has(key(t))) { current++; t -= 86400000; }
  return { current, studiedToday: days.has(key(Date.now())) };
}

function friendIds(userId) {
  return db.all("SELECT CASE WHEN requester_id = ? THEN addressee_id ELSE requester_id END AS id FROM friendships WHERE status = 'accepted' AND (requester_id = ? OR addressee_id = ?)", userId, userId, userId).map(r => r.id);
}

function leaderboard(userId, { scope = 'global', period = 'all', bankId = null, limit = 25, offset = 0 }) {
  const since = period === 'week' ? new Date(Date.now() - 7 * 86400000).toISOString() : period === 'month' ? new Date(Date.now() - 30 * 86400000).toISOString() : '0000';
  const where = ['se.created_at >= ?']; const params = [since];
  if (bankId) { where.push("se.bank_id = ? AND se.kind = 'exam'"); params.push(bankId); }
  let userFilter = 'us.show_on_leaderboard = 1';
  const userParams = [];
  if (scope === 'friends') {
    const ids = [userId, ...friendIds(userId)];
    userFilter = `u.id IN (${ids.map(() => '?').join(',')}) AND (us.show_on_leaderboard = 1 OR u.id = ?)`;
    userParams.push(...ids, userId);
  }
  const base = `SELECT u.id, u.username, u.display_name, SUM(se.points) AS points, COUNT(DISTINCT CASE WHEN se.kind = 'exam' THEN se.ref_id END) AS exams
    FROM score_events se JOIN users u ON u.id = se.user_id JOIN user_settings us ON us.user_id = u.id
    WHERE ${where.join(' AND ')} AND ${userFilter} GROUP BY u.id`;
  const ranked = `SELECT *, RANK() OVER (ORDER BY points DESC) AS rank FROM (${base})`;
  const total = db.get(`SELECT COUNT(*) AS n FROM (${base})`, ...params, ...userParams).n;
  const rows = db.all(`${ranked} ORDER BY rank, display_name COLLATE NOCASE LIMIT ? OFFSET ?`, ...params, ...userParams, limit, offset);
  const me = db.get(`SELECT * FROM (${ranked}) WHERE id = ?`, ...params, ...userParams, userId);
  const visible = db.get('SELECT show_on_leaderboard FROM user_settings WHERE user_id = ?', userId)?.show_on_leaderboard === 1;
  const fmt = (r) => ({ userId: r.id, username: r.username, displayName: r.display_name, points: r.points, exams: r.exams, rank: r.rank, me: r.id === userId });
  return { total, items: rows.map(fmt), me: me ? fmt(me) : null, hiddenByPrivacy: !visible && scope === 'global', rules: RULES };
}

function achievements(userId) {
  return db.all('SELECT code, earned_at FROM user_achievements WHERE user_id = ? ORDER BY earned_at', userId).map(a => ({ code: a.code, title: ACHIEVEMENTS[a.code] || a.code, earnedAt: a.earned_at }));
}

function totalPoints(userId) { return db.get('SELECT COALESCE(SUM(points), 0) AS p FROM score_events WHERE user_id = ?', userId).p; }

module.exports = { onAttemptSubmitted, leaderboard, achievements, streak, friendIds, totalPoints, RULES, ACHIEVEMENTS };
