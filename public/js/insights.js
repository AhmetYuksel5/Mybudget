// "Bu ay ne oldu?" özeti, Bakılacaklar kutusu ve gruplu işlem listesi.
// Her şey cihazda, şifresi çözülmüş kayıtlardan hesaplanır; yapay zeka kullanılmaz.
import * as G from "./groups.js";
let ctx;
export function init(c) { ctx = c; }
/** İşyerini tanıtan metin (gruplama ve öğrenme için) */
export const textOf = (t) => t.store || t.bankNote || t.note || "";
/** Anahtar başına bir örnek metin (tüm kayıtlardan) */
export function samplesOf(keys) {
  return keys.map((k) => { const t = ctx.state.allTx.find((x) => merchantOf(x).key === k); return t ? textOf(t) : k; });
}
/** Bir grubun otomatik (öğrenilmiş kuralla) yakaladığı işyerleri: anahtar -> ad */
export function autoMembers(groups, gid) {
  const out = new Map();
  ctx.state.allTx.forEach((t) => {
    if (t.planned || t.type === "transfer" || t.type === "work") return;
    const r = G.groupFor(textOf(t), groups);
    if (r?.auto && r.group.id === gid) { const m = merchantOf(t); out.set(m.key, m.name); }
  });
  return out;
}

const FIXED_RE = /kira|aidat|fatura|kredi|sigorta|okul|eğitim|egitim|abonelik|internet|telefon|vergi|kreş|kres/i;
const real = (t) => !t.planned && (t.type === "expense" || t.type === "income");
const amt = (t) => ctx.helpers.conv(t.amount, t.currency);
const sum = (list) => list.reduce((a, t) => a + amt(t), 0);
const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const dayNum = (ds) => { const [y, m, d] = ds.split("-").map(Number); return Date.UTC(y, m - 1, d) / 864e5; };
const shift = (key, n) => { const [y, m] = key.split("-").map(Number); const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };

/** Gruplama ve karşılaştırma için işyeri: fiş mağazası > ekstre metni > not; yoksa kategori */
export function merchantOf(t) {
  const src = t.store || t.bankNote || t.note || "";
  const key = ctx.fb.merchantKey(src);
  if (key) return { key, name: t.store || ctx.fb.shortName(src) || src };
  const c = ctx.helpers.catById(t.categoryId);
  return { key: "cat:" + t.categoryId, name: c.name };
}

/** Son 6 dönemde düzenli tekrar eden giderler (abonelik/fatura): işyeri -> {name, months, avg, last, prevAvg} */
export function subscriptions(month = ctx.state.month) {
  const { periodRange, periodOf } = ctx.helpers;
  const from = periodRange(shift(month, -5)).start, to = periodRange(month).end;
  const groups = new Map();
  ctx.state.allTx.filter((t) => real(t) && t.type === "expense" && t.date >= from && t.date <= to).forEach((t) => {
    const m = merchantOf(t);
    if (m.key.startsWith("cat:")) return;
    (groups.get(m.key) || groups.set(m.key, { name: m.name, list: [] }).get(m.key)).list.push(t);
  });
  const out = new Map();
  for (const [key, g] of groups) {
    const byP = new Map();
    g.list.forEach((t) => byP.set(periodOf(t.date), (byP.get(periodOf(t.date)) || 0) + amt(t)));
    const vals = [...byP.values()];
    if (byP.size < 2 || g.list.length / byP.size > 1.5) continue;
    const min = Math.min(...vals), max = Math.max(...vals);
    if (max > min * 1.35) continue;
    const periods = [...byP.keys()].sort();
    const cur = byP.get(month);
    const before = periods.filter((p) => p < month).map((p) => byP.get(p));
    out.set(key, { key, name: g.name, months: byP.size, periods, avg: vals.reduce((a, b) => a + b, 0) / vals.length, cur,
      prevAvg: before.length ? before.reduce((a, b) => a + b, 0) / before.length : 0 });
  }
  return out;
}

/** Sabit gider: düzenli kayıt, taksit, kira/fatura türü kategori ya da tekrar eden abonelik */
export function isFixed(t, subs) {
  if (t.recurringId || t.inst) return true;
  if (FIXED_RE.test(ctx.helpers.catById(t.categoryId).name) || FIXED_RE.test(ctx.helpers.catById(ctx.helpers.rootId(t.categoryId)).name)) return true;
  const s = subs?.get(merchantOf(t).key);
  return !!s && s.months >= 3;
}

