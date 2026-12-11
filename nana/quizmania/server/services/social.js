'use strict';
// Friends, profiles (with privacy settings) and challenges.
const db = require('../db');
const exams = require('./exams');
const scoring = require('./scoring');
const { now } = require('../util');
const { notFound, conflict, badRequest, forbidden } = require('../http/errors');
const { notify, activity } = require('./audit');

function relation(a, b) {
  return db.get('SELECT * FROM friendships WHERE min(requester_id, addressee_id) = min(?, ?) AND max(requester_id, addressee_id) = max(?, ?)', a, b, a, b);
}
const areFriends = (a, b) => relation(a, b)?.status === 'accepted';

function searchUsers(userId, q) {
  const like = `%${q.replace(/[\\%_]/g, c => '\\' + c)}%`;
  return db.all(`SELECT id, username, display_name FROM users WHERE id <> ? AND (username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\') ORDER BY username LIMIT 20`, userId, like, like)
    .map(u => { const r = relation(userId, u.id); return { id: u.id, username: u.username, displayName: u.display_name, relation: !r ? 'none' : r.status === 'accepted' ? 'friend' : r.requester_id === userId ? 'request_sent' : 'request_received' }; });
}

function friends(userId) {
  const rows = db.all(`SELECT f.*, u.id AS other_id, u.username, u.display_name FROM friendships f JOIN users u ON u.id = CASE WHEN f.requester_id = ? THEN f.addressee_id ELSE f.requester_id END
    WHERE f.requester_id = ? OR f.addressee_id = ? ORDER BY u.display_name COLLATE NOCASE`, userId, userId, userId);
  const fmt = (r) => ({ friendshipId: r.id, userId: r.other_id, username: r.username, displayName: r.display_name, since: r.responded_at || r.created_at });
  return {
    friends: rows.filter(r => r.status === 'accepted').map(fmt),
    incoming: rows.filter(r => r.status === 'pending' && r.addressee_id === userId).map(fmt),
    outgoing: rows.filter(r => r.status === 'pending' && r.requester_id === userId).map(fmt),
  };
}

function request(userId, targetId) {
  if (userId === targetId) throw badRequest('You cannot add yourself as a friend.');
  const target = db.get('SELECT u.id, u.display_name, s.allow_friend_requests FROM users u JOIN user_settings s ON s.user_id = u.id WHERE u.id = ?', targetId);
  if (!target) throw notFound('User');
  const existing = relation(userId, targetId);
  if (existing) {
    if (existing.status === 'accepted') throw conflict('You are already friends.');
    if (existing.requester_id === userId) throw conflict('Your request is already waiting for a reply.');
    return respond(userId, existing.id, true); // they already asked you: accept
  }
  if (!target.allow_friend_requests) throw forbidden('This student is not accepting friend requests.');
  try { db.run("INSERT INTO friendships (requester_id, addressee_id, status, created_at) VALUES (?, ?, 'pending', ?)", userId, targetId, now()); }
  catch (e) { if (/UNIQUE/.test(e.message)) throw conflict('A request already exists.'); throw e; }
  const me = db.get('SELECT display_name FROM users WHERE id = ?', userId);
  notify(targetId, `${me.display_name} sent you a friend request.`, '#/friends');
  return { status: 'pending' };
}

function respond(userId, friendshipId, accept) {
  const f = db.get("SELECT * FROM friendships WHERE id = ? AND addressee_id = ? AND status = 'pending'", friendshipId, userId);
  if (!f) throw notFound('Friend request');
  if (accept) {
    db.run("UPDATE friendships SET status = 'accepted', responded_at = ? WHERE id = ?", now(), f.id);
    const me = db.get('SELECT display_name FROM users WHERE id = ?', userId);
    notify(f.requester_id, `${me.display_name} accepted your friend request.`, '#/friends');
    return { status: 'accepted' };
  }
  db.run('DELETE FROM friendships WHERE id = ?', f.id);
  return { status: 'declined' };
}

// Removes a friend, or cancels a request you sent.
function remove(userId, friendshipId) {
  const r = db.run('DELETE FROM friendships WHERE id = ? AND (requester_id = ? OR addressee_id = ?)', friendshipId, userId, userId);
  if (!r.changes) throw notFound('Friend');
}

function canSeeProfile(viewerId, ownerId) {
  if (viewerId === ownerId) return true;
  const vis = db.get('SELECT profile_visibility FROM user_settings WHERE user_id = ?', ownerId)?.profile_visibility;
  return vis === 'everyone' || (vis === 'friends' && areFriends(viewerId, ownerId));
}

