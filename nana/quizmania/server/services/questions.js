'use strict';
// Question types, structural validation and deterministic marking.
// The same validation runs for every question before it is saved, whether it came from a
// question bank or from an AI model.

const TYPES = ['mcq', 'true_false', 'short_answer', 'long_answer', 'fill_blank', 'matching', 'problem', 'numerical', 'programming', 'essay'];
const OBJECTIVE = new Set(['mcq', 'true_false', 'fill_blank', 'matching', 'numerical']);
const TYPE_LABELS = {
  mcq: 'Multiple choice', true_false: 'True or false', short_answer: 'Short answer', long_answer: 'Long answer', fill_blank: 'Fill in the blank',
  matching: 'Matching', problem: 'Problem solving', numerical: 'Numerical', programming: 'Programming', essay: 'Essay',
};
const DEFAULT_MARKS = { mcq: 1, true_false: 1, fill_blank: 1, matching: 4, numerical: 2, short_answer: 3, long_answer: 8, problem: 6, programming: 8, essay: 10 };

const norm = (s) => String(s ?? '').toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}.+\-−/]+/gu, ' ').trim().replace(/−/g, '-');

// Safe arithmetic evaluator: numbers, + - * / ^, parentheses, scientific notation, π.
function evalArithmetic(expr) {
  const src = String(expr).replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-').replace(/π/g, '(3.141592653589793)').replace(/\*\*/g, '^').replace(/\s+/g, '');
  if (!/^[0-9.eE+\-*/^()]+$/.test(src) || src.length > 300) throw new Error('unsupported expression');
  let i = 0;
  const peek = () => src[i];
  const num = () => {
    const m = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(src.slice(i));
    if (!m) throw new Error('number expected');
    i += m[0].length; return Number(m[0]);
  };
  const factor = () => {
    if (peek() === '-') { i++; return -factor(); }
    if (peek() === '+') { i++; return factor(); }
    let v;
    if (peek() === '(') { i++; v = expr0(); if (peek() !== ')') throw new Error(') expected'); i++; } else v = num();
    if (peek() === '^') { i++; v = Math.pow(v, factor()); }
    return v;
  };
  const term = () => { let v = factor(); while (peek() === '*' || peek() === '/') { const op = src[i++]; const r = factor(); v = op === '*' ? v * r : v / r; } return v; };
  const expr0 = () => { let v = term(); while (peek() === '+' || peek() === '-') { const op = src[i++]; const r = term(); v = op === '+' ? v + r : v - r; } return v; };
  const v = expr0();
  if (i !== src.length || !Number.isFinite(v)) throw new Error('invalid expression');
  return v;
}

function parseNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const s = v.trim().replace(/,/g, '').replace(/\s*[×x]\s*10\^?\s*([+\-−]?\d+)/i, 'e$1').replace(/−/g, '-');
  const m = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(s);
  return m ? Number(m[0]) : null;
}

class QuestionError extends Error {}
const fail = (msg) => { throw new QuestionError(msg); };

// Validates and normalises { type, stem, data, answerKey, explanation }. Throws QuestionError.
function checkQuestion(q) {
  if (!TYPES.includes(q.type)) fail(`unknown question type "${q.type}"`);
  const stem = String(q.stem ?? '').trim();
  if (stem.length < 8) fail('question text is missing or too short');
  if (stem.length > 3000) fail('question text is too long');
  const data = {}; let key;
  switch (q.type) {
    case 'mcq': {
      const opts = (q.data?.options || []).map(o => String(o ?? '').trim());
      if (opts.length < 3 || opts.length > 6) fail('multiple-choice questions need 3 to 6 options');
      if (opts.some(o => !o || o.length > 600)) fail('an option is empty or too long');
      if (new Set(opts.map(norm)).size !== opts.length) fail('two options are the same (contradictory options)');
      const correct = [].concat(q.answerKey?.correct ?? []).map(Number);
      if (!correct.length || correct.some(c => !Number.isInteger(c) || c < 0 || c >= opts.length)) fail('the answer key does not point to an option');
      if (new Set(correct).size !== correct.length) fail('the answer key repeats an option');
      data.options = opts; key = { correct };
      break;
    }
    case 'true_false':
      if (typeof q.answerKey?.value !== 'boolean') fail('true/false answer must be true or false');
      key = { value: q.answerKey.value };
      break;
    case 'fill_blank': {
      if (!/_{3,}/.test(stem)) fail('fill-in-the-blank questions need a blank shown as ___');
      if ((stem.match(/_{3,}/g) || []).length !== 1) fail('fill-in-the-blank questions must have exactly one blank');
      const accepted = [].concat(q.answerKey?.accepted ?? []).map(a => String(a).trim()).filter(Boolean);
      if (!accepted.length) fail('fill-in-the-blank questions need at least one accepted answer');
      key = { accepted: accepted.slice(0, 10) };
      break;
    }
    case 'matching': {
      const pairs = (q.data?.pairs || q.answerKey?.pairs || []).map(p => ({ left: String(p?.left ?? '').trim(), right: String(p?.right ?? '').trim() }));
      if (pairs.length < 3 || pairs.length > 8) fail('matching questions need 3 to 8 pairs');
      if (pairs.some(p => !p.left || !p.right)) fail('a matching pair is incomplete');
      if (new Set(pairs.map(p => norm(p.left))).size !== pairs.length || new Set(pairs.map(p => norm(p.right))).size !== pairs.length) fail('matching items must be distinct');
      // Shuffle the right-hand column deterministically from the content, and store the key.
      const order = pairs.map((p, i) => i).sort((a, b) => hash(pairs[a].right) - hash(pairs[b].right));
      if (order.every((v, i) => v === i)) order.push(order.shift());
      data.left = pairs.map(p => p.left); data.right = order.map(i => pairs[i].right);
      key = { pairs: pairs.map((p, i) => order.indexOf(i)) };
      break;
    }
    case 'numerical': {
      const value = parseNumber(q.answerKey?.value);
      if (value === null) fail('numerical answer must be a number');
      let tolerance = Number(q.answerKey?.tolerance ?? 0);
      if (!Number.isFinite(tolerance) || tolerance < 0) fail('tolerance must be zero or positive');
      if (tolerance === 0) tolerance = Math.abs(value) * 0.01 || 0.001; // 1% default
      if (q.answerKey?.calculation) {
        let computed;
        try { computed = evalArithmetic(q.answerKey.calculation); } catch { computed = null; }
        if (computed !== null && Math.abs(computed - value) > Math.max(tolerance, Math.abs(value) * 0.02)) fail(`the stated answer (${value}) does not match its own calculation (${+computed.toPrecision(6)})`);
      }
      key = { value, tolerance, unit: String(q.answerKey?.unit ?? '').slice(0, 30) };
      break;
    }
    default: {
      const modelAnswer = String(q.answerKey?.modelAnswer ?? '').trim();
      if (modelAnswer.length < 3) fail('a model answer is required');
      const rubric = (q.answerKey?.rubric || []).map(r => ({ criterion: String(r?.criterion ?? '').trim().slice(0, 400), marks: Number(r?.marks) })).filter(r => r.criterion && r.marks > 0);
      key = { modelAnswer: modelAnswer.slice(0, 6000), rubric };
    }
  }
  return { type: q.type, stem, data, answerKey: key, explanation: String(q.explanation ?? '').trim().slice(0, 6000) };
}

