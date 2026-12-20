// Звірка проформи / замовлення з Symfonia (PDF) із замовленням клієнта (Excel).
// Чисті функції без DOM: цей самий файл використовують сторінка (app.js) і консольний запуск (cli.mjs).

// ---------- дрібні утиліти ----------

export const round2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;

// Польські числа: "1 029,39", "10.01", "5%", "360,00"
export function parseNum(s) {
  if (s == null) return null;
  const t = String(s).replace(/[\s\u00a0]/g, '').replace(/%$/, '');
  if (!/^-?\d+(?:[.,]\d+)?$/.test(t)) return null;
  return parseFloat(t.replace(',', '.'));
}

export function fmtNum(x, digits = 2) {
  if (x == null || Number.isNaN(x)) return '';
  return x.toFixed(digits).replace('.', ',');
}

// Контрольна цифра GTIN (EAN-8, UPC-A, EAN-13, GTIN-14)
export function gtinValid(code) {
  if (!/^\d{8}$|^\d{12,14}$/.test(code || '')) return false;
  const d = code.split('').map(Number);
  const check = d.pop();
  let sum = 0;
  d.reverse().forEach((v, i) => { sum += v * (i % 2 === 0 ? 3 : 1); });
  return (10 - (sum % 10)) % 10 === check;
}

const DIACRITICS = { 'Ą': 'A', 'Ć': 'C', 'Ę': 'E', 'Ł': 'L', 'Ń': 'N', 'Ó': 'O', 'Ś': 'S', 'Ź': 'Z', 'Ż': 'Z' };

