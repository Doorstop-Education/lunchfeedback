import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inferRange, itemSpan } from '../src/parser/filename.js';

const today = '2026-11-30';
const r = (name, t = today) => { const x = inferRange(name, t); return x && `${x.from}..${x.to}`; };

test('month and year in words', () => {
  assert.equal(r('December 2026 menu.pdf'), '2026-12-01..2026-12-31');
  assert.equal(r('Lunch-Menu-Feb-2027.docx'), '2027-02-01..2027-02-28');
  assert.equal(r('menu_dec-2026.xlsx'), '2026-12-01..2026-12-31');
});

test('week of ...', () => {
  assert.equal(r('Lunch_Menu_Week_of_12-7.docx'), '2026-12-07..2026-12-11');
  assert.equal(r('lunch week of Dec 7.pdf'), '2026-12-07..2026-12-11');
  assert.equal(r('Week of 12/9/2026 menu.pdf'), '2026-12-09..2026-12-11', 'mid-week start keeps the given day');
});

test('day range inside a month', () => {
  assert.equal(r('Dec 7-18.pdf'), '2026-12-07..2026-12-18');
  assert.equal(r('Menu december 7 to 18.docx'), '2026-12-07..2026-12-18');
});

test('numeric formats', () => {
  assert.equal(r('menu 12-2026.pdf'), '2026-12-01..2026-12-31');
  assert.equal(r('menu 2026-12.pdf'), '2026-12-01..2026-12-31');
  assert.equal(r('lunch 2026-12-07 to 2026-12-18.pdf'), '2026-12-07..2026-12-18');
  assert.equal(r('menu 12-7-26.pdf'), '2026-12-07..2026-12-11');
});

test('two months', () => {
  assert.equal(r('Nov-Dec 2026 lunch.pdf'), '2026-11-01..2026-12-31');
  assert.equal(r('dec jan menu.pdf'), '2026-12-01..2027-01-31', 'crossing the new year');
});

test('ambiguous two-digit numbers: jan26 is a year when plausible, otherwise a day', () => {
  assert.equal(r('jan26.pdf'), '2026-01-01..2026-01-31');
  assert.equal(r('jan27.pdf'), '2027-01-01..2027-01-31');
  assert.equal(r('jan12.pdf'), '2027-01-12..2027-01-15', '2012 is not a plausible year: the 12th, next January');
  assert.equal(r('Dec 26 menu.pdf'), '2026-12-28..2027-01-01', 'with a space it is a day; Dec 26 is a Saturday so the week starts Monday');
});

test('year is inferred nearest to today when the name has none', () => {
  assert.equal(r('January menu.pdf', '2026-12-15'), '2027-01-01..2027-01-31');
  assert.equal(r('January menu.pdf', '2026-02-01'), '2026-01-01..2026-01-31');
  assert.equal(r('Week of 1-4.pdf', '2026-12-28'), '2027-01-04..2027-01-08');
});

test('no usable hint returns null', () => {
  for (const n of ['menu.pdf', 'IMG_4432.jpg', 'scan (1).pdf', '', null, 'cafeteria final v2.docx']) assert.equal(inferRange(n, today), null, String(n));
});

test('item span', () => {
  assert.deepEqual(itemSpan([{ date: '2026-12-03' }, { date: '2026-12-01' }, { date: '2026-12-10' }]), { from: '2026-12-01', to: '2026-12-10' });
  assert.equal(itemSpan([]), null);
});
