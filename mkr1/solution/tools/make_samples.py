"""Демонстраційна пара файлів для перевірки запуску: samples/demo_proforma.pdf і samples/demo_order.xlsx.

Дані вигадані: клієнт, товари й EAN (діапазон 20…, внутрішні коди, які не трапляються на реальних товарах).
Макет PDF повторює шаблон «Zamówienie obce» із Symfonia (Lp., Nazwa,kod, Ilość, Jm, Rabat %, Cena netto,
Wartość netto, Stawka VAT), щоб рішення можна було запустити без реальних документів.
Запуск: python tools/make_samples.py
"""
from pathlib import Path

from openpyxl import Workbook
from reportlab.lib.pagesizes import A4
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "samples"
FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"


def ean13(body12: str) -> str:
    s = sum(int(d) * (3 if i % 2 else 1) for i, d in enumerate(body12))
    return body12 + str((10 - s % 10) % 10)


# (назва, EAN, кількість, знижка %, ціна, ставка VAT) — так, як у «проформі»
P = [
    ("WODA PRZYKŁADOWA NIEGAZ. 1,5L PET K (6 SZT)", ean13("200000000001"), 120, 10.00, 1.62, 23),
    ("SOK DEMO JABŁKOWY 1L KARTON (12 SZT)", ean13("200000000002"), 24, 10.00, 3.15, 5),
    ("KWAS DEMO CHLEBOWY 0,5L PUSZKA (24 SZT)", ean13("200000000003"), 20, 0.00, 2.40, 23),
    ("HERBATA DEMO MIĘTOWA 500 g (10 SZT)", ean13("200000000004"), 10, 10.00, 8.91, 23),
    ("PIWO DEMO JASNE 0,5L BB (20 SZT)", ean13("200000000005"), 40, 0.00, 5.20, 23),
    ("CHIPSY DEMO SOLONE 125 g (22 SZT)", ean13("200000000006"), 20, 0.00, 3.10, 23),
    ("NAPÓJ DEMO CYTRYNOWY 0,33L PUSZKA (12 SZT)", ean13("200000000007"), 24, 0.00, 2.05, 23),
]

# (назва, EAN, термін, замовлено, примітка, формат примітки) — так, як у замовленні
O = [
    ("WODA PRZYKŁADOWA NIEGAZ. 1,5L PET K (6 SZT)", ean13("200000000001"), "2027-06-30", 120, None, None),
    ("SOK DEMO JABŁKOWY 1L KARTON (12 SZT)", ean13("200000000002"), "2027-03-31", 48, None, None),
    ("KWAS DEMO CHLEBOWY 0,5L PUSZKA (24 SZT)", ean13("200000000003"), "2027-02-28", 48, "rabat 20%", None),
    ("HERBATA DEMO MIĘTOWA 400 g (10 SZT)", ean13("200000000004"), "2028-01-31", 10, None, None),
    ("PIWO DEMO JASNE 0,5L BB (20 SZT)", ean13("200000000005"), "2027-05-31", 40, "cena 5,10", None),
    ("PIWO DEMO JASNE 0,5L BB (20 SZT)", ean13("200000000005"), "2027-05-31", 20, "w cenie 1 grosza", None),
    ("CHIPSY DEMO SOLONE 125 g (22 SZT)", ean13("200000000006"), "2027-01-15", 22, -0.1, "0%"),
]


def money(x: float) -> str:
    s = f"{x:,.2f}".replace(",", " ").replace(".", ",")
    return s


