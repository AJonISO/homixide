'use strict';
// Accounts, passwords and sessions.
// Passwords: scrypt (N=16384, r=8, p=1) with a per-user salt. Session tokens: 256-bit random,
// stored only as SHA-256 hashes so a database leak does not reveal live sessions.
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const db = require('../db');
const config = require('../config');
const { now, addMs, sha256, randomToken } = require('../util');
const { conflict, unauthorized, badRequest, tooMany } = require('../http/errors');
const { audit } = require('./audit');
const mail = require('./mail');

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const DAY = 86400000;
const LOCK_AFTER = 5;          // failed attempts before a temporary lock
const LOCK_MS = 15 * 60000;    // lock duration

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password.normalize('NFKC'), salt, 64, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

async function verifyPassword(password, stored) {
  const parts = String(stored).split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, saltB64, keyB64] = parts;
  const expected = Buffer.from(keyB64, 'base64');
  const key = await scrypt(password.normalize('NFKC'), Buffer.from(saltB64, 'base64'), expected.length, { N: +N, r: +r, p: +p, maxmem: SCRYPT.maxmem });
  return crypto.timingSafeEqual(key, expected);
}
// Used to spend the same time when the email does not exist (prevents account enumeration by timing).
let dummyHash = null;
async function dummyVerify(password) { dummyHash ??= await hashPassword('dummy-password'); await verifyPassword(password, dummyHash); }

function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id, email: u.email, username: u.username, displayName: u.display_name, role: u.role,
    emailVerified: !!u.email_verified_at, avatarUrl: u.avatar_file_id ? `/api/v1/users/${u.id}/avatar?v=${u.avatar_file_id}` : null,
    bio: u.bio, createdAt: u.created_at,
  };
}

async function register({ email, username, displayName, password }, ip) {
  if (db.get('SELECT 1 FROM users WHERE email = ?', email)) throw conflict('An account with this email already exists. Try logging in.', 'email_taken');
  if (db.get('SELECT 1 FROM users WHERE username = ?', username)) throw conflict('That username is taken. Choose another one.', 'username_taken');
  const hash = await hashPassword(password);
  const t = now();
  let userId;
  try {
    userId = db.tx(() => {
      const r = db.run('INSERT INTO users (email, username, display_name, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', email, username, displayName, hash, t, t);
      const id = Number(r.lastInsertRowid);
      db.run('INSERT INTO user_settings (user_id) VALUES (?)', id);
      return id;
    });
  } catch (e) {
    if (/UNIQUE/.test(e.message)) throw conflict('An account with this email or username already exists.', 'account_exists');
    throw e;
  }
  audit(userId, 'register', ip);
  await sendVerification(userId).catch(() => { /* reported in the UI via the resend button */ });
  return userId;
}

async function login(email, password, ip) {
  const user = db.get('SELECT * FROM users WHERE email = ?', email);
  if (!user) { await dummyVerify(password); throw unauthorized('Wrong email or password.'); }
  if (user.locked_until && user.locked_until > now()) {
    audit(user.id, 'login_blocked_locked', ip);
    throw tooMany('Too many failed attempts. Try again in a few minutes or reset your password.', Math.ceil((Date.parse(user.locked_until) - Date.now()) / 1000));
  }
  const ok = await verifyPassword(password, user.password_hash);
  if (!ok) {
    const fails = user.failed_logins + 1;
    db.run('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?', fails >= LOCK_AFTER ? 0 : fails, fails >= LOCK_AFTER ? addMs(LOCK_MS) : null, user.id);
    audit(user.id, fails >= LOCK_AFTER ? 'login_locked' : 'login_failed', ip);
    throw unauthorized('Wrong email or password.');
  }
  db.run('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?', user.id);
  audit(user.id, 'login', ip);
  return user;
}

function createSession(userId, ip, userAgent) {
  const token = randomToken(32);
  const t = now();
  db.run('INSERT INTO sessions (user_id, token_hash, created_at, expires_at, last_seen_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?)',
    userId, sha256(token), t, addMs(config.sessionDays * DAY), t, ip || null, (userAgent || '').slice(0, 300));
  return token;
}

function sessionUser(token) {
  if (!token || token.length > 100) return null;
  const row = db.get(`SELECT s.id AS session_id, s.expires_at, s.last_seen_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`, sha256(token));
  if (!row) return null;
  if (row.expires_at <= now()) { db.run('DELETE FROM sessions WHERE id = ?', row.session_id); return null; }
  // Touch at most once a minute to avoid a write on every request.
  if (Date.now() - Date.parse(row.last_seen_at) > 60000) db.run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', now(), row.session_id);
  return row;
}

