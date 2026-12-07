"use strict";
// Розбір замовлень: лист клієнта → JSON із позиціями через локальну модель з OpenAI-сумісним API (Ollama, llama-server, LM Studio).
// Промпт і JSON-схема лежать в order_prompt.json — той самий файл використовує eval/quality_eval.py.

const DEFAULTS = {
  baseUrl: "http://127.0.0.1:11434/v1",
  model: "qwen3:4b-instruct-2507-q4_K_M",
  temperature: 0,    // витягуємо факти з листа, творчість не потрібна: найімовірніший токен щоразу
  maxTokens: 1000,   // 15 позицій — до ~800 токенів (модель інколи пише JSON з відступами); ліміт рятує від зациклення
  timeoutS: 90,
  noThink: false,
};
const UNITS = ["шт", "уп", "ящ", "пал", "кг", "л"];
const SETTINGS_KEY = "order-parser-settings";
// Контекст 4096 = ~810 токенів промпту з прикладом (prompt_tokens у відповіді Ollama) + до 1000 на відповідь + лист
// (≈ 2300 токенів; ліміт трохи менший — оцінка токенів наближена).
// Токени листа оцінюємо як символи / 2: у токенізаторі Qwen кирилиця дробиться дрібно — 10 тестових листів
// (1626 символів) дали 870 токенів, тобто 1.87 символу на токен.
const MAX_INPUT_TOKENS = 2000;
const CHARS_PER_TOKEN = 2;

const EXAMPLES = [
  { title: "Замовлення з датою й адресою",
    text: "Добрий день! На четвер 10.12 прошу:\n- вода Моршинська негазована 0,5 л — 12 упаковок\n- сік Sandora мультивітамін 0,95 л — 18 шт\n- чай Lipton лимон 0,5 л — 2 ящики\nДоставка: Житомир, вул. Велика Бердичівська 22, магазин «Сільпо Експрес». Дякую, Марина." },
  { title: "Лист польською",
    text: "Dzień dobry, prosimy o 2 palety napoju Kubuś marchew 0,3 l i 30 sztuk wody Żywiec Zdrój 5 l. Dostawa 17.12, Kraków, ul. Długa 5. Pozdrawiam, Piotr" },
  { title: "Не замовлення — питання про оплату",
    text: "Добрий день! Підкажіть, будь ласка, чи надійшла наша оплата за рахунком №318 від 28.11? Дякую." },
  { title: "Зміна позиції в листі",
    text: "Прошу привезти завтра 10 ящиків пива Чернігівське Світле 0,5 і 5 ящиків Чернігівське Біле. Хоча ні, Біле не треба — замість нього 3 ящики Бочкове. Кафе «Лелека»." },
];

const $ = (id) => document.getElementById(id);
let PROMPT = null;
let lastOrder = null;
let controller = null;

class AppError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}

// ---------- налаштування ----------
function loadSettings() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}"); } catch { saved = {}; }
  const cfg = { ...DEFAULTS, ...saved };
  $("baseUrl").value = cfg.baseUrl;
  $("model").value = cfg.model;
  $("temperature").value = cfg.temperature;
  $("maxTokens").value = cfg.maxTokens;
  $("timeoutS").value = cfg.timeoutS;
  $("noThink").checked = !!cfg.noThink;
}

function readSettings() {
  const num = (id, fallback) => {
    const v = Number($(id).value);
    return Number.isFinite(v) && $(id).value !== "" ? v : fallback;
  };
  return {
    baseUrl: $("baseUrl").value.trim() || DEFAULTS.baseUrl,
    model: $("model").value.trim() || DEFAULTS.model,
    temperature: num("temperature", DEFAULTS.temperature),
    maxTokens: Math.max(50, num("maxTokens", DEFAULTS.maxTokens)),
    timeoutS: Math.max(5, num("timeoutS", DEFAULTS.timeoutS)),
    noThink: $("noThink").checked,
  };
}

function saveSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(readSettings())); } catch { /* приватний режим тощо */ }
}

