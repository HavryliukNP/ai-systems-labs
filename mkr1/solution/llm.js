// Звернення до локальної моделі через OpenAI-сумісний API (Ollama, llama-server, LM Studio).
// Модель робить лише те, чого не можна надійно зробити правилами: порівнює назви товарів
// (зокрема польську з англійською), підбирає пару для позицій без EAN і читає вільний текст умов.
// Числа модель не рахує і не змінює — їх звіряє core.js.

import { normName, measures, measuresDiffer, packagingDiffer, coreName } from './core.js';

export { measures };

export const DEFAULTS = {
  baseUrl: 'http://127.0.0.1:11434/v1',
  model: 'qwen3:4b-instruct-2507-q4_K_M',
  timeoutMs: 240000,
};

const SAME = ['так', 'ні', 'не впевнений'];

async function chatJSON(cfg, { system, user, examples = [], schemaName, schema, maxTokens }) {
  const t0 = performance.now();
  const messages = [{ role: 'system', content: system }];
  for (const ex of examples) messages.push({ role: 'user', content: ex.user }, { role: 'assistant', content: ex.assistant });
  messages.push({ role: 'user', content: user });
  const body = {
    model: cfg.model,
    messages,
    temperature: 0,
    seed: 1,
    max_tokens: maxTokens,
    response_format: { type: 'json_schema', json_schema: { name: schemaName, strict: true, schema } },
  };
  let resp;
  try {
    resp = await fetch(`${cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(cfg.timeoutMs || DEFAULTS.timeoutMs),
    });
  } catch (e) {
    if (e.name === 'TimeoutError') throw new Error(`Модель не відповіла за ${Math.round((cfg.timeoutMs || DEFAULTS.timeoutMs) / 1000)} с.`);
    throw new Error(`Не вдалося зʼєднатися з сервером моделі (${cfg.baseUrl}). Чи запущена Ollama?`);
  }
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    if (resp.status === 404 && /model/i.test(txt)) throw new Error(`Модель ${cfg.model} не знайдена. Завантажте її: ollama pull ${cfg.model}`);
    throw new Error(`Сервер моделі повернув ${resp.status}: ${txt.slice(0, 200)}`);
  }
  const json = await resp.json();
  const choice = json.choices && json.choices[0];
  const content = choice && choice.message && choice.message.content;
  if (!content) throw new Error('Модель повернула порожню відповідь.');
  if (choice.finish_reason === 'length') throw new Error('Відповідь моделі обірвалася на ліміті токенів.');
  let data;
  try { data = JSON.parse(content); } catch { throw new Error('Модель повернула некоректний JSON.'); }
  return { data, usage: json.usage || {}, ms: Math.round(performance.now() - t0) };
}

// ---------- 1. Чи це той самий товар? ----------

const NAMES_SYSTEM = `Ти допомагаєш звіряти документи оптового дистрибʼютора напоїв і продуктів.
Тобі дають перелік назв товарів (польською або англійською). Для кожної назви окремо опиши товар англійською: тип товару і смак чи сорт, 1–4 слова, малими літерами (наприклад "chips bacon", "kvass bread honey", "beer dark", "water sparkling", "condensed milk skimmed").
Кожну назву описуй лише за нею самою, не зважаючи на сусідні рядки переліку.
Бренд, обʼєм, вагу, упаковку (PET, BB, PUSZKA, SŁOIK), кількість у картоні "(12 SZT)" і літеру "K" не пиши.
Перекладай кожне слово, що означає смак чи сорт, наприклад: JABŁKOWY = apple, GRUSZKOWY = pear, CYTRYNOWY = lemon, CEBULA = onion, ZIOŁA = herbs, ŚMIETANA = sour cream, BEKON = bacon, ŁOSOŚ = salmon, JASNE = light, CIEMNE = dark, MIODOWY = honey, GAZOWANY = sparkling, NIEGAZOWANY = still, ODTŁUSZCZONE = skimmed, GOTOWANE = boiled. Слово, якого не знаєш, залиш як є.
Відповідай компактним JSON в один рядок, без відступів.`;

// Приклад для моделі (few-shot). Бренди вигадані — таких товарів немає серед реальних перевірок.
const NAMES_EXAMPLE = {
  user: 'Назви:\n1. Zorya bread kvass 0,5L can\n2. CHIPSY ZIEMNIACZANE KROKUS 140g O SMAKU ZIELONEJ CEBULKI (21 SZT)\n3. PIWO TARASOWSKIE JASNE 0,5L BB\n4. Zorya still water 1,5L PET\n5. KWAS CHLEBOWY ZORYA 0,5L PUSZKA K (24 SZT)\n6. WODA ZORYA GAZOWANA 1,5L PET K (6 SZT)',
  assistant: '{"results":[{"id":1,"desc":"kvass bread"},{"id":2,"desc":"chips green onion"},{"id":3,"desc":"beer light"},{"id":4,"desc":"water still"},{"id":5,"desc":"kvass bread"},{"id":6,"desc":"water sparkling"}]}',
};

const NAMES_SCHEMA = {
  type: 'object',
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'integer' }, desc: { type: 'string' } },
        required: ['id', 'desc'],
        additionalProperties: false,
      },
    },
  },
  required: ['results'],
  additionalProperties: false,
};

// Порівняння описів, які дала модель: модель лише перекладає й нормалізує, рішення ухвалює код.
// Той самий товар — якщо слова одного опису містяться в іншому (інше слово з одного боку — це лише
// уточнення, якого немає в другій назві). Різні — якщо в кожного опису є слова, яких немає в іншому.
// Загальні слова (тип товару) не розрізняють товари одного бренду — порівнюємо лише смак чи сорт
const GENERIC = new Set(['flavor', 'flavour', 'flavoured', 'flavored', 'taste', 'with', 'and', 'of', 'the', 'in', 'potato', 'drink', 'product', 'mineral',
  'chips', 'chip', 'crisps', 'snack', 'snacks', 'fish', 'coffee', '3in1', 'beer', 'kvass', 'bread', 'water', 'lemonade', 'milk', 'condensed', 'energy', 'juice', 'soft']);
const stem = (w) => w.replace(/(ies)$/, 'y').replace(/(ed|ing|es|s)$/, '').replace(/y$/, '');
function words(desc) {
  return new Set(String(desc || '').toLowerCase().replace(/3\s*-?\s*in\s*-?\s*1/g, ' ').replace(/[^a-z\s]/g, ' ').split(/\s+/).filter((w) => w && !GENERIC.has(w)).map(stem).filter((w) => w && !GENERIC.has(w)));
}
export function compareDescriptions(left, right) {
  const a = words(left);
  const b = words(right);
  if (!a.size && !b.size) return { same: 'так', reason: `«${left}» = «${right}»` };
  if (!a.size || !b.size) return { same: 'не впевнений', reason: `у описі «${a.size ? right : left}» немає смаку чи сорту` };
  const onlyA = [...a].filter((w) => !b.has(w));
  const onlyB = [...b].filter((w) => !a.has(w));
  if (onlyA.length && onlyB.length) return { same: 'ні', reason: `«${left}» ≠ «${right}»` };
  return { same: 'так', reason: `«${left}» = «${right}»` };
}

export async function checkNames(cfg, pairs) {
  if (!pairs.length) return { results: [], calls: 0, ms: 0, tokens: 0 };
  // Кожну назву модель описує окремо (у переліку, а не парами): якщо показати пару поруч,
  // мала модель часто переписує опис першої назви в другу.
  // Порядок — за хешем назви, щоб схожі назви не стояли поруч і не «підказували» одна одній переклад.
  const hash = (t) => { let h = 2166136261; for (const ch of t) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; } return h; };
  const names = [...new Set(pairs.flatMap((p) => [p.order, p.proforma]))].sort((a, b) => hash(a) - hash(b));
  const ask = (list) => chatJSON(cfg, { system: NAMES_SYSTEM, user: 'Назви:\n' + list.map((n, i) => `${i + 1}. ${n}`).join('\n'), examples: [NAMES_EXAMPLE], schemaName: 'names', schema: NAMES_SCHEMA, maxTokens: 80 + 22 * list.length });
  const r = await ask(names);
  const desc = new Map((r.data.results || []).map((x) => [x.id, x.desc]));
  // Буває, що модель пропускає рядок, — дописуємо пропущені окремим запитом
  const missing = names.filter((_, i) => !desc.get(i + 1));
  let calls = 1; let ms = r.ms; let tokens = (r.usage.prompt_tokens || 0) + (r.usage.completion_tokens || 0);
  if (missing.length) {
    const r2 = await ask(missing);
    calls++; ms += r2.ms; tokens += (r2.usage.prompt_tokens || 0) + (r2.usage.completion_tokens || 0);
    (r2.data.results || []).forEach((x) => { if (missing[x.id - 1] && x.desc) desc.set(names.indexOf(missing[x.id - 1]) + 1, x.desc); });
  }
  const results = pairs.map((p) => {
    const left = desc.get(names.indexOf(p.order) + 1);
    const right = desc.get(names.indexOf(p.proforma) + 1);
    const x = left != null && right != null ? compareDescriptions(left, right) : { same: 'не впевнений', reason: 'модель не дала опису' };
    return { ...p, same: x.same, reason: x.reason, left, right };
  });
  return { results, calls, ms, tokens };
}

// Правила спершу, модель — лише для пар, які правила не розвʼязали (так само, як у pipeline + core)
export async function nameVerdicts(cfg, pairs) {
  const out = [];
  const toLlm = [];
  for (const p of pairs) {
    const md = measuresDiffer(p.order, p.proforma);
    const pd = packagingDiffer(p.order, p.proforma);
    if (md) out.push({ ...p, same: 'ні', reason: `вага/обʼєм різні: ${md.a.join(', ')} ≠ ${md.b.join(', ')}`, by: 'правило' });
    else if (pd) out.push({ ...p, same: 'ні', reason: `упаковка різна: ${pd.a.join(', ')} ≠ ${pd.b.join(', ')}`, by: 'правило' });
    else if (coreName(p.order) === coreName(p.proforma)) out.push({ ...p, same: 'так', reason: 'різниця лише в кількості в картоні чи позначці K', by: 'правило' });
    else toLlm.push(p);
  }
  let calls = 0; let ms = 0; let tokens = 0;
  if (toLlm.length) {
    const r = await checkNames(cfg, toLlm);
    r.results.forEach((x) => out.push({ ...x, by: 'ШІ' }));
    calls = r.calls; ms = r.ms; tokens = r.tokens;
  }
  out.sort((a, b) => a.id - b.id);
  return { results: out, calls, ms, tokens };
}

// ---------- 2. Пара для позицій, які не зійшлися ні за EAN, ні за назвою ----------

const MATCH_SYSTEM = `Ти звіряєш замовлення клієнта з проформою оптового дистрибʼютора напоїв і продуктів.
Є позиції замовлення, для яких не знайшлося пари в проформі ні за EAN, ні за точною назвою, і для кожної — кілька кандидатів із проформи.
Для кожної позиції замовлення вибери кандидата, який є ТИМ САМИМ товаром (той самий бренд, смак, обʼєм чи вага, упаковка), або null, якщо такого немає.
Не вибирай схожий, але інший товар: інший смак, обʼєм чи упаковка — це null. Кількість і ціну не враховуй: розбіжності в них перевіряють окремо.
reason — до 10 слів українською, чому.
Відповідай компактним JSON в один рядок, без відступів.`;

const MATCH_SCHEMA = {
  type: 'object',
  properties: {
    matches: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          order_id: { type: 'integer' },
          proforma_id: { anyOf: [{ type: 'integer' }, { type: 'null' }] },
          reason: { type: 'string' },
        },
        required: ['order_id', 'proforma_id', 'reason'],
        additionalProperties: false,
      },
    },
  },
  required: ['matches'],
  additionalProperties: false,
};

// items: [{oi, name, cands:[{pj, name}]}]
export async function matchLeftovers(cfg, items) {
  const withCands = items.filter((x) => x.cands.length);
  if (!withCands.length) return { matches: [], calls: 0, ms: 0, tokens: 0 };
  const user = withCands.map((x) => `Позиція замовлення ${x.oi}: ${x.name}\n` + x.cands.map((c) => `  кандидат ${c.pj}: ${c.name}`).join('\n')).join('\n\n');
  const r = await chatJSON(cfg, { system: MATCH_SYSTEM, user, schemaName: 'matches', schema: MATCH_SCHEMA, maxTokens: 100 + 80 * withCands.length });
  const matches = [];
  const usedP = new Set();
  for (const m of r.data.matches || []) {
    const it = withCands.find((x) => x.oi === m.order_id);
    if (!it || m.proforma_id == null) continue;
    const cand = it.cands.find((c) => c.pj === m.proforma_id); // модель може обрати лише з кандидатів
    if (!cand || usedP.has(cand.pj)) continue;
    const a = measures(it.name);
    const b = measures(cand.name);
    if (a.length && b.length && a.join() !== b.join()) continue;
    usedP.add(cand.pj);
    matches.push({ o: it.oi, p: cand.pj, method: 'ШІ', reason: m.reason });
  }
  return { matches, calls: 1, ms: r.ms, tokens: (r.usage.prompt_tokens || 0) + (r.usage.completion_tokens || 0) };
}

// ---------- 3. Умови під таблицею замовлення ----------

const COND_SYSTEM = `Ти перевіряєш, чи умови із замовлення клієнта відображені в проформі.
Умови — рядки тексту під таблицею замовлення (польською або російською): палета, години роботи магазину, контакт, адреса доставки тощо.
Примітки проформи — текст, який стоїть у проформі після підсумків (адреса доставки, години, телефони, прохання клієнта).
Для кожної умови вибери status:
- "є в проформі" — у примітках є те саме (години можуть бути записані інакше: «od 11.00» і «11:00-18:00» — це те саме; телефон може бути з дефісами);
- "немає в проформі" — у примітках цього немає;
- "не стосується проформи" — умова лише для складу чи водія і в проформі бути не мусить.
evidence — коротка точна цитата (до 8 слів) з приміток проформи, що підтверджує, або порожній рядок.
comment — до 15 слів українською: що зробити, якщо умови немає (наприклад, якщо палета платна — додати рядок у проформу); якщо є — порожній рядок.
Відповідай компактним JSON в один рядок, без відступів.`;

const COND_SCHEMA = {
  type: 'object',
  properties: {
    conditions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          status: { type: 'string', enum: ['є в проформі', 'немає в проформі', 'не стосується проформи'] },
          evidence: { type: 'string' },
          comment: { type: 'string' },
        },
        required: ['id', 'status', 'evidence', 'comment'],
        additionalProperties: false,
      },
    },
  },
  required: ['conditions'],
  additionalProperties: false,
};

const squash = (s) => normName(s).replace(/\s+/g, '');

export async function checkConditions(cfg, conditions, remarks) {
  if (!conditions.length) return { conditions: [], calls: 0, ms: 0, tokens: 0 };
  const user = `Умови із замовлення:\n${conditions.map((c, i) => `${i + 1}. ${c.text}`).join('\n')}\n\nПримітки проформи:\n${remarks || '(порожньо)'}`;
  const r = await chatJSON(cfg, { system: COND_SYSTEM, user, schemaName: 'conditions', schema: COND_SCHEMA, maxTokens: 100 + 110 * conditions.length });
  const byId = new Map((r.data.conditions || []).map((x) => [x.id, x]));
  const out = conditions.map((c, i) => {
    const x = byId.get(i + 1) || { status: 'немає в проформі', evidence: '', comment: 'модель не дала відповіді' };
    // Цитата має справді бути в примітках, інакше не довіряємо статусу «є»
    if (x.status === 'є в проформі' && (!x.evidence || !squash(remarks).includes(squash(x.evidence)))) {
      return { condition: c.text, status: 'немає в проформі', evidence: '', comment: `модель послалася на текст, якого в примітках немає («${x.evidence}»), — перевірте вручну` };
    }
    return { condition: c.text, status: x.status, evidence: x.evidence, comment: x.comment };
  });
  return { conditions: out, calls: 1, ms: r.ms, tokens: (r.usage.prompt_tokens || 0) + (r.usage.completion_tokens || 0) };
}

// Перелік моделей на сервері — для перевірки з'єднання
export async function listModels(cfg) {
  const resp = await fetch(`${cfg.baseUrl.replace(/\/+$/, '')}/models`, { signal: AbortSignal.timeout(4000) });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const j = await resp.json();
  return (j.data || []).map((m) => m.id);
}
