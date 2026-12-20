// Повний прогін звірки: розбір файлів → зіставлення → перевірки ШІ → звіт.
// Спільний для сторінки (app.js) і консольного запуску (cli.mjs).

import * as core from './core.js';
import * as llm from './llm.js';

export const TOOL_VERSION = '1.0';

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export async function runCheck({ pdfDoc, workbook, llmCfg, useLlm = true, onStep = () => {} }) {
  const ms = {};
  const T0 = now();
  let t = now();

  onStep('Читаю PDF…');
  const pf = core.parseProforma(await core.extractPdfLines(pdfDoc));
  ms.pdf = Math.round(now() - t); t = now();

  onStep('Читаю Excel…');
  const sheetName = workbook.SheetNames[0];
  const order = core.parseOrderSheet(workbook.Sheets[sheetName], sheetName);
  ms.xlsx = Math.round(now() - t); t = now();

  const e = core.matchByEan(order, pf);
  const n = core.matchByName(order, pf, e.oLeft, e.pLeft);
  const pairs = [...e.pairs, ...n.pairs];
  let oLeft = n.oLeft;
  let pLeft = n.pLeft;
  ms.match = Math.round(now() - t); t = now();

  const info = { used: false, calls: 0, ms: 0, tokens: 0, names: [], conditions: [], leftovers: [], error: null, model: useLlm ? llmCfg.model : null };
  if (useLlm) {
    try {
      // 1. Той самий EAN, а назви різні — чи це справді той самий товар?
      const np = e.pairs
        .map((m, i) => ({ id: i + 1, m, order: order.items[m.o].name, proforma: pf.items[m.p].name }))
        .filter((x) => x.order && x.proforma && core.coreName(x.order) !== core.coreName(x.proforma) && !core.measuresDiffer(x.order, x.proforma) && !core.packagingDiffer(x.order, x.proforma));
      if (np.length) {
        onStep(`ШІ: перевіряю назви з однаковим EAN (${np.length})…`);
        const r = await llm.checkNames(llmCfg, np.map(({ id, order: o, proforma: p }) => ({ id, order: o, proforma: p })));
        r.results.forEach((res) => { np.find((x) => x.id === res.id).m.nameCheck = res; });
        info.names = r.results; info.calls += r.calls; info.ms += r.ms; info.tokens += r.tokens;
      }
      // 2. Позиції без пари: модель вибирає з кандидатів, підібраних за спільними словами
      if (oLeft.length && pLeft.length) {
        // Два різні справжні EAN — це різні товари, тут модель не потрібна.
        // Пару шукаємо лише там, де EAN немає хоча б з одного боку (шаблон проформи без кодів).
        const noEan = (it) => !it.ean || !core.gtinValid(it.ean);
        const cands = core.candidates(order, pf, oLeft, pLeft);
        const items = cands.map((c) => ({
          oi: c.oi, name: order.items[c.oi].name,
          cands: c.cands.filter((pj) => noEan(order.items[c.oi]) || noEan(pf.items[pj])).map((pj) => ({ pj, name: pf.items[pj].name })),
        }));
        if (items.some((x) => x.cands.length)) {
          onStep(`ШІ: шукаю пару для позицій без EAN-збігу (${oLeft.length})…`);
          const r = await llm.matchLeftovers(llmCfg, items);
          info.leftovers = r.matches; info.calls += r.calls; info.ms += r.ms; info.tokens += r.tokens;
          for (const m of r.matches) pairs.push(m);
          const usedO = new Set(r.matches.map((m) => m.o));
          const usedP = new Set(r.matches.map((m) => m.p));
          oLeft = oLeft.filter((i) => !usedO.has(i));
          pLeft = pLeft.filter((j) => !usedP.has(j));
        }
      }
      // 3. Умови під таблицею замовлення ↔ примітки проформи
      if (order.conditions.length) {
        onStep(`ШІ: звіряю умови із замовлення (${order.conditions.length})…`);
        const r = await llm.checkConditions(llmCfg, order.conditions, pf.remarks);
        info.conditions = r.conditions; info.calls += r.calls; info.ms += r.ms; info.tokens += r.tokens;
      }
      info.used = info.calls > 0;
    } catch (err) {
      info.error = `Перевірки ШІ не виконано: ${err.message} Звірку EAN, кількостей, цін і сум зроблено без ШІ.`;
    }
  }
  ms.llm = info.ms;

  onStep('Складаю звіт…');
  const report = core.buildReport(order, pf, { pairs, oLeft, pLeft }, info);
  ms.total = Math.round(now() - T0);
  return { pf, order, report, info, ms };
}

// ---------- журнал запусків без персональних і комерційних даних ----------

export function logEntry(res, extra = {}) {
  const { pf, order, report, info, ms } = res;
  const byType = {};
  const all = [...report.rows.flatMap((r) => r.findings), ...report.doc];
  all.filter((f) => f.sev !== 'info').forEach((f) => { byType[f.type] = (byType[f.type] || 0) + 1; });
  const series = (pf.meta.number || '').split('/')[0] || null;
  return {
    ts: new Date().toISOString(),
    version: TOOL_VERSION,
    series, kind: pf.meta.kind, template: pf.meta.template, currency: pf.meta.currency,
    order_lines: order.items.length, proforma_lines: pf.items.length,
    matched: report.summary.matched, matched_by: report.summary.byMethod,
    errors: report.summary.errors, warnings: report.summary.warnings, by_type: byType,
    conditions: order.conditions.length,
    llm: { model: info.model, calls: info.calls, tokens: info.tokens, ms: info.ms, error: info.error ? info.error.slice(0, 120) : null,
      names_checked: info.names.length, names_flagged: info.names.filter((x) => x.same !== 'так').length,
      leftovers_matched: info.leftovers.length, conditions_missing: info.conditions.filter((c) => c.status === 'немає в проформі').length },
    ms, manual_checks: report.summary.manualChecks,
    ...extra,
  };
}

// Маскування для показу й публікації: клієнт, номер документа, ціни й суми
export function maskMoney(text) {
  return String(text).replace(/(\d{1,3}(?: \d{3})*,\d{2})(?!\s*%|\d)/g, '•••');
}
