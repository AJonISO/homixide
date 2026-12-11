'use strict';
// Dependency-free PDF text extractor.
// Supports: classic and compressed object streams, FlateDecode/ASCII85/ASCIIHex filters,
// page-tree traversal with inherited resources, ToUnicode CMaps, simple (WinAnsi) fonts and
// form XObjects. Scanned PDFs (images only) contain no text; they are reported as such.
const zlib = require('node:zlib');

const WS = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);
const DELIM = new Set('()<>[]{}/%'.split('').map(c => c.charCodeAt(0)));
class Ref { constructor(n, g) { this.n = n; this.g = g; } }
class Name { constructor(v) { this.v = v; } }
class Op { constructor(v) { this.v = v; } }

class Lexer {
  constructor(s, pos = 0) { this.s = s; this.pos = pos; }
  skipWs() {
    const s = this.s;
    for (;;) {
      while (this.pos < s.length && WS.has(s.charCodeAt(this.pos))) this.pos++;
      if (s[this.pos] === '%') { while (this.pos < s.length && s[this.pos] !== '\n' && s[this.pos] !== '\r') this.pos++; continue; }
      break;
    }
  }
  // Returns the next token: number, Name, string bytes (array), '[', ']', '<<', '>>', Op, or null at end.
  token() {
    this.skipWs();
    const s = this.s; const c = s[this.pos];
    if (c === undefined) return null;
    if (c === '[' || c === ']' || c === '{' || c === '}') { this.pos++; return c; }
    if (c === '<') {
      if (s[this.pos + 1] === '<') { this.pos += 2; return '<<'; }
      const end = s.indexOf('>', this.pos);
      const hex = s.slice(this.pos + 1, end < 0 ? s.length : end).replace(/[^0-9a-fA-F]/g, '');
      this.pos = end < 0 ? s.length : end + 1;
      const bytes = [];
      for (let i = 0; i < hex.length; i += 2) bytes.push(parseInt((hex[i] + (hex[i + 1] || '0')), 16));
      return { str: bytes };
    }
    if (c === '>') { if (s[this.pos + 1] === '>') { this.pos += 2; return '>>'; } this.pos++; return this.token(); }
    if (c === '(') return { str: this.literal() };
    if (c === '/') {
      let i = this.pos + 1;
      while (i < s.length && !WS.has(s.charCodeAt(i)) && !DELIM.has(s.charCodeAt(i))) i++;
      const raw = s.slice(this.pos + 1, i); this.pos = i;
      return new Name(raw.replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))));
    }
    let i = this.pos;
    while (i < s.length && !WS.has(s.charCodeAt(i)) && !DELIM.has(s.charCodeAt(i))) i++;
    if (i === this.pos) { this.pos++; return this.token(); }
    const word = s.slice(this.pos, i); this.pos = i;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) return Number(word);
    if (word === 'true') return true;
    if (word === 'false') return false;
    if (word === 'null') return null;
    return new Op(word);
  }
  literal() {
    const s = this.s; let depth = 0; const out = [];
    this.pos++; // (
    while (this.pos < s.length) {
      const c = s[this.pos++];
      if (c === '\\') {
        const n = s[this.pos++];
        const map = { n: 10, r: 13, t: 9, b: 8, f: 12, '(': 40, ')': 41, '\\': 92 };
        if (n in map) out.push(map[n]);
        else if (/[0-7]/.test(n)) { let o = n; while (o.length < 3 && /[0-7]/.test(s[this.pos])) o += s[this.pos++]; out.push(parseInt(o, 8) & 255); }
        else if (n === '\r') { if (s[this.pos] === '\n') this.pos++; }
        else if (n === '\n') { /* line continuation */ }
        else if (n !== undefined) out.push(n.charCodeAt(0));
      } else if (c === '(') { depth++; out.push(40); }
      else if (c === ')') { if (depth === 0) break; depth--; out.push(41); }
      else out.push(c.charCodeAt(0));
    }
    return out;
  }
  // Parses one complete value (dict, array, ref or primitive).
  value(tok = this.token()) {
    if (tok === '<<') {
      const d = {};
      for (;;) {
        const k = this.token();
        if (k === '>>' || k === null) return d;
        if (!(k instanceof Name)) continue;
        d[k.v] = this.value();
      }
    }
    if (tok === '[') {
      const a = [];
      for (;;) {
        const t = this.token();
        if (t === ']' || t === null) return a;
        a.push(this.value(t));
      }
    }
    if (typeof tok === 'number' && Number.isInteger(tok)) {
      const save = this.pos;
      const t2 = this.token();
      if (typeof t2 === 'number' && Number.isInteger(t2)) {
        const t3 = this.token();
        if (t3 instanceof Op && t3.v === 'R') return new Ref(tok, t2);
      }
      this.pos = save;
    }
    return tok;
  }
}

