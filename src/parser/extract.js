import { unzipSync, strFromU8 } from 'fflate';
import { HttpError } from '../errors.js';

const MAX_TEXT = 200_000;

export function detectKind(buf, filename = '') {
  const ext = filename.toLowerCase().split('.').pop();
  const head = buf.subarray(0, 12);
  const ascii = head.toString('latin1');
  if (ascii.startsWith('%PDF')) return { kind: 'pdf', mediaType: 'application/pdf' };
  if (head[0] === 0x89 && ascii.slice(1, 4) === 'PNG') return { kind: 'image', mediaType: 'image/png' };
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return { kind: 'image', mediaType: 'image/jpeg' };
  if (ascii.startsWith('GIF8')) return { kind: 'image', mediaType: 'image/gif' };
  if (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP') return { kind: 'image', mediaType: 'image/webp' };
  if (head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11) {
    throw new HttpError(415, 'Old .doc/.xls files are not supported. Please save as .docx/.xlsx, PDF, or CSV and upload again.');
  }
  if (ascii.slice(4, 12) === 'ftypheic' || ascii.slice(4, 12) === 'ftypheix' || ascii.slice(4, 12) === 'ftypmif1') {
    throw new HttpError(415, 'HEIC photos are not supported. Please upload a JPEG or PNG (or a PDF).');
  }
  if (head[0] === 0x50 && head[1] === 0x4b) {
    try {
      const all = unzipSync(buf, { filter: (f) => f.name === 'word/document.xml' || f.name === 'xl/workbook.xml' });
      if (all['word/document.xml']) return { kind: 'docx' };
      if (all['xl/workbook.xml']) return { kind: 'xlsx' };
    } catch { /* fallthrough */ }
    throw new HttpError(415, 'That zip-based file is not a .docx or .xlsx document.');
  }
  if (buf.includes(0)) throw new HttpError(415, 'Unsupported file type. Use PDF, image, DOCX, XLSX, CSV, or plain text.');
  if (!['txt', 'csv', 'tsv', 'md', 'text', ''].includes(ext) && ext !== filename.toLowerCase()) {
    throw new HttpError(415, 'Unsupported file type. Use PDF, image, DOCX, XLSX, CSV, or plain text.');
  }
  return { kind: ext === 'csv' ? 'csv' : ext === 'tsv' ? 'tsv' : 'text' };
}

const unxml = (s) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');

function safeUnzip(buf, wanted) {
  try {
    return unzipSync(buf, { filter: (f) => f.originalSize <= 20_000_000 && wanted(f.name) });
  } catch {
    throw new HttpError(400, 'Could not read that document (corrupt or password protected?).');
  }
}

export function docxToText(buf) {
  const files = safeUnzip(buf, (n) => n === 'word/document.xml');
  const xml = strFromU8(files['word/document.xml'] || new Uint8Array());
  let out = '';
  for (const m of xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\/>|<\/w:p>|<\/w:tc>/g)) {
    if (m[1] !== undefined) out += unxml(m[1]);
    else if (m[0] === '<w:tab/>' || m[0] === '</w:tc>') out += '\t';
    else out += '\n';
  }
  return out.replace(/\t+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

const colIndex = (ref) => [...ref.replace(/\d+/g, '')].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
const BUILTIN_DATE_FMTS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

function excelSerialToYmd(n) {
  const ms = Math.round((n - 25569) * 86400 * 1000);
  return new Date(ms).toISOString().slice(0, 10);
}

export function xlsxToText(buf) {
  const files = safeUnzip(buf, (n) => /^xl\/(workbook\.xml|sharedStrings\.xml|styles\.xml|worksheets\/sheet\d+\.xml)$/.test(n));
  const text = (n) => (files[n] ? strFromU8(files[n]) : '');
  const shared = [...text('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
    unxml([...m[1].matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((t) => t[1]).join('')));
  // Which cell styles are dates?
  const styles = text('xl/styles.xml');
  const customDate = new Set();
  for (const m of styles.matchAll(/<numFmt\s+numFmtId="(\d+)"\s+formatCode="([^"]*)"/g)) {
    if (/[dy]/i.test(m[2].replace(/\[[^\]]*\]|"[^"]*"/g, ''))) customDate.add(Number(m[1]));
  }
  const xfs = (/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] || '').match(/<xf\b[^>]*>/g) || [];
  const dateStyle = xfs.map((x) => {
    const id = Number(/numFmtId="(\d+)"/.exec(x)?.[1] || 0);
    return BUILTIN_DATE_FMTS.has(id) || customDate.has(id);
  });
  const sheetNames = Object.keys(files).filter((n) => n.startsWith('xl/worksheets/')).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const parts = [];
  for (const name of sheetNames) {
    const rows = [];
    for (const row of strFromU8(files[name]).matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [];
      for (const c of row[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1], body = c[2] || '';
        const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
        if (!ref) continue;
        const t = /\bt="(\w+)"/.exec(attrs)?.[1];
        const s = Number(/\bs="(\d+)"/.exec(attrs)?.[1] ?? -1);
        let v = /<v>([^<]*)<\/v>/.exec(body)?.[1];
        let val = '';
        if (t === 's') val = shared[Number(v)] ?? '';
        else if (t === 'inlineStr') val = unxml([...body.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => m[1]).join(''));
        else if (v !== undefined) val = t === 'str' || t === 'e' || t === 'b' ? unxml(v) : dateStyle[s] ? excelSerialToYmd(Number(v)) : v;
        cells[colIndex(ref)] = String(val).replace(/[\t\r\n]+/g, ' ').trim();
      }
      if (cells.some((x) => x)) rows.push(Array.from(cells, (x) => x ?? '').join('\t'));
    }
    if (rows.length) parts.push((sheetNames.length > 1 ? `# ${name.split('/').pop()}\n` : '') + rows.join('\n'));
  }
  return parts.join('\n\n');
}

export function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  const delim = (text.split('\n', 1)[0].match(/\t/g)?.length || 0) > (text.split('\n', 1)[0].match(/,/g)?.length || 0) ? '\t' : ',';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

/** Turn an upload (Buffer) or pasted text into a normalized input for the parser. */
export function prepareInput({ file, text }) {
  if (typeof text === 'string' && text.trim()) {
    return { kind: 'text', sourceType: 'paste', filename: 'pasted text', text: text.slice(0, MAX_TEXT) };
  }
  if (!file) throw new HttpError(400, 'Upload a file or paste the menu text.');
  const det = detectKind(file.data, file.filename);
  const base = { filename: file.filename || 'upload', sourceType: det.kind };
  if (det.kind === 'pdf' || det.kind === 'image') return { ...base, ...det, data: file.data };
  let t;
  if (det.kind === 'docx') t = docxToText(file.data);
  else if (det.kind === 'xlsx') t = xlsxToText(file.data);
  else {
    let raw;
    try { raw = new TextDecoder('utf-8', { fatal: true }).decode(file.data); } catch { raw = file.data.toString('latin1'); }
    raw = raw.replace(/^﻿/, '');
    t = det.kind === 'csv' || det.kind === 'tsv' ? parseCsv(raw).map((r) => r.map((c) => c.replace(/[\t\r\n]+/g, ' ').trim()).join('\t')).join('\n') : raw;
  }
  if (!t.trim()) throw new HttpError(422, 'No text found in that file.');
  return { ...base, kind: 'text', text: t.slice(0, MAX_TEXT) };
}
