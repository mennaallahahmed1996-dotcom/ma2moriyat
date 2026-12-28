'use strict';
const KEY = 'ma2moriyat.v1';
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
const DEFAULT_HOURS = [480, 960];

const blank = () => ({ missions: [], holidays: {}, monthHours: {}, person: { name: '', dept: '' }, lastBackup: '', sync: { uid: '', since: '', t: {}, dirty: {} } });
// holidays = تقويم الإجازات + تعديلات المستخدم (db.holidays: نص = إجازة، null = ملغية)
let holidays = {}, moving = '';
let db = blank(), month = today().slice(0, 7), editing = null, pendingHol = {}, broken = false;

/* ---------- التخزين ---------- */
const validMission = m => m && typeof m.id === 'string' && OT.validDate(m.date) && typeof m.branch === 'string' && typeof m.purpose === 'string'
  && Number.isInteger(m.from) && Number.isInteger(m.to) && m.from >= 0 && m.from < m.to && m.to <= 1440;
function clean(raw) {
  if (!raw || !Array.isArray(raw.missions) || !raw.missions.every(validMission)) throw new Error('bad data');
  const out = blank();
  out.missions = raw.missions.map(m => ({ id: m.id, date: m.date, branch: m.branch, purpose: m.purpose, from: m.from, to: m.to, updated: Number(m.updated) || 0 }));
  for (const [d, n] of Object.entries(raw.holidays || {})) if (OT.validDate(d)) out.holidays[d] = n === null ? null : String(n);
  for (const [ym, h] of Object.entries(raw.monthHours || {}))
    if (/^\d{4}-\d\d$/.test(ym) && Array.isArray(h) && h.length === 2 && h.every(Number.isInteger) && h[0] >= 0 && h[0] < h[1] && h[1] <= 1440) out.monthHours[ym] = h;
  out.person = { name: String(raw.person?.name || ''), dept: String(raw.person?.dept || '') };
  out.lastBackup = OT.validDate(raw.lastBackup) ? raw.lastBackup : '';
  const y = raw.sync || {};
  out.sync = { uid: String(y.uid || ''), since: String(y.since || ''), t: { ...y.t }, dirty: { ...y.dirty } };
  return out;
}
// البيانات كعناصر مستقلة (مفتاح ← قيمة) عشان المزامنة تدمج كل عنصر لوحده
function flatten(d) {
  const f = {};
  for (const m of d.missions) f['m:' + m.id] = m;
  for (const [k, n] of Object.entries(d.holidays)) f['h:' + k] = { n };
  for (const [k, h] of Object.entries(d.monthHours)) f['w:' + k] = h;
  if (d.person.name || d.person.dept) f.p = d.person;
  return f;
}
function setItem(n, key, data) {
  const id = key.slice(2), part = blank();
  if (key[0] === 'm') { n.missions = n.missions.filter(m => m.id !== id); if (data?.id === id) part.missions = [data]; }
  else if (key[0] === 'h') { delete n.holidays[id]; if (data) part.holidays[id] = data.n ?? null; }
  else if (key[0] === 'w') { delete n.monthHours[id]; if (data) part.monthHours[id] = data; }
  else if (key === 'p') part.person = data || {};
  let ok; try { ok = clean(part); } catch { return; }
  n.missions.push(...ok.missions); Object.assign(n.holidays, ok.holidays); Object.assign(n.monthHours, ok.monthHours);
  if (key === 'p') n.person = ok.person;
}
function load() {
  try {
    const s = localStorage.getItem(KEY);
    db = s ? clean(JSON.parse(s)) : blank();
  } catch {
    broken = true;
    toast('تعذر قراءة البيانات المحفوظة. مش هيتم الحفظ فوقها. استورد نسخة احتياطية من الإعدادات.');
  }
}
// يطبق التعديل على نسخة، ولا يعتمده إلا لو اتحفظ فعلًا
// remote = تغيير جاي من المزامنة نفسها، فما يتسجلش كتعديل محلي
function commit(change, remote = false) {
  const next = structuredClone(db);
  change(next);
  if (!remote) {
    const a = flatten(db), b = flatten(next);
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)]))
      if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) { next.sync.t[k] = Math.max(Date.now(), (next.sync.t[k] || 0) + 1); next.sync.dirty[k] = 1; }
  } else if (JSON.stringify(next) === JSON.stringify(db)) return true;
  if (broken) { toast('الحفظ متوقف لأن البيانات القديمة غير مقروءة. استورد نسخة احتياطية الأول.'); return false; }
  try { localStorage.setItem(KEY, JSON.stringify(next)); }
  catch { toast('الحفظ فشل: المتصفح مانع التخزين أو المساحة ممتلئة.'); return false; }
  const redraw = !remote || JSON.stringify(flatten(next)) !== JSON.stringify(flatten(db));
  db = next; if (redraw) render();
  if (!remote) syncSoon();
  return true;
}

