"""يولّد holidays.js من تقويم Google للإجازات في مصر. بيشتغل أسبوعيًا من GitHub Actions، أو يدوي: python tools/update_holidays.py"""
import datetime, json, pathlib, re, sys, urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
URL = 'https://calendar.google.com/calendar/ical/ar.eg%23holiday%40group.v.calendar.google.com/public/basic.ics'
START = 2026
NAMES = {
    'عيد الميلاد للشرقيين': 'عيد الميلاد المجيد',
    'عيد الثورة 25 يناير': 'ثورة 25 يناير وعيد الشرطة',
    'يوم عرفة': 'وقفة عرفات',
    'عيد رأس السنة الهجرية': 'رأس السنة الهجرية',
    'عيد الثورة': 'ثورة 23 يوليو',
    'المولد النبوى الشريف': 'المولد النبوي الشريف',
    "Prophet Mohamed's Birthday Holiday": 'المولد النبوي الشريف',
}
# البنوك بتقفل أحد القيامة، والتقويم بيعتبره مناسبة مش عطلة عامة
BANK_ONLY = {'عيد القيامة المجيد'}
# تصحيحات على التقويم حسب قرارات البنوك المعلنة: None = مش إجازة
FIXES = {
    '2026-05-01': None, '2026-05-07': 'عيد العمال',
    '2030-02-06': 'عيد الفطر',  # يوم ناقص في التقويم
}

text = urllib.request.urlopen(URL, timeout=30).read().decode('utf-8').replace('\r', '')
text = re.sub(r'\n[ \t]', '', text)
field = lambda e, k: (re.search(rf'^{k}[^:\n]*:(.*)$', e, re.M) or [0, ''])[1]

events = []
for e in text.split('BEGIN:VEVENT')[1:]:
    d = field(e, 'DTSTART')
    name = re.sub(r'\(مبدئي\)|[\u200e\u200f]', '', field(e, 'SUMMARY')).strip()
    shifted = name.startswith('يوم عطلة ')
    name = name.removeprefix('يوم عطلة ')
    if int(d[:4]) < START or not ('عطلة عامة' in field(e, 'DESCRIPTION') or name in BANK_ONLY):
        continue
    events.append((f'{d[:4]}-{d[4:6]}-{d[6:8]}', NAMES.get(name, name), shifted))

moved = {(d[:4], n) for d, n, s in events if s}
days = {}
for d, n, s in sorted(events):
    if not s and (d[:4], n) in moved:
        continue  # الإجازة اترحّلت، فاليوم الأصلي يوم عادي
    if n not in days.setdefault(d, []):
        days[d].append(n)
out = {d: ' و'.join(n) for d, n in days.items()}
for d, n in FIXES.items():
    out.pop(d, None) if n is None else out.__setitem__(d, n)
if len(out) < 60:
    sys.exit(f'التقويم رجّع {len(out)} يوم بس؛ الملف ما اتغيرش')

# الأيام اللي فات عليها 60 يوم بتتثبت، عشان بيان شهر قديم ما يتغيرش من نفسه
target = ROOT / 'holidays.js'
today = datetime.date.today()
frozen = (today - datetime.timedelta(days=60)).isoformat()
current = target.read_text('utf-8') if target.exists() else ''
old = json.loads((re.search(r'HOLIDAYS = (\{.*\});', current, re.S) or [0, '{}'])[1])
checked = (re.search(r"HOLIDAYS_CHECKED = '(.*?)'", current) or [0, ''])[1]
if old:
    out = {d: n for d, n in old.items() if d < frozen} | {d: n for d, n in out.items() if d >= frozen}

def problems(old, new):
    """أسباب تخلي التقويم الجديد مش منطقي. لو فيه أي سبب، مفيش ملف بيتغير ولا نشر."""
    bad = []
    def spans(days):  # (سنة، مناسبة) ← أيامها
        s = {}
        for d, names in days.items():
            for n in names.split(' و') if names not in KNOWN else [names]:
                s.setdefault((d[:4], n), []).append(datetime.date.fromisoformat(d))
        return s
    a, b = spans(old), spans(new)
    for (y, n), ds in a.items():
        if int(y) < today.year:
            continue
        if (y, n) not in b:
            bad.append(f'{n} {y} اختفى')
        elif abs((min(b[y, n]) - min(ds)).days) > 7:
            bad.append(f'{n} {y} اتنقل من {min(ds)} إلى {min(b[y, n])}')
        elif abs(len(b[y, n]) - len(ds)) > 3:
            bad.append(f'{n} {y} كان {len(ds)} يوم وبقى {len(b[y, n])}')
    for y in range(today.year, int(max(old)[:4]) + 1):
        was, now = (sum(d.startswith(str(y)) for d in x) for x in (old, new))
        if abs(now - was) > 5:
            bad.append(f'أيام {y} كانت {was} وبقت {now}')
    bad += [f'اسم غريب يوم {d}: {n}' for d, n in new.items() if not re.fullmatch(r'[\u0621-\u064A0-9 ]{3,80}', n)]
    return bad

KNOWN = set(old.values())
if old and '--force' not in sys.argv:  # --force: بعد ما المستخدم يراجع ويوافق بس
    bad = problems(old, out)
    if bad:
        sys.exit('الإجازات الجديدة شكلها مش منطقي، ومفيش حاجة اتغيرت:\n- ' + '\n- '.join(bad))
out = dict(sorted(out.items()))
# بنكتب لو الإجازات اتغيرت، أو مرة في الشهر: تاريخ المراجعة هو اللي التطبيق بينبّه بيه لو التحديث واقف،
# وكمان GitHub بيوقف الجدولة لو المستودع سكت 60 يوم
if out != old or checked[:7] != f'{today:%Y-%m}':
    sw = ROOT / 'sw.js'  # نسخة كاش جديدة عشان الملف يوصل للأجهزة
    text = re.sub(r"(ma2moriyat-)(\d+)'", lambda m: f"{m[1]}{int(m[2]) + 1}'", sw.read_text('utf-8'), count=1)
    sw.write_text(text, 'utf-8', newline='\n')
    with open(target, 'w', encoding='utf-8', newline='\n') as f:
        f.write('// ملف مولّد — ما يتعدلش يدوي. المصدر: tools/update_holidays.py\n')
        f.write(f"globalThis.HOLIDAYS_CHECKED = '{today}';\n")
        f.write('globalThis.HOLIDAYS = ' + json.dumps(out, ensure_ascii=False, indent=1) + ';\n')
print(len(out), 'days,', min(out), '→', max(out))
