"""Перевірка якості моделі на 10 листах із cases.json — з тим самим промптом і схемою, що й у застосунку.

Встановлення:  pip install openai
Запуск:        python quality_eval.py --model qwen3:4b-instruct-2507-q4_K_M --label before
Перевірка дати оплати, як у застосунку:  --date-check

Для кожного листа зберігає відповідь моделі й порівнює її з очікуваною: чи правильно визначено,
що це замовлення, і чи збігаються позиції (товар, кількість, одиниця). Результати — у quality_<label>.json і .md.
"""

import argparse
import json
import os
import re
import time
from datetime import date

from openai import OpenAI

HERE = os.path.dirname(os.path.abspath(__file__))
CASES = json.load(open(os.path.join(HERE, "cases.json"), encoding="utf-8"))


def parse_args():
    p = argparse.ArgumentParser(description="Якість розбору замовлень на фіксованому наборі листів")
    p.add_argument("--base-url", default="http://127.0.0.1:11434/v1")
    p.add_argument("--model", required=True)
    p.add_argument("--label", default="run")
    p.add_argument("--max-tokens", type=int, default=800)
    p.add_argument("--today", default="2026-12-07", help="дата «сьогодні» в промпті, щоб результати повторювались")
    p.add_argument("--reasoning-effort", choices=["none", "low", "medium", "high"])
    p.add_argument("--prompt", default=os.path.join(HERE, "..", "order_prompt.json"),
                   help="файл із промптом, прикладом і схемою (за замовчуванням той, що й у застосунку)")
    p.add_argument("--date-check", action="store_true",
                   help="застосувати до відповіді ту саму перевірку дати оплати, що й застосунок (app.js, checkPaymentDate)")
    p.add_argument("--out-dir", default=".")
    return p.parse_args()


def messages_for(prompt, email, today):
    return [
        {"role": "system", "content": prompt["system"]},
        {"role": "user", "content": prompt["example_user"]},
        {"role": "assistant", "content": prompt["example_assistant"]},
        {"role": "user", "content": prompt["user_template"].format(today=today, email=email)},
    ]


def norm(text):
    return re.sub(r"\s+", " ", (text or "").lower().replace("ʼ", "'")).strip()


# Та сама перевірка, що й checkPaymentDate в app.js. Модель інколи бере дату оплати чи рахунку за дату доставки
# (лист №8). Якщо дата доставки трапляється в листі лише в тих частинах речення, де йдеться про оплату чи рахунок
# і немає слів про доставку, — це не дата доставки.
PAYMENT_WORDS = re.compile(r"оплат|сплат|сплач|оплач|рахун|платіж|płat|zapłac|faktur|invoice|pay|сч[её]т", re.I)
DELIVERY_WORDS = re.compile(r"достав|привез|привіз|постав|відвант|dostaw|deliver|ship|доставк", re.I)
CLAUSE_END = re.compile(r"[.!?;](?:\s|$)|,\s|\n")


def date_forms(iso):
    y, m, d = iso.split("-")
    return {f"{d}.{m}", f"{int(d)}.{m}", f"{d}.{int(m)}", f"{int(d)}.{int(m)}", f"{d}/{m}", f"{int(d)}/{int(m)}", iso}


def clause_around(text, start, end):
    """Частина речення навколо [start, end): від попередньої межі («. », «, », «;», новий рядок) до наступної."""
    before = text[max(0, start - 60):start]
    cut = [m.end() for m in CLAUSE_END.finditer(before)]
    left = before[cut[-1]:] if cut else before
    after = text[end:end + 40]
    m = CLAUSE_END.search(after)
    right = after[:m.start()] if m else after
    return left + right


