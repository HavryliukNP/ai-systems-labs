import * as pdfjsLib from './vendor/pdf.min.mjs';
import * as pipeline from './pipeline.js';
import * as llm from './llm.js';
import * as core from './core.js';
import { evalNames } from './eval/evaluate.js';

const { runCheck, logEntry, maskMoney, TOOL_VERSION } = pipeline;
const { DEFAULTS, listModels } = llm;
const { fmtNum } = core;
// для налагодження й перевірки якості з консолі браузера
window.__proformaCheck = { core, llm, pipeline, evalNames };

pdfjsLib.GlobalWorkerOptions.workerSrc = window.__PDF_WORKER || './vendor/pdf.worker.min.mjs';

const $ = (id) => document.getElementById(id);
const LOG_KEY = 'proforma-check-log';
const CFG_KEY = 'proforma-check-cfg';
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// localStorage може бути недоступний — тоді журнал живе до перезавантаження
const store = {
  mem: {},
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return this.mem[k] ?? d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { this.mem[k] = v; } },
};

const cfg = { ...DEFAULTS, ...store.get(CFG_KEY, {}) };
$('baseUrl').value = cfg.baseUrl;
$('model').value = cfg.model;
let pdfFile = null;
let xlsxFile = null;
let last = null;

function showFileNames() {
  const anon = $('anon').checked;
  $('pdfName').textContent = pdfFile ? (anon ? 'файл вибрано' : pdfFile.name) : 'не вибрано';
  $('xlsxName').textContent = xlsxFile ? (anon ? 'файл вибрано' : xlsxFile.name) : 'не вибрано';
  $('runBtn').disabled = !(pdfFile && xlsxFile);
}
$('pdfFile').addEventListener('change', (e) => { pdfFile = e.target.files[0] || null; showFileNames(); });
$('xlsxFile').addEventListener('change', (e) => { xlsxFile = e.target.files[0] || null; showFileNames(); });
$('anon').addEventListener('change', () => { showFileNames(); if (last) render(last); });
$('settingsBtn').addEventListener('click', () => { $('settings').hidden = !$('settings').hidden; });
for (const id of ['baseUrl', 'model']) {
  $(id).addEventListener('change', () => { cfg[id] = $(id).value.trim(); store.set(CFG_KEY, { baseUrl: cfg.baseUrl, model: cfg.model }); });
}
$('pingBtn').addEventListener('click', async () => {
  $('pingRes').textContent = '…';
  try {
    const models = await listModels(cfg);
    $('pingRes').textContent = models.includes(cfg.model) ? `зʼєднання є, модель ${cfg.model} знайдена` : `зʼєднання є, але моделі ${cfg.model} немає (є: ${models.join(', ') || '—'})`;
  } catch (e) {
    $('pingRes').textContent = `немає зʼєднання з ${cfg.baseUrl} (${e.message})`;
  }
});

function setStatus(text, err = false) {
  $('status').textContent = text;
  $('status').className = err ? 'err' : '';
}

$('runBtn').addEventListener('click', run);
document.addEventListener('keydown', (e) => { if (e.ctrlKey && e.key === 'Enter' && !$('runBtn').disabled) run(); });

async function run() {
  $('runBtn').disabled = true;
  const t0 = performance.now();
  let step = 'Починаю…';
  const show = () => setStatus(`${step} ${((performance.now() - t0) / 1000).toFixed(0)} с`);
  const tick = setInterval(show, 500);
  try {
    const [pdfBuf, xlsxBuf] = await Promise.all([pdfFile.arrayBuffer(), xlsxFile.arrayBuffer()]);
    const pdfDoc = await pdfjsLib.getDocument({ data: new Uint8Array(pdfBuf), verbosity: 0 }).promise;
    const workbook = XLSX.read(new Uint8Array(xlsxBuf), { type: 'array', cellFormula: true, cellNF: true, cellDates: true });
    const res = await runCheck({
      pdfDoc, workbook, llmCfg: cfg, useLlm: $('useLlm').checked,
      onStep: (s) => { step = s; show(); },
    });
    last = res;
    window.__lastResult = res;
    const log = store.get(LOG_KEY, []);
    log.push(logEntry(res, { runner: 'browser' }));
    store.set(LOG_KEY, log);
    updateHistCount();
    render(res);
    setStatus(res.info.error ? res.info.error : `Готово за ${fmtNum(res.ms.total / 1000, 1)} с.`, !!res.info.error);
  } catch (e) {
    console.error(e);
    setStatus(`Помилка: ${e.message}`, true);
  } finally {
    clearInterval(tick);
    $('runBtn').disabled = !(pdfFile && xlsxFile);
  }
}

// ---------- показ результату ----------

