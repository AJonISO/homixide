'use strict';
// Loads and validates configuration from environment variables (and an optional .env file).
// Fails fast with a readable message when a value is invalid.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function loadEnvFile() {
  const file = process.env.QM_ENV_FILE || path.join(ROOT, '.env');
  if (fs.existsSync(file) && typeof process.loadEnvFile === 'function') process.loadEnvFile(file);
}

function int(name, def, min, max) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be an integer between ${min} and ${max} (got "${raw}")`);
  return n;
}
function str(name, def) {
  const v = process.env[name];
  return v === undefined || v === '' ? def : v.trim();
}
function oneOf(name, def, allowed) {
  const v = str(name, def);
  if (!allowed.includes(v)) throw new Error(`${name} must be one of: ${allowed.filter(Boolean).join(', ') || '(empty)'} (got "${v}")`);
  return v;
}
function resolvePath(p) { return path.isAbsolute(p) ? p : path.join(ROOT, p); }

function build() {
  loadEnvFile();
  const env = oneOf('NODE_ENV', 'development', ['development', 'production', 'test']);
  const port = int('PORT', 3000, 0, 65535);
  const cfg = {
    root: ROOT,
    env,
    isProd: env === 'production',
    port,
    appUrl: str('APP_URL', `http://localhost:${port}`).replace(/\/+$/, ''),
    trustProxy: str('TRUST_PROXY', '0') === '1',
    databaseFile: resolvePath(str('DATABASE_FILE', './data/quizmania.db')),
    storageDir: resolvePath(str('STORAGE_DIR', './data/storage')),
    outboxDir: resolvePath(str('OUTBOX_DIR', './data/outbox')),
    maxUploadBytes: int('MAX_UPLOAD_MB', 25, 1, 500) * 1024 * 1024,
    sessionDays: int('SESSION_DAYS', 14, 1, 365),
    smtp: {
      host: str('SMTP_HOST', ''),
      port: int('SMTP_PORT', 587, 1, 65535),
      secure: oneOf('SMTP_SECURE', 'starttls', ['starttls', 'tls', 'none']),
      user: str('SMTP_USER', ''),
      pass: str('SMTP_PASS', ''),
      from: str('MAIL_FROM', 'QuizMania <no-reply@localhost>'),
    },
    ai: {
      provider: oneOf('AI_PROVIDER', '', ['', 'anthropic', 'openai']),
      apiKey: str('AI_API_KEY', ''),
      model: str('AI_MODEL', ''),
      baseUrl: str('AI_BASE_URL', ''),
      timeoutMs: int('AI_TIMEOUT_MS', 60000, 1000, 600000),
      maxOutputTokens: int('AI_MAX_OUTPUT_TOKENS', 4000, 256, 64000),
      dailyRequestsPerUser: int('AI_DAILY_REQUESTS_PER_USER', 100, 0, 100000),
    },
  };
  if (cfg.ai.provider) {
    if (!cfg.ai.model) cfg.ai.model = cfg.ai.provider === 'anthropic' ? 'claude-sonnet-5-5' : 'gpt-4o-mini';
    const localOpenAI = cfg.ai.provider === 'openai' && cfg.ai.baseUrl && !/api\.openai\.com/.test(cfg.ai.baseUrl);
    if (!cfg.ai.apiKey && !localOpenAI) throw new Error('AI_API_KEY is required when AI_PROVIDER is set (except for a local OpenAI-compatible AI_BASE_URL)');
  }
  if (cfg.isProd && !/^https:\/\//.test(cfg.appUrl)) throw new Error('APP_URL must use https:// in production');
  return cfg;
}

module.exports = build();
module.exports.rebuild = build;
