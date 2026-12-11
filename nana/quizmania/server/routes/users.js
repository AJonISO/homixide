'use strict';
const db = require('../db');
const config = require('../config');
const auth = require('../services/auth');
const storage = require('../services/storage');
const social = require('../services/social');
const scoring = require('../services/scoring');
const { jsonBody, readBody } = require('../http/core');
const { t, validate } = require('../http/validate');
const { requireUser, limit } = require('../app');
const { badRequest, conflict, notFound, AppError } = require('../http/errors');
const { now, sha256 } = require('../util');
const { audit } = require('../services/audit');

const IMAGE_TYPES = new Set(['png', 'jpg', 'gif', 'webp']);

function settingsOf(userId) {
  const s = db.get('SELECT * FROM user_settings WHERE user_id = ?', userId);
  return { profileVisibility: s.profile_visibility, showOnLeaderboard: !!s.show_on_leaderboard, shareActivity: !!s.share_activity, allowFriendRequests: !!s.allow_friend_requests, examDefaultMinutes: s.exam_default_minutes };
}

async function readImage(ctx, maxBytes) {
  const buf = await readBody(ctx.req, maxBytes);
  const type = storage.sniff(buf, '');
  if (!IMAGE_TYPES.has(type)) throw new AppError(415, 'unsupported_file', 'Upload a PNG, JPEG, GIF or WebP image.');
  return { buf, type };
}

function sendFile(ctx, file) {
  if (!storage.exists(file.storage_key)) throw notFound('File');
  const inline = file.mime.startsWith('image/') || file.mime.startsWith('audio/') || file.mime.startsWith('video/') || file.mime === 'application/pdf';
  ctx.res.writeHead(200, {
    'Content-Type': file.mime, 'Content-Length': file.size, 'Cache-Control': 'private, max-age=3600',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${file.original_name.replace(/[^\w.\- ]/g, '_')}"`,
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox",
  });
  storage.stream(file.storage_key).pipe(ctx.res);
}