function ascii85(s) {
  const out = []; let group = []; s = s.replace(/\s/g, '');
  if (s.startsWith('<~')) s = s.slice(2);
  for (const ch of s) {
    if (ch === '~') break;
    if (ch === 'z' && group.length === 0) { out.push(0, 0, 0, 0); continue; }
    group.push(ch.charCodeAt(0) - 33);
    if (group.length === 5) { let v = 0; for (const g of group) v = v * 85 + g; out.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255); group = []; }
  }
  if (group.length) { const n = group.length; while (group.length < 5) group.push(84); let v = 0; for (const g of group) v = v * 85 + g; const b = [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]; out.push(...b.slice(0, n - 1)); }
  return Buffer.from(out);
}

function unpredict(buf, parms) {
  const pred = parms?.Predictor || 1;
  if (pred < 10) return buf;
  const colors = parms.Colors || 1; const bpc = parms.BitsPerComponent || 8; const cols = parms.Columns || 1;
  const bpp = Math.max(1, Math.ceil(colors * bpc / 8)); const rowLen = Math.ceil(colors * bpc * cols / 8);
  const out = Buffer.alloc(Math.floor(buf.length / (rowLen + 1)) * rowLen);
  let prev = Buffer.alloc(rowLen);
  for (let r = 0, i = 0; i + rowLen < buf.length + 1 && r * rowLen < out.length; r++) {
    const type = buf[i]; const row = Buffer.from(buf.subarray(i + 1, i + 1 + rowLen)); i += rowLen + 1;
    for (let x = 0; x < rowLen; x++) {
      const a = x >= bpp ? row[x - bpp] : 0; const b = prev[x]; const c = x >= bpp ? prev[x - bpp] : 0;
      if (type === 1) row[x] = (row[x] + a) & 255;
      else if (type === 2) row[x] = (row[x] + b) & 255;
      else if (type === 3) row[x] = (row[x] + ((a + b) >> 1)) & 255;
      else if (type === 4) { const p = a + b - c; const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); row[x] = (row[x] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255; }
    }
    row.copy(out, r * rowLen); prev = row;
  }
  return out;
}

const MAX_STREAM = 64 * 1024 * 1024;
function decodeStream(raw, dict, resolve) {
  let filters = resolve(dict.Filter); let parms = resolve(dict.DecodeParms);
  if (!filters) return raw;
  if (!Array.isArray(filters)) { filters = [filters]; parms = [parms]; }
  if (!Array.isArray(parms)) parms = [parms];
  let data = raw;
  for (let i = 0; i < filters.length; i++) {
    const f = resolve(filters[i])?.v;
    const p = resolve(parms[i]);
    if (f === 'FlateDecode' || f === 'Fl') {
      try { data = zlib.inflateSync(data, { maxOutputLength: MAX_STREAM }); }
      catch { data = zlib.inflateSync(data, { finishFlush: zlib.constants.Z_SYNC_FLUSH, maxOutputLength: MAX_STREAM }); }
      data = unpredict(data, p);
    } else if (f === 'ASCII85Decode' || f === 'A85') data = ascii85(data.toString('latin1'));
    else if (f === 'ASCIIHexDecode' || f === 'AHx') { const h = data.toString('latin1').replace(/[^0-9a-fA-F]/g, ''); data = Buffer.from(h.length % 2 ? h + '0' : h, 'hex'); }
    else return null; // image codecs (DCT, JBIG2, ...) carry no text
  }
  return data;
}

