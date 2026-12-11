'use strict';
// Small schema validator for request bodies and query strings.
// Each field rule returns the cleaned value or records an error message.
const { validation } = require('./errors');

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/;

const t = {
  string: (o = {}) => ({ type: 'string', ...o }),
  int: (o = {}) => ({ type: 'int', ...o }),
  number: (o = {}) => ({ type: 'number', ...o }),
  bool: (o = {}) => ({ type: 'bool', ...o }),
  email: (o = {}) => ({ type: 'email', ...o }),
  enum: (values, o = {}) => ({ type: 'enum', values, ...o }),
  array: (of, o = {}) => ({ type: 'array', of, ...o }),
  date: (o = {}) => ({ type: 'date', ...o }),
  any: (o = {}) => ({ type: 'any', ...o }),
};

function checkOne(rule, value, label) {
  const empty = value === undefined || value === null || (rule.type !== 'string' && typeof value === 'string' && value.trim() === '');
  if (empty) {
    if (rule.required) return { err: `${label} is required.` };
    if (value !== undefined && rule.nullable) return { value: null };
    if ('default' in rule) return { value: rule.default };
    return { skip: true };
  }
  switch (rule.type) {
    case 'string': {
      if (typeof value !== 'string') return { err: `${label} must be text.` };
      const v = rule.trim === false ? value : value.trim();
      if (rule.required && v === '') return { err: `${label} is required.` };
      if (rule.min && v.length < rule.min) return { err: `${label} must be at least ${rule.min} characters.` };
      if (rule.max !== undefined && v.length > rule.max) return { err: `${label} must be at most ${rule.max} characters.` };
      if (rule.pattern && v !== '' && !rule.pattern.test(v)) return { err: rule.patternMsg || `${label} has an invalid format.` };
      return { value: v };
    }
    case 'email': {
      if (typeof value !== 'string') return { err: `${label} must be an email address.` };
      const v = value.trim().toLowerCase();
      if (v.length > 254 || !EMAIL_RE.test(v)) return { err: `${label} must be a valid email address.` };
      return { value: v };
    }
    case 'int':
    case 'number': {
      const n = typeof value === 'string' ? Number(value) : value;
      if (typeof n !== 'number' || !Number.isFinite(n)) return { err: `${label} must be a number.` };
      if (rule.type === 'int' && !Number.isInteger(n)) return { err: `${label} must be a whole number.` };
      if (rule.min !== undefined && n < rule.min) return { err: `${label} must be at least ${rule.min}.` };
      if (rule.max !== undefined && n > rule.max) return { err: `${label} must be at most ${rule.max}.` };
      return { value: n };
    }
    case 'bool': {
      if (value === true || value === 'true' || value === 1 || value === '1') return { value: true };
      if (value === false || value === 'false' || value === 0 || value === '0') return { value: false };
      return { err: `${label} must be true or false.` };
    }
    case 'enum':
      if (!rule.values.includes(value)) return { err: `${label} must be one of: ${rule.values.join(', ')}.` };
      return { value };
    case 'date': {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value + 'T00:00:00Z')))
        return { err: `${label} must be a date (YYYY-MM-DD).` };
      return { value };
    }
    case 'array': {
      if (!Array.isArray(value)) return { err: `${label} must be a list.` };
      if (rule.min !== undefined && value.length < rule.min) return { err: `${label} needs at least ${rule.min} item(s).` };
      if (rule.max !== undefined && value.length > rule.max) return { err: `${label} can have at most ${rule.max} items.` };
      const out = [];
      for (let i = 0; i < value.length; i++) {
        const r = checkOne({ ...rule.of, required: true }, value[i], `${label} item ${i + 1}`);
        if (r.err) return r;
        out.push(r.value);
      }
      return { value: out };
    }
    case 'any':
      return { value };
    default:
      throw new Error('unknown rule ' + rule.type);
  }
}

// schema: { field: rule }. Unknown fields are dropped.
function validate(schema, input, { partial = false } = {}) {
  const src = input && typeof input === 'object' ? input : {};
  const out = {};
  const errors = {};
  for (const [key, rule] of Object.entries(schema)) {
    if (partial && !(key in src)) continue;
    const r = checkOne(rule, src[key], rule.label || key);
    if (r.err) errors[key] = r.err;
    else if (!r.skip) out[key] = r.value;
  }
  if (Object.keys(errors).length) throw validation(errors);
  return out;
}

const PASSWORD_RULE = t.string({ required: true, min: 8, max: 200, trim: false, label: 'Password' });

module.exports = { t, validate, PASSWORD_RULE, EMAIL_RE };
