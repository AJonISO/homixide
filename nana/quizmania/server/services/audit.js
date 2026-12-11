'use strict';
const db = require('../db');
const { now } = require('../util');

// Security-relevant events. Never pass passwords or tokens in detail.
function audit(userId, action, ip, detail = '') {
  db.run('INSERT INTO audit_logs (user_id, action, ip, detail, created_at) VALUES (?, ?, ?, ?, ?)', userId ?? null, action, ip ?? null, String(detail).slice(0, 500), now());
}

function notify(userId, text, link = '') {
  db.run('INSERT INTO notifications (user_id, text, link, created_at) VALUES (?, ?, ?, ?)', userId, text.slice(0, 300), link, now());
}

function activity(userId, text, link = '') {
  db.run('INSERT INTO activities (user_id, text, link, created_at) VALUES (?, ?, ?, ?)', userId, text.slice(0, 300), link, now());
}

module.exports = { audit, notify, activity };
