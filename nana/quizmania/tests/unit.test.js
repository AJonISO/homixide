'use strict';
// Unit tests: validators, question rules, marking, extraction and AI output validation.
require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const Q = require('../server/services/questions');
const { validate, t } = require('../server/http/validate');
const { sanitizeLimitedHtml } = require('../server/util');
const { extractUnits, chunkUnits, identifyItems } = require('../server/services/extract');
const { readZip } = require('../server/services/extract/zip');
const storage = require('../server/services/storage');
const { extractJson } = require('../server/services/ai/provider');
const { fixture } = require('./helpers');

test('safe arithmetic evaluator', () => {
  assert.equal(Q.evalArithmetic('(25*0.5)'), 12.5);
  assert.equal(Q.evalArithmetic('2^3+1'), 9);
  assert.equal(Q.evalArithmetic('6.626e-34*3e8/500e-9').toPrecision(4), '3.976e-19');
  assert.throws(() => Q.evalArithmetic('process.exit()'));
  assert.throws(() => Q.evalArithmetic('1/'));
});

test('number parsing accepts scientific formats', () => {
  assert.equal(Q.parseNumber('1.25 × 10^-2'), 0.0125);
  assert.equal(Q.parseNumber('1,250'), 1250);
  assert.equal(Q.parseNumber('abc'), null);
});

test('multiple choice validation rejects contradictory and inconsistent keys', () => {
  const base = { type: 'mcq', stem: 'Which particle has a positive charge?', data: { options: ['Proton', 'Neutron', 'Electron', 'Photon'] }, answerKey: { correct: [0] } };
  assert.ok(Q.checkQuestion(base));
  assert.throws(() => Q.checkQuestion({ ...base, data: { options: ['Proton', 'proton', 'Electron'] } }), /same/);
  assert.throws(() => Q.checkQuestion({ ...base, answerKey: { correct: [7] } }), /answer key/);
  assert.throws(() => Q.checkQuestion({ ...base, stem: 'x' }), /too short/);
});

test('numerical validation checks the answer against its own calculation', () => {
  const ok = { type: 'numerical', stem: 'What mass of solute is needed?', answerKey: { value: 12.5, calculation: '25*0.5' } };
  assert.equal(Q.checkQuestion(ok).answerKey.value, 12.5);
  assert.throws(() => Q.checkQuestion({ ...ok, answerKey: { value: 15, calculation: '25*0.5' } }), /does not match/);
});

test('fill in the blank needs exactly one blank', () => {
  assert.throws(() => Q.checkQuestion({ type: 'fill_blank', stem: 'No blank in this sentence.', answerKey: { accepted: ['x'] } }), /blank/);
  assert.ok(Q.checkQuestion({ type: 'fill_blank', stem: 'The SI unit of frequency is ____.', answerKey: { accepted: ['hertz', 'Hz'] } }));
});

test('deterministic marking, including negative marking and partial matching', () => {
  assert.equal(Q.markDeterministic('mcq', { correct: [1] }, { choice: 1 }, 2, 0.25).awarded, 2);
  assert.equal(Q.markDeterministic('mcq', { correct: [1] }, { choice: 0 }, 2, 0.25).awarded, -0.5);
  assert.equal(Q.markDeterministic('mcq', { correct: [1] }, null, 2, 0.25).outcome, 'unanswered');
  assert.equal(Q.markDeterministic('mcq', { correct: [2, 4] }, { choice: 4 }, 1).outcome, 'correct');
  assert.equal(Q.markDeterministic('fill_blank', { accepted: ['Hz'] }, { text: ' hz ' }, 1).outcome, 'correct');
  assert.equal(Q.markDeterministic('numerical', { value: 0.0125, tolerance: 0.0001 }, { value: '1.25e-2' }, 2).outcome, 'correct');
  const m = Q.markDeterministic('matching', { pairs: [2, 0, 1] }, { matches: [2, 1, null] }, 3);
  assert.equal(m.outcome, 'partial'); assert.equal(m.awarded, 1);
  assert.equal(Q.markDeterministic('essay', {}, { text: 'x' }, 5), null);
});

test('matching questions hide the pairing in the shuffled right column', () => {
  const q = Q.checkQuestion({ type: 'matching', stem: 'Match each scientist with a discovery.', data: { pairs: [{ left: 'Bohr', right: 'Atomic model' }, { left: 'Planck', right: 'Quantum' }, { left: 'Pauli', right: 'Exclusion principle' }] } });
  assert.notDeepEqual(q.answerKey.pairs, [0, 1, 2]);
  q.data.left.forEach((l, i) => assert.ok(q.data.right[q.answerKey.pairs[i]]));
});

test('request validation', () => {
  assert.deepEqual(validate({ a: t.int({ min: 1 }), b: t.string({ max: 3 }) }, { a: '5', b: 'abc', c: 'dropped' }), { a: 5, b: 'abc' });
  assert.throws(() => validate({ e: t.email({ required: true }) }, { e: 'not-an-email' }), (e) => e.status === 422 && !!e.details.e);
  assert.throws(() => validate({ s: t.string({ max: 2 }) }, { s: 'long' }), (e) => e.status === 422);
});

test('limited HTML sanitiser removes scripts and attributes', () => {
  assert.equal(sanitizeLimitedHtml('H<sub>2</sub>O<script>alert(1)</script><img src=x onerror=alert(1)><b onclick="x">b</b>'), 'H<sub>2</sub>O<b>b</b>');
});

test('text extraction keeps slide, page and section locations', () => {
  const pptx = extractUnits('pptx', fixture('sample.pptx'));
  assert.equal(pptx[0].location, 'Slide 1');
  assert.equal(pptx[0].heading, 'Periodic Trends');
  assert.ok(pptx[0].paragraphs.some(p => p.includes('Speaker notes')));
  const docx = extractUnits('docx', fixture('sample.docx'));
  assert.equal(docx[1].heading, 'Energy of Radiation');
  assert.deepEqual(docx[1].tables[0][1], ['Proton', '+1']);
  for (const f of ['sample.pdf', 'lo-docx.pdf', 'lo-pptx.pdf']) {
    const pdf = extractUnits('pdf', fixture(f));
    assert.equal(pdf[0].location, 'Page 1');
    assert.ok(pdf.flatMap(u => u.paragraphs).join(' ').length > 50, f);
  }
  const chunks = chunkUnits(docx);
  const items = identifyItems(chunks);
  assert.ok(items.some(i => i.kind === 'definition' && /isotope/.test(i.text)));
  assert.ok(items.some(i => i.kind === 'objective'));
  assert.ok(items.some(i => i.kind === 'example'));
  assert.ok(items.some(i => i.kind === 'formula'));
});

test('file type detection uses content, not the file name', () => {
  assert.equal(storage.sniff(fixture('sample.pdf'), 'x.docx'), 'pdf');
  assert.equal(storage.sniff(Buffer.from('MZ\x90\x00binary'), 'notes.pdf'), null);
  assert.equal(storage.sniff(Buffer.from('plain text notes'), 'notes.txt'), 'txt');
  assert.equal(storage.sniff(Buffer.from('plain text'), 'notes.exe'), null);
});

test('zip reader rejects damaged archives', () => {
  assert.throws(() => readZip(Buffer.from('PK\x03\x04 not really a zip')), /not a valid/);
});

test('JSON extraction from model output', () => {
  assert.deepEqual(extractJson('Here you go:\n```json\n{"a":1}\n```'), { a: 1 });
  assert.throws(() => extractJson('no json here'));
});
