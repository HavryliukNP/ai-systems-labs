# Перевірка моделі на парах назв

Задача моделі: сказати, чи дві назви з однаковим EAN — той самий товар (ліва — із замовлення, буває англійською; права — з проформи, польською).
Такі пари трапилися в реальних перевірках, і саме тут модель може помилитися. Набори пар — у [`solution/eval/name_pairs.json`](../solution/eval/name_pairs.json), запуск — `node eval/name_eval.mjs`.

- **розробка-1** (16): 10 реальних пар з перевірок + 6 контрольних (різні товари, складені вручну з реальних назв);
- **розробка-2** (10): контрольні пари з інших реальних назв; для v4–v5 це був відкладений набір, але після v5 його помилки розбиралися, тож далі він теж «розробка»;
- **фінальний** (14): складено перед останньою версією, на ньому нічого не налаштовувалось.

Модель qwen3:4b-instruct-2507-q4_K_M, Ollama 0.40.24, ноутбук з i5-12500H і 16 GB RAM, 19–20.12.2026. Ollama працювала лише на процесорі: відеокарту RTX 4050 вона цими днями не бачила (у її лозі `total_vram="0 B"`). Пари з різною вагою, обʼємом чи упаковкою вирішує правило, не модель.

| Версія | Що змінив | розробка-1 | розробка-2 | фінальний | Час на набір |
|---|---|---|---|---|---|
| v1 | модель сама вирішує «так/ні» з поясненням | 3 з 5 реальних пар у перевірці 9 (19.12), перед тим відповідь обірвалась на ліміті токенів | — | — | 56 с на 5 пар |
| v2 | приклад (few-shot) із вигаданими товарами, підказки правила про вагу й обʼєм | 11/16 | — | — | 150 с (16 пар) |
| v3 | вагу, обʼєм, упаковку й різницю лише в «(12 SZT)» вирішують правила; модель дає опис і вердикт | 12/16 | — | — | 92 с (16 пар) |
| v4 | модель лише описує пару англійською, «так/ні» вирішує код за описами | 14/16 | 6/10 | — | 131 с (26 пар) |
| v5 | кожну назву модель описує окремо, без пари поруч | 11/16 | 9/10 | — | 128 с (26 пар) |
| **v6** | + загальні слова (chips, coffee, beer…) не порівнюються, порядок назв за хешем, дозапит пропущених описів | **14/16** | **9/10** | **11/14** | 198 с (40 пар) |
| v7 | один запит на кожну назву (спільний початок промпту з кешу, 2–3 с на запит) | 12/16 | 9/10 | 9/14 | 194 с (40 пар) |

У рішенні лишилась **v6**. На фінальному наборі вона знайшла всі 4 пари різних товарів і дала 3 хибні тривоги з 10 однакових (hazelnut / nuts, kyivske / kijowskie, cappuccino / capuccino). На всіх 40 парах (разом із 5 парами, які вирішило правило): різні товари помічено в 14 з 16 випадків, однакові визнано однаковими в 20 з 24.
Хибна тривога коштує кілька секунд (людина дивиться на рядок і закриває), пропуск — товар не той, тому рішення схильне до тривог. Цифри розробки оптимістичні: на тих самих парах підбирався промпт.

Що з цього видно про модель 4B:

- якщо дати їй пару назв поруч, вона переписує опис першої назви в другу (v4: «kvass bread honey» для обох, хоча в одній PRAWDZIWY);
- її власний вердикт часто суперечить її ж опису (v3: однакові описи, а відповідь «ні») — тому вердикт рахує код;
- у довгому переліку вона іноді плутає номери рядків (v6, пари 20 і 29);
- опис буває просто хибним, але однаковим для обох назв (пара 4: печінка тріски → «meat jerky pork»), і тоді вердикт правильний випадково;
- з числами в назвах їй не можна довіряти (v1 «побачила» різний обʼєм у двох парах Zyvchik 1L і 2L, де обʼєм однаковий) — тому вагу й обʼєм порівнює правило.

## Відповіді v6 по парах