// Назва для порівняння: великі літери без діакритики й розділових знаків
export function normName(s) {
  return String(s || '')
    .toUpperCase()
    .replace(/[ĄĆĘŁŃÓŚŹŻ]/g, (c) => DIACRITICS[c])
    .replace(/(\d),(\d)/g, '$1.$2')
    .replace(/[^A-Z0-9.%]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Обʼєм і вага з назви: "400 g", "0,5L", "355 ml", "1,75L", "5L" (а "(18gx20)" — ні)
export function measures(name) {
  const out = [];
  const re = /(\d+(?:[.,]\d+)?)\s*(kg|g|gr|ml|l)\b/gi;
  let m;
  while ((m = re.exec(String(name || '')))) {
    const v = parseFloat(m[1].replace(',', '.'));
    const u = m[2].toLowerCase();
    if (u === 'kg') out.push(`${v * 1000}g`);
    else if (u === 'g' || u === 'gr') out.push(`${v}g`);
    else if (u === 'ml') out.push(`${v / 1000}l`);
    else out.push(`${v}l`);
  }
  return [...new Set(out)].sort();
}

export function measuresDiffer(a, b) {
  const x = measures(a);
  const y = measures(b);
  return x.length && y.length && x.join() !== y.join() ? { a: x, b: y } : null;
}

// Упаковка з назви: PET, скло (BB), банка (PUSZKA), слоїк, картон, дойпак, кега
const PACK_WORDS = [
  [/\bPET\b/, 'PET'], [/\bBB\b|\bBUTELKA\b|\bGLASS\b|\bBOTTLE\b|\bSZK[LŁ]O\b/, 'скло'],
  [/\bPUSZKA\b|\bPUSZCE\b|\bCAN\b/, 'банка'], [/\bS[LŁ]OIK\b|\bJAR\b/, 'слоїк'],
  [/\bKARTON\b|\bCARTON\b|\bTETRA\b/, 'картон'], [/\bDOYPACK\b/, 'дойпак'], [/\bBECZKA\b|\bKEG\b/, 'кега'],
];
export function packaging(name) {
  const t = String(name || '').toUpperCase();
  return PACK_WORDS.filter(([re]) => re.test(t)).map(([, v]) => v).sort();
}
export function packagingDiffer(a, b) {
  const x = packaging(a);
  const y = packaging(b);
  return x.length && y.length && x.join() !== y.join() ? { a: x, b: y } : null;
}

// Назва без кількості в картоні й позначки K — для порівняння «чи назви взагалі різні»
export function coreName(s) {
  return normName(s).replace(/\b\d+\s*SZT\.?(?=\s|$)/g, ' ').replace(/(^|\s)K(?=\s|$)/g, ' ').replace(/\b(NAPOJ|NAPÓJ)\b/g, ' ').replace(/\s+/g, ' ').trim();
}

// Скільки штук у картоні: "(12 SZT)", "K (6 SZT)"
export function packSize(name) {
  const m = String(name || '').match(/\((\d{1,3})\s*SZT\.?\)/i);
  return m ? parseInt(m[1], 10) : null;
}

function isoDate(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  const m = String(v).match(/(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

function daysBetween(a, b) {
  return Math.round((new Date(b) - new Date(a)) / 86400000);
}

// ---------- PDF: рядки тексту з координатами ----------

// Шрифти Symfonia без таблиці ToUnicode: pdf.js віддає номер гліфа як символ.
// Таблицю зібрано за словами з реальних документів (ORYGINAà → ORYGINAŁ, IloĞü → Ilość).
const PL_FIX = [
  [/6(?=[àá])/g, 'S'], [/(?<=ĝ)O/g, 'l'], [/(^|\s):(?=Ą)/g, '$1W'],
  [/à/g, 'Ł'], [/á/g, 'ł'], [/ü/g, 'ć'], [/Ğ/g, 'ś'], [/ĩ/g, 'Ż'], [/ĝ/g, 'Ś'],
  [/ĉ/g, 'Ę'], [/Ċ/g, 'ę'], [/Ī/g, 'ż'], [/Ĕ/g, 'ń'], [/ē/g, 'Ń'],
];

export function fixPolish(s) {
  let t = s;
  for (const [re, r] of PL_FIX) t = t.replace(re, r);
  return t;
}

// Склеює шматки тексту одного рядка: пробіл лише там, де між ними є проміжок
export function joinItems(items) {
  let text = '';
  let prev = null;
  for (const i of items) {
    if (prev && i.x - prev.x2 > 1.2) text += ' ';
    text += i.s;
    prev = i;
  }
  return text.replace(/\s+/g, ' ').replace(/(^|\s):(?=Ą)/g, '$1W').trim();
}

// doc — PDFDocumentProxy з pdf.js. Повертає рядки: {page, y, items:[{x, x2, s}], text}
export async function extractPdfLines(doc) {
  const raw = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    const items = tc.items
      .filter((it) => it.str && it.str.trim())
      .map((it) => ({ x: it.transform[4], x2: it.transform[4] + (it.width || 0), y: it.transform[5], s: it.str }));
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    for (const it of items) {
      const line = lines.find((l) => Math.abs(l.y - it.y) <= 2);
      if (line) line.items.push(it);
      else lines.push({ page: p, y: it.y, items: [it] });
    }
    for (const l of lines) {
      l.items.sort((a, b) => a.x - b.x);
      raw.push(l);
    }
  }
  const whole = raw.map((l) => l.items.map((i) => i.s).join('')).join('\n');
  const broken = /IloĞü|WartoĞü|ORYGINAà|piecz.?Ċü/.test(whole);
  for (const l of raw) {
    if (broken) l.items.forEach((i) => { i.s = fixPolish(i.s); });
    l.text = joinItems(l.items);
  }
  return { lines: raw, brokenFont: broken };
}

// ---------- PDF: розбір проформи ----------

const UNIT_RE = /^(szt|kg|l|opak|kpl|but|op)\.?$/;
const QTY_UNIT_RE = /^(\d+(?:[.,]\d+)?)\s*(szt|kg|l|opak|kpl|but|op)\.?$/;
const SKIP_LINE_RE = /^Druk:|Strona \d|^(Zamówienie obce|Proforma Invoice)[^|]* nr /i;
const TOTALS_RE = /^(Razem|RAZEM|Netto\b)|\bRAZEM\b|Razem do zap/;

function findQty(items, maxX) {
  for (let k = 0; k < items.length; k++) {
    const it = items[k];
    if (it.x > maxX) break;
    const m = it.s.trim().match(QTY_UNIT_RE);
    if (m) return { k, k2: k, qty: parseNum(m[1]), unit: m[2] };
    const n = parseNum(it.s.trim());
    if (n != null && items[k + 1] && UNIT_RE.test(items[k + 1].s.trim())) {
      return { k, k2: k + 1, qty: n, unit: items[k + 1].s.trim().replace('.', '') };
    }
  }
  return null;
}

// Ціна й вартість шукаються арифметикою: кількість × ціна = вартість.
// Так розбір не залежить від порядку колонок у конкретному шаблоні друку.
function assignNumbers(qty, nums) {
  let best = null;
  for (let i = 0; i < nums.length; i++) {
    for (let j = i + 1; j < nums.length; j++) {
      const a = nums[i];
      const b = nums[j];
      if (a.pct || b.pct || a.v == null || b.v == null) continue;
      const diff = Math.abs(qty * a.v - b.v);
      if (diff <= 0.011 + 0.0005 * Math.abs(b.v)) {
        if (!best || diff < best.diff) best = { i, j, diff };
      }
    }
  }
  if (!best) return null;
  const out = { price: nums[best.i].v, value: nums[best.j].v, vat: null, discount: null };
  nums.forEach((n, k) => {
    if (k === best.i || k === best.j) return;
    if (n.pct && out.vat == null) out.vat = n.v;
    else if (!n.pct && k < best.i && out.discount == null && n.v >= 0 && n.v < 100) out.discount = n.v;
  });
  return out;
}

function extractEan(textParts, codeParts) {
  const code = codeParts.join('');
  if (/^\d{8}$|^\d{12,14}$/.test(code)) return code;
  const text = textParts.join(' ');
  const all = [...text.matchAll(/(?:^|[\s,])(\d{8}|\d{12,14})(?=$|[\s,).])/g)].map((m) => m[1]);
  return all.length ? all[all.length - 1] : null;
}

function cleanName(text, ean) {
  let t = text;
  if (ean) t = t.replace(new RegExp(`,?\\s*${ean}\\s*$`), '');
  return t.replace(/\s+/g, ' ').replace(/[,\s]+$/, '').trim();
}

export function parseProforma({ lines }) {
  const meta = { number: null, kind: null, date: null, client: null, currency: null, total: null };
  const warnings = [];
  const fullText = lines.map((l) => l.text).join('\n');

  const nr = fullText.match(/Nr:?\s*([A-Z0-9]{1,6}\/\d{4}\/\d{2}\/\d{4})/);
  if (nr) meta.number = nr[1];
  if (/Proforma Invoice/i.test(fullText)) meta.kind = 'Proforma Invoice';
  else if (/Zamówienie obce/i.test(fullText)) meta.kind = 'Zamówienie obce';
  const dt = fullText.match(/(\d{4}-\d{2}-\d{2})\s+Warszawa/);
  if (dt) meta.date = dt[1];
  const cur = fullText.match(/Waluta:\s*([A-Z]{3})/);
  const tot = fullText.match(/Razem do zap\S*\s*aty:?\s*([\d\s\u00a0]+,\d{2})\s*([A-Z]{3})/);
  if (tot) { meta.total = parseNum(tot[1]); meta.currency = tot[2]; }
  if (cur) meta.currency = cur[1];
  if (!meta.currency) meta.currency = 'PLN';

  for (const l of lines) {
    const k = l.items.findIndex((i) => /^Nabywca:/.test(i.s.trim()));
    if (k >= 0) {
      const rest = l.items.slice(k).map((i) => i.s).join(' ').replace(/^Nabywca:\s*/, '').trim();
      if (rest) { meta.client = rest; break; }
    }
  }

  // Шапка таблиці
  const hIdx = lines.findIndex((l) => /\bLp\.?\b/.test(l.text) && /Nazwa/.test(l.text));
  if (hIdx < 0) {
    return { meta, items: [], remarks: '', warnings: ['Не знайдено шапку таблиці (Lp. / Nazwa) — невідомий формат документа.'] };
  }
  const header = lines[hIdx];
  const near = lines.filter((l) => l.page === header.page && Math.abs(l.y - header.y) <= 12);
  const hItems = near.flatMap((l) => l.items);
  const xOf = (re) => { const it = hItems.find((i) => re.test(i.s)); return it ? it.x : null; };
  const nameX = xOf(/^Nazwa/);
  const qtyX = xOf(/^Ilo/);
  const kodX = xOf(/^Kod$/);
  const lpX = xOf(/^Lp/);

  // Тіло таблиці до підсумків
  const body = [];
  let stopped = false;
  for (let i = hIdx + 1; i < lines.length && !stopped; i++) {
    const l = lines[i];
    if (near.includes(l)) continue;
    if (SKIP_LINE_RE.test(l.text)) continue;
    if (TOTALS_RE.test(l.text)) { stopped = true; break; }
    if (/\bLp\.?\b/.test(l.text) && /Nazwa/.test(l.text)) continue; // шапка на наступній сторінці
    body.push(l);
  }

  const qtyLimitX = qtyX != null ? qtyX + 60 : 1e9;
  const rowStarts = [];
  body.forEach((l, idx) => {
    const m = l.text.match(/^(\d{1,3})\s+/);
    if (!m) return;
    if (lpX != null && l.items[0].x > (nameX ?? 200)) return;
    const q = findQty(l.items, qtyLimitX);
    if (q) rowStarts.push({ idx, lp: parseInt(m[1], 10), q });
  });

  // Два шаблони друку: номер рядка в першому рядку назви (Symfonia «Nazwa,kod»)
  // або посередині комірки з назвою (шаблон без EAN). Другий впізнаємо за текстом над першим номером.
  const firstStart = rowStarts.length ? rowStarts[0].idx : 0;
  const centered = body.slice(0, firstStart).some((l) => l.items.every((it) => (nameX == null || it.x >= nameX - 60) && (qtyX == null || it.x < qtyX)));
  const owner = new Map(); // індекс рядка тіла -> індекс позиції
  if (centered) {
    // Номер стоїть по вертикалі посередині своєї комірки. Межі між комірками
    // підбираємо так, щоб кожен номер був якнайближче до центру своїх рядків назви.
    const pages = [...new Set(rowStarts.map((r) => body[r.idx].page))];
    for (const pg of pages) {
      const starts = rowStarts.map((r, ri) => ({ ...r, ri })).filter((r) => body[r.idx].page === pg);
      const others = body.map((l, idx) => ({ l, idx })).filter(({ l, idx }) => l.page === pg && !rowStarts.some((r) => r.idx === idx));
      const ys = starts.map((r) => body[r.idx].y);
      // рядки над першим номером і під останнім належать першій / останній позиції
      const gapsLines = starts.map((_, k) => others.filter(({ l }) => k + 1 < starts.length ? (l.y < ys[k] && l.y > ys[k + 1]) : l.y < ys[k]));
      const head = others.filter(({ l }) => l.y > ys[0]);
      head.forEach(({ idx }) => owner.set(idx, starts[0].ri));
      let top = head.length ? Math.max(...head.map(({ l }) => l.y)) : ys[0];
      for (let k = 0; k < starts.length; k++) {
        const between = gapsLines[k];
        if (k + 1 === starts.length) { between.forEach(({ idx }) => owner.set(idx, starts[k].ri)); break; }
        // скільки рядків із проміжку віддати поточній позиції
        let bestS = 0;
        let bestCost = 1e9;
        for (let sCount = 0; sCount <= between.length; sCount++) {
          const bottom = sCount ? between[sCount - 1].l.y : ys[k];
          const cost = Math.abs((Math.max(top, ys[k]) + Math.min(bottom, ys[k])) / 2 - ys[k]);
          // наступна позиція: її верх — перший рядок, що лишився
          const nextTop = sCount < between.length ? between[sCount].l.y : ys[k + 1];
          const nextBetween = gapsLines[k + 1] || [];
          const nextBottomGuess = k + 2 < starts.length ? ys[k + 1] - (nextTop - ys[k + 1]) : (nextBetween.length ? nextBetween[nextBetween.length - 1].l.y : ys[k + 1]);
          const cost2 = Math.abs((Math.max(nextTop, ys[k + 1]) + Math.min(nextBottomGuess, ys[k + 1])) / 2 - ys[k + 1]);
          const gap = sCount < between.length ? (sCount ? between[sCount - 1].l.y : ys[k]) - between[sCount].l.y : 0;
          const c = cost + cost2 * 0.5 - gap * 0.3;
          if (c < bestCost) { bestCost = c; bestS = sCount; }
        }
        between.slice(0, bestS).forEach(({ idx }) => owner.set(idx, starts[k].ri));
        between.slice(bestS).forEach(({ idx }) => owner.set(idx, starts[k + 1].ri));
        top = bestS < between.length ? between[bestS].l.y : ys[k + 1];
      }
    }
  } else {
    rowStarts.forEach((r, ri) => {
      const end = ri + 1 < rowStarts.length ? rowStarts[ri + 1].idx : body.length;
      for (let idx = r.idx + 1; idx < end; idx++) owner.set(idx, ri);
    });
  }

  const items = rowStarts.map((r, ri) => {
    const first = body[r.idx];
    let left = first.items.slice(0, r.q.k);
    if (left.length && /^\d{1,3}$/.test(left[0].s.trim())) left = left.slice(1);
    else if (left.length) left = [{ ...left[0], s: left[0].s.replace(/^\s*\d{1,3}\s+/, '') }, ...left.slice(1)];
    const right = first.items.slice(r.q.k2 + 1);
    const nums = right.map((it) => ({ v: parseNum(it.s), pct: /%\s*$/.test(it.s) })).filter((n) => n.v != null);
    const asg = assignNumbers(r.q.qty, nums);
    const extra = [...owner.entries()].filter(([, ri2]) => ri2 === ri).map(([idx]) => body[idx]).sort((a, b) => a.page - b.page || b.y - a.y);
    const blockLines = [first, ...extra].sort((a, b) => a.page - b.page || b.y - a.y);
    const textParts = [];
    const codeParts = [];
    for (const bl of blockLines) {
      const its = bl === first ? left : bl.items;
      const parts = [];
      for (const it of its) {
        const s = it.s.trim();
        if (kodX != null && /^\d+$/.test(s) && it.x >= kodX - 40 && (qtyX == null || it.x < qtyX - 20)) codeParts.push(s);
        else parts.push(it);
      }
      const t = joinItems(parts);
      if (t) textParts.push(t);
    }
    const ean = extractEan(textParts, codeParts);
    const name = cleanName(textParts.join(' '), ean);
    const item = {
      lp: r.lp, name, ean, eanValid: ean ? gtinValid(ean) : null,
      qty: r.q.qty, unit: r.q.unit,
      price: asg ? asg.price : null, value: asg ? asg.value : null,
      discount: asg ? asg.discount : null, vat: asg ? asg.vat : null,
      page: first.page,
    };
    if (!asg) warnings.push(`Рядок ${r.lp}: не вдалося знайти ціну й вартість (кількість × ціна ≠ жодна пара чисел).`);
    return item;
  });

  // Нумерація має йти підряд
  items.forEach((it, k) => {
    if (it.lp !== k + 1) warnings.push(`Нумерація позицій збилася біля рядка ${it.lp} — можливо, якийсь рядок не розпізнано.`);
  });

  // Примітки після підсумків: адреса доставки, години, контакти
  const tIdx = lines.findIndex((l) => /Razem do zap/.test(l.text));
  const remarks = tIdx < 0 ? '' : lines.slice(tIdx + 1)
    .filter((l) => !SKIP_LINE_RE.test(l.text) && !/^S?łownie|^Słownie|nazwisko i podpis|^dokumentu$|wystawienia dokumentu|^Odebra/.test(l.text))
    .map((l) => l.text).join('\n').trim();

  // Таблиця підсумків: по ставках VAT і разом
  const N = '(\\d{1,3}(?: \\d{3})*,\\d{2})';
  const totals = { net: null, vat: null, gross: null, rates: [] };
  for (const l of lines.slice(hIdx + 1)) {
    let m = l.text.match(new RegExp(`^${N} (\\d{1,2})% ${N} ${N}$`));
    if (m && !totals.rates.some((r) => r.rate === parseInt(m[2], 10))) {
      totals.rates.push({ net: parseNum(m[1]), rate: parseInt(m[2], 10), vat: parseNum(m[3]), gross: parseNum(m[4]) });
      continue;
    }
    m = l.text.match(new RegExp(`^${N} Razem ${N} ${N}$`)) || l.text.match(new RegExp(`^Razem ${N} X ${N} ${N}$`));
    if (m && totals.net == null) { totals.net = parseNum(m[1]); totals.vat = parseNum(m[2]); totals.gross = parseNum(m[3]); continue; }
    m = l.text.match(new RegExp(`^RAZEM ${N}$`));
    if (m && totals.net == null) { totals.net = parseNum(m[1]); totals.vat = 0; totals.gross = totals.net; }
  }

  const sum = round2(items.reduce((s, it) => s + (it.value || 0), 0));
  return { meta: { ...meta, sumValues: sum, template: centered ? 'назва з номером посередині' : 'Nazwa,kod' }, items, totals, remarks, warnings };
}

// ---------- Excel: замовлення клієнта ----------

const COLS = {
  name: /^(nazwa|product|produkt|towar)/i,
  ean: /ean/i,
  expiry: /termin|best before|ważno/i,
  qty: /zam[oó]wieni|ordered|^order/i,
  note: /uwag|remark|note/i,
  avail: /dost[eę]pn|available/i,
  reserved: /zarezerw|reserved/i,
};

function cellText(c) {
  if (!c) return '';
  if (c.w != null) return String(c.w).trim();
  return c.v == null ? '' : String(c.v).trim();
}

function cellNumber(c) {
  if (!c) return null;
  if (typeof c.v === 'number') return c.v;
  if (c.f && /^[\d+\-*/().\s]+$/.test(c.f)) {
    // формула без кешованого значення, напр. "2*20"
    try { return Function(`"use strict";return (${c.f})`)(); } catch { return null; }
  }
  return parseNum(c.v);
}

// Примітка в колонці «uwagi»: ціна, знижка або промо за 1 грош.
// Числову клітинку розрізняємо за форматом: «0%» — знижка, інакше ціна.
export function interpretNote(c) {
  if (!c || c.v == null || String(c.v).trim() === '') return { kind: 'none' };
  const raw = cellText(c);
  if (typeof c.v === 'number') {
    if ((c.z && /%/.test(c.z)) || c.v < 0) {
      const d = Math.abs(c.v) <= 1 ? Math.abs(c.v) * 100 : Math.abs(c.v);
      return { kind: 'discount', value: round2(d), raw, source: 'формат клітинки' };
    }
    return { kind: 'price', value: c.v, raw, source: 'формат клітинки' };
  }
  return interpretNoteText(raw);
}

export function interpretNoteText(raw) {
  const t = raw.toLowerCase().replace(/\s+/g, ' ').trim();
  if (/\b1\s*gr(osz|osza|oszy)?\b|0[.,]01\s*(zł|pln|eur)?\b/.test(t)) return { kind: 'promo1gr', value: 0.01, raw, source: 'шаблон' };
  let m = t.match(/(rabat|upust|zni[żz]k\w*|скидк\w*|знижк\w*)\s*[:\-]?\s*(\d+(?:[.,]\d+)?)\s*%?/);
  if (m) return { kind: 'discount', value: parseNum(m[2]), raw, source: 'шаблон' };
  m = t.match(/^-\s*(\d+(?:[.,]\d+)?)\s*%?$/) || t.match(/^(\d+(?:[.,]\d+)?)\s*%$/);
  if (m) return { kind: 'discount', value: parseNum(m[1]) <= 1 ? parseNum(m[1]) * 100 : parseNum(m[1]), raw, source: 'шаблон' };
  m = t.match(/^(?:w\s+)?cen[aeyię]?\s*[:\-]?\s*(\d+(?:[.,]\d+)?)\s*(zł|pln|eur)?$/) || t.match(/^(\d+(?:[.,]\d+)?)\s*(zł|pln|eur)?$/);
  if (m) return { kind: 'price', value: parseNum(m[1]), raw, source: 'шаблон' };
  return { kind: 'unknown', raw };
}

// ws — аркуш SheetJS
export function parseOrderSheet(ws, sheetName = '') {
  const XL = (r, c) => ws[encode(r, c)];
  const range = decodeRange(ws['!ref'] || 'A1:A1');
  const warnings = [];
  let hdr = -1;
  const map = {};
  for (let r = range.s.r; r <= Math.min(range.e.r, range.s.r + 10) && hdr < 0; r++) {
    for (let c = range.s.c; c <= range.e.c; c++) {
      if (COLS.ean.test(cellText(XL(r, c)))) { hdr = r; break; }
    }
  }
  if (hdr < 0) return { title: '', items: [], conditions: [], warnings: ['У файлі не знайдено рядок заголовків із колонкою EAN.'] };
  for (let c = range.s.c; c <= range.e.c; c++) {
    const h = cellText(XL(hdr, c));
    if (!h) continue;
    for (const [key, re] of Object.entries(COLS)) {
      if (map[key] == null && re.test(h) && !(key === 'qty' && COLS.avail.test(h))) map[key] = c;
    }
  }
  if (map.qty == null && map.ean != null) {
    // Буває, що колонки кількості й приміток без заголовків: беремо першу колонку без назви,
    // де в рядках з EAN стоять числа, а наступну за нею — як примітки.
    const labeled = new Set(Object.values(map));
    const eanRows = [];
    for (let r = hdr + 1; r <= range.e.r; r++) if (cellText(XL(r, map.ean)).replace(/\D/g, '')) eanRows.push(r);
    for (let c = range.s.c; c <= range.e.c && map.qty == null; c++) {
      if (labeled.has(c) || cellText(XL(hdr, c))) continue;
      const nums = eanRows.filter((r) => typeof cellNumber(XL(r, c)) === 'number').length;
      if (eanRows.length && nums / eanRows.length >= 0.5) {
        map.qty = c;
        warnings.push(`Колонка з кількістю не підписана — взято колонку ${encode(0, c).replace(/\d+$/, '')}.`);
        if (map.note == null && c + 1 <= range.e.c && !cellText(XL(hdr, c + 1))) map.note = c + 1;
      }
    }
  }
  if (map.qty == null) warnings.push('Не знайдено колонку із замовленою кількістю (zamówienie).');

  let title = '';
  for (let r = range.s.r; r < hdr; r++) { const t = cellText(XL(r, range.s.c)); if (t) { title = t; break; } }

  const items = [];
  const conditions = [];
  const junk = [];
  let lastEanRow = hdr;
  for (let r = hdr + 1; r <= range.e.r; r++) {
    if (map.ean != null && cellText(XL(r, map.ean)).replace(/\D/g, '')) lastEanRow = r;
  }
  for (let r = hdr + 1; r <= range.e.r; r++) {
    const name = map.name != null ? cellText(XL(r, map.name)) : '';
    const eanRaw = map.ean != null ? cellText(XL(r, map.ean)) : '';
    const ean = eanRaw.replace(/\D/g, '') || null;
    const qty = map.qty != null ? cellNumber(XL(r, map.qty)) : null;
    const noteCell = map.note != null ? XL(r, map.note) : null;
    const note = interpretNote(noteCell);
    if (r > lastEanRow && !ean) {
      // вільний текст під таблицею — умови доставки, палета, контакт
      const texts = [];
      for (let c = range.s.c; c <= range.e.c; c++) { const t = cellText(XL(r, c)); if (t) texts.push(t); }
      if (texts.length) conditions.push({ row: r + 1, text: texts.join(' ') });
      continue;
    }
    if ((qty != null && qty !== 0) || note.kind !== 'none') {
      if (!name && !ean) { junk.push({ row: r + 1, qty }); continue; }
      if (qty == null || qty === 0) { warnings.push(`Рядок ${r + 1}: є примітка «${note.raw}», але немає кількості.`); continue; }
      items.push({
        row: r + 1, name, ean, eanValid: ean ? gtinValid(ean) : null, qty,
        expiry: map.expiry != null ? isoDate(XL(r, map.expiry)?.v ?? null) : null,
        note, pack: packSize(name),
        qtyFormula: XL(r, map.qty)?.f || null,
      });
    }
  }
  junk.forEach((j) => warnings.push(`Рядок ${j.row}: число ${j.qty} без назви й EAN — схоже на випадковий запис, варто видалити.`));
  return { title, sheet: sheetName, items, conditions, warnings, columns: map };
}

// Мінімальні encode/decode адрес, щоб не залежати від XLSX.utils
function encode(r, c) {
  let s = '';
  let n = c + 1;
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s + (r + 1);
}
function decodeCell(a) {
  const m = a.match(/^([A-Z]+)(\d+)$/);
  let c = 0;
  for (const ch of m[1]) c = c * 26 + (ch.charCodeAt(0) - 64);
  return { r: parseInt(m[2], 10) - 1, c: c - 1 };
}
function decodeRange(ref) {
  const [a, b] = ref.split(':');
  return { s: decodeCell(a), e: decodeCell(b || a) };
}

// ---------- звірка ----------

export function matchByEan(order, pf) {
  const pairs = [];
  const oLeft = new Set(order.items.map((_, i) => i));
  const pLeft = new Set(pf.items.map((_, i) => i));
  const byEan = new Map();
  order.items.forEach((o, i) => { if (o.ean) (byEan.get(o.ean) || byEan.set(o.ean, { o: [], p: [] }).get(o.ean)).o.push(i); });
  pf.items.forEach((p, j) => { if (p.ean && byEan.has(p.ean)) byEan.get(p.ean).p.push(j); });
  for (const { o, p } of byEan.values()) {
    if (!p.length) continue;
    const os = [...o];
    const ps = [...p];
    const take = (oi, pj) => { pairs.push({ o: oi, p: pj, method: 'EAN' }); oLeft.delete(oi); pLeft.delete(pj); os.splice(os.indexOf(oi), 1); ps.splice(ps.indexOf(pj), 1); };
    // промо-рядок «за 1 грош» ↔ рядок проформи з ціною 0,01
    for (const oi of [...os]) {
      if (order.items[oi].note.kind !== 'promo1gr') continue;
      const pj = ps.find((j) => pf.items[j].price === 0.01);
      if (pj != null) take(oi, pj);
    }
    // далі — рядки з однаковою кількістю, потім решта по черзі
    for (const oi of [...os]) {
      const pj = ps.find((j) => pf.items[j].qty === order.items[oi].qty && !(pf.items[j].price === 0.01 && order.items[oi].note.kind !== 'promo1gr'));
      if (pj != null) take(oi, pj);
    }
    while (os.length && ps.length) {
      const oi = os[0];
      const pj = ps.find((j) => !(pf.items[j].price === 0.01 && order.items[oi].note.kind !== 'promo1gr')) ?? ps[0];
      take(oi, pj);
    }
  }
  return { pairs, oLeft: [...oLeft], pLeft: [...pLeft] };
}

export function matchByName(order, pf, oLeft, pLeft) {
  const pairs = [];
  const used = new Set();
  const oRest = [];
  for (const oi of oLeft) {
    const n = normName(order.items[oi].name);
    const pj = pLeft.find((j) => !used.has(j) && n && normName(pf.items[j].name) === n);
    if (pj != null) { pairs.push({ o: oi, p: pj, method: 'назва' }); used.add(pj); } else oRest.push(oi);
  }
  return { pairs, oLeft: oRest, pLeft: pLeft.filter((j) => !used.has(j)) };
}

// Кандидати для ШІ: схожість за спільними словами й числами (обʼєм, вага)
export function candidates(order, pf, oLeft, pLeft, k = 4) {
  const tok = (s) => new Set(normName(s).split(' ').filter((w) => w.length > 1 || /\d/.test(w)));
  return oLeft.map((oi) => {
    const a = tok(order.items[oi].name);
    const scored = pLeft.map((pj) => {
      const b = tok(pf.items[pj].name);
      let inter = 0;
      a.forEach((w) => { if (b.has(w)) inter += /\d/.test(w) ? 2 : 1; });
      return { pj, score: inter / Math.max(1, Math.min(a.size, b.size)) };
    }).sort((x, y) => y.score - x.score).slice(0, k);
    return { oi, cands: scored.filter((s) => s.score > 0).map((s) => s.pj) };
  });
}

const SEV = { error: 'помилка', warn: 'увага', info: 'інфо' };

export function comparePair(o, p, pfMeta, opts = {}) {
  const f = [];
  const add = (sev, type, text) => f.push({ sev, type, text });
  const md = measuresDiffer(o.name, p.name);
  if (md) add('error', 'назва', `EAN однаковий, але в назвах різна вага/обʼєм: ${md.a.join(', ')} у замовленні, ${md.b.join(', ')} у проформі. Перевірте EAN.`);
  const pd = packagingDiffer(o.name, p.name);
  if (pd) add('error', 'назва', `EAN однаковий, але в назвах різна упаковка: ${pd.a.join(', ')} у замовленні, ${pd.b.join(', ')} у проформі. Перевірте EAN.`);
  if (o.qty !== p.qty) {
    let hint = '';
    if (o.note.kind === 'discount' && Math.abs(p.qty - o.note.value) < 1e-9) hint = ' Кількість у проформі дорівнює знижці з примітки — схоже, знижку вписали в поле «Ilość».';
    add('error', 'кількість', `Кількість: у замовленні ${o.qty}, у проформі ${p.qty}.${hint}`);
  }
  const pack = o.pack || packSize(p.name);
  if (pack && p.qty % pack !== 0) add('warn', 'картон', `${p.qty} шт не ділиться на картон по ${pack} шт.`);
  if (p.price != null && p.value != null && Math.abs(p.qty * p.price - p.value) > 0.011 + 0.0005 * p.value) {
    add('error', 'арифметика', `У рядку проформи ${p.qty} × ${fmtNum(p.price)} ≠ ${fmtNum(p.value)}.`);
  }
  const n = o.note;
  if (p.price != null) {
    if (n.kind === 'price' && Math.abs(p.price - n.value) > 0.005) {
      add('error', 'ціна', `Ціна: у замовленні ${fmtNum(n.value)}, у проформі ${fmtNum(p.price)}.`);
    } else if (n.kind === 'promo1gr' && Math.abs(p.price - 0.01) > 0.001) {
      add('error', 'ціна', `Промо «${n.raw}»: у проформі ціна ${fmtNum(p.price)} замість 0,01.`);
    } else if (n.kind === 'discount') {
      if (p.discount != null) {
        const base = p.price / (1 - p.discount / 100);
        const expected = round2(base * (1 - n.value / 100));
        if (Math.abs(expected - p.price) > 0.011) {
          add('error', 'знижка', `Знижка: у замовленні −${fmtNum(n.value, 0)}%, у проформі −${fmtNum(p.discount)}% (ціна ${fmtNum(p.price)}; з −${fmtNum(n.value, 0)}% від ${fmtNum(base)} мало б бути ${fmtNum(expected)}).`);
        }
      } else {
        add('warn', 'знижка', `У замовленні знижка −${fmtNum(n.value, 0)}%, а в проформі немає колонки знижки — ціну ${fmtNum(p.price)} перевірити за прайсом.`);
      }
    } else if (n.kind === 'free' && p.price > 0.01) {
      add('error', 'ціна', `У замовленні «${n.raw}», у проформі ціна ${fmtNum(p.price)}.`);
    }
  }
  if (o.expiry && pfMeta.date) {
    const d = daysBetween(pfMeta.date, o.expiry);
    const limit = opts.shortExpiryDays ?? 90;
    if (d < limit) add('warn', 'термін', `Термін придатності партії ${o.expiry} — ${d} дн. від дати документа.`);
  }
  return f;
}

export function buildReport(order, pf, matching, llmInfo = {}, opts = {}) {
  const rows = [];
  for (const m of matching.pairs) {
    const o = order.items[m.o];
    const p = pf.items[m.p];
    const findings = comparePair(o, p, pf.meta, opts);
    if (m.nameCheck && m.nameCheck.same === 'ні') findings.unshift({ sev: 'error', type: 'назва', text: `EAN однаковий, але назви про різні товари: ${m.nameCheck.reason}. Перевірте EAN.` });
    else if (m.nameCheck && m.nameCheck.same === 'не впевнений') findings.unshift({ sev: 'warn', type: 'назва', text: `EAN однаковий, назви відрізняються, ШІ не впевнений: ${m.nameCheck.reason}.` });
    if (m.method === 'ШІ') findings.unshift({ sev: 'warn', type: 'зіставлення', text: `Пару без спільного EAN підібрав ШІ за назвою: ${m.reason}. Підтвердіть.` });
    rows.push({ o, p, method: m.method, reason: m.reason || null, nameCheck: m.nameCheck || null, findings });
  }
  for (const oi of matching.oLeft) {
    const o = order.items[oi];
    const text = o.note.kind === 'promo1gr'
      ? `Немає промо-рядка «${o.note.raw}»: ${o.qty} шт за 0,01.`
      : `Немає в проформі (замовлено ${o.qty}).`;
    rows.push({ o, p: null, method: null, findings: [{ sev: 'error', type: 'пропущено', text }] });
  }
  for (const pj of matching.pLeft) {
    const p = pf.items[pj];
    const gift = p.price === 0.01 ? ' Ціна 0,01 — можливо, подарунок; уточнити.' : '';
    rows.push({ o: null, p, method: null, findings: [{ sev: 'error', type: 'зайве', text: `Є в проформі (${p.qty} ${p.unit}), але немає в замовленні.${gift}` }] });
  }
  rows.sort((a, b) => (a.p ? a.p.lp : 1e6 + (a.o ? a.o.row : 0)) - (b.p ? b.p.lp : 1e6 + (b.o ? b.o.row : 0)));

  const doc = [];
  const t = pf.totals || {};
  if (t.net != null) {
    if (Math.abs(pf.meta.sumValues - t.net) > 0.011) doc.push({ sev: 'error', type: 'підсумок', text: `Сума рядків ${fmtNum(pf.meta.sumValues)} ≠ підсумку нетто ${fmtNum(t.net)}.` });
    for (const r of t.rates || []) {
      const s = round2(pf.items.filter((i) => i.vat === r.rate).reduce((a, i) => a + (i.value || 0), 0));
      if (Math.abs(s - r.net) > 0.011) doc.push({ sev: 'error', type: 'підсумок', text: `Ставка ${r.rate}%: сума рядків ${fmtNum(s)} ≠ ${fmtNum(r.net)} у таблиці підсумків.` });
      if (Math.abs(round2(r.net * r.rate / 100) - r.vat) > 0.011) doc.push({ sev: 'error', type: 'VAT', text: `Ставка ${r.rate}%: VAT ${fmtNum(r.vat)}, а ${fmtNum(r.net)} × ${r.rate}% = ${fmtNum(round2(r.net * r.rate / 100))}.` });
    }
    if (pf.meta.total != null && t.gross != null && Math.abs(t.gross - pf.meta.total) > 0.011) doc.push({ sev: 'error', type: 'підсумок', text: `Брутто ${fmtNum(t.gross)} ≠ «Razem do zapłaty» ${fmtNum(pf.meta.total)}.` });
  } else if (pf.meta.total != null && pf.items.every((i) => !i.vat) && Math.abs(pf.meta.sumValues - pf.meta.total) > 0.011) {
    doc.push({ sev: 'error', type: 'підсумок', text: `Сума рядків ${fmtNum(pf.meta.sumValues)} ≠ «Razem do zapłaty» ${fmtNum(pf.meta.total)}.` });
  }
  const noPrice = rows.filter((r) => r.o && r.p && r.o.note.kind === 'none').length;
  if (noPrice) doc.push({ sev: 'info', type: 'ціна', text: `${noPrice} поз. без ціни чи знижки в замовленні — ціну звірити ні з чим.` });
  order.warnings.forEach((w) => doc.push({ sev: 'warn', type: 'файл замовлення', text: w }));
  pf.warnings.forEach((w) => doc.push({ sev: 'warn', type: 'розбір PDF', text: w }));
  (llmInfo.conditions || []).forEach((c) => {
    if (c.status === 'немає в проформі') doc.push({ sev: 'warn', type: 'умова', text: `Умова із замовлення «${c.condition}» не відображена в проформі. ${c.comment || ''}`.trim() });
  });
  (llmInfo.notes || []).forEach((n) => doc.push({ sev: 'info', type: 'примітка', text: `Примітку «${n.raw}» ШІ прочитав як: ${n.explain}.` }));
  if (llmInfo.error) doc.push({ sev: 'warn', type: 'ШІ', text: llmInfo.error });

  const all = [...rows.flatMap((r) => r.findings), ...doc];
  const count = (sev) => all.filter((x) => x.sev === sev).length;
  return {
    rows, doc,
    summary: {
      orderLines: order.items.length, proformaLines: pf.items.length,
      matched: matching.pairs.length,
      byMethod: matching.pairs.reduce((acc, m) => { acc[m.method] = (acc[m.method] || 0) + 1; return acc; }, {}),
      errors: count('error'), warnings: count('warn'), infos: count('info'),
      manualChecks: order.items.length * 3 + pf.items.length + 1,
    },
    SEV,
  };
}
