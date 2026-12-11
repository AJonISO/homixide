'use strict';
// Shared question banks (the original QuizMania subjects, PHMD 111, and any bank an administrator imports).
const fs = require('node:fs');
const path = require('node:path');
const db = require('../db');
const { now, sanitizeLimitedHtml, json } = require('../util');
const { notFound } = require('../http/errors');

function importBank(bank) {
  if (!bank || !/^[a-z0-9-]{2,60}$/.test(bank.slug || '')) throw new Error('bank.slug must be lowercase letters, digits and dashes');
  if (!Array.isArray(bank.questions) || !bank.questions.length) throw new Error('bank.questions must be a non-empty list');
  return db.tx(() => {
    let b = db.get('SELECT id FROM banks WHERE slug = ?', bank.slug);
    if (b) {
      db.run('UPDATE banks SET title = ?, description = ? WHERE id = ?', bank.title, bank.description || '', b.id);
    } else {
      b = { id: Number(db.run('INSERT INTO banks (slug, title, description, created_at) VALUES (?, ?, ?, ?)', bank.slug, bank.title, bank.description || '', now()).lastInsertRowid) };
    }
    const topicIds = {};
    for (const name of new Set(bank.questions.map(q => q.topic))) {
      db.run('INSERT OR IGNORE INTO bank_topics (bank_id, name) VALUES (?, ?)', b.id, name);
      topicIds[name] = db.get('SELECT id FROM bank_topics WHERE bank_id = ? AND name = ?', b.id, name).id;
    }
    let count = 0;
    for (const q of bank.questions) {
      const options = q.options.map(sanitizeLimitedHtml);
      const answer = [].concat(q.answer).map(Number);
      if (options.length < 2 || answer.some(a => !Number.isInteger(a) || a < 0 || a >= options.length)) throw new Error(`question ${q.number}: invalid options or answer`);
      db.run(`INSERT INTO bank_questions (bank_id, topic_id, number, stem, options, answer, explanation) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(bank_id, number) DO UPDATE SET topic_id = excluded.topic_id, stem = excluded.stem, options = excluded.options, answer = excluded.answer, explanation = excluded.explanation`,
        b.id, topicIds[q.topic], q.number, sanitizeLimitedHtml(q.stem), JSON.stringify(options), JSON.stringify(answer), sanitizeLimitedHtml(q.explanation || ''));
      count++;
    }
    return { bankId: b.id, questions: count };
  });
}

function seedDefaults() {
  const dir = path.join(__dirname, '..', 'seed');
  const results = [];
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort()) {
    const bank = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    const existing = db.get('SELECT (SELECT COUNT(*) FROM bank_questions q WHERE q.bank_id = b.id) AS n FROM banks b WHERE slug = ?', bank.slug);
    if (existing && existing.n === bank.questions.length) continue;
    results.push({ slug: bank.slug, ...importBank(bank) });
  }
  return results;
}

function list() {
  return db.all(`SELECT b.id, b.slug, b.title, b.description, (SELECT COUNT(*) FROM bank_questions q WHERE q.bank_id = b.id) AS question_count FROM banks b ORDER BY b.id`)
    .map(b => ({ id: b.id, slug: b.slug, title: b.title, description: b.description, questionCount: b.question_count, topics: topics(b.id) }));
}

function topics(bankId) {
  return db.all('SELECT t.id, t.name, COUNT(q.id) AS question_count FROM bank_topics t LEFT JOIN bank_questions q ON q.topic_id = t.id WHERE t.bank_id = ? GROUP BY t.id ORDER BY t.id', bankId)
    .map(t => ({ id: t.id, name: t.name, questionCount: t.question_count }));
}

function get(bankId) {
  const b = db.get('SELECT * FROM banks WHERE id = ?', bankId);
  if (!b) throw notFound('Question bank');
  return { id: b.id, slug: b.slug, title: b.title, description: b.description, topics: topics(b.id) };
}

// Study view: questions with answers and explanations (the Study Room and the bank browser).
function questions(bankId, { topicId, q, offset = 0, limit = 50 }) {
  get(bankId);
  const where = ['bq.bank_id = ?']; const params = [bankId];
  if (topicId) { where.push('bq.topic_id = ?'); params.push(topicId); }
  if (q) { where.push("(bq.stem LIKE ? ESCAPE '\\' OR bq.explanation LIKE ? ESCAPE '\\' OR bq.options LIKE ? ESCAPE '\\')"); const like = `%${q.replace(/[\\%_]/g, c => '\\' + c)}%`; params.push(like, like, like); }
  const total = db.get(`SELECT COUNT(*) AS n FROM bank_questions bq WHERE ${where.join(' AND ')}`, ...params).n;
  const rows = db.all(`SELECT bq.*, t.name AS topic FROM bank_questions bq JOIN bank_topics t ON t.id = bq.topic_id WHERE ${where.join(' AND ')} ORDER BY bq.number LIMIT ? OFFSET ?`, ...params, limit, offset);
  return { total, items: rows.map(r => ({ id: r.id, number: r.number, topic: r.topic, stem: r.stem, options: json(r.options, []), answer: json(r.answer, []), explanation: r.explanation })) };
}

module.exports = { importBank, seedDefaults, list, get, topics, questions };
