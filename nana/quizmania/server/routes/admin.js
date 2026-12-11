'use strict';
const db = require('../db');
const jobs = require('../services/jobs');
const { jsonBody } = require('../http/core');
const { t, validate } = require('../http/validate');
const { requireRole } = require('../app');
const { notFound, badRequest } = require('../http/errors');
const { audit } = require('../services/audit');

const staff = requireRole('admin', 'moderator');
const admin = requireRole('admin');

module.exports = (r) => {
  r.get('/api/v1/admin/overview', staff, () => ({
    users: db.get('SELECT COUNT(*) AS n FROM users').n,
    materials: db.all('SELECT status, COUNT(*) AS n FROM materials WHERE deleted_at IS NULL GROUP BY status'),
    attempts24h: db.get("SELECT COUNT(*) AS n FROM attempts WHERE submitted_at > ?", new Date(Date.now() - 86400000).toISOString()).n,
    ai24h: db.get("SELECT COUNT(*) AS calls, COALESCE(SUM(ok = 0), 0) AS failed, COALESCE(SUM(input_tokens), 0) AS input_tokens, COALESCE(SUM(output_tokens), 0) AS output_tokens, COALESCE(AVG(latency_ms), 0) AS avg_latency FROM ai_usage WHERE created_at > ?", new Date(Date.now() - 86400000).toISOString()),
    jobs: jobs.stats(),
  }));

  r.get('/api/v1/admin/users', admin, (ctx) => {
    const q = String(ctx.query.get('q') || '').trim().slice(0, 100);
    const like = `%${q.replace(/[\\%_]/g, c => '\\' + c)}%`;
    return db.all("SELECT id, email, username, display_name, role, email_verified_at, created_at FROM users WHERE ? = '' OR email LIKE ? ESCAPE '\\' OR username LIKE ? ESCAPE '\\' ORDER BY id DESC LIMIT 100", q, like, like)
      .map(u => ({ id: u.id, email: u.email, username: u.username, displayName: u.display_name, role: u.role, emailVerified: !!u.email_verified_at, createdAt: u.created_at }));
  });
  r.patch('/api/v1/admin/users/:id', admin, async (ctx) => {
    const { role } = validate({ role: t.enum(['student', 'moderator', 'admin'], { required: true }) }, await jsonBody(ctx));
    if (ctx.params.id === ctx.user.id && role !== 'admin') throw badRequest('You cannot remove your own administrator role.');
    if (!db.run('UPDATE users SET role = ? WHERE id = ?', role, ctx.params.id).changes) throw notFound('User');
    audit(ctx.user.id, 'role_changed', ctx.ip, `user ${ctx.params.id} -> ${role}`);
    return { id: ctx.params.id, role };
  });

  r.get('/api/v1/admin/tutor-applications', staff, () => db.all('SELECT * FROM tutor_applications ORDER BY id DESC LIMIT 200')
    .map(a => ({ id: a.id, name: a.name, email: a.email, subjects: JSON.parse(a.subjects), about: a.about, status: a.status, createdAt: a.created_at })));
  r.patch('/api/v1/admin/tutor-applications/:id', staff, async (ctx) => {
    const { status } = validate({ status: t.enum(['new', 'accepted', 'declined'], { required: true }) }, await jsonBody(ctx));
    if (!db.run('UPDATE tutor_applications SET status = ? WHERE id = ?', status, ctx.params.id).changes) throw notFound('Application');
    return { id: ctx.params.id, status };
  });

  r.get('/api/v1/admin/audit', admin, () => db.all('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 200'));
};
