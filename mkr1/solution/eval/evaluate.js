// Спільна частина перевірки якості (працює і в Node, і в браузері)
import { nameVerdicts } from '../llm.js';

export async function evalNames(cfg, data, batch = 8) {
  const out = [];
  let ms = 0;
  let tokens = 0;
  for (let i = 0; i < data.pairs.length; i += batch) {
    const part = data.pairs.slice(i, i + batch);
    const r = await nameVerdicts(cfg, part.map(({ id, order, proforma }) => ({ id, order, proforma })));
    ms += r.ms; tokens += r.tokens;
    r.results.forEach((x) => { const p = part.find((q) => q.id === x.id); out.push({ ...x, expected: p.same, source: p.source, set: p.set }); });
  }
  const bySet = {};
  for (const x of out) { const k = x.set || 'усі'; bySet[k] = bySet[k] || { total: 0, correct: 0 }; bySet[k].total++; if (x.same === x.expected) bySet[k].correct++; }
  return { model: cfg.model, total: out.length, correct: out.filter((x) => x.same === x.expected).length, bySet, ms, tokens, results: out };
}
