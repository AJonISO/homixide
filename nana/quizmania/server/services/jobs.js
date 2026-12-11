'use strict';
// Durable background job queue stored in the database.
// - Jobs survive restarts; jobs left "processing" by a crash are re-queued at startup.
// - Temporary failures are retried with exponential backoff; PermanentError is not retried.
// - An idempotency key prevents the same job from being queued twice.
const db = require('../db');
const log = require('../log');
const { now, addMs, json } = require('../util');

class PermanentError extends Error { constructor(msg) { super(msg); this.permanent = true; } }

const handlers = new Map();
const onFailed = new Map();
let timer = null;
let running = 0;
let stopping = false;
const CONCURRENCY = 2;
const POLL_MS = 500;

function register(type, handler, failedHook) { handlers.set(type, handler); if (failedHook) onFailed.set(type, failedHook); }

function enqueue(type, payload, { idempotencyKey = null, maxAttempts = 3, delayMs = 0 } = {}) {
  if (idempotencyKey) {
    const existing = db.get('SELECT id FROM jobs WHERE idempotency_key = ?', idempotencyKey);
    if (existing) return existing.id;
  }
  const t = now();
  const r = db.run('INSERT INTO jobs (type, payload, max_attempts, run_after, idempotency_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    type, JSON.stringify(payload), maxAttempts, addMs(delayMs), idempotencyKey, t, t);
  kick();
  return Number(r.lastInsertRowid);
}

function claim() {
  return db.tx(() => {
    const job = db.get("SELECT * FROM jobs WHERE status = 'queued' AND run_after <= ? ORDER BY run_after, id LIMIT 1", now());
    if (!job) return null;
    db.run("UPDATE jobs SET status = 'processing', attempts = attempts + 1, locked_at = ?, updated_at = ? WHERE id = ?", now(), now(), job.id);
    return { ...job, attempts: job.attempts + 1 };
  });
}

async function runJob(job) {
  const handler = handlers.get(job.type);
  const payload = json(job.payload, {});
  try {
    if (!handler) throw new PermanentError(`No handler for job type ${job.type}`);
    await handler(payload, job);
    db.run("UPDATE jobs SET status = 'completed', last_error = NULL, locked_at = NULL, updated_at = ? WHERE id = ?", now(), job.id);
  } catch (err) {
    // AI errors say whether they are worth retrying (timeouts, 429, 5xx) or not (bad request, invalid output).
    const permanent = err.permanent || err.retryable === false || job.attempts >= job.max_attempts;
    const msg = String(err.message || err).slice(0, 1000);
    if (permanent) {
      db.run("UPDATE jobs SET status = 'failed', last_error = ?, locked_at = NULL, updated_at = ? WHERE id = ?", msg, now(), job.id);
      log.warn('job_failed', { id: job.id, type: job.type, attempts: job.attempts, error: msg });
      try { onFailed.get(job.type)?.(payload, msg); } catch (e) { log.error('job_failed_hook_error', { id: job.id, err: e }); }
    } else {
      const backoff = Math.min(60000, 2000 * 2 ** (job.attempts - 1));
      db.run("UPDATE jobs SET status = 'queued', last_error = ?, locked_at = NULL, run_after = ?, updated_at = ? WHERE id = ?", msg, addMs(backoff), now(), job.id);
      log.warn('job_retry', { id: job.id, type: job.type, attempts: job.attempts, backoffMs: backoff, error: msg });
    }
  }
}

function tick() {
  timer = null;
  if (stopping) return;
  while (running < CONCURRENCY) {
    let job;
    try { job = claim(); } catch (e) { log.error('job_claim_error', { err: e }); break; }
    if (!job) break;
    running++;
    runJob(job).finally(() => { running--; kick(); });
  }
  if (!stopping) timer = setTimeout(tick, POLL_MS);
}
function kick() {
  if (stopping) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(tick, 0);
}

function start() {
  stopping = false;
  // This process runs the only worker, so any job still marked "processing" was interrupted.
  // (With separate worker processes, restrict this to jobs whose locked_at is older than STALE_MS.)
  const r = db.run("UPDATE jobs SET status = 'queued', locked_at = NULL, updated_at = ? WHERE status = 'processing'", now());
  if (r.changes) log.info('jobs_recovered', { count: r.changes });
  kick();
}

// Stops claiming new jobs and waits (up to timeoutMs) for running jobs to finish.
async function stop(timeoutMs = 10000) {
  stopping = true;
  if (timer) { clearTimeout(timer); timer = null; }
  const until = Date.now() + timeoutMs;
  while (running > 0 && Date.now() < until) await new Promise(r => setTimeout(r, 50));
}

// Waits until no queued/processing job remains (used by tests).
async function drain(timeoutMs = 20000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const open = db.get("SELECT COUNT(*) AS n FROM jobs WHERE status IN ('queued','processing') AND run_after <= ?", addMs(100)).n;
    if (!open && running === 0) return;
    if (Date.now() > until) throw new Error('jobs did not drain');
    kick();
    await new Promise(r => setTimeout(r, 30));
  }
}

function stats() {
  const rows = db.all('SELECT type, status, COUNT(*) AS n FROM jobs GROUP BY type, status');
  const failed = db.all("SELECT id, type, attempts, last_error, updated_at FROM jobs WHERE status = 'failed' ORDER BY id DESC LIMIT 20");
  return { counts: rows, recentFailures: failed, running };
}

module.exports = { register, enqueue, start, stop, drain, stats, PermanentError };