// ---------- статус ----------
function setStatus(kind, html) {
  const el = $("status");
  el.hidden = false;
  el.className = "status" + (kind ? " " + kind : "");
  el.innerHTML = html;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

function trimSlash(url) { return url.replace(/\/+$/, ""); }

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// ---------- запит до моделі ----------
async function* readLines(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop();
    yield* lines;
  }
  if (buffer) yield buffer;
}

async function requestOrder(email, cfg, onDelta, signal) {
  const body = {
    model: cfg.model,
    messages: [
      { role: "system", content: PROMPT.system },
      { role: "user", content: PROMPT.example_user },
      { role: "assistant", content: PROMPT.example_assistant },
      { role: "user", content: PROMPT.user_template.replace("{today}", today()).replace("{email}", email) },
    ],
    stream: true,
    stream_options: { include_usage: true },
    temperature: cfg.temperature,
    max_tokens: cfg.maxTokens,
    seed: 1,
    response_format: { type: "json_schema", json_schema: { name: "order", schema: PROMPT.schema } },
  };
  if (cfg.noThink) body.reasoning_effort = "none";

  const start = performance.now();
  let response;
  try {
    response = await fetch(`${trimSlash(cfg.baseUrl)}/chat/completions`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
    });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new AppError("connection", `Не вдалося зʼєднатися з сервером моделі за адресою ${cfg.baseUrl}. ` +
      "Перевірте, що Ollama запущена (значок у треї або команда «ollama serve») і адреса в налаштуваннях правильна.");
  }
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    if (response.status === 404) {
      throw new AppError("model", `Модель «${cfg.model}» не знайдена на сервері. Завантажте її командою: ollama pull ${cfg.model}`);
    }
    throw new AppError("http", `Сервер відповів помилкою ${response.status}: ${text.slice(0, 300)}`);
  }

  let first = null, raw = "", usage = null, finish = null;
  for await (const line of readLines(response)) {
    if (!line.startsWith("data: ")) continue;
    const payload = line.slice(6).trim();
    if (payload === "[DONE]") break;
    let chunk;
    try { chunk = JSON.parse(payload); } catch { continue; }
    if (chunk.error) throw new AppError("http", `Помилка сервера: ${chunk.error.message || JSON.stringify(chunk.error)}`);
    if (chunk.usage) usage = chunk.usage;
    const choice = chunk.choices && chunk.choices[0];
    if (!choice) continue;
    if (choice.finish_reason) finish = choice.finish_reason;
    const piece = choice.delta && choice.delta.content;
    if (piece) {
      if (first === null) first = performance.now();
      raw += piece;
      onDelta(raw);
    }
  }
  const end = performance.now();
  const tokens = usage ? usage.completion_tokens : null;
  return {
    raw, finish, tokens,
    ttft: first === null ? null : (first - start) / 1000,
    latency: (end - start) / 1000,
    tokensPerS: tokens > 1 && first !== null && end > first ? (tokens - 1) / ((end - first) / 1000) : null,
  };
}

// ---------- перевірка відповіді ----------
function validateOrder(raw, finish) {
  if (!raw.trim()) throw new AppError("invalid", "Модель повернула порожню відповідь.");
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    if (finish === "length") {
      throw new AppError("invalid", "Відповідь обірвалася на ліміті токенів, JSON неповний. Збільште «Макс. токенів відповіді» або скоротіть лист.");
    }
    throw new AppError("invalid", `Модель повернула некоректний JSON (${error.message}).`);
  }
  const problems = [];
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new AppError("invalid", "Модель повернула некоректну відповідь: очікувався JSON-обʼєкт.");
  }
  if (typeof data.is_order !== "boolean") problems.push("немає поля is_order");
  if (!Array.isArray(data.items)) problems.push("немає списку позицій items");
  else data.items.forEach((it, i) => {
    if (!it || typeof it.product !== "string" || !it.product.trim()) problems.push(`позиція ${i + 1} без назви товару`);
    if (!it || typeof it.quantity !== "number" || !(it.quantity > 0)) problems.push(`у позиції ${i + 1} кількість не є додатним числом`);
    if (!it || !UNITS.includes(it.unit)) problems.push(`у позиції ${i + 1} невідома одиниця «${it && it.unit}»`);
  });
  if (data.delivery_date != null && !/^\d{4}-\d{2}-\d{2}$/.test(String(data.delivery_date))) {
    problems.push(`дата «${data.delivery_date}» не у форматі РРРР-ММ-ДД`);
  }
  if (problems.length) throw new AppError("invalid", "Модель повернула некоректну відповідь: " + problems.join("; ") + ".");
  return data;
}