/** Seçili dönemin sade özeti */
export function summary() {
  const { state } = ctx;
  const { periodRange, todayStr, periodOf, conv } = ctx.helpers;
  const month = state.month;
  const r = periodRange(month), today = todayStr();
  const tx = state.allTx.filter((t) => real(t) && t.date >= r.start && t.date <= r.end);
  const exp = tx.filter((t) => t.type === "expense"), inc = tx.filter((t) => t.type === "income");
  const income = sum(inc), expense = sum(exp);
  const pr = periodRange(shift(month, -1));
  const prevExp = sum(state.allTx.filter((t) => real(t) && t.type === "expense" && t.date >= pr.start && t.date <= pr.end));

  // Kategori değişimi (bölünmüş fişler parçalarıyla)
  const byCat = (list) => { const o = {}; list.forEach((t) => ctx.helpers.txParts(t).forEach((p) => { const r = ctx.helpers.rootId(p.categoryId); o[r] = (o[r] || 0) + conv(p.amount, t.currency); })); return o; };
  const cur = byCat(exp), prev = byCat(state.allTx.filter((t) => real(t) && t.type === "expense" && t.date >= pr.start && t.date <= pr.end));
  const top = Object.entries(cur).sort((a, b) => b[1] - a[1])[0];
  const rise = Object.entries(cur).map(([id, v]) => [id, v - (prev[id] || 0), prev[id] || 0]).filter((x) => x[2] > 0).sort((a, b) => b[1] - a[1])[0];
  const biggest = [...exp].sort((a, b) => amt(b) - amt(a))[0];

  const subs = subscriptions(month);
  const fixed = sum(exp.filter((t) => isFixed(t, subs)));

  // Önümüzdeki gelire (maaş vb.) kadar günlük harcanabilir: yalnızca içinde bulunulan dönemde
  let daily = null;
  if (periodOf(today) === month) {
    const events = ctx.helpers.buildEvents(r.end.slice(0, 7)).filter((e) => e.planned && e.date >= r.start);
    const nextInc = events.filter((e) => e.type === "income" && e.date > today).sort((a, b) => a.date.localeCompare(b.date))[0];
    const horizon = nextInc && nextInc.date <= r.end ? nextInc.date : null; // bu tarih hariç
    const until = horizon || r.end;
    const pending = events.filter((e) => (horizon ? e.date < horizon : e.date <= r.end));
    const plannedIn = sum(pending.filter((e) => e.type === "income")), plannedOut = sum(pending.filter((e) => e.type === "expense"));
    const days = Math.max(1, dayNum(until) - dayNum(today) + (horizon ? 0 : 1));
    const left = income - expense + plannedIn - plannedOut;
    daily = { left, days, perDay: left / days, plannedOut, plannedIn, horizon, nextName: nextInc?.note || "" };
  }
  const loanIn = sum(state.allTx.filter((t) => !t.planned && t.type === "loan" && t.date >= r.start && t.date <= r.end));
  // Kredi parası "harcanabilir" sayılmaz: günlük tutar yalnızca gelirden hesaplanır
  const cash = sum(exp.filter((t) => ctx.helpers.catById(t.categoryId).name === "Nakit"));
  return { loanIn, cash, month, income, expense, prevExp, top, rise, biggest, fixed, variable: expense - fixed, daily, count: exp.length };
}

