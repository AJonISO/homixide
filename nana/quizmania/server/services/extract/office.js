'use strict';
// Text extraction for Word (.docx) and PowerPoint (.pptx) files.
// Output: an array of "units" { location, heading, paragraphs[], tables[] } preserving
// slide numbers (PPTX) and heading-based sections (DOCX; Word files do not store page numbers).
const { readZip } = require('./zip');

function decodeXml(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (m, e) => {
    if (e[0] === '#') { const cp = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return String.fromCodePoint(cp); } catch { return ''; } }
    return { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[e.toLowerCase()];
  });
}

function runText(xml, tTag) {
  // Collect text runs, tabs and line breaks in document order.
  const re = new RegExp(`<${tTag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tTag}>|<w:tab/>|<w:br/>|<a:br/>|<w:br [^>]*/>`, 'g');
  let out = ''; let m;
  while ((m = re.exec(xml))) {
    if (m[1] !== undefined) out += decodeXml(m[1]);
    else if (m[0].startsWith('<w:tab')) out += '\t';
    else out += '\n';
  }
  return out.replace(/[ \t]+/g, ' ').trim();
}

function extractDocx(buf) {
  const zip = readZip(buf);
  const xml = zip.text('word/document.xml');
  if (!xml) throw new Error('This Word file has no document body.');
  const body = (/<w:body>([\s\S]*)<\/w:body>/.exec(xml) || [, xml])[1];
  const units = [];
  let cur = { location: 'Section 1', heading: '', paragraphs: [], tables: [] };
  const pushCur = () => { if (cur.paragraphs.length || cur.tables.length || cur.heading) units.push(cur); };
  // Walk top-level paragraphs and tables in order.
  const re = /<w:tbl>[\s\S]*?<\/w:tbl>|<w:p[ >][\s\S]*?<\/w:p>|<w:p\/>/g;
  let m;
  while ((m = re.exec(body))) {
    const block = m[0];
    if (block.startsWith('<w:tbl>')) {
      const rows = [];
      for (const row of block.match(/<w:tr[ >][\s\S]*?<\/w:tr>/g) || []) {
        const cells = (row.match(/<w:tc>[\s\S]*?<\/w:tc>/g) || []).map(c => (c.match(/<w:p[ >][\s\S]*?<\/w:p>/g) || []).map(p => runText(p, 'w:t')).join(' ').trim());
        if (cells.some(Boolean)) rows.push(cells);
      }
      if (rows.length) cur.tables.push(rows);
      continue;
    }
    const text = runText(block, 'w:t');
    if (!text) continue;
    const style = (/<w:pStyle w:val="([^"]+)"/.exec(block) || [])[1] || '';
    const isHeading = /^(Heading|Title|Überschrift|Titre)\s?\d*$/i.test(style) || /^heading\d$/i.test(style);
    if (isHeading) {
      pushCur();
      cur = { location: `Section ${units.length + 1}`, heading: text, paragraphs: [], tables: [] };
    } else {
      const listItem = /<w:numPr>/.test(block);
      cur.paragraphs.push(listItem ? `• ${text}` : text);
    }
  }
  pushCur();
  units.forEach((u, i) => { u.location = `Section ${i + 1}`; });
  return units;
}

function relTargets(zip, relsPath, baseDir) {
  const rels = zip.text(relsPath) || '';
  const map = {};
  for (const m of rels.matchAll(/<Relationship\s([^>]+?)\/?>/g)) {
    const id = (/Id="([^"]+)"/.exec(m[1]) || [])[1];
    const target = (/Target="([^"]+)"/.exec(m[1]) || [])[1];
    const type = (/Type="([^"]+)"/.exec(m[1]) || [])[1] || '';
    if (!id || !target) continue;
    const parts = (baseDir + '/' + target).split('/');
    const norm = [];
    for (const p of parts) { if (p === '..') norm.pop(); else if (p && p !== '.') norm.push(p); }
    map[id] = { path: target.startsWith('/') ? target.slice(1) : norm.join('/'), type };
  }
  return map;
}

function slideShapes(xml) {
  const paragraphs = []; let title = '';
  for (const sp of xml.match(/<p:sp>[\s\S]*?<\/p:sp>/g) || []) {
    const isTitle = /<p:ph[^>]*type="(title|ctrTitle)"/.test(sp);
    const paras = (sp.match(/<a:p>[\s\S]*?<\/a:p>/g) || []).map(p => runText(p, 'a:t')).filter(Boolean);
    if (isTitle && !title) title = paras.join(' ');
    else paragraphs.push(...paras);
  }
  const tables = [];
  for (const tbl of xml.match(/<a:tbl>[\s\S]*?<\/a:tbl>/g) || []) {
    const rows = (tbl.match(/<a:tr[ >][\s\S]*?<\/a:tr>/g) || []).map(r => (r.match(/<a:tc[ >][\s\S]*?<\/a:tc>/g) || []).map(c => runText(c, 'a:t')));
    if (rows.length) tables.push(rows);
  }
  return { title, paragraphs, tables };
}

function extractPptx(buf) {
  const zip = readZip(buf);
  const pres = zip.text('ppt/presentation.xml');
  if (!pres) throw new Error('This PowerPoint file has no presentation part.');
  const rels = relTargets(zip, 'ppt/_rels/presentation.xml.rels', 'ppt');
  const order = [...pres.matchAll(/<p:sldId [^>]*r:id="([^"]+)"/g)].map(m => rels[m[1]]?.path).filter(Boolean);
  const units = [];
  order.forEach((slidePath, i) => {
    const xml = zip.text(slidePath);
    if (!xml) return;
    const { title, paragraphs, tables } = slideShapes(xml);
    const dir = slidePath.slice(0, slidePath.lastIndexOf('/'));
    const file = slidePath.slice(slidePath.lastIndexOf('/') + 1);
    const srels = relTargets(zip, `${dir}/_rels/${file}.rels`, dir);
    const notesRel = Object.values(srels).find(r => /notesSlide$/.test(r.type));
    if (notesRel) {
      const nxml = zip.text(notesRel.path);
      if (nxml) {
        const notes = [];
        for (const sp of nxml.match(/<p:sp>[\s\S]*?<\/p:sp>/g) || []) {
          if (/<p:ph[^>]*type="(sldImg|sldNum|hdr|ftr|dt)"/.test(sp)) continue;
          notes.push(...(sp.match(/<a:p>[\s\S]*?<\/a:p>/g) || []).map(p => runText(p, 'a:t')).filter(Boolean));
        }
        if (notes.length) paragraphs.push('Speaker notes: ' + notes.join(' '));
      }
    }
    units.push({ location: `Slide ${i + 1}`, heading: title, paragraphs, tables });
  });
  return units;
}

module.exports = { extractDocx, extractPptx, decodeXml };
