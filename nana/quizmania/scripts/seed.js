'use strict';
// Imports the bundled question banks, or a bank JSON file given as an argument.
// Usage: npm run seed            (bundled banks in server/seed)
//        npm run seed -- my-bank.json
const fs = require('node:fs');
const config = require('../server/config');
const db = require('../server/db');
const banks = require('../server/services/banks');
db.open(config.databaseFile);
db.migrate();
const file = process.argv[2];
if (file) {
  const r = banks.importBank(JSON.parse(fs.readFileSync(file, 'utf8')));
  console.log(`Imported ${r.questions} questions into bank #${r.bankId}.`);
} else {
  const r = banks.seedDefaults();
  console.log(r.length ? r.map(x => `${x.slug}: ${x.questions} questions`).join('\n') : 'Bundled banks are already up to date.');
}
db.close();
