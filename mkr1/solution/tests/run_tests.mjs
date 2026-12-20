// Тести правил (без моделі): node tests/run_tests.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import XLSX from 'xlsx';
import * as core from '../core.js';
import { runCheck } from '../pipeline.js';

let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log('✓', name); };

await test('числа в польському форматі', () => {
  assert.equal(core.parseNum('1 029,39'), 1029.39);
  assert.equal(core.parseNum('10.01'), 10.01);
  assert.equal(core.parseNum('23%'), 23);
  assert.equal(core.parseNum('szt'), null);
});

await test('контрольна цифра EAN', () => {
  assert.equal(core.gtinValid('4823077642364'), true);
  assert.equal(core.gtinValid('4823077642365'), false);
  assert.equal(core.gtinValid('860013906214'), true);
});

await test('примітка: формат клітинки відрізняє знижку від ціни', () => {
  assert.deepEqual(core.interpretNote({ v: -0.25, z: '0%', w: '-25%' }).kind, 'discount');
  assert.equal(core.interpretNote({ v: -0.25, z: '0%', w: '-25%' }).value, 25);
  assert.equal(core.interpretNote({ v: 6.2, z: '0.00', w: '6,20' }).kind, 'price');
  assert.equal(core.interpretNote({ v: 'w cenie 1 grosza', w: 'w cenie 1 grosza' }).kind, 'promo1gr');
  assert.equal(core.interpretNote({ v: 'rabat -25%', w: 'rabat -25%' }).value, 25);
  assert.equal(core.interpretNote({ v: 'cena 5,10', w: 'cena 5,10' }).value, 5.1);
  assert.equal(core.interpretNote({ v: 'cene 5,10', w: 'cene 5,10' }).value, 5.1);
  assert.equal(core.interpretNote({ v: 'po uzgodnieniu z kierownikiem', w: 'po uzgodnieniu z kierownikiem' }).kind, 'unknown');
});

await test('обʼєм і вага з назви, картон', () => {
  assert.deepEqual(core.measures('KAWA MACCOFFEE 360 g (18gx20) 3W1'), ['360g']);
  assert.deepEqual(core.measures('PIWO OBOLON PREMIUM EXTRA BREW 1,1L PET K (12 SZT)'), ['1.1l']);
  assert.ok(core.measuresDiffer('KAWA 400 g', 'KAWA 500 g'));
  assert.equal(core.measuresDiffer('Zyvchik apple 1L PET', 'ŻYWCZYK 1L JABŁKOWY PET K (12 SZT)'), null);
  assert.equal(core.packSize('KWAS CHLEBOWY JARYLO 1,5L PRAWDZIWY K (6 SZT)'), 6);
});

await test('биті польські літери з PDF Symfonia', () => {
  assert.equal(core.fixPolish('ORYGINAà'), 'ORYGINAŁ');
  assert.equal(core.fixPolish('ZAGĉSZCZONE'), 'ZAGĘSZCZONE');
  assert.equal(core.fixPolish('ĩegaĔska'), 'Żegańska');
});

await test('демонстраційна пара: усі закладені розбіжності знайдено', async () => {
  const root = new URL('../samples/', import.meta.url);
  const pdfDoc = await getDocument({ data: new Uint8Array(fs.readFileSync(new URL('demo_proforma.pdf', root))), verbosity: 0 }).promise;
  const workbook = XLSX.read(fs.readFileSync(new URL('demo_order.xlsx', root)), { cellFormula: true, cellNF: true, cellDates: true });
  const { pf, order, report } = await runCheck({ pdfDoc, workbook, useLlm: false });
  assert.equal(pf.items.length, 7);
  assert.equal(order.items.length, 7);
  assert.equal(order.conditions.length, 2);
  const types = report.rows.flatMap((r) => r.findings.filter((f) => f.sev === 'error').map((f) => f.type)).sort();
  assert.deepEqual(types, ['знижка', 'знижка', 'зайве', 'кількість', 'кількість', 'кількість', 'назва', 'пропущено', 'ціна'].sort());
  const kwas = report.rows.find((r) => r.p && r.p.ean === '2000000000039');
  assert.match(kwas.findings[0].text, /знижку вписали в поле/);
  assert.ok(!report.doc.some((d) => d.type === 'підсумок' || d.type === 'VAT'), 'підсумки мають сходитися');
});

console.log(`\nУсього тестів: ${n}, усі пройшли.`);
