"""Незалежна перевірка кількостей іншим способом (pdftotext із poppler + openpyxl, без pdf.js і SheetJS).

Порівнює суму кількостей за кожним EAN у проформі й замовленні. Потрібна, щоб перевірити, чи програма
не пропускає й не вигадує розбіжностей. Ціни й знижки не перевіряє.
Запуск: python eval/xcheck_quantities.py проформа.pdf замовлення.xlsx [проформа2.pdf замовлення2.xlsx ...]
"""
import re, subprocess, sys, json
from collections import defaultdict
from openpyxl import load_workbook

def pdf_items(path):
    txt = subprocess.run(['pdftotext', '-layout', path, '-'], capture_output=True, text=True).stdout
    items = []  # (ean, qty)
    cur = None
    for line in txt.splitlines():
        m = re.match(r'^\s{0,10}(\d{1,3})\s+\S.*?\s(\d+(?:,\d+)?)\s+szt\b', line)
        if m:
            if cur: items.append(cur)
            cur = {'lp': int(m.group(1)), 'qty': float(m.group(2).replace(',', '.')), 'text': line}
            continue
        if cur is not None:
            if re.search(r'Druk:|Strona|Razem|RAZEM|Netto', line):
                items.append(cur); cur = None; continue
            cur['text'] += '\n' + line
    if cur: items.append(cur)
    out = []
    for it in items:
        eans = re.findall(r'(?<!\d)(\d{13}|\d{12}|\d{8})(?!\d)', it['text'])
        # EAN, розірваний у колонці «Kod»: 11 цифр у першому рядку + решта цифр у тій самій колонці нижче
        lines = it['text'].split('\n')
        m11 = re.search(r'(?<![\d,])(\d{11})(?![\d,])', lines[0])
        if not eans and m11:
            col = m11.start(1)
            tail = ''
            for ln in lines[1:]:
                t = ln[col:col + 4].strip()
                if t.isdigit(): tail += t
            eans = [m11.group(1) + tail]
        out.append((eans[-1] if eans else None, it['qty']))
    return out

def xlsx_items(path):
    ws = load_workbook(path, data_only=True).worksheets[0]
    hdr = None
    for r in range(1, 8):
        vals = [str(ws.cell(r, c).value or '') for c in range(1, ws.max_column + 1)]
        if any('EAN' in v for v in vals): hdr = r; break
    vals = [str(ws.cell(hdr, c).value or '') for c in range(1, ws.max_column + 1)]
    ce = next(i for i, v in enumerate(vals, 1) if 'EAN' in v)
    cq = next((i for i, v in enumerate(vals, 1) if re.search(r'zam[oó]wieni', v, re.I)), None)
    if cq is None:  # колонка без заголовка
        cq = next(i for i in range(1, ws.max_column + 1) if not vals[i - 1] and i > ce)
    out = []
    for r in range(hdr + 1, ws.max_row + 1):
        e = re.sub(r'\D', '', str(ws.cell(r, ce).value or ''))
        q = ws.cell(r, cq).value
        if e and isinstance(q, (int, float)) and q:
            out.append((e, float(q)))
    return out

def compare(pdf, xls):
    p = defaultdict(float); o = defaultdict(float)
    for e, q in pdf_items(pdf): p[e] += q
    for e, q in xlsx_items(xls): o[e] += q
    diffs = []
    for e in sorted(set(p) | set(o)):
        if p.get(e, 0) != o.get(e, 0):
            diffs.append((e, o.get(e, 0), p.get(e, 0)))
    return diffs, len(p), len(o)

if __name__ == '__main__':
    args = sys.argv[1:]
    for k in range(0, len(args) - 1, 2):
        d, np_, no = compare(args[k], args[k + 1])
        print(f'{args[k]}: EAN у проформі {np_}, у замовленні {no}, розбіжностей кількості за EAN: {len(d)}')
        for e, oq, pq in d:
            print(f'    {e}: замовлено {oq:g}, у проформі {pq:g}')