function parseCMap(text) {
  const map = new Map(); let codeBytes = 1;
  const cs = /begincodespacerange([\s\S]*?)endcodespacerange/.exec(text);
  if (cs) { const m = /<([0-9a-fA-F]+)>/.exec(cs[1]); if (m) codeBytes = Math.max(1, m[1].length / 2); }
  const hexToStr = (h) => { let s = ''; for (let i = 0; i + 3 < h.length + 0; i += 4) s += String.fromCharCode(parseInt(h.slice(i, i + 4), 16)); if (h.length === 2) s = String.fromCharCode(parseInt(h, 16)); return s; };
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) map.set(parseInt(m[1], 16), hexToStr(m[2]));
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    const re = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<([0-9a-fA-F]*)>|\[([^\]]*)\])/g;
    for (const m of block[1].matchAll(re)) {
      const lo = parseInt(m[1], 16), hi = parseInt(m[2], 16);
      if (hi - lo > 65535) continue;
      if (m[4] !== undefined) {
        const base = hexToStr(m[4]);
        for (let c = lo; c <= hi; c++) map.set(c, base.slice(0, -1) + String.fromCharCode(base.charCodeAt(base.length - 1) + (c - lo)));
      } else {
        const arr = [...m[5].matchAll(/<([0-9a-fA-F]*)>/g)].map(x => hexToStr(x[1]));
        for (let c = lo; c <= hi && c - lo < arr.length; c++) map.set(c, arr[c - lo]);
      }
    }
  }
  return { map, codeBytes };
}

// Windows-1252 codes 0x80-0x9F (WinAnsiEncoding)
const CP1252 = { 128: '€', 130: '‚', 131: 'ƒ', 132: '„', 133: '…', 134: '†', 135: '‡', 136: 'ˆ', 137: '‰', 138: 'Š', 139: '‹', 140: 'Œ', 142: 'Ž', 145: '‘', 146: '’', 147: '“', 148: '”', 149: '•', 150: '–', 151: '—', 152: '˜', 153: '™', 154: 'š', 155: '›', 156: 'œ', 158: 'ž', 159: 'Ÿ' };
const GLYPHS = { space: ' ', bullet: '•', endash: '–', emdash: '—', quoteleft: '‘', quoteright: '’', quotedblleft: '“', quotedblright: '”', fi: 'fi', fl: 'fl', minus: '−', multiply: '×', divide: '÷', degree: '°', plusminus: '±', mu: 'µ', periodcentered: '·' };

