// قواعد الحساب — نفس معادلات شيت الإكسيل. الأوقات بالدقائق من بداية اليوم، و1440 = نهاية اليوم.
(function (g) {
  const DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  const WORK = 'يوم عمل', WEEKLY = 'عطلة أسبوعية', OFFICIAL = 'إجازة رسمية';
  const utc = d => { const [y, m, x] = d.split('-').map(Number); return Date.UTC(y, m - 1, x); };
  const iso = t => new Date(t).toISOString().slice(0, 10);
  const weekday = d => new Date(utc(d)).getUTCDay();
  const OT = {
    MONTHS, WORK, WEEKLY, OFFICIAL,
    dayName: d => DAYS[weekday(d)],
    addDays: (d, n) => iso(utc(d) + n * 864e5),
    addMonths(ym, n) {
      const [y, m] = ym.split('-').map(Number);
      return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
    },
    monthEnd: ym => OT.addDays(OT.addMonths(ym, 1) + '-01', -1),
    monthName(ym) { const [y, m] = ym.split('-').map(Number); return MONTHS[m - 1] + ' ' + y; },
    excelDate: d => Math.round(utc(d) / 864e5) + 25569,
    validDate: d => typeof d === 'string' && /^\d{4}-\d\d-\d\d$/.test(d) && !isNaN(utc(d)) && iso(utc(d)) === d,
    toMin: s => { const [h, m] = s.split(':').map(Number); return h * 60 + m; },
    toTime: n => String(Math.floor(n / 60) % 24).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0'),
    hours: n => String(Math.round(n / 60 * 100) / 100),
    fmtDate: d => d.split('-').reverse().join('/'),
    dayType(d, holidays) {
      if (Object.prototype.hasOwnProperty.call(holidays, d)) return OFFICIAL;
      const w = weekday(d);
      return w === 5 || w === 6 ? WEEKLY : WORK;
    },
    // يقسم المأمورية عند منتصف الليل؛ يرجع null لو البداية = النهاية
    split(date, from, to) {
      if (to === 0) to = 1440;
      if (to === from) return null;
      if (to > from) return [{ date, from, to }];
      return [{ date, from, to: 1440 }, { date: OT.addDays(date, 1), from: 0, to }];
    },
    // الأجزاء المحسوبة كإضافي
    overtimeRanges(s, type, [ws, we]) {
      if (type !== WORK) return [[s.from, s.to]];
      return [[s.from, Math.min(s.to, ws)], [Math.max(s.from, we), s.to]].filter(([a, b]) => b > a);
    },
    overtime: (s, type, h) => OT.overtimeRanges(s, type, h).reduce((t, [a, b]) => t + b - a, 0),
  };
  g.OT = OT;
})(globalThis);
