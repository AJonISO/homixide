'use strict';
// Applies pending database migrations and exits.
const config = require('../server/config');
const db = require('../server/db');
db.open(config.databaseFile);
const applied = db.migrate();
console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Database is up to date.');
db.close();
