import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import { parseMenu } from '../src/parser/index.js';
import { mockParseText } from '../src/parser/mock.js';
import { normalizeItems } from '../src/parser/validate.js';
import { detectKind, xlsxToText, docxToText } from '../src/parser/extract.js';
import { openaiParse, MENU_SCHEMA } from '../src/parser/openai.js';
import { loadConfig } from '../src/config.js';

const config = loadConfig({ PARSER: 'mock' });
const today = '2026-11-30';

test('mock parses pasted text: dates, stations, notes', async () => {
  const text = 'Monday 12/1\nMain line: Cheese pizza (vegetarian), Salad\nSides: Fruit cup\n\n2026-12-02: Tacos; Rice\nDec 3: Soup';
  const r = await parseMenu({ text, config, today });
  assert.equal(r.items.length, 6);
  assert.deepEqual(r.items[0], { date: '2026-12-01', meal: 'Main line', name: 'Cheese pizza', notes: 'vegetarian' });
  assert.equal(r.items.find((i) => i.name === 'Fruit cup').meal, 'Sides');
  assert.equal(r.items.find((i) => i.name === 'Rice').date, '2026-12-02');
  assert.equal(r.items.find((i) => i.name === 'Soup').date, '2026-12-03');
});

test('mock infers next year for January dates read in December', () => {
  const r = mockParseText('1/5: Chili', '2026-12-20');
  assert.equal(r.items[0].date, '2027-01-05');
});

test('CSV upload (header row) is parsed, including quoted cells', async () => {
  const csv = 'Date,Meal,Item,Notes\n2026-12-07,Lunch,Burrito,vegetarian\n2026-12-08,Salad bar,"Lettuce, tomato",\n';
  const r = await parseMenu({ file: { filename: 'm.csv', data: Buffer.from(csv) }, config, today });
  assert.equal(r.items.length, 3);
  assert.equal(r.items[0].notes, 'vegetarian');
  assert.deepEqual(r.items.filter((i) => i.meal === 'Salad bar').map((i) => i.name), ['Lettuce', 'tomato']);
});

function xlsx() {
  const sheet = `<worksheet><sheetData>
<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
<row r="2"><c r="A2" s="1"><v>46364</v></c><c r="B2" t="s"><v>2</v></c></row></sheetData></worksheet>`;
  return Buffer.from(zipSync({
    'xl/workbook.xml': strToU8('<workbook/>'),
    'xl/sharedStrings.xml': strToU8('<sst><si><t>Date</t></si><si><t>Item</t></si><si><t>Pizza &amp; salad</t></si></sst>'),
    'xl/styles.xml': strToU8('<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>'),
    'xl/worksheets/sheet1.xml': strToU8(sheet),
  }));
}
function docx() {
  const body = '<w:document><w:body><w:p><w:r><w:t>Tue 12/8</w:t></w:r></w:p><w:p><w:r><w:t>Lunch: Soup, </w:t></w:r><w:r><w:t>Sandwich</w:t></w:r></w:p></w:body></w:document>';
  return Buffer.from(zipSync({ 'word/document.xml': strToU8(body) }));
}

test('XLSX: shared strings, entities and serial dates are extracted', async () => {
  assert.equal(detectKind(xlsx(), 'x.xlsx').kind, 'xlsx');
  assert.equal(xlsxToText(xlsx()), 'Date\tItem\n2026-12-08\tPizza & salad');
  const r = await parseMenu({ file: { filename: 'x.xlsx', data: xlsx() }, config, today });
  assert.deepEqual(r.items.map((i) => [i.date, i.name]), [['2026-12-08', 'Pizza & salad']]);
});

test('DOCX text is extracted and parsed', async () => {
  assert.equal(detectKind(docx(), 'x.docx').kind, 'docx');
  assert.match(docxToText(docx()), /Lunch: Soup, Sandwich/);
  const r = await parseMenu({ file: { filename: 'x.docx', data: docx() }, config, today });
  assert.deepEqual(r.items.map((i) => i.name), ['Soup', 'Sandwich']);
});

test('PDF/image in mock mode return a deterministic sample with a warning', async () => {
  const a = await parseMenu({ file: { filename: 'm.pdf', data: Buffer.from('%PDF-1.4 fake') }, config, today });
  const b = await parseMenu({ file: { filename: 'm.pdf', data: Buffer.from('%PDF-1.4 fake') }, config, today });
  assert.deepEqual(a.items, b.items);
  assert.equal(a.items[0].date, '2026-11-30');
  assert.match(a.warnings.join(' '), /MOCK/);
});

