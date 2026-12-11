'use strict';
// Builds the HTTP request handler: security headers, request IDs, CSRF protection, sessions,
// rate limiting, routing, static files and centralised error handling.
const path = require('node:path');
const crypto = require('node:crypto');
const config = require('./config');
const log = require('./log');
const auth = require('./services/auth');
const rateLimit = require('./http/rateLimit');
const { Router, parseCookies, send, sendError, serveStatic } = require('./http/core');
const { AppError, unauthorized, forbidden } = require('./http/errors');

const PUBLIC_DIR = path.join(config.root, 'public');
const COOKIE = config.isProd ? '__Host-qm_session' : 'qm_session';

const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

function clientIp(req) {
  if (config.trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    if (xff) return String(xff).split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

function buildRouter() {
  const router = new Router();
  for (const mod of ['auth', 'users', 'courses', 'exams', 'notebooks', 'ai', 'social', 'misc', 'admin']) require(`./routes/${mod}`)(router);
  return router;
}

function createApp() {
  const router = buildRouter();

  return async function handle(req, res) {
    const started = Date.now();
    const url = new URL(req.url, 'http://localhost');
    const ctx = { req, res, id: crypto.randomUUID(), path: url.pathname, query: url.searchParams, ip: clientIp(req), user: null, sessionId: null, cookies: parseCookies(req.headers.cookie) };
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    if (config.isProd) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    res.setHeader('X-Request-Id', ctx.id);
    res.on('finish', () => {
      if (ctx.path.startsWith('/api/')) log.info('request', { id: ctx.id, method: req.method, path: ctx.path, status: res.statusCode, ms: Date.now() - started, user: ctx.user?.id });
    });

    try {
      if (!ctx.path.startsWith('/api/') && !ctx.path.startsWith('/health')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') throw new AppError(405, 'method_not_allowed', 'Method not allowed.');
        return serveStatic(PUBLIC_DIR, ctx);
      }

      const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
      if (mutating) {
        // CSRF: browsers cannot send this custom header cross-site without a CORS preflight, which we never approve.
        if (req.headers['x-requested-with'] !== 'quizmania') throw forbidden('Missing request header. Reload the page and try again.');
        const origin = req.headers.origin;
        if (origin) {
          const host = req.headers['x-forwarded-host'] && config.trustProxy ? req.headers['x-forwarded-host'] : req.headers.host;
          let ok = false; try { ok = new URL(origin).host === host; } catch { ok = false; }
          if (!ok) throw forbidden('Cross-site request blocked.');
        }
      }

      // General API rate limit per client address.
      rateLimit.enforce(`api:${ctx.ip}`, 600, 60000);

      const token = ctx.cookies[COOKIE];
      if (token) {
        const u = auth.sessionUser(token);
        if (u) { ctx.user = u; ctx.sessionId = u.session_id; ctx.token = token; }
      }

      const { route, params, pathMatched } = router.match(req.method, ctx.path);
      if (!route) throw new AppError(pathMatched ? 405 : 404, pathMatched ? 'method_not_allowed' : 'not_found', pathMatched ? 'Method not allowed.' : 'Not found.');
      ctx.params = params;
      let result;
      for (const h of route.handlers) {
        result = await h(ctx);
        if (res.writableEnded || res.headersSent) return;
      }
      if (result && result[RESPONSE]) send(res, result.status, { data: result.data });
      else send(res, 200, { data: result ?? null });
    } catch (err) {
      sendError(ctx, err);
    }
  };
}

const RESPONSE = Symbol('response');
const created = (data) => ({ [RESPONSE]: true, status: 201, data });

// Route guards
const requireUser = (ctx) => { if (!ctx.user) throw unauthorized(); };
const requireRole = (...roles) => (ctx) => { requireUser(ctx); if (!roles.includes(ctx.user.role)) throw forbidden(); };
const limit = (name, max, windowMs, msg) => (ctx) => rateLimit.enforce(`${name}:${ctx.user?.id ?? ctx.ip}`, max, windowMs, msg);

module.exports = { createApp, requireUser, requireRole, limit, created, COOKIE };
