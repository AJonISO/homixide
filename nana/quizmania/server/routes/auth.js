'use strict';
const config = require('../config');
const auth = require('../services/auth');
const db = require('../db');
const { jsonBody, setCookie } = require('../http/core');
const { t, validate, PASSWORD_RULE } = require('../http/validate');
const { requireUser, limit, created, COOKIE } = require('../app');
const { badRequest } = require('../http/errors');

const USERNAME = t.string({ required: true, min: 3, max: 30, pattern: /^[a-zA-Z0-9_.]+$/, patternMsg: 'Username can use letters, digits, dots and underscores.', label: 'Username' });

function startSession(ctx, userId) {
  const token = auth.createSession(userId, ctx.ip, ctx.req.headers['user-agent']);
  setCookie(ctx.res, COOKIE, token, { maxAge: config.sessionDays * 86400, secure: config.isProd });
}

module.exports = (r) => {
  r.post('/api/v1/auth/register', limit('register', 10, 3600000, 'Too many sign-ups from this network. Try again later.'), async (ctx) => {
    const body = validate({
      email: t.email({ required: true, label: 'Email' }), username: USERNAME,
      displayName: t.string({ required: true, max: 60, label: 'Full name' }), password: PASSWORD_RULE,
    }, await jsonBody(ctx));
    if (body.password.toLowerCase().includes(body.username.toLowerCase())) throw badRequest('Choose a password that does not contain your username.');
    const id = await auth.register(body, ctx.ip);
    startSession(ctx, id);
    return created({ user: auth.publicUser(db.get('SELECT * FROM users WHERE id = ?', id)) });
  });

  r.post('/api/v1/auth/login', async (ctx) => {
    const body = validate({ email: t.email({ required: true, label: 'Email' }), password: t.string({ required: true, max: 200, trim: false, label: 'Password' }) }, await jsonBody(ctx));
    // Per address and per account limits slow down password guessing.
    limit('login-ip', 20, 15 * 60000, 'Too many login attempts. Wait a few minutes and try again.')(ctx);
    require('../http/rateLimit').enforce(`login-email:${body.email}`, 10, 15 * 60000, 'Too many login attempts for this account. Wait a few minutes and try again.');
    const user = await auth.login(body.email, body.password, ctx.ip);
    if (ctx.token) auth.destroySession(ctx.token);
    startSession(ctx, user.id);
    return { user: auth.publicUser(user) };
  });

  r.post('/api/v1/auth/logout', (ctx) => {
    if (ctx.token) auth.destroySession(ctx.token);
    setCookie(ctx.res, COOKIE, '', { maxAge: 0, secure: config.isProd });
    return { loggedOut: true };
  });

  r.get('/api/v1/auth/me', (ctx) => ({ user: ctx.user ? auth.publicUser(ctx.user) : null, ai: { enabled: require('../services/ai/provider').enabled() } }));

  r.post('/api/v1/auth/verify-email', limit('verify', 20, 3600000), async (ctx) => {
    const { token } = validate({ token: t.string({ required: true, max: 100 }) }, await jsonBody(ctx));
    auth.verifyEmail(token, ctx.ip);
    return { verified: true };
  });

  r.post('/api/v1/auth/resend-verification', requireUser, limit('resend', 3, 3600000, 'You can request at most 3 verification emails per hour.'), async (ctx) => {
    if (ctx.user.email_verified_at) return { sent: false, alreadyVerified: true };
    await auth.sendVerification(ctx.user.id);
    return { sent: true };
  });

  r.post('/api/v1/auth/forgot-password', limit('forgot', 5, 3600000, 'Too many reset requests. Try again later.'), async (ctx) => {
    const { email } = validate({ email: t.email({ required: true, label: 'Email' }) }, await jsonBody(ctx));
    await auth.requestPasswordReset(email, ctx.ip);
    return { message: 'If an account exists for that email, a reset link has been sent.' };
  });

  r.post('/api/v1/auth/reset-password', limit('reset', 10, 3600000), async (ctx) => {
    const body = validate({ token: t.string({ required: true, max: 100 }), password: PASSWORD_RULE }, await jsonBody(ctx));
    await auth.resetPassword(body.token, body.password, ctx.ip);
    return { reset: true };
  });

  r.post('/api/v1/auth/change-password', requireUser, limit('change-password', 10, 3600000), async (ctx) => {
    const body = validate({ currentPassword: t.string({ required: true, max: 200, trim: false, label: 'Current password' }), newPassword: PASSWORD_RULE }, await jsonBody(ctx));
    await auth.changePassword(ctx.user.id, body.currentPassword, body.newPassword, ctx.sessionId, ctx.ip);
    return { changed: true };
  });

  r.get('/api/v1/auth/sessions', requireUser, (ctx) => auth.listSessions(ctx.user.id, ctx.sessionId));
  r.delete('/api/v1/auth/sessions/:id', requireUser, (ctx) => {
    if (!auth.revokeSession(ctx.user.id, ctx.params.id)) throw require('../http/errors').notFound('Session');
    return { revoked: true };
  });
};