/* ---------- الإجازات ---------- */
function mergeHolidays() {
  holidays = { ...HOLIDAYS };
  for (const [d, n] of Object.entries(db.holidays)) n === null ? delete holidays[d] : holidays[d] = n;
}
// يخزن الفرق عن التقويم بس، عشان تحديثات التقويم توصل للأيام اللي ما اتعدلتش
function setHoliday(n, d, name) {
  if (name === (HOLIDAYS[d] ?? null)) delete n.holidays[d]; else n.holidays[d] = name;
}

/* ---------- الحساب ---------- */
const hoursFor = ym => db.monthHours[ym] || DEFAULT_HOURS;
const compute = m => {
  const type = OT.dayType(m.date, holidays);
  return { ...m, type, official: type === OT.OFFICIAL, overtime: OT.overtime(m, type, hoursFor(m.date.slice(0, 7))) };
};
const monthRows = () => db.missions.filter(m => m.date.startsWith(month)).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.from - b.from).map(m => compute(m));
const tag = t => `<span class="tag ${t === OT.WEEKLY ? 'weekly' : t === OT.OFFICIAL ? 'official' : ''}">${t}</span>`;
function dayBar(s, type) {
  const h = hoursFor(s.date.slice(0, 7));
  const bar = (cls, a, b) => `<i class="${cls}" style="inset-inline-start:${a / 14.4}%;width:${(b - a) / 14.4}%"></i>`;
  const marks = [0, ...h, 1440];
  return `<div><div class="day" aria-hidden="true">${type === OT.WORK ? bar('work', ...h) : ''}${bar('out', s.from, s.to)}${OT.overtimeRanges(s, type, h).map(r => bar('ot', ...r)).join('')}</div>
    <div class="scale" aria-hidden="true">${marks.map(m => `<span style="inset-inline-start:${m / 14.4}%">${m === 1440 ? 24 : m % 60 ? OT.toTime(m) : m / 60}</span>`).join('')}</div></div>`;
}