function extractPdf(buf) {
  const s = buf.toString('latin1');
  if (/\/Encrypt\s/.test(s.slice(-4096)) || /\/Encrypt\s*\d+\s+\d+\s+R/.test(s)) throw new Error('This PDF is password-protected or encrypted. Save an unprotected copy and upload it again.');
  const objects = new Map();   // "n" -> { pos } or { value }
  for (const m of s.matchAll(/(?:^|[\r\n\s])(\d+)\s+(\d+)\s+obj\b/g)) objects.set(Number(m[1]), { pos: m.index + m[0].length });
  const cache = new Map();
  const load = (n) => {
    if (cache.has(n)) return cache.get(n);
    const e = objects.get(n);
    if (!e) return null;
    let result;
    if ('value' in e) result = { value: e.value };
    else {
      const lx = new Lexer(s, e.pos);
      const value = lx.value();
      result = { value };
      const save = lx.pos; const t = lx.token();
      if (t instanceof Op && t.v === 'stream') {
        let start = lx.pos; if (s[start] === '\r') start++; if (s[start] === '\n') start++;
        let len = value?.Length;
        if (len instanceof Ref) { cache.set(n, { value }); len = load(len.n)?.value; }
        let end = typeof len === 'number' && s.startsWith('endstream', skipWsIdx(s, start + len)) ? start + len : s.indexOf('endstream', start);
        if (end < 0) end = s.length;
        result.stream = buf.subarray(start, end);
      } else lx.pos = save;
    }
    cache.set(n, result);
    return result;
  };
  const resolve = (v, depth = 0) => (v instanceof Ref && depth < 20 ? resolve(load(v.n)?.value, depth + 1) : v);
  const streamOf = (v) => { if (!(v instanceof Ref)) return null; const o = load(v.n); return o?.stream ? decodeStream(o.stream, o.value || {}, resolve) : null; };

  // Expand compressed object streams so their objects can be resolved.
  for (const [n] of [...objects]) {
    const o = load(n);
    if (o?.value?.Type?.v !== 'ObjStm' || !o.stream) continue;
    let data; try { data = decodeStream(o.stream, o.value, resolve); } catch { continue; }
    if (!data) continue;
    const txt = data.toString('latin1'); const first = resolve(o.value.First); const count = resolve(o.value.N);
    const head = new Lexer(txt.slice(0, first));
    for (let i = 0; i < count; i++) {
      const on = head.token(); const off = head.token();
      if (typeof on !== 'number' || typeof off !== 'number') break;
      if (objects.has(on) && !('value' in objects.get(on)) && !cache.has(on)) continue; // a classic object wins
      const lx = new Lexer(txt, first + off);
      objects.set(on, { value: lx.value() }); cache.delete(on);
    }
  }

  // Find the catalog and walk the page tree.
  let catalog = null;
  for (const [n] of objects) { const v = load(n)?.value; if (v && v.Type instanceof Name && v.Type.v === 'Catalog') catalog = v; }
  if (!catalog) throw new Error('The PDF structure could not be read (no document catalog).');
  const pages = [];
  const walk = (node, inherited, depth) => {
    node = resolve(node);
    if (!node || depth > 50 || pages.length > 5000) return;
    const res = node.Resources !== undefined ? node.Resources : inherited;
    if (node.Type?.v === 'Pages' || Array.isArray(resolve(node.Kids))) { for (const k of resolve(node.Kids) || []) walk(k, res, depth + 1); }
    else pages.push({ node, resources: res });
  };
  walk(catalog.Pages, null, 0);

  const fontCache = new Map();
  const fontDecoder = (fontRef) => {
    const key = fontRef instanceof Ref ? fontRef.n : null;
    if (key !== null && fontCache.has(key)) return fontCache.get(key);
    const font = resolve(fontRef) || {};
    let dec;
    const tu = font.ToUnicode ? streamOf(font.ToUnicode) : null;
    if (tu) {
      const { map, codeBytes } = parseCMap(tu.toString('latin1'));
      dec = (bytes) => { let out = ''; for (let i = 0; i + codeBytes <= bytes.length; i += codeBytes) { let c = 0; for (let j = 0; j < codeBytes; j++) c = c * 256 + bytes[i + j]; out += map.get(c) ?? ''; } return out; };
    } else if (font.Subtype?.v === 'Type0') {
      dec = () => ''; // composite font without ToUnicode: glyph ids cannot be mapped to text
    } else {
      const diffs = {};
      const enc = resolve(font.Encoding);
      const d = enc && resolve(enc.Differences);
      if (Array.isArray(d)) { let code = 0; for (const x of d) { if (typeof x === 'number') code = x; else if (x instanceof Name) { diffs[code] = x.v; code++; } } }
      dec = (bytes) => bytes.map(b => {
        if (diffs[b]) { const g = diffs[b]; if (GLYPHS[g]) return GLYPHS[g]; if (g.length === 1) return g; if (/^uni[0-9A-F]{4}$/.test(g)) return String.fromCharCode(parseInt(g.slice(3), 16)); }
        return CP1252[b] || String.fromCharCode(b);
      }).join('');
    }
    if (key !== null) fontCache.set(key, dec);
    return dec;
  };

  const runContent = (data, resources, out, depth) => {
    const res = resolve(resources) || {};
    const fonts = resolve(res.Font) || {};
    const xobjs = resolve(res.XObject) || {};
    const lx = new Lexer(data.toString('latin1'));
    const stack = []; let dec = (b) => b.map(x => String.fromCharCode(x)).join('');
    let line = ''; let lastY = null;
    const flush = () => { if (line.trim()) out.push(line.replace(/\s+/g, ' ').trim()); line = ''; };
    for (let guard = 0; guard < 2_000_000; guard++) {
      const tok = lx.token();
      if (tok === null) break;
      if (!(tok instanceof Op)) { stack.push(lx.value(tok)); continue; }
      const op = tok.v;
      if (op === 'BI') { const end = lx.s.indexOf('EI', lx.pos); lx.pos = end < 0 ? lx.s.length : end + 2; stack.length = 0; continue; }
      if (op === 'Tf') { const f = stack[stack.length - 2]; if (f instanceof Name) dec = fontDecoder(fonts[f.v]); }
      else if (op === 'Tj' || op === "'" || op === '"') { if (op !== 'Tj') flush(); const st = stack[stack.length - 1]; if (st?.str) line += dec(st.str); }
      else if (op === 'TJ') {
        const arr = stack[stack.length - 1];
        if (Array.isArray(arr)) for (const x of arr) { if (x?.str) line += dec(x.str); else if (typeof x === 'number' && x < -180) line += ' '; }
      } else if (op === 'Td' || op === 'TD') { const ty = stack[stack.length - 1]; const tx = stack[stack.length - 2]; if (typeof ty === 'number' && Math.abs(ty) > 0.5) flush(); else if (typeof tx === 'number' && tx > 1) line += ' '; }
      else if (op === 'T*') flush();
      else if (op === 'Tm') { const y = stack[stack.length - 1]; if (typeof y === 'number') { if (lastY !== null && Math.abs(y - lastY) > 0.5) flush(); else line += line && !line.endsWith(' ') ? ' ' : ''; lastY = y; } }
      else if (op === 'ET') { /* keep line; next Tm/Td decides */ }
      else if (op === 'Do' && depth < 3) {
        const nm = stack[stack.length - 1];
        if (nm instanceof Name && xobjs[nm.v] instanceof Ref) {
          const xo = load(xobjs[nm.v].n);
          if (xo?.value?.Subtype?.v === 'Form' && xo.stream) { flush(); const d2 = decodeStream(xo.stream, xo.value, resolve); if (d2) runContent(d2, xo.value.Resources || res, out, depth + 1); }
        }
      }
      stack.length = 0;
    }
    flush();
  };

  const result = [];
  pages.forEach((p, i) => {
    const contents = resolve(p.node.Contents);
    const refs = Array.isArray(contents) ? contents : [p.node.Contents];
    const parts = [];
    for (const r of refs) { try { const d = streamOf(r); if (d) parts.push(d); } catch { /* skip unreadable stream */ } }
    const lines = [];
    if (parts.length) { try { runContent(Buffer.concat(parts.flatMap(x => [x, Buffer.from('\n')])), p.resources, lines, 0); } catch { /* keep what was read */ } }
    result.push({ location: `Page ${i + 1}`, heading: '', paragraphs: mergeLines(lines), tables: [] });
  });
  return result;
}

function skipWsIdx(s, i) { while (i < s.length && WS.has(s.charCodeAt(i))) i++; return i; }

// Join wrapped lines into paragraphs: a line that ends a sentence or is short starts a new paragraph.
function mergeLines(lines) {
  const out = []; let cur = '';
  for (const l of lines) {
    if (!cur) { cur = l; continue; }
    if (/^[•\-–▪●○■]$/.test(cur)) { cur = '• ' + l; continue; }
    const endsSentence = /[.:;?!]$/.test(cur) || cur.length < 25 || /^[•\-–▪●○■]|^\d+[.)]\s/.test(l);
    if (endsSentence) { out.push(cur); cur = l; } else cur = cur.endsWith('-') ? cur.slice(0, -1) + l : cur + ' ' + l;
  }
  if (cur) out.push(cur);
  return out;
}

module.exports = { extractPdf, parseCMap, Lexer };