test('unsupported / mismatched files are rejected', async () => {
  await assert.rejects(parseMenu({ file: { filename: 'a.exe', data: Buffer.from([0x4d, 0x5a, 0, 0, 1]) }, config, today }), /Unsupported/);
  await assert.rejects(parseMenu({ file: { filename: 'a.doc', data: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0]) }, config, today }), /docx/);
  await assert.rejects(parseMenu({ config, today }), /Upload a file/);
});

test('normalizeItems drops invalid rows, dedupes, and cleans text', () => {
  const { items, warnings } = normalizeItems([
    { date: '2026-12-01', name: ' Pizza \n', meal: '' }, { date: '2026-12-01', name: 'pizza', meal: 'Lunch' },
    { date: '2026-02-30', name: 'Bad date' }, { date: '2026-12-01', name: '' }, { date: 'x', name: 'y' }, null,
  ]);
  assert.equal(items.length, 1);
  assert.equal(items[0].meal, 'Lunch');
  assert.match(warnings[0], /4 row/);
});

const reply = (data, status = 'completed') => ({ status, output: [{ type: 'reasoning', summary: [] }, { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(data) }] }] });

test('OpenAI path sends a strict structured-output request and validates the result (stubbed client)', async () => {
  let seen;
  const client = { responses: { create: async (req) => { seen = req; return reply({ items: [{ date: '2026-12-01', meal: 'Lunch', name: 'Pizza', notes: '' }, { date: 'bad', meal: 'Lunch', name: 'x', notes: '' }], warnings: ['year guessed'] }); } } };
  const cfg = loadConfig({ OPENAI_API_KEY: 'k' });
  const r = await parseMenu({ file: { filename: 'm.pdf', data: Buffer.from('%PDF-1.4 x') }, config: cfg, today, client });
  assert.equal(seen.model, 'gpt-6.1-terra');
  assert.deepEqual(seen.reasoning, { effort: 'medium' });
  assert.equal(seen.store, false);
  assert.equal(seen.text.format.type, 'json_schema');
  assert.equal(seen.text.format.strict, true);
  assert.equal(seen.input[0].content[1].type, 'input_file');
  assert.match(seen.input[0].content[1].file_data, /^data:application\/pdf;base64,/);
  assert.equal(r.items.length, 1);
  assert.ok(r.warnings.includes('year guessed'));
  const img = await openaiParse({ kind: 'image', mediaType: 'image/png', data: Buffer.from('x') }, { config: cfg, today, client });
  assert.equal(seen.input[0].content[1].type, 'input_image');
  assert.match(seen.input[0].content[1].image_url, /^data:image\/png;base64,/);
  assert.ok(img.items.length >= 1);
  await openaiParse({ kind: 'text', text: 'hello' }, { config: cfg, today, client });
  assert.match(seen.input[0].content[1].text, /<menu_text>/);
});

test('strict schema: every object lists all its properties as required and allows no others', () => {
  const check = (s) => {
    if (s.type === 'object') { assert.equal(s.additionalProperties, false); assert.deepEqual([...s.required].sort(), Object.keys(s.properties).sort()); Object.values(s.properties).forEach(check); }
    if (s.type === 'array') check(s.items);
  };
  check(MENU_SCHEMA);
});

test('OpenAI path: cut-off output warns, refusals and bad JSON fail cleanly', async () => {
  const cfg = loadConfig({ OPENAI_API_KEY: 'k' });
  const cut = await openaiParse({ kind: 'text', text: 'x' }, { config: cfg, today, client: { responses: { create: async () => reply({ items: [], warnings: [] }, 'incomplete') } } });
  assert.match(cut.warnings.at(-1), /cut off/);
  const refuse = { responses: { create: async () => ({ status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'no' }] }] }) } };
  await assert.rejects(openaiParse({ kind: 'text', text: 'x' }, { config: cfg, today, client: refuse }), (e) => e.status === 422);
  const junk = { responses: { create: async () => ({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'not json' }] }] }) } };
  await assert.rejects(openaiParse({ kind: 'text', text: 'x' }, { config: cfg, today, client: junk }), (e) => e.status === 502);
  const down = { responses: { create: async () => { throw Object.assign(new Error('boom'), { status: 500 }); } } };
  await assert.rejects(openaiParse({ kind: 'text', text: 'x' }, { config: cfg, today, client: down }), (e) => e.status === 502);
});

test('OpenAI path without an API key fails cleanly', async () => {
  const cfg = loadConfig({ PARSER: 'openai' });
  await assert.rejects(parseMenu({ file: { filename: 'm.pdf', data: Buffer.from('%PDF-1.4 x') }, config: cfg, today }), /isn't configured/);
});