/* ---------- العرض ---------- */
function render() {
  mergeHolidays();
  const rows = monthRows(), now = today(), sum = f => OT.hours(rows.filter(f).reduce((t, r) => t + r.overtime, 0));
  const title = OT.monthName(month), h = hoursFor(month), future = rows.some(r => r.date > now);
  $('monthName').textContent = title;
  $('stTitle').textContent = `بيان مأموريات ${title}`;
  $('stPerson').textContent = [db.person.name, db.person.dept].filter(Boolean).join(' — ');
  $('stHours').textContent = `مواعيد العمل الرسمية من ${OT.toTime(h[0])} إلى ${OT.toTime(h[1])}. الجمعة والسبت والإجازات الرسمية تُحسب بالكامل.`;
  $('ws').value = OT.toTime(h[0]); $('we').value = OT.toTime(h[1]);
  const stat = (v, l) => `<div><b>${v}</b><span>${l}</span></div>`;
  $('totals').innerHTML = `<div class="main"><b>${sum(() => true)} <small>ساعة</small></b><span>إجمالي الإضافي في ${title}</span></div>`
    + stat(sum(r => r.type === OT.WORK), 'أيام العمل') + stat(sum(r => r.type !== OT.WORK), 'العطلات والإجازات') + stat(rows.length, 'عدد المأموريات')
    + (future ? stat(sum(r => r.date <= now), 'منفذ لحد النهارده') + stat(sum(r => r.date > now), 'متوقع') : '');
  $('excel').disabled = $('print').disabled = !rows.length;
  $('excel').style.opacity = $('print').style.opacity = rows.length ? '' : .5;
  const clash = rows.find((r, i) => i && r.date === rows[i - 1].date && r.from < rows[i - 1].to);
  $('clash').hidden = !clash;
  $('clash').textContent = clash ? `فيه مأموريتين متداخلتين يوم ${OT.fmtDate(clash.date)}، وساعاتهم محسوبة مرتين. عدّل أو احذف واحدة.` : '';
  $('list').innerHTML = !rows.length ? `<p class="empty">مفيش مأموريات متسجلة في ${title}.</p>` : `<table>
    <thead><tr><th class="c-n">م</th><th>التاريخ</th><th>الفرع</th><th>الغرض من المأمورية</th><th>من – إلى</th><th>نوع اليوم</th><th class="c-total">المدة</th><th>الإضافي</th><th class="c-act"><span aria-label="إجراءات"></span></th></tr></thead>
    <tbody>${rows.map((r, i) => `<tr class="${r.date > now ? 'future' : ''}">
      <td class="c-n">${i + 1}</td><td class="c-date nowrap"><span class="d">${OT.dayName(r.date)}</span> ${OT.fmtDate(r.date)}</td>
      <td class="c-branch wide">${esc(r.branch)}</td><td class="c-purpose wide">${esc(r.purpose)}</td>
      <td class="c-time nowrap">${OT.toTime(r.from)} – ${OT.toTime(r.to)}</td>
      <td class="c-type">${tag(r.type)}${r.official && holidays[r.date] ? `<br><small>${esc(holidays[r.date])}</small>` : ''}</td>
      <td class="c-total">${OT.hours(r.to - r.from)}</td><td class="c-ot otv">${OT.hours(r.overtime)}</td>
      <td class="c-act nowrap"><button type="button" class="link" data-edit="${esc(r.id)}" aria-label="تعديل مأمورية ${esc(r.branch)}">تعديل</button><button type="button" class="link" data-del="${esc(r.id)}" aria-label="حذف مأمورية ${esc(r.branch)}">حذف</button></td></tr>`).join('')}</tbody>
    <tfoot><tr><td class="c-n"></td><td>الإجمالي</td><td></td><td></td><td></td><td></td><td class="c-total">${OT.hours(rows.reduce((t, r) => t + r.to - r.from, 0))}</td><td class="otv">${sum(() => true)}</td><td class="c-act"></td></tr></tfoot></table>`;
  $('branches').innerHTML = [...new Set(db.missions.map(m => m.branch))].sort().map(b => `<option value="${esc(b)}">`).join('');
  if (!document.activeElement?.dataset.holname) renderPreview();
  renderSettings();
}

