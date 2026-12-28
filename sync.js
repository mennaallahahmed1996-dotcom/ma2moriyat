'use strict';
// مزامنة اختيارية مع Supabase. التطبيق بيشتغل كامل من غيرها، والتعديلات الأوفلاين بتستنى في db.sync.dirty
const API = 'https://ugwxymnesncmrveojkbe.supabase.co';
const API_KEY = 'sb_publishable_RFQBNzccMX_lMeYDnQKdOQ_b2q_gzUh'; // مفتاح عام؛ الحماية من RLS
const SESSION = 'ma2moriyat.session', TABLE = '/rest/v1/ma2moriyat_items';
const getSession = () => { try { return JSON.parse(localStorage.getItem(SESSION)); } catch { return null; } };
let syncNote = '', syncing = false, syncAgain = false, syncTimer;

async function call(path, { token, headers, ...opt } = {}) {
  const r = await fetch(API + path, { ...opt, signal: AbortSignal.timeout(20000), headers: { apikey: API_KEY, 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...headers } });
  const text = await r.text();
  if (!r.ok) throw Object.assign(new Error(text.slice(0, 200)), { status: r.status });
  return text ? JSON.parse(text) : null;
}
function keepSession(s) {
  localStorage.setItem(SESSION, JSON.stringify({ access: s.access_token, refresh: s.refresh_token, exp: Date.now() + s.expires_in * 1000, uid: s.user.id, email: s.user.email }));
}
async function freshSession() {
  const s = getSession();
  if (s && s.exp - Date.now() < 60000) {
    keepSession(await call('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: JSON.stringify({ refresh_token: s.refresh }) }));
    return getSession();
  }
  return s;
}

async function exchange() {
  const s = await freshSession();
  if (!s) return;
  commit(n => {
    const y = n.sync, first = y.uid !== s.uid;
    if (first) { y.uid = s.uid; y.since = ''; }
    for (const [k, v] of Object.entries(flatten(n))) if (first || !(k in y.t)) { y.t[k] ||= v.updated || 1; y.dirty[k] = 1; }
  }, true);
  // سحب: بنرجع 10 ثواني لورا عشان ما نفوّتش حفظ كان شغال في نفس اللحظة؛ التكرار مالوش تأثير
  const since = db.sync.since ? new Date(Date.parse(db.sync.since) - 10000).toISOString() : '1970-01-01T00:00:00Z';
  const rows = [];
  for (let page; !page || page.length === 1000;) {
    page = await call(`${TABLE}?select=key,data,updated,server_at&server_at=gt.${encodeURIComponent(since)}&order=server_at,key&limit=1000&offset=${rows.length}`, { token: s.access });
    rows.push(...page);
  }
  if (rows.length && !commit(n => {
    for (const r of rows) {
      if ((n.sync.t[r.key] || 0) >= r.updated) continue;
      setItem(n, r.key, r.data); n.sync.t[r.key] = r.updated; delete n.sync.dirty[r.key];
    }
    n.sync.since = rows.at(-1).server_at;
  }, true)) throw new Error('local save failed');
  // رفع
  const flat = flatten(db), out = Object.keys(db.sync.dirty).map(key => ({ user_id: s.uid, key, data: flat[key] ?? null, updated: db.sync.t[key] }));
  for (let i = 0; i < out.length; i += 200) {
    const part = out.slice(i, i + 200);
    await call(`${TABLE}?on_conflict=user_id,key`, { method: 'POST', token: s.access, headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(part) });
    commit(n => { for (const p of part) if (n.sync.t[p.key] === p.updated) delete n.sync.dirty[p.key]; }, true);
  }
}
async function sync() {
  if (!getSession() || broken) { showSync(); return autoBackup(); }
  if (syncing) { syncAgain = true; return; }
  syncing = true; syncNote = 'بيزامن…'; showSync();
  try {
    const run = () => exchange();
    await (navigator.locks ? navigator.locks.request('ma2moriyat-sync', run) : run());
    syncNote = 'متزامن'; autoBackup();
  } catch (e) {
    if (e.status === 401 || (e.status === 400 && /refresh/i.test(e.message))) { localStorage.removeItem(SESSION); syncNote = 'سجّل الدخول تاني'; }
    else syncNote = e.status ? 'المزامنة فشلت، هنحاول تاني' : 'أوفلاين، هيتزامن لما النت يرجع';
    if (e.status) console.error('sync', e.status, e.message);
  }
  syncing = false; showSync();
  if (syncAgain) { syncAgain = false; syncSoon(); }
}
function syncSoon() { clearTimeout(syncTimer); syncTimer = setTimeout(sync, 800); }

function showSync() {
  const s = getSession(), waiting = Object.keys(db.sync.dirty).length;
  $('syncState').textContent = $('syncInfo').textContent = s || syncNote === 'سجّل الدخول تاني' ? syncNote : '';
  $('loginForm').hidden = !!s; $('account').hidden = !s;
  $('accountName').textContent = s ? s.email : '';
  if (s && waiting && !syncing) $('syncInfo').textContent += ` (${waiting} تعديل مستني يترفع)`;
  $('storeHint').textContent = s ? 'بياناتك بتتزامن بين أجهزتك، وعلى الكمبيوتر بتنزل نسخة احتياطية لوحدها أول ما تفتح التطبيق كل شهر.' : 'بياناتك محفوظة على الجهاز ده بس، وعلى الكمبيوتر بتنزل نسخة احتياطية لوحدها كل شهر. سجّل الدخول عشان تتزامن بين أجهزتك.';
}
$('loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  const b = $('loginBtn'), say = t => { $('loginError').textContent = t; $('loginError').hidden = !t; };
  say(''); b.disabled = true;
  try {
    keepSession(await call('/auth/v1/token?grant_type=password', { method: 'POST', body: JSON.stringify({ email: $('email').value.trim(), password: $('password').value }) }));
    $('password').value = ''; sync();
  } catch (err) {
    say(!err.status ? 'مفيش اتصال بالإنترنت.' : err.status === 400 ? 'الإيميل أو كلمة السر غلط.' : 'الدخول فشل، حاول كمان شوية.');
  }
  b.disabled = false;
});
$('syncNow').onclick = sync;
$('logout').onclick = async () => {
  if (Object.keys(db.sync.dirty).length && !confirm('فيه تعديلات لسه ما اترفعتش. هتفضل على الجهاز ده وتترفع لما تدخل تاني. تخرج؟')) return;
  const s = getSession(); localStorage.removeItem(SESSION); syncNote = ''; showSync();
  if (s) call('/auth/v1/logout?scope=local', { method: 'POST', token: s.access }).catch(() => {});
};
addEventListener('online', sync);
document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
setInterval(() => { if (!document.hidden) sync(); }, 60000);
addEventListener('storage', e => { if (e.key === SESSION) showSync(); });
showSync(); sync();