// ---------- Bakılacaklar ----------
const LABEL = {
  loanincome: "Kredi gelir sayılmış olabilir", loanplan: "Kredinin ödeme planı girilmedi",
  uncat: "Kategorisi belli değil", large: "Olağandışı büyük harcama", dup: "Olası çift çekim",
  subnew: "Yeni düzenli ödeme olabilir", subup: "Düzenli ödemenin tutarı arttı",
};
/** Dönemde gözden geçirilmesi gereken kayıtlar: [{kind, tx, text}] (onaylananlar hariç) */
export function reviewQueue(month = ctx.state.month) {
  const { state } = ctx;
  const { periodRange, money, catById } = ctx.helpers;
  const r = periodRange(month);
  const list = state.allTx.filter((t) => real(t) && t.date >= r.start && t.date <= r.end);
  const out = [];
  const seen = new Set();
  const push = (kind, tx, text) => { if (tx.reviewed || seen.has(tx.id)) return; seen.add(tx.id); out.push({ kind, tx, label: LABEL[kind], text }); };

  // Olası çift çekim: aynı işyeri, aynı tutar, en fazla 1 gün arayla
  const byKey = new Map();
  list.forEach((t) => {
    const k = `${t.type}|${merchantOf(t).key}|${Number(t.amount).toFixed(2)}`;
    (byKey.get(k) || byKey.set(k, []).get(k)).push(t);
  });
  for (const g of byKey.values()) {
    if (g.length < 2) continue;
    g.sort((a, b) => a.date.localeCompare(b.date));
    for (let i = 1; i < g.length; i++)
      if (dayNum(g[i].date) - dayNum(g[i - 1].date) <= 1 && !g[i].inst) push("dup", g[i], `${g[i - 1].date} tarihinde de aynı tutar var`);
  }

  // Olağandışı büyük: kategorideki son 6 dönemin tipik tutarının 3 katı
  const hist = state.allTx.filter((t) => real(t) && t.type === "expense" && t.date >= periodRange(shift(month, -5)).start && t.date <= r.end);
  list.filter((t) => t.type === "expense" && !t.recurringId && !t.inst).forEach((t) => {
    const others = hist.filter((o) => o.categoryId === t.categoryId && o.id !== t.id).map(amt);
    const typical = median(others);
    const a = amt(t);
    if (others.length >= 3 ? a >= Math.max(1000, typical * 3) : a >= 5000)
      push("large", t, others.length >= 3 ? `${catById(t.categoryId).name} için genelde ${money(typical, undefined, 0)}` : `${catById(t.categoryId).name} · tek seferde büyük tutar`);
  });

  // Düzenli ödemeler: ilk kez görülen ya da tutarı artan
  const subs = subscriptions(month);
  for (const s of subs.values()) {
    if (!s.cur) continue;
    const last = list.filter((t) => t.type === "expense" && merchantOf(t).key === s.key).sort((a, b) => b.date.localeCompare(a.date))[0];
    if (!last || last.recurringId) continue;
    if (s.months === 2 && s.periods[0] === shift(month, -1)) push("subnew", last, `${s.name}: son 2 dönemdir ~${money(s.avg, undefined, 0)}`);
    else if (s.prevAvg && s.cur > s.prevAvg * 1.08 && s.cur - s.prevAvg >= 10) push("subup", last, `${money(s.prevAvg, undefined, 0)} → ${money(s.cur, undefined, 0)}`);
  }

  // Kategorisiz ("Diğer" ya da silinmiş kategori)
  const otherIds = new Set(state.categories.filter((c) => /diğer/i.test(c.name)).map((c) => c.id));
  list.filter((t) => !t.splits?.length && (otherIds.has(t.categoryId) || !state.categories.some((c) => c.id === t.categoryId)))
    .forEach((t) => push("uncat", t, t.bankNote || t.note || ""));

  // Kredi: gelir olarak kaydedilmiş kredi girişi ya da ödeme planı olmayan kredi
  state.allTx.filter((t) => t.type === "loan" && !t.loan && !t.reviewed).forEach((t) => push("loanplan", t, "Taksitler plana eklensin ki aylık yükün görünsün"));
  list.filter((t) => t.type === "income" && (/kredi/i.test(catById(t.categoryId).name) || ctx.cat?.isLoanText(t.bankNote || t.note)))
    .forEach((t) => push("loanincome", t, "Kredi borçtur, gelir değildir: taksitleriyle birlikte kaydedelim"));
  const order = { loanincome: -2, loanplan: -1, dup: 0, large: 1, subup: 2, subnew: 3, uncat: 4 };
  return out.sort((a, b) => order[a.kind] - order[b.kind] || b.tx.date.localeCompare(a.tx.date));
}

// ---------- Gruplu liste ----------
/** İşlemleri işyerine göre gruplar; tek işlemli küçük giderler "Küçük harcamalar"da toplanır.
 *  Sonuç: [{key, name, list, total, type}] (toplama göre büyükten küçüğe), tekli büyük kayıtlar list.length === 1 */
export function groupTx(list, smallLimit = 250) {
  const groups = new Map();
  const custom = ctx.state.profile?.txGroups || [];
  list.forEach((t) => {
    let m, gid = null;
    if (t.planned) m = { key: "plan", name: "Planlananlar" };
    else if (t.type === "transfer") m = { key: "transfer", name: "Hesaplar arası transferler" };
    else if (t.type === "work") m = { key: "work", name: "İş avansı / harcamaları" };
    else {
      const r = G.groupFor(textOf(t), custom);
      if (r) { gid = r.group.id; m = { key: "g:" + gid, name: r.group.name }; t._auto = r.auto; }
      else { m = merchantOf(t); t._auto = false; }
    }
    const k = `${t.type}|${m.key}`;
    const mk = gid || m.key.startsWith("cat:") || ["plan", "transfer", "work"].includes(m.key) ? null : m.key;
    (groups.get(k) || groups.set(k, { key: k, name: m.name, type: t.type, list: [], gid, mkey: mk }).get(k)).list.push(t);
  });
  const out = [];
  const small = { key: "small", name: "Küçük harcamalar", type: "expense", list: [], small: true };
  for (const g of groups.values()) {
    if (!g.gid && g.list.length === 1 && g.type === "expense" && !g.list[0].planned && amt(g.list[0]) < smallLimit) small.list.push(g.list[0]);
    else out.push(g);
  }
  if (small.list.length === 1) out.push({ ...small, name: small.list[0].note, small: false, mkey: merchantOf(small.list[0]).key });
  else if (small.list.length) out.push(small);
  out.forEach((g) => { g.total = sum(g.list); g.list.sort((a, b) => b.date.localeCompare(a.date)); });
  return out.sort((a, b) => (a.key === "small") - (b.key === "small") || b.total - a.total);
}