const formHolidays = () => {
  const h = { ...holidays };
  for (const [d, n] of Object.entries(pendingHol)) n === null ? delete h[d] : h[d] = n;
  return h;
};
const formSegments = () => {
  const d = $('date').value, f = $('from').value, t = $('to').value;
  return OT.validDate(d) && f && t ? OT.split(d, OT.toMin(f), OT.toMin(t)) : null;
};
function renderPreview() {
  const d = $('date').value, valid = OT.validDate(d), hol = formHolidays();
  $('dayName').textContent = valid ? OT.dayName(d) : '';
  const segs = formSegments(), list = segs || (valid ? [{ date: d }] : []);
  $('preview').innerHTML = (segs?.length > 1 ? '<p class="hint">المأمورية عدّت نص الليل، فهتتسجل على يومين وكل يوم بنوعه.</p>' : '') + list.map(s => {
    const type = OT.dayType(s.date, hol), on = type === OT.OFFICIAL;
    const ot = segs ? OT.overtime(s, type, hoursFor(s.date.slice(0, 7))) : null;
    return `<div class="seg"><div class="segrow"><span>${segs?.length > 1 ? OT.dayName(s.date) + ' ' : ''}${tag(type)}</span>${ot === null ? '' : `<span>الإضافي <b>${OT.hours(ot)}</b> ساعة</span>`}</div>
      ${segs ? dayBar(s, type) : ''}
      ${type === OT.WEEKLY ? '' : `<label class="check"><input type="checkbox" data-hol="${s.date}" ${on ? 'checked' : ''}>اليوم ده إجازة رسمية</label>`}
      ${on ? `<input data-holname="${s.date}" maxlength="60" aria-label="المناسبة" placeholder="المناسبة، مثال: عيد الأضحى" value="${esc(hol[s.date])}">` : ''}</div>`;
  }).join('');
}

function renderSettings() {
  for (const [i, k] of [['pName', 'name'], ['pDept', 'dept']]) if (document.activeElement !== $(i)) $(i).value = db.person[k];
  const moveDate = $('moveTo')?.value;
  const y = month.slice(0, 4), all = [...new Set([...Object.keys(holidays), ...Object.keys(db.holidays)])].filter(d => d.startsWith(y)).sort();
  $('holYear').textContent = `إجازات ${y}`;
  $('holList').innerHTML = all.map(d => {
    const on = d in holidays, name = on ? holidays[d] : HOLIDAYS[d];
    if (!on && !name) return '';
    const label = `${OT.dayName(d)} ${OT.fmtDate(d)}${name ? ' — ' + esc(name) : ''}`;
    if (!on) return `<li class="off"><span><s>${label}</s> يوم عادي</span><button type="button" class="link" data-restore="${d}">إرجاع</button></li>`;
    return `<li><span>${label}${d in db.holidays ? ' <small class="hint">(تعديلك)</small>' : ''}</span><span class="nowrap"><button type="button" class="link" data-move="${d}">ترحيل</button> <button type="button" class="link" data-unhol="${d}">إزالة</button></span></li>`
      + (moving === d ? `<li class="move"><label>اليوم الجديد <input id="moveTo" type="date" value="${moveDate || d}"></label><button type="button" class="primary" id="moveOk">نقل الإجازة</button></li>` : '');
  }).join('') || `<li class="hint">مفيش إجازات متسجلة في ${y}.</li>`;
  $('lastBackup').textContent = db.lastBackup ? `آخر نسخة: ${OT.fmtDate(db.lastBackup)}` : 'لسه ما نزلتش أي نسخة.';
}

let toastTimer;
function toast(text, undo, label = 'تراجع') {
  const t = $('toast'), b = t.querySelector('button');
  t.querySelector('span').textContent = text;
  b.hidden = !undo; b.textContent = label; b.onclick = () => { t.hidePopover(); undo(); };
  if (t.matches(':popover-open')) t.hidePopover();
  t.showPopover();
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.matches(':popover-open') && t.hidePopover(), undo ? 8000 : 5000);
}

