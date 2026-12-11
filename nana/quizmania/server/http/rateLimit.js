'use strict';
// Fixed-window rate limiter kept in process memory.
// For several application servers behind a load balancer, move these counters to a shared store
// (see docs/ARCHITECTURE.md, "Scaling path").
const { tooMany } = require('./errors');

const buckets = new Map();

function hit(key, limit, windowMs) {
  const t = Date.now();
  let b = buckets.get(key);
  if (!b || b.reset <= t) { b = { count: 0, reset: t + windowMs }; buckets.set(key, b); }
  b.count++;
  return { allowed: b.count <= limit, remaining: Math.max(0, limit - b.count), retryAfter: Math.ceil((b.reset - t) / 1000) };
}

function enforce(key, limit, windowMs, message) {
  const r = hit(key, limit, windowMs);
  if (!r.allowed) throw tooMany(message, r.retryAfter);
}

function reset(key) { if (key) buckets.delete(key); else buckets.clear(); }

const sweeper = setInterval(() => {
  const t = Date.now();
  for (const [k, b] of buckets) if (b.reset <= t) buckets.delete(k);
}, 60_000);
sweeper.unref();

module.exports = { hit, enforce, reset };