module.exports = (r) => {
  r.patch('/api/v1/me', requireUser, async (ctx) => {
    const body = validate({
      displayName: t.string({ max: 60, min: 1, label: 'Full name' }),
      username: t.string({ min: 3, max: 30, pattern: /^[a-zA-Z0-9_.]+$/, patternMsg: 'Username can use letters, digits, dots and underscores.', label: 'Username' }),
      bio: t.string({ max: 300, label: 'About you' }),
    }, await jsonBody(ctx), { partial: true });
    if (body.username && db.get('SELECT 1 FROM users WHERE username = ? AND id <> ?', body.username, ctx.user.id)) throw conflict('That username is taken.');
    const u = ctx.user;
    db.run('UPDATE users SET display_name = ?, username = ?, bio = ?, updated_at = ? WHERE id = ?', body.displayName || u.display_name, body.username || u.username, body.bio ?? u.bio, now(), u.id);
    return { user: auth.publicUser(db.get('SELECT * FROM users WHERE id = ?', u.id)) };
  });

  r.get('/api/v1/me/settings', requireUser, (ctx) => settingsOf(ctx.user.id));
  r.patch('/api/v1/me/settings', requireUser, async (ctx) => {
    const b = validate({
      profileVisibility: t.enum(['everyone', 'friends', 'nobody']), showOnLeaderboard: t.bool(), shareActivity: t.bool(), allowFriendRequests: t.bool(),
      examDefaultMinutes: t.int({ min: 1, max: 600, label: 'Default examination length' }),
    }, await jsonBody(ctx), { partial: true });
    const s = settingsOf(ctx.user.id);
    const m = { ...s, ...b };
    db.run('UPDATE user_settings SET profile_visibility = ?, show_on_leaderboard = ?, share_activity = ?, allow_friend_requests = ?, exam_default_minutes = ? WHERE user_id = ?',
      m.profileVisibility, m.showOnLeaderboard ? 1 : 0, m.shareActivity ? 1 : 0, m.allowFriendRequests ? 1 : 0, m.examDefaultMinutes, ctx.user.id);
    return settingsOf(ctx.user.id);
  });

  r.put('/api/v1/me/avatar', requireUser, limit('avatar', 20, 3600000), async (ctx) => {
    const { buf, type } = await readImage(ctx, 2 * 1024 * 1024);
    const key = storage.put(buf);
    const old = db.get('SELECT f.id, f.storage_key FROM users u JOIN files f ON f.id = u.avatar_file_id WHERE u.id = ?', ctx.user.id);
    const fileId = db.tx(() => {
      const id = Number(db.run("INSERT INTO files (user_id, storage_key, original_name, mime, size, sha256, kind, created_at) VALUES (?, ?, ?, ?, ?, ?, 'avatar', ?)", ctx.user.id, key, `avatar.${type}`, storage.TYPES[type].mime, buf.length, sha256(buf), now()).lastInsertRowid);
      db.run('UPDATE users SET avatar_file_id = ?, updated_at = ? WHERE id = ?', id, now(), ctx.user.id);
      if (old) db.run('DELETE FROM files WHERE id = ?', old.id);
      return id;
    });
    if (old) storage.remove(old.storage_key);
    return { avatarUrl: `/api/v1/users/${ctx.user.id}/avatar?v=${fileId}` };
  });
  r.delete('/api/v1/me/avatar', requireUser, (ctx) => {
    const old = db.get('SELECT f.id, f.storage_key FROM users u JOIN files f ON f.id = u.avatar_file_id WHERE u.id = ?', ctx.user.id);
    if (old) { db.tx(() => { db.run('UPDATE users SET avatar_file_id = NULL WHERE id = ?', ctx.user.id); db.run('DELETE FROM files WHERE id = ?', old.id); }); storage.remove(old.storage_key); }
    return { removed: true };
  });

  // Avatars follow the owner's profile visibility.
  r.get('/api/v1/users/:id/avatar', requireUser, (ctx) => {
    const p = social.profile(ctx.user.id, ctx.params.id);
    if (p.restricted) throw notFound('File');
    const f = db.get('SELECT f.* FROM users u JOIN files f ON f.id = u.avatar_file_id WHERE u.id = ?', ctx.params.id);
    if (!f) throw notFound('File');
    sendFile(ctx, f);
  });

  r.get('/api/v1/users/:id', requireUser, (ctx) => social.profile(ctx.user.id, ctx.params.id));
  r.get('/api/v1/users', requireUser, limit('user-search', 60, 60000), (ctx) => {
    const q = String(ctx.query.get('q') || '').trim();
    if (q.length < 2) throw badRequest('Type at least 2 characters to search.');
    return social.searchUsers(ctx.user.id, q.slice(0, 50));
  });

  r.get('/api/v1/me/achievements', requireUser, (ctx) => scoring.achievements(ctx.user.id));

  // Account deletion: removes the account and every record and file that belongs to it.
  r.post('/api/v1/me/delete', requireUser, limit('delete-account', 5, 3600000), async (ctx) => {
    const { password, confirm } = validate({ password: t.string({ required: true, max: 200, trim: false, label: 'Password' }), confirm: t.string({ required: true, label: 'Confirmation' }) }, await jsonBody(ctx));
    if (confirm !== 'DELETE') throw badRequest('Type DELETE to confirm.');
    const u = db.get('SELECT password_hash FROM users WHERE id = ?', ctx.user.id);
    if (!(await auth.verifyPassword(password, u.password_hash))) throw badRequest('Your password is not correct.');
    const keys = db.all('SELECT storage_key FROM files WHERE user_id = ?', ctx.user.id).map(f => f.storage_key);
    db.tx(() => {
      db.run('DELETE FROM users WHERE id = ?', ctx.user.id);
    });
    for (const k of keys) storage.remove(k);
    audit(null, 'account_deleted', ctx.ip, `user ${ctx.user.id}`);
    require('../http/core').setCookie(ctx.res, require('../app').COOKIE, '', { maxAge: 0, secure: config.isProd });
    return { deleted: true };
  });

  r.get('/api/v1/files/:id', requireUser, (ctx) => {
    const f = db.get("SELECT * FROM files WHERE id = ? AND user_id = ?", ctx.params.id, ctx.user.id);
    if (!f) throw notFound('File');
    sendFile(ctx, f);
  });

  r.put('/api/v1/images', requireUser, limit('images', 60, 3600000), async (ctx) => {
    const { buf, type } = await readImage(ctx, 5 * 1024 * 1024);
    const key = storage.put(buf);
    try {
      const id = Number(db.run("INSERT INTO files (user_id, storage_key, original_name, mime, size, sha256, kind, created_at) VALUES (?, ?, ?, ?, ?, ?, 'note_image', ?)", ctx.user.id, key, `image.${type}`, storage.TYPES[type].mime, buf.length, sha256(buf), now()).lastInsertRowid);
      return { id, url: `/api/v1/files/${id}` };
    } catch (e) { storage.remove(key); throw e; }
  });
};
module.exports.sendFile = sendFile;
