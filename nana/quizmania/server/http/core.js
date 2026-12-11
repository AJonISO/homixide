'use strict';
// HTTP plumbing: router, request helpers, JSON responses, cookies and static files.
const fs = require('node:fs');
const path = require('node:path');
const { AppError, badRequest, notFound } = require('./errors');
const log = require('../log');

const JSON_LIMIT = 1024 * 1024; // 1 MB for JSON bodies

class Router {
  constructor() { this.routes = []; }
  add(method, pattern, ...handlers) {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/\/:([a-zA-Z_]+)/g, (_, k) => { keys.push(k); return '/([0-9]+)'; }).replace(/\/:\*([a-zA-Z_]+)/g, (_, k) => { keys.push(k); return '/([^/]+)'; }) + '/?$');
    this.routes.push({ method, re, keys, handlers });
  }
  get(p, ...h) { this.add('GET', p, ...h); }
  post(p, ...h) { this.add('POST', p, ...h); }
  put(p, ...h) { this.add('PUT', p, ...h); }
  patch(p, ...h) { this.add('PATCH', p, ...h); }
  delete(p, ...h) { this.add('DELETE', p, ...h); }
  match(method, pathname) {
    let pathMatched = false;
    for (const r of this.routes) {
      const m = r.re.exec(pathname);
      if (!m) continue;
      pathMatched = true;
      if (r.method !== method) continue;
      const params = {};
      r.keys.forEach((k, i) => { params[k] = /^[0-9]+$/.test(m[i + 1]) ? Number(m[i + 1]) : decodeURIComponent(m[i + 1]); });
      return { route: r, params };
    }
    return { route: null, pathMatched };
  }
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > limit) { reject(new AppError(413, 'too_large', `Request body is larger than ${Math.round(limit / 1048576)} MB.`)); req.resume(); return; }
    const chunks = []; let size = 0; let done = false;
    req.on('data', c => {
      if (done) return;
      size += c.length;
      if (size > limit) { done = true; reject(new AppError(413, 'too_large', `Request body is larger than ${Math.round(limit / 1048576)} MB.`)); req.resume(); return; }
      chunks.push(c);
    });
    req.on('end', () => { if (!done) { done = true; resolve(Buffer.concat(chunks)); } });
    req.on('error', e => { if (!done) { done = true; reject(e); } });
  });
}

async function jsonBody(ctx) {
  if (ctx._json !== undefined) return ctx._json;
  const type = (ctx.req.headers['content-type'] || '').split(';')[0].trim();
  const buf = await readBody(ctx.req, JSON_LIMIT);
  if (buf.length === 0) { ctx._json = {}; return ctx._json; }
  if (type !== 'application/json') throw new AppError(415, 'unsupported_media_type', 'Send JSON with Content-Type: application/json.');
  try { ctx._json = JSON.parse(buf.toString('utf8')); }
  catch { throw badRequest('The request body is not valid JSON.'); }
  if (ctx._json === null || typeof ctx._json !== 'object') throw badRequest('The request body must be a JSON object.');
  return ctx._json;
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore malformed */ }
  }
  return out;
}

function setCookie(res, name, value, opts = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (opts.maxAge !== undefined) parts.push(`Max-Age=${Math.floor(opts.maxAge)}`);
  if (opts.secure) parts.push('Secure');
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', prev ? [].concat(prev, parts.join('; ')) : parts.join('; '));
}

function send(res, status, body, headers = {}) {
  if (res.headersSent) return;
  const payload = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(payload);
}

function sendError(ctx, err) {
  const { res } = ctx;
  if (err instanceof AppError) {
    const headers = err.retryAfter ? { 'Retry-After': String(err.retryAfter) } : {};
    return send(res, err.status, { error: { code: err.code, message: err.message, details: err.details } }, headers);
  }
  log.error('unhandled_error', { requestId: ctx.id, method: ctx.req.method, path: ctx.path, err });
  send(res, 500, { error: { code: 'internal_error', message: 'Something went wrong on our side. Please try again.', requestId: ctx.id } });
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};

// Serves files from publicDir. Unknown paths fall back to index.html (hash routing keeps paths simple).
function serveStatic(publicDir, ctx) {
  const { req, res } = ctx;
  let rel;
  try { rel = decodeURIComponent(ctx.path); } catch { return send(res, 400, { error: { code: 'bad_request', message: 'Bad path.' } }); }
  if (rel.includes('\0')) return send(res, 400, { error: { code: 'bad_request', message: 'Bad path.' } });
  let file = path.normalize(path.join(publicDir, rel));
  if (!file.startsWith(publicDir + path.sep) && file !== publicDir) return send(res, 404, { error: { code: 'not_found', message: 'Not found.' } });
  let stat;
  try { stat = fs.statSync(file); if (stat.isDirectory()) { file = path.join(file, 'index.html'); stat = fs.statSync(file); } }
  catch { file = path.join(publicDir, 'index.html'); stat = fs.statSync(file); }
  const ext = path.extname(file);
  const etag = `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  if (req.headers['if-none-match'] === etag) { res.writeHead(304); return res.end(); }
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
    ETag: etag,
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

module.exports = { Router, readBody, jsonBody, parseCookies, setCookie, send, sendError, serveStatic, notFound };