/* ---------- نموذج التسجيل ---------- */
function resetForm() {
  editing = null; pendingHol = {};
  for (const i of ['branch', 'purpose', 'from', 'to']) $(i).value = '';
  $('date').value = today();
  $('formTitle').textContent = 'مأمورية جديدة'; $('save').textContent = 'حفظ المأمورية';
  $('cancel').hidden = true; $('form').classList.remove('editing'); fail('');
  renderPreview();
}
function fail(msg, el) { $('error').textContent = msg; $('error').hidden = !msg; if (msg && el) $(el).focus(); }
$('form').addEventListener('submit', e => {
  e.preventDefault();
  const branch = $('branch').value.trim(), purpose = $('purpose').value.trim();
  if (!branch) return fail('اكتب اسم الفرع.', 'branch');
  if (!purpose) return fail('اكتب الغرض من المأمورية.', 'purpose');
  if (!OT.validDate($('date').value)) return fail('اختار تاريخ المأمورية.', 'date');
  if (!$('from').value) return fail('حدد ساعة بدء المأمورية.', 'from');
  if (!$('to').value) return fail('حدد ساعة نهاية المأمورية.', 'to');
  const segs = formSegments();
  if (!segs) return fail('ساعة البداية هي نفس ساعة النهاية.', 'to');
  const clash = db.missions.find(m => m.id !== editing && segs.some(s => s.date === m.date && s.from < m.to && m.from < s.to));
  if (clash) return fail(`الوقت ده متداخل مع مأمورية «${clash.branch}» يوم ${OT.fmtDate(clash.date)} من ${OT.toTime(clash.from)} إلى ${OT.toTime(clash.to)}.`, 'from');
  const was = editing;
  const prevMonth = month;
  month = segs[0].date.slice(0, 7);
  const ok = commit(n => {
    n.missions = n.missions.filter(m => m.id !== was);
    segs.forEach((s, i) => n.missions.push({ id: i === 0 && was ? was : newId(), branch, purpose, ...s, updated: Date.now() }));
    for (const s of segs) if (s.date in pendingHol) setHoliday(n, s.date, pendingHol[s.date]?.trim() ?? null);
  });
  if (!ok) { month = prevMonth; return; }
  resetForm();
  toast(was ? 'اتحفظ التعديل.' : segs.length > 1 ? 'اتسجلت المأمورية على يومين.' : 'اتسجلت المأمورية.');
});
$('cancel').onclick = resetForm;
for (const i of ['date', 'from', 'to']) $(i).addEventListener('input', () => { fail(''); renderPreview(); });
$('preview').addEventListener('change', e => {
  const d = e.target.dataset.hol; if (!d) return;
  pendingHol[d] = e.target.checked ? (holidays[d] ?? HOLIDAYS[d] ?? '') : null;
  renderPreview(); $('preview').querySelector(`[data-hol="${d}"]`)?.focus();
});
$('preview').addEventListener('input', e => { const d = e.target.dataset.holname; if (d) pendingHol[d] = e.target.value; });

$('list').addEventListener('click', e => {
  const { edit, del } = e.target.dataset;
  if (edit) {
    const m = db.missions.find(x => x.id === edit); if (!m) return;
    resetForm(); editing = m.id;
    $('branch').value = m.branch; $('purpose').value = m.purpose; $('date').value = m.date;
    $('from').value = OT.toTime(m.from); $('to').value = OT.toTime(m.to);
    $('formTitle').textContent = 'تعديل المأمورية'; $('save').textContent = 'حفظ التعديل';
    $('cancel').hidden = false; $('form').classList.add('editing');
    renderPreview(); $('form').scrollIntoView({ block: 'start' }); $('branch').focus({ preventScroll: true });
  }
  if (del) {
    const m = db.missions.find(x => x.id === del); if (!m) return;
    if (!commit(n => { n.missions = n.missions.filter(x => x.id !== del); })) return;
    if (editing === del) resetForm();
    toast('اتحذفت المأمورية.', () => commit(n => { if (!n.missions.some(x => x.id === m.id)) n.missions.push(m); }));
  }
});

