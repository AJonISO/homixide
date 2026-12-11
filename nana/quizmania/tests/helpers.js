'use strict';
// Test harness: each test file starts its own server on a random port with a fresh database and storage.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-test-'));
Object.assign(process.env, {
  NODE_ENV: 'test', QM_ENV_FILE: path.join(dir, 'none.env'), DATABASE_FILE: path.join(dir, 'db.sqlite'),
  STORAGE_DIR: path.join(dir, 'storage'), OUTBOX_DIR: path.join(dir, 'outbox'), AI_PROVIDER: '', SMTP_HOST: '', APP_URL: 'http://localhost:3000',
});

const { start } = require('../server/index');
const rateLimit = require('../server/http/rateLimit');

let server = null;
async function boot() { server = await start({ port: 0 }); return server; }
async function shutdown() { if (server) await server.stop(); server = null; }

// Minimal HTTP client that keeps a session cookie, like a browser tab.
class Client {
  constructor() { this.cookie = ''; }
  async req(method, url, { body, raw, headers = {}, csrf = true } = {}) {
    const h = { ...headers };
    if (csrf) h['X-Requested-With'] = 'quizmania';
    if (this.cookie) h.cookie = this.cookie;
    let payload;
    if (raw !== undefined) { payload = raw; h['Content-Type'] ??= 'application/octet-stream'; }
    else if (body !== undefined) { payload = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
    const res = await fetch(`http://127.0.0.1:${server.port}${url}`, { method, headers: h, body: payload });
    const set = res.headers.getSetCookie?.() || [];
    for (const c of set) {
      const [pair] = c.split(';');
      if (/Max-Age=0/.test(c)) this.cookie = ''; else this.cookie = pair;
    }
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, body: json, text, headers: res.headers, data: json?.data, error: json?.error };
  }
  get(u, o) { return this.req('GET', u, o); }
  post(u, body, o = {}) { return this.req('POST', u, { ...o, body }); }
  put(u, body, o = {}) { return this.req('PUT', u, { ...o, body }); }
  patch(u, body, o = {}) { return this.req('PATCH', u, { ...o, body }); }
  del(u, o) { return this.req('DELETE', u, o); }
}

let n = 0;
async function newUser(prefix = 'user') {
  n++;
  const c = new Client();
  const r = await c.post('/api/v1/auth/register', { email: `${prefix}${n}@example.com`, username: `${prefix}${n}`, displayName: `${prefix} ${n}`, password: 'a-strong-password-1' });
  if (r.status !== 201) throw new Error('register failed: ' + JSON.stringify(r.body));
  c.user = r.data.user;
  rateLimit.reset();
  return c;
}

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name));
const wait = (ms) => new Promise(r => setTimeout(r, ms));
async function until(fn, timeoutMs = 15000) {
  const end = Date.now() + timeoutMs;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('condition not met in time'); await wait(50); }
}

module.exports = { boot, shutdown, Client, newUser, fixture, wait, until, dir };