function money(x, anon) { return x == null ? '' : anon ? '•••' : fmtNum(x); }
function txt(s, anon) { return anon ? maskMoney(s) : s; }

function render(res) {
  const anon = $('anon').checked;
  const { pf, order, report, info, ms } = res;
  const s = report.summary;
  $('result').hidden = false;

  const methods = Object.entries(s.byMethod).map(([k, v]) => `${k} — ${v}`).join(', ');
  $('banner').className = s.errors ? 'bad' : 'good';
  $('banner').innerHTML = (s.errors ? `<b>Розбіжностей: ${s.errors}</b>` : '<b>Розбіжностей немає</b>') + (s.warnings ? `, попереджень: ${s.warnings}` : '') +
    `<div class="small">У замовленні ${s.orderLines} поз., у проформі ${s.proformaLines}; зіставлено ${s.matched} (${esc(methods || '—')}).</div>`;

  const number = pf.meta.number ? (anon ? pf.meta.number.replace(/\/\d{4}\//, '/••••/') : pf.meta.number) : '—';
  const client = anon ? 'Клієнт A' : (pf.meta.client || '—');
  const t = pf.totals || {};
  const totalsOk = !report.doc.some((d) => d.type === 'підсумок' || d.type === 'VAT');
  $('docInfo').innerHTML = `${esc(pf.meta.kind || 'Документ')} <b>${esc(number)}</b> від ${esc(pf.meta.date || '—')}, ${esc(client)}, ${esc(pf.meta.currency)}. ` +
    `Сума рядків ${money(pf.meta.sumValues, anon)}${t.net != null ? ` / підсумок нетто ${money(t.net, anon)}` : ''} — ${totalsOk ? '<span class="ok">сходиться</span>' : '<span class="sev-error">не сходиться</span>'}.`;

  const bad = report.rows.filter((r) => r.findings.some((f) => f.sev !== 'info'));
  $('issues').innerHTML = bad.length ? table(['№ у проформі', 'EAN', 'Товар', 'Замовлено', 'У проформі', 'Що не так'], bad.map((r) => {
    const it = r.o || r.p;
    const cls = r.findings.some((f) => f.sev === 'error') ? 'err' : 'warn';
    return `<tr class="${cls}"><td class="num">${r.p ? r.p.lp : '—'}</td><td class="ean">${esc(it.ean || (r.p && r.p.ean) || '—')}</td><td>${esc(it.name)}${r.method && r.method !== 'EAN' ? ` <span class="tag">${esc(r.method)}</span>` : ''}</td>` +
      `<td class="num">${r.o ? r.o.qty : '—'}</td><td class="num">${r.p ? `${r.p.qty} × ${money(r.p.price, anon)}` : '—'}</td>` +
      `<td>${r.findings.filter((f) => f.sev !== 'info').map((f) => `<div class="sev-${f.sev}">${esc(txt(f.text, anon))}</div>`).join('')}</td></tr>`;
  })) : '<p class="ok">По позиціях розбіжностей немає.</p>';

  $('condBox').hidden = !info.conditions.length;
  $('conds').innerHTML = table(['Умова', 'Статус', 'Що в проформі / що зробити'], info.conditions.map((c) => {
    const ev = anon ? c.evidence.replace(/\d/g, '•') : c.evidence;
    return `<tr class="${c.status === 'немає в проформі' ? 'warn' : ''}"><td>${esc(anon ? c.condition.replace(/\d/g, '•') : c.condition)}</td><td>${esc(c.status)}</td><td>${ev ? `«${esc(ev)}» ` : ''}${esc(c.comment)}</td></tr>`;
  }));

  $('namesBox').hidden = !info.names.length;
  $('names').innerHTML = table(['У замовленні', 'У проформі', 'Той самий товар?', 'Пояснення'], info.names.map((n) =>
    `<tr class="${n.same === 'ні' ? 'err' : n.same === 'не впевнений' ? 'warn' : ''}"><td>${esc(n.order)}</td><td>${esc(n.proforma)}</td><td>${esc(n.same)}${n.guard ? ' (правило)' : ''}</td><td>${esc(n.reason)}</td></tr>`));

  $('docNotes').innerHTML = report.doc.filter((d) => d.type !== 'умова').map((d) => `<div class="sev-${d.sev}">${d.sev === 'info' ? 'ℹ ' : ''}${esc(txt(d.text, anon))}</div>`).join('');

  $('full').innerHTML = table(['№', 'EAN', 'Товар', 'Партія до', 'Примітка', 'Замовлено', 'Проформа: к-сть', 'Ціна', 'Знижка, %', 'Вартість', '✓'], report.rows.map((r) => {
    const it = r.o || r.p;
    const okRow = !r.findings.some((f) => f.sev === 'error');
    return `<tr><td class="num">${r.p ? r.p.lp : '—'}</td><td class="ean">${esc(it.ean || '—')}</td><td>${esc(it.name)}</td><td>${esc(r.o && r.o.expiry || '')}</td>` +
      `<td>${esc(r.o && r.o.note.kind !== 'none' ? (anon && r.o.note.kind === 'price' ? '•••' : r.o.note.raw) : '')}</td><td class="num">${r.o ? r.o.qty : '—'}</td>` +
      `<td class="num">${r.p ? r.p.qty : '—'}</td><td class="num">${r.p ? money(r.p.price, anon) : ''}</td><td class="num">${r.p && r.p.discount != null ? fmtNum(r.p.discount) : ''}</td>` +
      `<td class="num">${r.p ? money(r.p.value, anon) : ''}</td><td>${okRow ? '<span class="ok">✓</span>' : '<span class="sev-error">✗</span>'}</td></tr>`;
  }));

  $('timing').textContent = `Час: PDF ${ms.pdf} мс, Excel ${ms.xlsx} мс, зіставлення ${ms.match} мс, ШІ ${fmtNum(ms.llm / 1000, 1)} с` +
    (info.calls ? ` (${info.calls} запит., ${info.tokens} токенів, ${info.model})` : ' (не знадобився)') + `, разом ${fmtNum(ms.total / 1000, 1)} с. Версія ${TOOL_VERSION}.`;
}

function table(head, rows) {
  return `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

// ---------- збереження звіту ----------

$('saveHtml').addEventListener('click', () => {
  const html = `<!DOCTYPE html><html lang="uk"><head><meta charset="utf-8"><title>Звірка ${esc(last.pf.meta.number || '')}</title><style>${[...document.styleSheets].map((ss) => { try { return [...ss.cssRules].map((r) => r.cssText).join('\n'); } catch { return ''; } }).join('\n')}</style></head><body><main>${$('banner').outerHTML}${$('docInfo').outerHTML}<h2>Розбіжності</h2>${$('issues').innerHTML}${$('condBox').hidden ? '' : $('condBox').outerHTML}${$('namesBox').hidden ? '' : $('namesBox').outerHTML}${$('docNotes').outerHTML}<h2>Повна таблиця</h2>${$('full').innerHTML}<p class="timing">${esc($('timing').textContent)}</p></main></body></html>`;
  download(`zvirka_${(last.pf.meta.number || 'dokument').replace(/\//g, '-')}.html`, html, 'text/html');
});

$('copyTxt').addEventListener('click', async () => {
  const anon = $('anon').checked;
  const L = [$('banner').innerText, $('docInfo').innerText, ''];
  last.report.rows.filter((r) => r.findings.some((f) => f.sev !== 'info')).forEach((r) => {
    const it = r.o || r.p;
    L.push(`${r.p ? r.p.lp : '—'}. ${it.ean || ''} ${it.name}`);
    r.findings.filter((f) => f.sev !== 'info').forEach((f) => L.push(`   - ${txt(f.text, anon)}`));
  });
  try { await navigator.clipboard.writeText(L.join('\n')); setStatus('Скопійовано.'); } catch { setStatus('Не вдалося скопіювати.', true); }
});

function download(name, content, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------- журнал ----------

function updateHistCount() { $('histCount').textContent = store.get(LOG_KEY, []).length; }
updateHistCount();
$('historyBtn').addEventListener('click', () => {
  $('history').hidden = !$('history').hidden;
  const log = store.get(LOG_KEY, []);
  $('histTable').innerHTML = log.length ? table(['Час', 'Серія', 'Поз. замовл./проф.', 'Зіставлено', 'Розбіжностей', 'Попереджень', 'ШІ: запитів / с', 'Разом, с'], log.slice().reverse().map((e) =>
    `<tr><td>${esc(e.ts.replace('T', ' ').slice(0, 19))}</td><td>${esc(e.series || '—')}</td><td class="num">${e.order_lines} / ${e.proforma_lines}</td><td class="num">${e.matched}</td><td class="num">${e.errors}</td><td class="num">${e.warnings}</td><td class="num">${e.llm.calls} / ${fmtNum(e.llm.ms / 1000, 1)}</td><td class="num">${fmtNum(e.ms.total / 1000, 1)}</td></tr>`)) : '<p class="muted">Поки порожньо.</p>';
});
$('exportLog').addEventListener('click', () => {
  download('runs.jsonl', store.get(LOG_KEY, []).map((e) => JSON.stringify(e)).join('\n') + '\n', 'application/x-ndjson');
});
$('clearLog').addEventListener('click', () => { store.set(LOG_KEY, []); updateHistCount(); $('histTable').innerHTML = ''; });

window.__appReady = true;
