#!/usr/bin/env node
// Консольний запуск звірки: node cli.mjs проформа.pdf замовлення.xlsx [параметри]
//   --no-llm            без перевірок ШІ (лише правила)
//   --base-url URL      OpenAI-сумісний API (за замовчуванням http://127.0.0.1:11434/v1)
//   --model NAME        модель (за замовчуванням qwen3:4b-instruct-2507-q4_K_M)
//   --json FILE         зберегти повний результат у JSON
//   --log FILE          дописати рядок у журнал запусків (JSONL, без назв клієнтів і цін)
import fs from 'node:fs';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import XLSX from 'xlsx';
import { runCheck, logEntry } from './pipeline.js';
import { DEFAULTS } from './llm.js';
import { fmtNum } from './core.js';

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const files = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && ['--base-url', '--model', '--json', '--log'].includes(args[i - 1])));
if (files.length < 2) {
  console.error('Використання: node cli.mjs проформа.pdf замовлення.xlsx [--no-llm] [--model NAME] [--base-url URL] [--json FILE] [--log FILE]');
  process.exit(2);
}
const [pdfPath, xlsxPath] = files;
const llmCfg = { ...DEFAULTS, baseUrl: opt('--base-url', DEFAULTS.baseUrl), model: opt('--model', DEFAULTS.model) };
const useLlm = !args.includes('--no-llm');

const pdfDoc = await getDocument({ data: new Uint8Array(fs.readFileSync(pdfPath)), verbosity: 0 }).promise;
const workbook = XLSX.read(fs.readFileSync(xlsxPath), { cellFormula: true, cellNF: true, cellDates: true });
const res = await runCheck({ pdfDoc, workbook, llmCfg, useLlm, onStep: (s) => process.stderr.write(s + '\n') });
const { pf, order, report, info, ms } = res;

const L = [];
L.push(`Проформа ${pf.meta.number || '?'} від ${pf.meta.date || '?'} (${pf.meta.kind || '?'}, ${pf.meta.currency}) — ${pf.items.length} поз.; замовлення — ${order.items.length} поз.`);
L.push(`Зіставлено: ${report.summary.matched} (${Object.entries(report.summary.byMethod).map(([k, v]) => `${k}: ${v}`).join(', ') || '—'})`);
L.push(report.summary.errors ? `РОЗБІЖНОСТЕЙ: ${report.summary.errors}, попереджень: ${report.summary.warnings}` : `Розбіжностей немає. Попереджень: ${report.summary.warnings}`);
L.push('');
for (const r of report.rows) {
  const bad = r.findings.filter((f) => f.sev !== 'info');
  if (!bad.length) continue;
  const it = r.p || r.o;
  L.push(`${r.p ? `[${r.p.lp}]` : '[—]'} ${it.ean || 'без EAN'} ${it.name}`);
  bad.forEach((f) => L.push(`    ${f.sev === 'error' ? '✗' : '!'} ${f.text}`));
}
for (const d of report.doc) L.push(`${d.sev === 'error' ? '✗' : d.sev === 'warn' ? '!' : 'i'} ${d.text}`);
if (info.conditions.length) {
  L.push('', 'Умови із замовлення:');
  info.conditions.forEach((c) => L.push(`  ${c.status === 'є в проформі' ? '✓' : c.status === 'немає в проформі' ? '✗' : '–'} ${c.condition} — ${c.status}${c.evidence ? ` («${c.evidence}»)` : ''}${c.comment ? `; ${c.comment}` : ''}`));
}
L.push('', `Час: PDF ${ms.pdf} мс, Excel ${ms.xlsx} мс, ШІ ${fmtNum(ms.llm / 1000, 1)} с (${info.calls} запит., ${info.tokens} токенів), разом ${fmtNum(ms.total / 1000, 1)} с.`);
console.log(L.join('\n'));

if (opt('--json')) fs.writeFileSync(opt('--json'), JSON.stringify({ meta: pf.meta, totals: pf.totals, report, info, ms }, null, 1));
if (opt('--log')) fs.appendFileSync(opt('--log'), JSON.stringify(logEntry(res, { runner: 'cli' })) + '\n');
process.exit(report.summary.errors ? 1 : 0);