def make_pdf(path: Path):
    pdfmetrics.registerFont(TTFont("DejaVu", FONT))
    c = canvas.Canvas(str(path), pagesize=A4)
    c.setTitle("Demo — Zamówienie obce")
    w, h = A4
    c.setFont("DejaVu", 9)
    c.drawString(410, h - 36, "Nr B2B/0001/12/2026")
    c.setFont("DejaVu", 12)
    c.drawString(235, h - 48, "Zamówienie obce")
    c.setFont("DejaVu", 8)
    c.drawString(240, h - 76, "2026-12-10 Warszawa")
    c.drawString(16, h - 98, "Sprzedawca: FIRMA DEMONSTRACYJNA SP. Z O.O.")
    c.drawString(289, h - 98, "Nabywca: SKLEP PRZYKŁADOWY (dane demonstracyjne)")
    c.drawString(16, h - 110, "Waluta: PLN")
    y = h - 140
    c.drawString(18, y, "Lp.")
    c.drawString(100, y, "Nazwa,kod")
    c.drawString(217, y, "Ilość")
    c.drawString(252, y, "Jm")
    c.drawString(274, y, "Rabat %")
    c.drawString(328, y + 5, "Cena")
    c.drawString(329, y - 5, "netto")
    c.drawString(376, y + 5, "Wartość")
    c.drawString(382, y - 5, "netto")
    c.drawString(423, y + 5, "Stawka")
    c.drawString(429, y - 5, "VAT")
    y -= 22
    by_rate = {}
    for i, (name, ean, qty, disc, price, vat) in enumerate(P, start=1):
        value = round(qty * price, 2)
        by_rate.setdefault(vat, 0)
        by_rate[vat] += value
        # назва переноситься на другий рядок, EAN — у кінці після коми, як у Symfonia
        words = name.split(" ")
        first, rest = [], []
        for wd in words:
            (first if len(" ".join(first + [wd])) <= 30 and not rest else rest).append(wd)
        c.drawString(25, y, str(i))
        c.drawString(36, y, " ".join(first))
        c.drawRightString(245, y, f"{qty} szt")
        c.drawRightString(310, y, f"{disc:.2f}")
        c.drawRightString(365, y, money(price))
        c.drawRightString(415, y, money(value))
        c.drawRightString(450, y, f"{vat}%")
        y -= 10
        c.drawString(36, y, (" ".join(rest) + ", " if rest else "") + ean)
        y -= 13
    y -= 10
    c.drawString(330, y, "Netto")
    c.drawString(380, y, "%")
    c.drawString(410, y, "VAT")
    c.drawString(460, y, "Brutto")
    total_net = total_vat = 0
    for rate in sorted(by_rate, reverse=True):
        net = round(by_rate[rate], 2)
        vat = round(net * rate / 100, 2)
        total_net += net
        total_vat += vat
        y -= 11
        c.drawRightString(360, y, money(net))
        c.drawString(375, y, f"{rate}%")
        c.drawRightString(440, y, money(vat))
        c.drawRightString(500, y, money(net + vat))
    y -= 11
    c.drawRightString(360, y, money(total_net))
    c.drawString(370, y, "Razem")
    c.drawRightString(440, y, money(total_vat))
    c.drawRightString(500, y, money(total_net + total_vat))
    y -= 24
    c.drawString(20, y, f"Razem do zapłaty: {money(total_net + total_vat)} PLN")
    y -= 30
    c.drawString(20, y, "dostawa: Sklep Przykładowy, ul. Demonstracyjna 1, Warszawa / 9:00-17:00")
    y -= 11
    c.drawString(20, y, "tel.: 000-000-000")
    c.drawString(20, 30, "Druk: plik demonstracyjny (dane wymyślone)")
    c.save()


def make_xlsx(path: Path):
    wb = Workbook()
    ws = wb.active
    ws.title = "Table1"
    ws.append(["2026-12-10 Zamówienie dla Sklep Przykładowy (dane demonstracyjne)"])
    ws.append(["Nazwa", "Kod EAN", "Termin ważności", "zamówienie", "uwagi"])
    for name, ean, exp, qty, note, fmt in O:
        ws.append([name, ean, exp, qty, note])
        if fmt:
            ws.cell(ws.max_row, 5).number_format = fmt
    ws.append([])
    ws.append(["paleta jednorazowa"])
    ws.append(["dostawa od 9.00"])
    for col, width in zip("ABCDE", (52, 16, 16, 12, 18)):
        ws.column_dimensions[col].width = width
    wb.save(path)


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    make_pdf(OUT / "demo_proforma.pdf")
    make_xlsx(OUT / "demo_order.xlsx")
    print("samples/demo_proforma.pdf, samples/demo_order.xlsx")
