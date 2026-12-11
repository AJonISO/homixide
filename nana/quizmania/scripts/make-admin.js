'use strict';
// Gives an existing account the administrator role. Usage: npm run make-admin -- someone@example.com
const config = require('../server/config');
const db = require('../server/db');
const email = (process.argv[2] || '').trim().toLowerCase();
if (!email) { console.error('Usage: npm run make-admin -- email@example.com'); process.exit(1); }
db.open(config.databaseFile);
db.migrate();
const r = db.run("UPDATE users SET role = 'admin' WHERE email = ?", email);
console.log(r.changes ? `${email} is now an administrator.` : `No account with email ${email}. Register it first.`);
db.close();
process.exit(r.changes ? 0 : 1);
