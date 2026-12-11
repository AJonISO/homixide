'use strict';
// Turns an uploaded file into searchable chunks and identified learning items.
// Every chunk keeps its location (page, slide or section) so answers and questions can cite it.
const { extractPdf } = require('./pdf');
const { extractDocx, extractPptx } = require('./office');

const CHUNK_TARGET = 1400;

function extractText(buf) {
  let text = buf.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const blocks = text.replace(/\r\n?/g, '\n').split(/\n\s*\n/).map(b => b.trim()).filter(Boolean);
  const units = []; let cur = null;
  for (const b of blocks) {
    const isHeading = /^#{1,6}\s/.test(b) || (b.length < 80 && !/[.!?]$/.test(b) && !b.includes('\n') && /^[A-Z0-9]/.test(b));
    if (isHeading || !cur || cur.size > 3000) {
      cur = { location: `Part ${units.length + 1}`, heading: isHeading ? b.replace(/^#+\s*/, '') : '', paragraphs: isHeading ? [] : [b], tables: [], size: b.length };
      units.push(cur);
    } else { cur.paragraphs.push(b); cur.size += b.length; }
  }
  return units.map(({ size, ...u }) => u);
}

function extractUnits(type, buf) {
  switch (type) {
    case 'pdf': return extractPdf(buf);
    case 'docx': return extractDocx(buf);
    case 'pptx': return extractPptx(buf);
    case 'txt': return extractText(buf);
    default: return null; // images, audio and video are stored but have no extractable text
  }
}

function chunkUnits(units) {
  const chunks = [];
  for (const u of units) {
    const parts = [...u.paragraphs];
    for (const t of u.tables) parts.push('Table:\n' + t.map(r => r.join(' | ')).join('\n'));
    let buf = '';
    const push = () => { if (buf.trim()) chunks.push({ location: u.location, heading: u.heading, text: buf.trim() }); buf = ''; };
    for (const p of parts) {
      if (buf && buf.length + p.length > CHUNK_TARGET) push();
      if (p.length > CHUNK_TARGET * 2) {
        for (let i = 0; i < p.length; i += CHUNK_TARGET) { buf = p.slice(i, i + CHUNK_TARGET); push(); }
      } else buf += (buf ? '\n' : '') + p;
    }
    if (buf) push();
    else if (u.heading && !parts.length) chunks.push({ location: u.location, heading: u.heading, text: u.heading });
  }
  return chunks;
}

// Rule-based identification of learning items. Each item points back to its chunk.
// Checked in this order; the first match wins.
const PATTERNS = {
  objective: /\b(learning objectives?|objectives?:|by the end of (this|the) (lecture|session|chapter)|you should be able to|students will be able to)\b/i,
  example: /^(example|e\.g\.|for example|worked example|eg:|illustration)\b/i,
  formula: /(^|\s)[A-Za-zΔλνπσμ][\w()]*\s*=\s*[\w(Δλνπσμ√]|[=≈∝]\s*[\d\w(].*[×÷/^*+−-]/,
  definition: /\b(is defined as|is called|refers to|is known as|means that|is the term for|definition)\b|^[A-Z][\w\s()-]{1,40}:\s+\S/,
};

function identifyItems(chunks) {
  const items = [];
  chunks.forEach((c, idx) => {
    if (c.heading) items.push({ chunkIndex: idx, kind: 'heading', text: c.heading.slice(0, 300) });
    for (const line of c.text.split('\n')) {
      const l = line.replace(/^•\s*/, '').trim();
      if (l.length < 8) continue;
      if (l.startsWith('Table:')) { items.push({ chunkIndex: idx, kind: 'table', text: c.text.slice(c.text.indexOf('Table:'), c.text.indexOf('Table:') + 300) }); continue; }
      for (const [kind, re] of Object.entries(PATTERNS)) {
        if (re.test(l)) { items.push({ chunkIndex: idx, kind, text: l.slice(0, 400) }); break; }
      }
    }
  });
  // remove duplicate headings (repeated slide titles)
  const seen = new Set();
  return items.filter(i => { const k = i.kind + '|' + i.text.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}

module.exports = { extractUnits, chunkUnits, identifyItems, extractText };