| № | Набір | Замовлення | Проформа | Хто вирішив | Відповідь | Треба | Опис моделі |
|---|---|---|---|---|---|---|---|
| 1 | розробка-1 | KAWA MACCOFFEE 400 g (16gx25) 3W1 MOCNA STRONG (20 SZT) | KAWA MACCOFFEE 500 g (20gx25) 3W1 MOCNA STRONG (20 SZT) | правило | ні | ні |  |
| 2 | розробка-1 | NAPOJ GAZOWANY ZYWCZYK 2L CYTRYNOWY PET (6 SZT) | NAPÓJ GAZOWANY ŻYWCZYK 2L CYTRYNOWY PET K (6 SZT) | правило | так | так |  |
| 3 | розробка-1 | SUSZONE RYBY SEA SNACKS 30g ŁOSOŚ (15 SZT) | SUSZONE PASKI ŁOSOSIA RÓŻOWEGO SEA SNACKS 30g (15 SZT) | ШІ | так | так | dried fish salmon / dried fish salmon |
| 4 | розробка-1 | WĄTRÓBKA Z DORSZA STORM 182g (10 SZT) | WĄTRÓBKA Z DORSZA STROM 182g (10 SZT) | ШІ | так | так | meat jerky pork / meat jerky pork |
| 5 | розробка-1 | SOK Z BRZOZY 1L KARPATY (6 SZT) | SOK Z BRZOZY 1L KARPATY | правило | так | так |  |
| 6 | розробка-1 | Bacon-flavoured potato chips Lux 125g | CHIPSY ZIEMNIACZANE LUKS 125g O SMAKU BEKONU (22 SZT) | ШІ | так | так | chips bacon / chips bacon |
| 7 | розробка-1 | Ridged potato chips with creamy salmon flavor “Luks” 125g | CHIPSY ZIEMNIACZANE LUKS 125g O SMAKU ŁOSOSIA ŚMIETANKOWEGO KARBOWANE (22 SZT) | ШІ | так | так | chips creamy salmon / chips salmon sour cream boiled |
| 8 | розробка-1 | Sour cream & onion potato chips Lux 125g | CHIPSY ZIEMNIACZANE LUKS 125g O SMAKU ŚMIETANY I CEBULI (22 SZT) | ШІ | так | так | sour cream onion chips / chips sour cream onion |
| 9 | розробка-1 | Zyvchik apple carbonated drink 1L PET | NAPÓJ GAZOWANY ŻYWCZYK 1L JABŁKOWY PET K (12 SZT) | ШІ | ні ✗ | так | carbonated drink apple / drink sparkling apple |
| 10 | розробка-1 | Zyvchik apple carbonated drink 2L PET | NAPÓJ GAZOWANY ŻYWCZYK 2L JABŁKOWY PET K (6 SZT) | ШІ | так | так | drink sparkling apple / drink sparkling apple |
| 11 | розробка-1 | KWAS CHLEBOWY JARYLO 1,5L PRAWDZIWY K (6 SZT) | KWAS CHLEBOWY JARYLO 1,5L MIODOWY K (6 SZT) | ШІ | ні | ні | kvass bread genuine / kvass bread honey |
| 12 | розробка-1 | PIWO POWNA DIZKA CIEMNE 0,45L BB (12 SZT) | PIWO POWNA DIŻKA JASNE 0,45L BB (12 SZT) | ШІ | ні | ні | beer dark / beer light |
| 13 | розробка-1 | PIWO OBOLON SVITLE 0,5L BB (20 SZT) | PIWO OBOLON SVITLE 0,5L PUSZKA K (24 SZT) | правило | ні | ні |  |
| 14 | розробка-1 | Zyvchik apple carbonated drink 1L PET | NAPÓJ GAZOWANY ŻYWCZYK 1L GRUSZKOWY PET (12 SZT) | ШІ | ні | ні | carbonated drink apple / drink sparkling pear |
| 15 | розробка-1 | Sour cream & onion potato chips Lux 125g | CHIPSY ZIEMNIACZANE LUKS 125g O SMAKU ŚMIETANY I ZIÓŁ (22 SZT) | ШІ | так ✗ | ні | chips potato sour cream and herbs / chips potato sour cream and herbs |
| 16 | розробка-1 | Bacon-flavoured potato chips Lux 125g | CHIPSY CHIPSTER'S BEKON 120 G (16 SZT) | правило | ні | ні |  |
| 17 | розробка-2 | Jarylo honey bread kvass 1,5L PET | KWAS CHLEBOWY JARYLO 1,5L MIODOWY K (6 SZT) | ШІ | так | так | honey bread kvass / kvass honey |
| 18 | розробка-2 | Jarylo white homemade kvass 1,5L | KWAS CHLEBOWY JARYLO 1,5L PRAWDZIWY K (6 SZT) | ШІ | так ✗ | ні | kvass white homemade / kvass homemade |
| 19 | розробка-2 | MacCoffee 3in1 Irish cream 360 g | KAWA MACCOFFEE 360 g (18gx20) 3W1 O SM. IRISH CREAM (25 SZT) | ШІ | так | так | coffee 3in1 irish cream / coffee irish cream |
| 20 | розробка-2 | MacCoffee 3in1 caramel 360 g | KAWA MACCOFFEE 360 g (18gx20) 3W1 O SM. MLEKA ZAG. (25 SZT) | ШІ | ні | ні | kvass white homemade / milk cream zag |
| 21 | розробка-2 | Morshynska lemonade mojito 0,33L can | LEMONIADA MORSHYNSKA MOJITO 0,33L PUSZKA K (12 SZT) | ШІ | так | так | lemonade mojito / lemonade mojito |
| 22 | розробка-2 | Morshynska lemonade apple 0,33L can | LEMONIADA MORSHYNSKA O SMAKU POMARAŃCZY I BRZOSKWINI 0,33L PUSZKA K (12 SZT) | ШІ | ні | ні | lemonade apple / lemonade orange and strawberry |
| 23 | розробка-2 | Sladosvit boiled skimmed condensed milk 370 g can | MLEKO SLADOSVIT ZAGĘSZCZONE ODTŁUSZCZONE GOTOWANE 370 GR PUSZKA (15 SZT) | ШІ | так | так | milk boiled skimmed condensed / milk condensed skimmed boiled |
| 24 | розробка-2 | Morshynska still mineral water 1,5L PET | WODA MINERALNA MORSHYNSKA 1,5L PET GAZ. K (6 SZT) | ШІ | ні | ні | water still mineral / mineral water gas |
| 25 | розробка-2 | Obolon Zhyhulivske beer 1L PET | PIWO OBOLON ŻYGULIWSKIE 1L PET K (12 SZT) | ШІ | так | так | beer zhyhulivske / beer zhyhulivske |
| 26 | розробка-2 | Volya kiwi strawberry energy drink 0,33L can | NAPÓJ ENERGETYCZNY VOLYA ORGINAL 0,33L PUSZKA K (12 SZT) | ШІ | ні | ні | drink energy kiwi strawberry / drink energy original |
| 27 | фінальний | Morshynska still water 0,5L PET | WODA MINERALNA MORSHYNSKA 0,5L PET NIEGAZ. K (12 SZT) | ШІ | так | так | water still / mineral water still |
| 28 | фінальний | Morshynska lightly sparkling water 0,5L PET | WODA MINERALNA MORSHYNSKA 0,5L PET NIEGAZ. K (12 SZT) | ШІ | ні | ні | water lightly sparkling / mineral water still |
| 29 | фінальний | MacCoffee 3in1 caramel 360 g | KAWA MACCOFFEE 360 g (18gx20) 3W1 O SM. KARMELU (25 SZT) | ШІ | так | так | drink energy caramel / coffee caramel |
| 30 | фінальний | MacCoffee 3in1 hazelnut 180 g | KAWA MACCOFFEE 180 g (18gx10) 3W1 O SM. ORZECHÓW LASK. (15 SZT) | ШІ | ні ✗ | так | coffee 3in1 hazelnut / coffee nuts |
| 31 | фінальний | MacCoffee 2in1 sugar free 120 g | KAWA MACCOFFEE 120 g (12gx10) 2W1 BEZ CUKRU (50 SZT) | ШІ | так | так | coffee 2in1 sugar free / coffee sugar free |
| 32 | фінальний | Sladosvit condensed milk 370 g can | MLEKO SLADOSVIT ZAGĘSZCZONE ODTŁUSZCZONE GOTOWANE 370 GR PUSZKA (15 SZT) | ШІ | ні | ні | milk condensed sweet / milk condensed skimmed boiled |
| 33 | фінальний | Obolon Kyivske beer 0,6L PET | PIWO OBOLON KIJOWSKIE 0,6L PET K (12 SZT) | ШІ | ні ✗ | так | beer kyivske / beer kijowskie |
| 34 | фінальний | Obolon non-alcoholic beer 0,5L can | PIWO OBOLON PREMIUM 0,5L PUSZKA K (24 SZT) | ШІ | ні | ні | non-alcoholic beer / beer premium |
| 35 | фінальний | Morshynska lemonade apple 0,33L can | LEMONIADA MORSHYNSKA O SMAKU JABŁKOWYM 0,33L PUSZKA K (12 SZT) | ШІ | так | так | lemonade apple / lemonade apple |
| 36 | фінальний | Volya kiwi strawberry energy drink 0,33L can | NAPÓJ ENERGETYCZNY VOLYA KIWI - TRUSKAWKA 0,33L PUSZKA K (12 SZT) | ШІ | так | так | energy drink kiwi strawberry / energy drink kiwi strawberry |
| 37 | фінальний | Jarylo white homemade kvass 1,5L | KWAS CHLEBOWY JARYLO 1,5L BIAŁY DOMOWY K (6 SZT) | ШІ | так | так | kvass white homemade / kvass white homemade |
| 38 | фінальний | MacCoffee 3in1 original 200 g | KAWA MACCOFFEE 200 g (20gx10) 3W1 ORIGINAL (25 SZT) | ШІ | так | так | coffee 3in1 original / coffee 200 g original |
| 39 | фінальний | MacCoffee cappuccino 250 g | KAWA MACCOFFEE 250 g CAPPUCCINO DI TORRINO (20 SZT) | ШІ | ні ✗ | так | coffee cappuccino / coffee capuccino |
| 40 | фінальний | Obolon Svitle beer 1,1L PET | PIWO OBOLON PREMIUM EXTRA BREW 1,1L PET K (12 SZT) | ШІ | ні | ні | beer svitle / beer premium extra brew |