function hash(s) { let h = 2166136261; for (const c of s) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }

// Marks one response. Returns { method, outcome, awarded, feedback }.
function markDeterministic(type, key, response, marks, negative = 0) {
  const r = response || {};
  const unanswered = () => ({ method: 'deterministic', outcome: 'unanswered', awarded: 0, feedback: '' });
  switch (type) {
    case 'mcq': {
      if (!Number.isInteger(r.choice)) return unanswered();
      const ok = key.correct.includes(r.choice);
      return { method: 'deterministic', outcome: ok ? 'correct' : 'incorrect', awarded: ok ? marks : -negative * marks, feedback: '' };
    }
    case 'true_false': {
      if (typeof r.value !== 'boolean') return unanswered();
      const ok = r.value === key.value;
      return { method: 'deterministic', outcome: ok ? 'correct' : 'incorrect', awarded: ok ? marks : -negative * marks, feedback: '' };
    }
    case 'fill_blank': {
      if (!String(r.text ?? '').trim()) return unanswered();
      const ok = key.accepted.some(a => norm(a) === norm(r.text));
      return { method: 'deterministic', outcome: ok ? 'correct' : 'incorrect', awarded: ok ? marks : 0, feedback: ok ? '' : `Accepted answer: ${key.accepted[0]}` };
    }
    case 'numerical': {
      const v = parseNumber(r.value);
      if (v === null) return String(r.value ?? '').trim() ? { method: 'deterministic', outcome: 'incorrect', awarded: 0, feedback: 'Your answer is not a number.' } : unanswered();
      const ok = Math.abs(v - key.value) <= key.tolerance + 1e-12;
      return { method: 'deterministic', outcome: ok ? 'correct' : 'incorrect', awarded: ok ? marks : 0, feedback: ok ? '' : `Expected ${key.value}${key.unit ? ' ' + key.unit : ''} (±${+key.tolerance.toPrecision(3)}).` };
    }
    case 'matching': {
      const m = Array.isArray(r.matches) ? r.matches : [];
      if (!m.some(x => Number.isInteger(x))) return unanswered();
      const right = key.pairs.filter((p, i) => m[i] === p).length;
      const awarded = Math.round((marks * right / key.pairs.length) * 100) / 100;
      return { method: 'deterministic', outcome: right === key.pairs.length ? 'correct' : right ? 'partial' : 'incorrect', awarded, feedback: `${right} of ${key.pairs.length} matched correctly.` };
    }
    default:
      return null; // subjective: needs AI-assisted or human marking
  }
}

// Removes answer keys before a question is sent to a student taking the exam.
function forStudent(q) {
  return {
    id: q.id, position: q.position, sectionId: q.section_id, type: q.type, stem: q.stem, stemIsHtml: !!q.stem_is_html,
    data: JSON.parse(q.data), marks: q.marks, topic: q.topic,
  };
}

function similar(a, b) {
  const A = new Set(norm(a).split(' ').filter(w => w.length > 2)); const B = new Set(norm(b).split(' ').filter(w => w.length > 2));
  if (!A.size || !B.size) return norm(a) === norm(b);
  let inter = 0; for (const w of A) if (B.has(w)) inter++;
  return inter / (A.size + B.size - inter) >= 0.8;
}

module.exports = { TYPES, OBJECTIVE, TYPE_LABELS, DEFAULT_MARKS, checkQuestion, markDeterministic, forStudent, evalArithmetic, parseNumber, similar, QuestionError, norm };