/* ---------- الشهر والبيان ---------- */
const go = n => { month = OT.addMonths(month, n); render(); };
$('prev').onclick = () => go(-1); $('next').onclick = () => go(1);
for (const i of ['ws', 'we']) $(i).addEventListener('change', () => {
  if (!$('ws').value || !$('we').value) return render();
  const h = [OT.toMin($('ws').value), OT.toMin($('we').value) || 1440];
  if (h[0] >= h[1]) { render(); return toast('بداية العمل لازم تكون قبل نهايته.'); }
  if (commit(n => { n.monthHours[month] = h; })) toast(`اتحدثت مواعيد ${OT.monthName(month)} واتحسب الإضافي من جديد.`);
});
function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
const statementBlob = () => {
  const end = OT.monthEnd(month), now = today();
  return buildStatement({ ym: month, rows: monthRows(), hours: hoursFor(month), cutoff: now < end ? now : end, person: $('stPerson').textContent });
};
$('excel').onclick = () => download(statementBlob(), `بيان مأموريات ${OT.monthName(month)}.xlsx`);
$('print').onclick = () => { const t = document.title; document.title = $('stTitle').textContent; print(); document.title = t; };

/* ---------- الإعدادات ---------- */
$('openSettings').onclick = () => $('settings').showModal();
$('closeSettings').onclick = () => $('settings').close();
for (const [i, k] of [['pName', 'name'], ['pDept', 'dept']]) $(i).addEventListener('change', e => { const v = e.target.value.trim(); commit(n => { n.person[k] = v; }); });
$('holForm').addEventListener('submit', e => {
  e.preventDefault();
  const a = $('hFrom').value, b = $('hTo').value || a, name = $('hName').value.trim();
  if (!OT.validDate(a) || !OT.validDate(b) || b < a || OT.addDays(a, 31) < b) return toast('راجع تواريخ الإجازة: النهاية بعد البداية وبحد أقصى شهر.');
  if (commit(n => { for (let d = a; d <= b; d = OT.addDays(d, 1)) setHoliday(n, d, name); })) { e.target.reset(); toast('اتضافت الإجازة واتحسبت مأمورياتها بالكامل.'); }
});
$('holList').addEventListener('click', e => {
  const { unhol, move, restore } = e.target.dataset;
  if (unhol) commit(n => setHoliday(n, unhol, null));
  if (restore) commit(n => setHoliday(n, restore, HOLIDAYS[restore]));
  if (move) { $('moveTo')?.remove(); moving = moving === move ? '' : move; renderSettings(); $('moveTo')?.focus(); }
  if (e.target.id === 'moveOk') {
    const from = moving, to = $('moveTo').value, name = holidays[from];
    if (!OT.validDate(to)) return toast('اختار اليوم الجديد للإجازة.');
    if (to in holidays) return toast('اليوم ده إجازة رسمية بالفعل.');
    if (commit(n => { setHoliday(n, from, null); setHoliday(n, to, name); })) { moving = ''; renderSettings(); toast(`اترحّلت الإجازة إلى ${OT.dayName(to)} ${OT.fmtDate(to)}.`); }
  }
});
function backup() {
  const ok = commit(n => { n.lastBackup = today(); });
  if (ok) download(new Blob([JSON.stringify({ ...db, sync: undefined }, null, 1)], { type: 'application/json' }), `نسخة مأمورياتي ${today()}.json`);
  return ok;
}
$('backup').onclick = () => { if (broken) toast('البيانات المحفوظة غير مقروءة، فمفيش نسخة سليمة تتنزل.'); else backup(); };
// أول فتح في كل شهر على الكمبيوتر بس؛ sync.js بينادي عليها بعد المزامنة عشان النسخة تبقى كاملة
function autoBackup() {
  if (broken || document.hidden || !db.missions.length || db.lastBackup.slice(0, 7) === today().slice(0, 7) || !matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  if (backup()) toast('نزلت نسخة الشهر الاحتياطية في فولدر التنزيلات.');
}
$('restore').onclick = () => $('file').click();
$('file').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  let inc; try { inc = clean(JSON.parse(await f.text())); } catch { return toast('الملف ده مش نسخة احتياطية صالحة. مفيش حاجة اتغيرت.'); }
  if (broken) {
    if (!confirm('البيانات القديمة على الجهاز غير مقروءة. تستبدلها بالنسخة دي؟')) return;
    broken = false; db = blank();
  }
  let added = 0, updated = 0, skipped = 0;
  const ok = commit(n => {
    for (const m of inc.missions) {
      const i = n.missions.findIndex(x => x.id === m.id);
      const clash = n.missions.some(x => x.id !== m.id && x.date === m.date && x.from < m.to && m.from < x.to);
      if (i >= 0 && n.missions[i].updated >= m.updated) continue;
      if (clash) { skipped++; continue; }
      if (i >= 0) { n.missions[i] = m; updated++; } else { n.missions.push(m); added++; }
    }
    n.holidays = { ...inc.holidays, ...n.holidays }; n.monthHours = { ...inc.monthHours, ...n.monthHours };
    for (const k of ['name', 'dept']) n.person[k] ||= inc.person[k];
    if (added) month = inc.missions.map(m => m.date).sort().at(-1).slice(0, 7);
  });
  if (ok) { $('settings').close(); toast(`اتضاف ${added}، واتحدث ${updated}${skipped ? `، واتساب ${skipped} لتداخل الوقت مع مأموريات موجودة` : ''}.`); }
});

