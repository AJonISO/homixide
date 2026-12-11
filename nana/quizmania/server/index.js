'use strict';
// Entry point: database, migrations, seed data, background worker, HTTP server and graceful shutdown.
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`QuizMania needs Node.js 22.13 or newer (you have ${process.versions.node}). Install the current LTS from https://nodejs.org/`);
  process.exit(1);
}

const http = require('node:http');
const config = require('./config');
const db = require('./db');
const log = require('./log');
const jobs = require('./services/jobs');
const materials = require('./services/materials');
const banks = require('./services/banks');
const exams = require('./services/exams');
const features = require('./services/ai/features');
const { now } = require('./util');

async function start({ port = config.port } = {}) {
  db.open(config.databaseFile);
  const applied = db.migrate();
  if (applied.length) log.info('migrations_applied', { applied });
  const seeded = banks.seedDefaults();
  if (seeded.length) log.info('question_banks_seeded', { seeded });

  jobs.register('process_material', materials.processMaterial, materials.processingFailed);
  features.registerJobs();
  jobs.start();

  // Periodic maintenance
  const timers = [
    setInterval(() => { try { exams.sweepExpired(); } catch (e) { log.error('sweep_failed', { err: e }); } }, 30000),
    setInterval(() => {
      try {
        db.run('DELETE FROM sessions WHERE expires_at < ?', now());
        db.run('DELETE FROM email_tokens WHERE expires_at < ?', new Date(Date.now() - 7 * 86400000).toISOString());
        const purged = materials.purgeDeleted();
        if (purged) log.info('materials_purged', { count: purged });
      } catch (e) { log.error('maintenance_failed', { err: e }); }
    }, 3600000),
  ];
  timers.forEach(t => t.unref());

  const server = http.createServer(require('./app').createApp());
  server.requestTimeout = 5 * 60000;     // long enough for large uploads and AI replies
  server.headersTimeout = 30000;
  server.keepAliveTimeout = 5000;
  await new Promise((resolve) => server.listen(port, resolve));
  const actualPort = server.address().port;
  log.info('server_started', { port: actualPort, env: config.env, ai: config.ai.provider || 'disabled', mail: config.smtp.host ? 'smtp' : 'outbox' });

  let closing = false;
  async function stop() {
    if (closing) return;
    closing = true;
    timers.forEach(clearInterval);
    await new Promise((resolve) => { server.close(resolve); server.closeIdleConnections?.(); setTimeout(() => { server.closeAllConnections?.(); resolve(); }, 8000).unref(); });
    await jobs.stop(10000);
    db.close();
    log.info('server_stopped');
  }
  return { server, port: actualPort, stop };
}

if (require.main === module) {
  start().then(({ stop }) => {
    const shutdown = (sig) => { log.info('shutdown_signal', { sig }); stop().then(() => process.exit(0)).catch(() => process.exit(1)); };
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
  }).catch((e) => { console.error('Failed to start:', e.message); process.exit(1); });
  process.on('unhandledRejection', (e) => log.error('unhandled_rejection', { err: e }));
}

module.exports = { start };
