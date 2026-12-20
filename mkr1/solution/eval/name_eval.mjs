// Перевірка якості моделі на парах назв: node eval/name_eval.mjs [--model NAME] [--base-url URL] [--batch 8]
import fs from 'node:fs';
import { DEFAULTS } from '../llm.js';
import { evalNames } from './evaluate.js';

const a = process.argv.slice(2);
const opt = (n, d) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : d; };
const cfg = { ...DEFAULTS, model: opt('--model', DEFAULTS.model), baseUrl: opt('--base-url', DEFAULTS.baseUrl) };
const data = JSON.parse(fs.readFileSync(new URL('./name_pairs.json', import.meta.url)));
const res = await evalNames(cfg, data, parseInt(opt('--batch', '8'), 10));
for (const x of res.results) console.log(`${x.same === x.expected ? '✓' : '✗'} ${x.id} [${x.source}] ${x.by}: ${x.same}${x.guard ? ' (страховка)' : ''}, треба: ${x.expected} — ${x.reason}`);
console.log(`\n${res.model}: ${res.correct}/${res.total} правильно (${Object.entries(res.bySet).map(([k, v]) => `${k}: ${v.correct}/${v.total}`).join(', ')}), ${(res.ms / 1000).toFixed(1)} с, ${res.tokens} токенів`);