def check_payment_date(order, letter):
    """Прибирає дату доставки, якщо в листі вона стосується лише оплати чи рахунку. Повертає пояснення або None."""
    date = order.get("delivery_date")
    if not isinstance(date, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", date):
        return None
    clauses = []
    for form in date_forms(date):
        for m in re.finditer(r"(?<![\d.])" + re.escape(form) + r"(?!\d)", letter):
            clauses.append(clause_around(letter, m.start(), m.end()))
    if clauses and all(PAYMENT_WORDS.search(c) and not DELIVERY_WORDS.search(c) for c in clauses):
        order["delivery_date"] = None
        return f"дата {date} у листі стосується оплати чи рахунку — дату доставки не заповнено"
    return None


def score(expected, got):
    """Повертає (пройдено, пояснення).

    Перевіряє: чи правильно визначено, що це замовлення; кожну очікувану позицію (товар за ключовим словом,
    кількість, одиниця); зайві позиції; дату доставки — і коли вона є в листі, і коли її там немає (тоді має бути null).
    Точність самих назв товарів (зайві слова, переклад) скрипт не оцінює — її я перевіряв, читаючи відповіді.
    """
    problems = []
    if got.get("is_order") != expected["is_order"]:
        problems.append(f"is_order={got.get('is_order')}, очікувалось {expected['is_order']}")
    items = list(got.get("items") or [])
    unmatched = list(items)
    for exp in expected["items"]:
        match = next((it for it in unmatched
                      if any(k in norm(it.get("product")) for k in exp["key"])
                      and float(it.get("quantity", -1)) == float(exp["quantity"])
                      and it.get("unit") == exp["unit"]), None)
        if match is None:
            near = next((it for it in items if any(k in norm(it.get("product")) for k in exp["key"])), None)
            problems.append(f"немає {exp['key'][0]} {exp['quantity']} {exp['unit']}"
                            + (f" (є: {near.get('quantity')} {near.get('unit')})" if near else ""))
        else:
            unmatched.remove(match)
    for extra in unmatched:
        problems.append(f"зайва позиція: {extra.get('product')} {extra.get('quantity')} {extra.get('unit')}")
    if got.get("delivery_date") != expected.get("delivery_date"):
        problems.append(f"дата доставки {got.get('delivery_date')}, очікувалась {expected.get('delivery_date')}")
    return not problems, "; ".join(problems) or "усе збігається"


def rescore(path):
    """Перераховує оцінки збереженого результату (quality_<label>.json) поточною функцією score."""
    data = json.load(open(path, encoding="utf-8-sig"))
    by_id = {c["id"]: c for c in CASES}
    for r in data["results"]:
        if isinstance(r["answer"], dict):
            r["passed"], r["details"] = score(by_id[r["id"]]["expected"], r["answer"])
    data["passed"] = sum(r["passed"] for r in data["results"])
    return data


def write_reports(summary, out_dir):
    """Зберігає результат у quality_<label>.json і quality_<label>.md."""
    label, results = summary["label"], summary["results"]
    os.makedirs(out_dir, exist_ok=True)
    with open(os.path.join(out_dir, f"quality_{label}.json"), "w", encoding="utf-8") as f:
        json.dump(summary, f, ensure_ascii=False, indent=2)
    with open(os.path.join(out_dir, f"quality_{label}.md"), "w", encoding="utf-8") as f:
        f.write(f"# Якість: {label} — {summary['model']}\n\nПромпт: `{summary.get('prompt', 'order_prompt.json')}`. "
                f"Правильно: **{summary['passed']} з {summary['total']}**\n\n")
        if summary.get("note"):
            f.write(f"{summary['note']}\n\n")
        f.write("| # | Лист | Результат | Час, с | Токенів | Деталі |\n|---|---|---|---|---|---|\n")
        for r in results:
            f.write(f"| {r['id']} | {r['title']} | {'✅' if r['passed'] else '❌'} | {r['seconds']} | "
                    f"{r['completion_tokens']} | {r['details']} |\n")
        f.write("\n## Відповіді моделі\n")
        by_id = {c["id"]: c for c in CASES}
        for r in results:
            case = by_id[r["id"]]
            answer = json.dumps(r["answer"], ensure_ascii=False, indent=1) if isinstance(r["answer"], dict) else r["answer"]
            f.write(f"\n### {r['id']}. {r['title']}\n\n**Лист:**\n\n> {case['email'].replace(chr(10), '  ' + chr(10) + '> ')}\n\n"
                    f"**Відповідь:**\n\n```json\n{answer}\n```\n")


def main():
    args = parse_args()
    prompt = json.load(open(args.prompt, encoding="utf-8"))
    client = OpenAI(base_url=args.base_url, api_key="local", timeout=300)
    extra = {"reasoning_effort": args.reasoning_effort} if args.reasoning_effort else {}
    results = []
    for case in CASES:
        start = time.perf_counter()
        error = None
        raw = ""
        try:
            resp = client.chat.completions.create(
                model=args.model,
                messages=messages_for(prompt, case["email"], args.today),
                temperature=0,
                seed=1,
                max_tokens=args.max_tokens,
                response_format={"type": "json_schema", "json_schema": {"name": "order", "schema": prompt["schema"]}},
                **extra,
            )
            raw = resp.choices[0].message.content or ""
            tokens = resp.usage.completion_tokens if resp.usage else None
            finish = resp.choices[0].finish_reason
            got = json.loads(raw)
            date_note = check_payment_date(got, case["email"]) if args.date_check else None
            passed, details = score(case["expected"], got)
            if date_note:
                details += f" (перевірка дати: {date_note})"
        except Exception as e:  # некоректний JSON, обрізана відповідь, помилка сервера
            tokens, finish, got = None, None, None
            passed, details, error = False, f"помилка: {e}", str(e)
        elapsed = time.perf_counter() - start
        results.append({"id": case["id"], "title": case["title"], "passed": passed, "details": details,
                        "seconds": round(elapsed, 2), "completion_tokens": tokens, "finish_reason": finish,
                        "answer": got if got is not None else raw, "error": error})
        print(f"#{case['id']:>2} {'OK ' if passed else 'ПОМИЛКА'} {elapsed:5.1f} с  {case['title']} — {details}")

    passed = sum(r["passed"] for r in results)
    print(f"\nПравильно: {passed} з {len(results)}")
    summary = {"label": args.label, "model": args.model, "prompt": os.path.basename(args.prompt), "date_check": args.date_check,
               "base_url": args.base_url,
               "today": args.today, "max_tokens": args.max_tokens, "passed": passed, "total": len(results), "results": results}
    write_reports(summary, args.out_dir)


if __name__ == "__main__":
    main()