// ---------- вивід ----------
// Модель інколи бере дату оплати чи рахунку за дату доставки («По рахунку №452 від 01.12 оплатимо 09.12…»).
// Якщо дата доставки трапляється в листі лише в тих частинах речення, де йдеться про оплату чи рахунок
// і немає слів про доставку, — це не дата доставки. Та сама перевірка є в eval/quality_eval.py (check_payment_date).
const PAYMENT_WORDS = /оплат|сплат|сплач|оплач|рахун|платіж|płat|zapłac|faktur|invoice|pay|сч[её]т/iu;
const DELIVERY_WORDS = /достав|привез|привіз|постав|відвант|dostaw|deliver|ship|доставк/iu;
const CLAUSE_END = /[.!?;](?:\s|$)|,\s|\n/g;
function dateForms(iso) {
  const [, m, d] = iso.split("-");
  const di = String(Number(d)), mi = String(Number(m));
  return [...new Set([`${d}.${m}`, `${di}.${m}`, `${d}.${mi}`, `${di}.${mi}`, `${d}/${m}`, `${di}/${mi}`, iso])];
}
function clauseAround(text, start, end) {
  const before = text.slice(Math.max(0, start - 60), start);
  let cut = 0;
  for (const m of before.matchAll(CLAUSE_END)) cut = m.index + m[0].length;
  const after = text.slice(end, end + 40);
  const stop = after.search(/[.!?;](?:\s|$)|,\s|\n/);
  return before.slice(cut) + (stop >= 0 ? after.slice(0, stop) : after);
}
function checkPaymentDate(order, letter) {
  const date = order.delivery_date;
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const clauses = [];
  for (const form of dateForms(date)) {
    const re = new RegExp(`(?<![\\d.])${form.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}(?!\\d)`, "g");
    for (const m of letter.matchAll(re)) clauses.push(clauseAround(letter, m.index, m.index + m[0].length));
  }
  if (clauses.length && clauses.every((c) => PAYMENT_WORDS.test(c) && !DELIVERY_WORDS.test(c))) {
    order.delivery_date = null;
    return `Дата ${date} у листі стосується оплати чи рахунку, тому дату доставки не заповнено — уточніть її в клієнта.`;
  }
  return null;
}
// Модель іноді спотворює назви («Спрейт» замість «спрайт», «Пів пива»). Позначаємо назви, у яких є слова,
// яких немає в листі. Закінчення можуть відрізнятися (лист «воду», назва «вода»), тож порівнюємо початок слова.
function normalizeText(text) {
  return String(text || "").toLowerCase().replace(/[ʼ’`']/g, "'").replace(/\s+/g, " ");
}
function wordsMissingInLetter(product, letter) {
  const text = normalizeText(letter);
  return normalizeText(product).split(/[^\p{L}\p{N}']+/u)
    .filter((w) => w.length >= 3 && /\p{L}/u.test(w))
    .filter((w) => !text.includes(w.slice(0, w.length <= 3 ? 2 : w.length <= 5 ? w.length - 1 : w.length - 2)));
}
function renderOrder(order, letter) {
  $("customer").textContent = order.customer || "—";
  $("deliveryDate").textContent = order.delivery_date || "—";
  $("deliveryAddress").textContent = order.delivery_address || "—";
  $("notes").textContent = order.notes || "—";
  const tbody = $("items");
  tbody.replaceChildren();
  if (!order.items.length) {
    const tr = document.createElement("tr");
    tr.innerHTML = '<td colspan="4" class="empty">Позицій немає</td>';
    tbody.append(tr);
  }
  let suspicious = 0;
  order.items.forEach((it, i) => {
    const tr = document.createElement("tr");
    for (const value of [i + 1, it.product, String(it.quantity).replace(".", ","), it.unit]) {
      const td = document.createElement("td");
      td.textContent = value;
      tr.append(td);
    }
    const missing = wordsMissingInLetter(it.product, letter);
    if (missing.length) {
      suspicious += 1;
      tr.className = "check";
      tr.children[1].textContent = "⚠ " + it.product;
      tr.title = `У листі немає слів: ${missing.join(", ")}. Перевірте назву.`;
    }
    tbody.append(tr);
  });
  $("checkNote").hidden = !suspicious;
  $("result").hidden = false;
}

function csvCell(value) {
  const s = value == null ? "" : String(value);
  return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function downloadCsv() {
  if (!lastOrder) return;
  const rows = [["№", "Товар", "Кількість", "Одиниця", "Клієнт", "Дата доставки", "Адреса доставки"]];
  lastOrder.items.forEach((it, i) => rows.push([i + 1, it.product, String(it.quantity).replace(".", ","), it.unit,
    lastOrder.customer, lastOrder.delivery_date, lastOrder.delivery_address]));
  const csv = "﻿" + rows.map((r) => r.map(csvCell).join(";")).join("\r\n");  // BOM і «;» — щоб Excel відкрив кирилицю
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = `zamovlennya_${lastOrder.delivery_date || today()}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- основний сценарій ----------
async function run(event) {
  event.preventDefault();
  $("result").hidden = true;   // попередній результат не має лишатися поруч із новою помилкою
  $("rawBox").hidden = true;
  const email = $("email").value.trim();
  if (!email) {
    setStatus("error", "Вставте текст листа клієнта.");
    return;
  }
  const approxTokens = Math.ceil(email.length / CHARS_PER_TOKEN);
  if (approxTokens > MAX_INPUT_TOKENS) {
    setStatus("error", `Лист задовгий: приблизно ${approxTokens} токенів, а вміщується до ${MAX_INPUT_TOKENS}. ` +
      "Інакше модель отримала б лише його частину. Вставте лише ту частину, де замовлення.");
    return;
  }
  if (!PROMPT) {
    setStatus("error", "Не завантажено order_prompt.json. Відкрийте сторінку через локальний вебсервер (див. README.md).");
    return;
  }

  const cfg = readSettings();
  saveSettings();
  $("rawBox").hidden = false;
  $("rawBox").open = true;
  $("raw").textContent = "";
  $("run").disabled = true;
  $("stop").disabled = false;
  lastOrder = null;

  controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, cfg.timeoutS * 1000);
  const started = performance.now();
  let received = 0;
  const tick = setInterval(() => {
    const s = ((performance.now() - started) / 1000).toFixed(1);
    setStatus("", `<span class="spinner"></span>Модель «${escapeHtml(cfg.model)}» розбирає лист… ${s} с` +
      (received ? `, отримано ${received} символів` : ", очікуємо першого токена"));
  }, 100);

  try {
    const result = await requestOrder(email, cfg, (raw) => {
      received = raw.length;
      $("raw").textContent = raw;
    }, controller.signal);
    clearInterval(tick);
    const order = validateOrder(result.raw, result.finish);
    const dateNote = checkPaymentDate(order, email);
    lastOrder = order;
    renderOrder(order, email);
    $("rawBox").open = false;
    const stats = `${result.latency.toFixed(1)} с · TTFT ${result.ttft != null ? result.ttft.toFixed(2) : "—"} с` +
      (result.tokens ? ` · ${result.tokens} токенів` : "") +
      (result.tokensPerS ? ` · ${result.tokensPerS.toFixed(0)} tokens/s` : "");
    if (!order.is_order) {
      setStatus("warn", `Модель вважає, що це не замовлення: у листі немає товарів для доставки. <span class="hint">${stats}</span>`);
    } else if (!order.items.length) {
      setStatus("warn", `Схоже на замовлення, але позицій модель не знайшла — перевірте лист вручну. <span class="hint">${stats}</span>`);
    } else if (dateNote) {
      setStatus("warn", `Готово: позицій — ${order.items.length}. ${escapeHtml(dateNote)} <span class="hint">${stats}</span>`);
    } else {
      setStatus("ok", `Готово: позицій — ${order.items.length}. <span class="hint">${stats}</span>`);
    }
  } catch (error) {
    clearInterval(tick);
    if (error.name === "AbortError") {
      setStatus("error", timedOut
        ? `Модель не відповіла за ${cfg.timeoutS} с (таймаут). Можливо, вона ще завантажується в памʼять або компʼютер перевантажений — спробуйте ще раз чи збільште таймаут.`
        : "Зупинено користувачем.");
    } else if (error instanceof AppError) {
      setStatus("error", escapeHtml(error.message));
    } else {
      setStatus("error", "Неочікувана помилка: " + escapeHtml(error.message || String(error)));
    }
  } finally {
    clearTimeout(timer);
    clearInterval(tick);
    $("run").disabled = false;
    $("stop").disabled = true;
    controller = null;
  }
}

async function refreshModels() {
  const cfg = readSettings();
  try {
    const response = await fetch(`${trimSlash(cfg.baseUrl)}/models`, { signal: AbortSignal.timeout(3000) });
    if (!response.ok) throw new Error(String(response.status));
    const data = await response.json();
    const names = (data.data || []).map((m) => m.id);
    $("modelList").replaceChildren(...names.map((n) => new Option(n)));
    if (names.length && !names.includes(cfg.model)) {
      setStatus("warn", `На сервері немає моделі «${escapeHtml(cfg.model)}». Доступні: ${names.map(escapeHtml).join(", ")}.`);
    }
  } catch {
    setStatus("warn", `Сервер моделі за адресою ${escapeHtml(cfg.baseUrl)} не відповідає. Запустіть Ollama — сторінку перезавантажувати не обовʼязково.`);
  }
}

function updateCounter() {
  const n = $("email").value.length;
  $("counter").textContent = n ? `${n} символів, ≈ ${Math.ceil(n / CHARS_PER_TOKEN)} токенів` : "";
}

async function init() {
  loadSettings();
  for (const [i, ex] of EXAMPLES.entries()) $("examples").append(new Option(ex.title, String(i)));
  $("examples").addEventListener("change", () => {
    const ex = EXAMPLES[Number($("examples").value)];
    if (ex) { $("email").value = ex.text; updateCounter(); }
    $("examples").value = "";
  });
  $("email").addEventListener("input", updateCounter);
  $("email").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) $("form").requestSubmit(); });
  $("form").addEventListener("submit", run);
  $("stop").addEventListener("click", () => controller && controller.abort());
  $("csv").addEventListener("click", downloadCsv);
  $("copy").addEventListener("click", async () => {
    if (!lastOrder) return;
    try { await navigator.clipboard.writeText(JSON.stringify(lastOrder, null, 2)); setStatus("ok", "JSON скопійовано."); }
    catch { setStatus("error", "Не вдалося скопіювати — браузер заборонив доступ до буфера обміну."); }
  });
  for (const id of ["baseUrl", "model", "temperature", "maxTokens", "timeoutS", "noThink"]) $(id).addEventListener("change", saveSettings);
  $("baseUrl").addEventListener("change", refreshModels);
  $("resetSettings").addEventListener("click", () => {
    try { localStorage.removeItem(SETTINGS_KEY); } catch {}
    loadSettings();
    refreshModels();
  });
  try {
    const response = await fetch("order_prompt.json", { cache: "no-store" });
    if (!response.ok) throw new Error(String(response.status));
    PROMPT = await response.json();
  } catch {
    setStatus("error", "Не вдалося завантажити order_prompt.json. Сторінку треба відкривати через локальний вебсервер (див. README.md), а не подвійним кліком.");
    return;
  }
  refreshModels();
}

init();