/* ---------- التشغيل ---------- */
// تنبيه لو تحديث الإجازات واقف: التاريخ بيتجدد مرة كل شهر على الأقل، فـ 45 يوم معناها إن فيه مشكلة
function showStale() {
  const days = (Date.parse(today()) - Date.parse(HOLIDAYS_CHECKED)) / 864e5;
  $('stale').hidden = days <= 45;
  $('staleDays').textContent = `${OT.fmtDate(HOLIDAYS_CHECKED)} (${days} يوم)`;
}
$('staleOpen').onclick = () => { $('settings').showModal(); $('holYear').scrollIntoView({ block: 'start' }); };
// لو التطبيق فضل مفتوح لبعد نص الليل: ينقل لليوم والشهر الجديد، إلا لو المستخدم في نص تسجيل
let lastDay = today();
function newDay() {
  const now = today(), idle = !editing && !['branch', 'purpose', 'from', 'to'].some(i => $(i).value);
  if (now === lastDay || !idle) return;
  if ($('date').value === lastDay) $('date').value = now;
  if (month === lastDay.slice(0, 7)) month = now.slice(0, 7);
  lastDay = now; render(); showStale();
}
setInterval(newDay, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) newDay(); });
addEventListener('storage', e => { if (e.key === KEY) { broken = false; load(); render(); } });
load(); mergeHolidays(); resetForm(); render();
navigator.storage?.persist?.();
if (location.protocol.startsWith('http')) {
  const l = document.createElement('link'); l.rel = 'manifest'; l.href = 'manifest.webmanifest'; document.head.append(l);
  const sw = navigator.serviceWorker, hadOld = !!sw?.controller;
  let updated = false;
  // بنستنى فحص التحديث الأول، عشان التنبيه ما يظهرش لو فيه نسخة جديدة نازلة حالًا
  if (sw) sw.register('sw.js').then(r => r.update()).then(r => { if (!updated && !(hadOld && (r.installing || r.waiting))) showStale(); }).catch(showStale);
  else showStale();
  sw?.ready.then(r => document.addEventListener('visibilitychange', () => { if (!document.hidden) r.update().catch(() => {}); }));
  sw?.addEventListener('controllerchange', () => { updated = hadOld; if (hadOld) { $('stale').hidden = true; toast('نزل تحديث للتطبيق.', () => location.reload(), 'شغّله'); } });
} else showStale();