function destroySession(token) { if (token) db.run('DELETE FROM sessions WHERE token_hash = ?', sha256(token)); }

function listSessions(userId, currentSessionId) {
  return db.all('SELECT id, created_at, last_seen_at, ip, user_agent FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen_at DESC', userId, now())
    .map(s => ({ id: s.id, createdAt: s.created_at, lastSeenAt: s.last_seen_at, ip: s.ip, userAgent: s.user_agent, current: s.id === currentSessionId }));
}
function revokeSession(userId, sessionId) { return db.run('DELETE FROM sessions WHERE id = ? AND user_id = ?', sessionId, userId).changes > 0; }
function revokeOtherSessions(userId, keepSessionId) { db.run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', userId, keepSessionId ?? -1); }

function issueEmailToken(userId, purpose, ttlMs) {
  const token = randomToken(32);
  db.tx(() => {
    db.run('UPDATE email_tokens SET used_at = ? WHERE user_id = ? AND purpose = ? AND used_at IS NULL', now(), userId, purpose);
    db.run('INSERT INTO email_tokens (user_id, purpose, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)', userId, purpose, sha256(token), addMs(ttlMs), now());
  });
  return token;
}

function consumeEmailToken(token, purpose) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) throw badRequest('This link is invalid or has expired.');
  return db.tx(() => {
    const row = db.get('SELECT * FROM email_tokens WHERE token_hash = ? AND purpose = ?', sha256(token), purpose);
    if (!row || row.used_at || row.expires_at <= now()) throw badRequest('This link is invalid or has expired.');
    db.run('UPDATE email_tokens SET used_at = ? WHERE id = ?', now(), row.id);
    return row.user_id;
  });
}

async function sendVerification(userId) {
  const user = db.get('SELECT email, display_name, email_verified_at FROM users WHERE id = ?', userId);
  if (!user || user.email_verified_at) return false;
  const token = issueEmailToken(userId, 'verify', 2 * DAY);
  await mail.send({
    to: user.email, subject: 'Confirm your QuizMania email',
    text: `Hello ${user.display_name},\n\nConfirm your email address by opening this link:\n${config.appUrl}/#/verify-email?token=${token}\n\nThe link expires in 48 hours. If you did not create a QuizMania account, ignore this email.`,
  });
  return true;
}

function verifyEmail(token, ip) {
  const userId = consumeEmailToken(token, 'verify');
  db.run('UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?), updated_at = ? WHERE id = ?', now(), now(), userId);
  audit(userId, 'email_verified', ip);
  return userId;
}

async function requestPasswordReset(email, ip) {
  const user = db.get('SELECT id, email, display_name FROM users WHERE email = ?', email);
  if (!user) return; // same response whether or not the account exists
  const token = issueEmailToken(user.id, 'reset', 60 * 60000);
  audit(user.id, 'password_reset_requested', ip);
  await mail.send({
    to: user.email, subject: 'Reset your QuizMania password',
    text: `Hello ${user.display_name},\n\nReset your password with this link:\n${config.appUrl}/#/reset-password?token=${token}\n\nThe link expires in 1 hour. If you did not ask for this, you can ignore this email; your password has not changed.`,
  });
}

async function resetPassword(token, password, ip) {
  const hash = await hashPassword(password);
  const userId = consumeEmailToken(token, 'reset');
  db.tx(() => {
    db.run('UPDATE users SET password_hash = ?, failed_logins = 0, locked_until = NULL, email_verified_at = COALESCE(email_verified_at, ?), updated_at = ? WHERE id = ?', hash, now(), now(), userId);
    db.run('DELETE FROM sessions WHERE user_id = ?', userId);
  });
  audit(userId, 'password_reset', ip);
}

async function changePassword(userId, current, next, keepSessionId, ip) {
  const user = db.get('SELECT password_hash FROM users WHERE id = ?', userId);
  if (!(await verifyPassword(current, user.password_hash))) throw badRequest('Your current password is not correct.');
  const hash = await hashPassword(next);
  db.tx(() => {
    db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', hash, now(), userId);
    revokeOtherSessions(userId, keepSessionId);
  });
  audit(userId, 'password_changed', ip);
}

module.exports = {
  hashPassword, verifyPassword, publicUser, register, login, createSession, sessionUser, destroySession,
  listSessions, revokeSession, revokeOtherSessions, sendVerification, verifyEmail, requestPasswordReset, resetPassword, changePassword,
};
