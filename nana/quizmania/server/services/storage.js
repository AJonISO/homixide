'use strict';
// Object storage on the local filesystem. Files are stored under random keys (never the
// user-supplied name), so path traversal through file names is impossible.
// Replace put/read/remove with an S3-compatible client for multi-server deployments.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const config = require('../config');

function keyPath(key) {
  if (!/^[a-f0-9]{2}\/[a-f0-9]{40}$/.test(key)) throw new Error('invalid storage key');
  return path.join(config.storageDir, key);
}

function put(buffer) {
  const id = crypto.randomBytes(20).toString('hex');
  const key = `${id.slice(0, 2)}/${id}`;
  const file = keyPath(key);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, buffer, { flag: 'wx' });
  fs.renameSync(tmp, file);
  return key;
}
const read = (key) => fs.readFileSync(keyPath(key));
const stream = (key) => fs.createReadStream(keyPath(key));
const exists = (key) => fs.existsSync(keyPath(key));
function remove(key) { try { fs.unlinkSync(keyPath(key)); } catch (e) { if (e.code !== 'ENOENT') throw e; } }

// File type detection from content ("magic bytes"), not from the name the browser sent.
const TYPES = {
  pdf: { mime: 'application/pdf', ext: ['pdf'] },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ext: ['docx'] },
  pptx: { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', ext: ['pptx'] },
  txt: { mime: 'text/plain', ext: ['txt', 'md', 'csv'] },
  png: { mime: 'image/png', ext: ['png'] },
  jpg: { mime: 'image/jpeg', ext: ['jpg', 'jpeg'] },
  gif: { mime: 'image/gif', ext: ['gif'] },
  webp: { mime: 'image/webp', ext: ['webp'] },
  mp3: { mime: 'audio/mpeg', ext: ['mp3'] },
  wav: { mime: 'audio/wav', ext: ['wav'] },
  m4a: { mime: 'audio/mp4', ext: ['m4a'] },
  mp4: { mime: 'video/mp4', ext: ['mp4'] },
  webm: { mime: 'video/webm', ext: ['webm'] },
};

function sniff(buf, filename) {
  const ext = (path.extname(filename || '').slice(1) || '').toLowerCase();
  const b = (i, n) => buf.subarray(i, i + n);
  if (buf.length >= 5 && b(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
    const head = buf.subarray(0, Math.min(buf.length, 200000)).toString('latin1');
    if (head.includes('word/')) return 'docx';
    if (head.includes('ppt/')) return 'pptx';
    if (ext === 'docx' || ext === 'pptx') return ext; // central directory may be beyond the sample; verified again during extraction
    return null;
  }
  if (buf.length >= 8 && b(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length >= 6 && /^GIF8[79]a$/.test(b(0, 6).toString('latin1'))) return 'gif';
  if (buf.length >= 12 && b(0, 4).toString('latin1') === 'RIFF' && b(8, 4).toString('latin1') === 'WEBP') return 'webp';
  if (buf.length >= 12 && b(0, 4).toString('latin1') === 'RIFF' && b(8, 4).toString('latin1') === 'WAVE') return 'wav';
  if (buf.length >= 3 && (b(0, 3).toString('latin1') === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0))) return 'mp3';
  if (buf.length >= 12 && b(4, 4).toString('latin1') === 'ftyp') {
    const brand = b(8, 4).toString('latin1');
    return /^M4A|^M4B/.test(brand) ? 'm4a' : 'mp4';
  }
  if (buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'webm';
  if (['txt', 'md', 'csv'].includes(ext) && looksLikeText(buf)) return 'txt';
  return null;
}

function looksLikeText(buf) {
  const sample = buf.subarray(0, 8192);
  if (sample.includes(0)) return false;
  try { new TextDecoder('utf-8', { fatal: true }).decode(sample.length < buf.length ? sample.subarray(0, sample.length - 4) : sample); return true; }
  catch { return false; }
}

module.exports = { put, read, stream, exists, remove, sniff, TYPES };
