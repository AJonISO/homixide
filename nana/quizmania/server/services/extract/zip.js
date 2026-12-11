'use strict';
// Minimal ZIP reader (central directory + stored/deflate entries), enough for DOCX and PPTX.
// Guards against zip bombs with per-entry and total size limits.
const zlib = require('node:zlib');

const MAX_ENTRY = 50 * 1024 * 1024;
const MAX_TOTAL = 200 * 1024 * 1024;

function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('The file is not a valid ZIP-based Office document.');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('The document is damaged (bad central directory).');
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    entries.set(name, { method, compSize, size, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  let total = 0;
  return {
    names: () => [...entries.keys()],
    has: (name) => entries.has(name),
    read(name) {
      const e = entries.get(name);
      if (!e) return null;
      if (e.size > MAX_ENTRY) throw new Error('A part of the document is too large to process.');
      total += e.size;
      if (total > MAX_TOTAL) throw new Error('The document expands to more data than allowed.');
      const lp = e.localOffset;
      if (buf.readUInt32LE(lp) !== 0x04034b50) throw new Error('The document is damaged (bad local header).');
      const start = lp + 30 + buf.readUInt16LE(lp + 26) + buf.readUInt16LE(lp + 28);
      const data = buf.subarray(start, start + e.compSize);
      if (e.method === 0) return Buffer.from(data);
      if (e.method === 8) return zlib.inflateRawSync(data, { maxOutputLength: MAX_ENTRY });
      throw new Error('The document uses an unsupported compression method.');
    },
    text(name) { const b = this.read(name); return b ? b.toString('utf8') : null; },
  };
}

module.exports = { readZip };