function profile(viewerId, ownerId) {
  const u = db.get('SELECT u.id, u.username, u.display_name, u.bio, u.avatar_file_id, u.created_at, s.share_activity FROM users u JOIN user_settings s ON s.user_id = u.id WHERE u.id = ?', ownerId);
  if (!u) throw notFound('User');
  const r = relation(viewerId, ownerId);
  const base = { id: u.id, username: u.username, displayName: u.display_name, relation: viewerId === ownerId ? 'self' : !r ? 'none' : r.status === 'accepted' ? 'friend' : r.requester_id === viewerId ? 'request_sent' : 'request_received', friendshipId: r?.id ?? null };
  if (!canSeeProfile(viewerId, ownerId)) return { ...base, restricted: true };
  const stats = db.get("SELECT COUNT(*) AS exams, AVG(score * 100.0 / NULLIF(max_score - pending_marks, 0)) AS avg FROM attempts WHERE user_id = ? AND status = 'submitted'", ownerId);
  const showActivity = viewerId === ownerId || (u.share_activity && areFriends(viewerId, ownerId));
  return {
    ...base, restricted: false, bio: u.bio, joinedAt: u.created_at,
    avatarUrl: u.avatar_file_id ? `/api/v1/users/${u.id}/avatar?v=${u.avatar_file_id}` : null,
    stats: { examsCompleted: stats.exams, averagePercent: stats.avg === null ? null : Math.round(stats.avg), points: scoring.totalPoints(ownerId) },
    achievements: scoring.achievements(ownerId),
    activity: showActivity ? db.all('SELECT text, link, created_at FROM activities WHERE user_id = ? ORDER BY id DESC LIMIT 10', ownerId).map(a => ({ text: a.text, createdAt: a.created_at })) : null,
  };
}

function friendsActivity(userId, limit = 10) {
  const ids = scoring.friendIds(userId);
  if (!ids.length) return [];
  return db.all(`SELECT a.text, a.created_at, u.display_name, u.id AS user_id FROM activities a JOIN users u ON u.id = a.user_id JOIN user_settings s ON s.user_id = a.user_id
    WHERE a.user_id IN (${ids.map(() => '?').join(',')}) AND s.share_activity = 1 ORDER BY a.id DESC LIMIT ?`, ...ids, limit)
    .map(r => ({ userId: r.user_id, displayName: r.display_name, text: r.text, createdAt: r.created_at }));
}

// ----- Challenges (question-bank exams only, so both players get identical, deterministically marked questions)

function createChallenge(userId, { opponentId, bankId, topicIds, questionCount, durationMinutes }) {
  if (!areFriends(userId, opponentId)) throw forbidden('You can only challenge friends.');
  const examId = exams.createFromBank(userId, { bankId, topicIds, questionCount, durationMinutes, negativeMarking: 0, challenge: true, style: 'standard' });
  const r = db.run("INSERT INTO challenges (challenger_id, opponent_id, exam_id, status, created_at) VALUES (?, ?, ?, 'pending', ?)", userId, opponentId, examId, now());
  const me = db.get('SELECT display_name FROM users WHERE id = ?', userId);
  notify(opponentId, `${me.display_name} challenged you to a ${questionCount}-question quiz.`, '#/friends');
  return { id: Number(r.lastInsertRowid), examId };
}

function challenges(userId) {
  return db.all(`SELECT c.*, e.title, e.total_marks, uc.display_name AS challenger_name, uo.display_name AS opponent_name,
      (SELECT score FROM attempts WHERE exam_id = c.exam_id AND user_id = c.challenger_id AND status = 'submitted' ORDER BY attempt_no LIMIT 1) AS challenger_score,
      (SELECT score FROM attempts WHERE exam_id = c.exam_id AND user_id = c.opponent_id AND status = 'submitted' ORDER BY attempt_no LIMIT 1) AS opponent_score
    FROM challenges c JOIN exams e ON e.id = c.exam_id JOIN users uc ON uc.id = c.challenger_id JOIN users uo ON uo.id = c.opponent_id
    WHERE c.challenger_id = ? OR c.opponent_id = ? ORDER BY c.created_at DESC LIMIT 50`, userId, userId)
    .map(c => ({
      id: c.id, examId: c.exam_id, title: c.title, status: c.status, totalMarks: c.total_marks, createdAt: c.created_at, mine: c.challenger_id === userId,
      challenger: { id: c.challenger_id, name: c.challenger_name, score: c.challenger_score }, opponent: { id: c.opponent_id, name: c.opponent_name, score: c.opponent_score },
      winnerId: c.winner_id,
    }));
}

function respondChallenge(userId, id, accept) {
  const c = db.get("SELECT * FROM challenges WHERE id = ? AND opponent_id = ? AND status = 'pending'", id, userId);
  if (!c) throw notFound('Challenge');
  db.run('UPDATE challenges SET status = ? WHERE id = ?', accept ? 'accepted' : 'declined', id);
  const me = db.get('SELECT display_name FROM users WHERE id = ?', userId);
  notify(c.challenger_id, `${me.display_name} ${accept ? 'accepted' : 'declined'} your challenge.`, '#/friends');
  if (accept) activity(userId, 'Accepted a challenge', '#/friends');
  return { status: accept ? 'accepted' : 'declined', examId: c.exam_id };
}

module.exports = { searchUsers, friends, request, respond, remove, profile, friendsActivity, createChallenge, challenges, respondChallenge, areFriends };
