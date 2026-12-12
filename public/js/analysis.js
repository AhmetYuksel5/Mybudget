// Harcama analizi: kategori/işyeri/abonelik/ürün/fiyat + yapay zeka stratejisi
let ctx;
import { analyzeKitchen } from "./kitchen.js";
const MONTHS = ["Oca", "Şub", "Mar", "Nis", "May", "Haz", "Tem", "Ağu", "Eyl", "Eki", "Kas", "Ara"];

const shift = (key, d) => {
  const [y, m] = key.split("-").map(Number);
  const x = new Date(y, m - 1 + d, 1);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}`;
};
const norm = (s) => String(s || "").toLocaleLowerCase("tr").replace(/\s+/g, " ").trim();

/** İşyeri adı: "Migros · MIGROS KADIKOY" → "Migros"; yoksa ilk iki kelime */
function merchantOf(t) {
  if (t.store) return ctx.fb.merchantName(t.store) || t.store;
  const note = String(t.note || "");
  if (note.includes(" · ")) return ctx.fb.merchantName(note.split(" · ")[0]) || note.split(" · ")[0].trim();
  return ctx.fb.merchantName(t.bankNote || note) || ctx.helpers.catById(t.categoryId).name;
}

function unitPrice(i) {
  if (Number(i.unitPrice) > 0) return Number(i.unitPrice);
  if (Number(i.total) > 0 && Number(i.qty) > 0) return i.total / i.qty;
  return null;
}

/** Seçili dönemin tüm hesaplanmış verisi */
export function compute() {
  const { state } = ctx;
  const { conv, catById } = ctx.helpers;
  const n = Number(document.querySelector("#an-range").value) || 3;
  const to = state.month;
  const from = shift(to, -(n - 1));
  const prevFrom = shift(from, -n);
  const prevTo = shift(from, -1);
  const real = state.allTx.filter((t) => !t.planned);
  const { periodRange, periodOf, inPeriod } = ctx.helpers;
  const inRange = (t, a, b) => t.date >= periodRange(a).start && t.date <= periodRange(b).end;
  const cur = real.filter((t) => inRange(t, from, to));
  // Önceki aralık yalnızca tümüyle kayıtlıysa kıyaslanır (yeni başlayanda yarım ilk ayla kıyas yok);
  // içinde bulunulan dönem varsa önceki aralığın da aynı günleri alınır
  const canCompare = ctx.helpers.comparable(prevFrom) && ctx.helpers.comparable(prevTo);
  const today = ctx.helpers.todayStr();
  const toR = periodRange(to);
  const dn = (ds) => { const [y, m, dd] = ds.split("-").map(Number); return Date.UTC(y, m - 1, dd) / 864e5; };
  const cut = today >= toR.start && today <= toR.end ? dn(toR.end) - dn(today) : 0;
  const prevEnd = new Date((dn(periodRange(prevTo).end) - cut) * 864e5).toISOString().slice(0, 10);
  const prev = canCompare ? real.filter((t) => t.date >= periodRange(prevFrom).start && t.date <= prevEnd) : [];
  // Aylık ortalama: kayıtların başladığı dönemden itibaren
  const ds = ctx.helpers.dataStart();
  // Aylık ortalama yalnızca baştan sona kayıtlı ve bitmiş aylardan: yarım ilk ay ve süren ay ortalamayı düşürmesin
  let nEff = 0, fullExp = 0;
  for (let k = from; k <= to; k = shift(k, 1)) {
    const r = periodRange(k);
    if (!ds || r.end >= today || dn(ds) > dn(r.start) + 3) continue;
    nEff++;
    fullExp += real.filter((t) => t.type === "expense" && t.date >= r.start && t.date <= r.end).reduce((a, t) => a + conv(t.amount, t.currency), 0);
  }
  const amt = (t) => conv(t.amount, t.currency);
  const exp = cur.filter((t) => t.type === "expense");
  const inc = cur.filter((t) => t.type === "income");
  const sum = (a) => a.reduce((s, t) => s + amt(t), 0);
  const expense = sum(exp);
  const income = sum(inc);
  const prevExpense = sum(prev.filter((t) => t.type === "expense"));

  // Kategoriler + önceki dönem
  const byCat = {};
  // Analizde alt kategoriler üst kategoride toplanır
  const add = (o, t) => ctx.helpers.txParts(t).forEach((p) => { const r = ctx.helpers.rootId(p.categoryId); o[r] = (o[r] || 0) + conv(p.amount, t.currency); });
  exp.forEach((t) => add(byCat, t));
  const prevByCat = {};
  prev.filter((t) => t.type === "expense").forEach((t) => add(prevByCat, t));
  const cats = Object.entries(byCat).map(([id, v]) => ({ id, name: catById(id).name, icon: catById(id).icon, value: v, prev: prevByCat[id] || 0 }))
    .sort((a, b) => b.value - a.value);

  // İşyerleri
  const byM = {};
  exp.forEach((t) => {
    const m = merchantOf(t);
    const o = (byM[m] ||= { name: m, value: 0, count: 0, cat: catById(t.categoryId).name });
    o.value += amt(t);
    o.count++;
  });
  const merchants = Object.values(byM).sort((a, b) => b.value - a.value);

  // Abonelik tespiti: son 6 ayda ≥3 farklı ayda, tutarları birbirine yakın
  const last6 = real.filter((t) => t.type === "expense" && inRange(t, shift(to, -5), to));
  const groups = {};
  last6.forEach((t) => (groups[merchantOf(t)] ||= []).push(t));
  const subs = Object.entries(groups).map(([name, list]) => {
    const months = new Set(list.map((t) => periodOf(t.date)));
    const vals = list.map(amt);
    const min = Math.min(...vals), max = Math.max(...vals);
    return { name, months: months.size, avg: vals.reduce((a, b) => a + b, 0) / vals.length, stable: max <= min * 1.35, perMonth: list.length / months.size };
  }).filter((s) => s.months >= 3 && s.stable && s.perMonth <= 1.5).sort((a, b) => b.avg - a.avg);

  // Trend: son 12 ay
  const trend = [];
  for (let i = 11; i >= 0; i--) {
    const m = shift(to, -i);
    if (!ds || periodRange(m).end < ds) continue; // kayıtlar başlamadan önceki aylar boş çubuk olarak gösterilmez
    trend.push({ month: m, value: sum(real.filter((t) => t.type === "expense" && inPeriod(t.date, m))) });
  }

  // Fiş kalemleri (dönem içi)
  const receiptTx = exp.filter((t) => t.items?.length);
  const items = receiptTx.flatMap((t) => t.items.map((i) => ({ ...i, date: t.date, store: merchantOf(t) })));
  const byGroup = {};
  items.forEach((i) => (byGroup[i.group || "Diğer"] = (byGroup[i.group || "Diğer"] || 0) + (Number(i.total) || 0)));
  const productGroups = Object.entries(byGroup).map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value);
  const byProd = {};
  items.forEach((i) => {
    const k = norm(i.product || i.name);
    const o = (byProd[k] ||= { name: i.product || i.name, value: 0, count: 0, group: i.group });
    o.value += Number(i.total) || 0;
    o.count++;
  });
  const products = Object.values(byProd).sort((a, b) => b.value - a.value);
  const receiptTotal = receiptTx.reduce((s, t) => s + amt(t), 0);

  // Fiyat takibi ve "kazık" tespiti: TÜM fişlerden (dönemden bağımsız), aynı ürünün birim fiyatları
  const allItems = real.filter((t) => t.items?.length)
    .flatMap((t) => t.items.map((i) => ({ ...i, date: t.date, store: merchantOf(t), up: unitPrice(i) })))
    .filter((i) => i.up);
  const obs = {};
  allItems.forEach((i) => (obs[norm(i.product || i.name)] ||= []).push(i));
  const prices = [];
  const ripoffs = [];
  for (const list of Object.values(obs)) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.date.localeCompare(b.date));
    const first = list[0], last = list[list.length - 1];
    const cheapest = list.reduce((a, b) => (b.up < a.up ? b : a));
    prices.push({ name: last.product || last.name, first, last, change: (last.up - first.up) / first.up, cheapest, n: list.length });
    // Dönem içindeki alımlardan en ucuzdan %15+ pahalı olanlar
    list.filter((i) => inRange(i, from, to) && i !== cheapest && i.up > cheapest.up * 1.15)
      .forEach((i) => ripoffs.push({ name: i.product || i.name, paid: i.up, store: i.store, date: i.date, best: cheapest.up, bestStore: cheapest.store, bestDate: cheapest.date,
        extra: (i.up - cheapest.up) * (Number(i.qty) || 1) }));
  }
  prices.sort((a, b) => b.change - a.change);

  // Mutfak: birim fiyat (₺/kg, ₺/L, ₺/adet), en uygun mağaza/marka ve olası tasarruf
  const kitchen = analyzeKitchen(
    real.filter((t) => t.items?.length).flatMap((t) => t.items.map((i) => ({ date: t.date, store: merchantOf(t), group: i.group, item: i }))),
    periodRange(from).start, periodRange(to).end);
  ripoffs.sort((a, b) => b.extra - a.extra);

  return { n, nEff, monthlyAvg: nEff ? fullExp / nEff : 0, canCompare, from, to, income, expense, prevExpense, cats, merchants, subs, trend, productGroups, products, receiptTotal,
    receiptCount: receiptTx.length, prices, ripoffs, kitchen };
}

// ---------- Çizim ----------
export function render() {
  if (!ctx || !ctx.state.user) return;
  const { $, esc, money, num } = ctx.helpers;
  const d = compute();
  if (!$("#an-ai-out").innerHTML) {
    try { $("#an-ai-out").innerHTML = localStorage.getItem(`ai-report-${ctx.state.user.uid}`) || ""; } catch {}
  }
  const label = (m) => `${MONTHS[+m.slice(5) - 1]} ${m.slice(0, 4)}`;
  const fd = (ds) => { const [y, m, dd] = ds.split("-").map(Number); return new Date(y, m - 1, dd).toLocaleDateString("tr-TR", { day: "numeric", month: "short", year: "numeric" }); };
  $("#an-period").textContent = `${fd(ctx.helpers.periodRange(d.from).start)} – ${fd(ctx.helpers.periodRange(d.to).end)}`;
  const delta = (cur, prev) => {
    if (!prev) return "";
    const p = ((cur - prev) / prev) * 100;
    if (Math.abs(p) < 1) return `<span class="delta">±0%</span>`;
    return `<span class="delta ${p > 0 ? "up" : "down"}">${p > 0 ? "▲" : "▼"} %${Math.abs(p).toFixed(0)}</span>`;
  };
  const save = d.income - d.expense;
  $("#an-kpis").innerHTML = `
    <div class="card stat expense"><span>Gider</span><strong>${esc(money(d.expense, undefined, 0))}</strong><small>${d.nEff > 1 ? `aylık ort. ${esc(money(d.monthlyAvg, undefined, 0))}` : ""} ${delta(d.expense, d.prevExpense)}</small></div>
    <div class="card stat income"><span>Gelir</span><strong>${esc(money(d.income, undefined, 0))}</strong></div>
    <div class="card stat balance"><span>Tasarruf oranı</span><strong class="${save < 0 ? "neg" : ""}">${d.income ? `%${Math.round((save / d.income) * 100)}` : "—"}</strong><small>${esc(money(save, undefined, 0))}</small></div>`;

  // Trend (tek seri sütun grafik; dokununca değer)
  const max = Math.max(1, ...d.trend.map((t) => t.value));
  $("#an-trend").innerHTML = d.trend.map((t) => `<div class="col ${t.month >= d.from ? "sel" : ""}" tabindex="0" title="${esc(label(t.month))}: ${esc(money(t.value, undefined, 0))}">
      <b>${esc(money(t.value, undefined, 0))}</b><i style="height:${((t.value / max) * 100).toFixed(1)}%"></i></div>`).join("");
  const lbl = $("#an-trend").nextElementSibling?.classList.contains("trend-labels") ? $("#an-trend").nextElementSibling : null;
  const labelsHtml = d.trend.map((t) => `<span>${MONTHS[+t.month.slice(5) - 1]}</span>`).join("");
  if (lbl) lbl.innerHTML = labelsHtml;
  else $("#an-trend").insertAdjacentHTML("afterend", `<div class="trend-labels">${labelsHtml}</div>`);

  const bar = (name, value, total, extra = "", sub = "") => `<div class="bar-row">
    <div class="bar-head"><span>${name}${sub ? ` <small class="muted">${sub}</small>` : ""}</span><span>${esc(money(value, undefined, 0))}${extra}</span></div>
    <div class="bar"><div style="width:${total ? Math.min(100, (value / total) * 100).toFixed(1) : 0}%;background:var(--primary)"></div></div></div>`;
  const empty = (msg) => `<p class="muted small">${esc(msg)}</p>`;

  $("#an-cats").innerHTML = d.cats.length
    ? d.cats.map((c) => bar(`${esc(c.icon || "")} ${esc(c.name)}`, c.value, d.cats[0].value, delta(c.value, c.prev), `%${Math.round((c.value / d.expense) * 100)}`)).join("")
    : empty("Bu dönemde gider yok.");

  $("#an-merchants").innerHTML = d.merchants.length
    ? d.merchants.slice(0, 10).map((m) => `<div class="an-row"><span>${esc(m.name)}<small>${esc(m.cat)} · ${m.count} işlem · ort. ${esc(money(m.value / m.count, undefined, 0))}</small></span><span class="r">${esc(money(m.value, undefined, 0))}</span></div>`).join("")
    : empty("Ekstre yükledikçe burada en çok harcadığın yerler görünecek.");

  $("#an-subs").innerHTML = d.subs.length
    ? d.subs.map((s) => `<div class="an-row"><span>${esc(s.name)}<small>son 6 ayın ${s.months}'ünde</small></span><span class="r">~${esc(money(s.avg, undefined, 0))}/ay</span></div>`).join("")
      + `<div class="an-row"><b>Yıllık toplam</b><b class="r">~${esc(money(d.subs.reduce((a, s) => a + s.avg, 0) * 12, undefined, 0))}</b></div>`
    : empty("Henüz tespit edilen abonelik yok (en az 3 aylık ekstre gerekir).");

  renderKitchen(d.kitchen);
  tileSums(d);

  $("#an-basket-note").textContent = d.receiptCount
    ? `${d.receiptCount} fiş · toplam ${money(d.receiptTotal, undefined, 0)} · fiş başına ort. ${money(d.receiptTotal / d.receiptCount, undefined, 0)}`
    : "İşlemler > Fiş tara ile market fişlerini yükledikçe ürün grupları burada görünür.";
  const gTotal = d.productGroups.reduce((a, g) => a + g.value, 0);
  $("#an-groups").innerHTML = d.productGroups.map((g) => bar(esc(g.name), g.value, d.productGroups[0].value, "", `%${Math.round((g.value / gTotal) * 100)}`)).join("");

  $("#an-products").innerHTML = d.products.length
    ? d.products.slice(0, 15).map((p) => `<div class="an-row"><span>${esc(p.name)}<small>${esc(p.group || "")} · ${p.count} kez</small></span><span class="r">${esc(money(p.value, undefined, 0))}</span></div>`).join("")
    : empty("Fiş yüklenmemiş.");

  $("#an-ripoff").innerHTML = d.ripoffs.length
    ? d.ripoffs.slice(0, 10).map((r) => `<div class="an-row"><span>${esc(r.name)}<small>${esc(r.store)} ${esc(r.date)}: ${num(r.paid)} ₺ · en ucuz ${esc(r.bestStore)} ${esc(r.bestDate)}: ${num(r.best)} ₺</small></span><span class="r delta up">+${num(r.extra)} ₺</span></div>`).join("")
      + `<div class="an-row"><b>Fazladan ödenen</b><b class="r">${esc(money(d.ripoffs.reduce((a, r) => a + r.extra, 0)))}</b></div>`
    : empty("Şimdilik yok. Aynı ürün farklı fişlerde göründükçe karşılaştırılır.");

  $("#an-prices").innerHTML = d.prices.length
    ? `<tr><th>Ürün</th><th class="num">İlk</th><th class="num">Son</th><th class="num">Değişim</th><th>En ucuz</th></tr>` +
      d.prices.slice(0, 25).map((p) => `<tr><td class="desc">${esc(p.name)}</td><td class="num">${num(p.first.up)}</td><td class="num">${num(p.last.up)}</td>
        <td class="num ${p.change > 0 ? "out" : "in"}">${p.change > 0 ? "+" : ""}${(p.change * 100).toFixed(0)}%</td><td>${esc(p.cheapest.store)}</td></tr>`).join("")
    : `<tr><td class="muted">Aynı ürünü en az iki kez aldığında fiyatı takip edilir.</td></tr>`;
}

// ---------- Kutucuk özetleri (tek satır) ----------
function tileSums(d) {
  const { money } = ctx.helpers;
  const set = (k, t) => { const el = document.querySelector(`[data-sum="${k}"]`); if (el) el.textContent = t; };
  const m0 = (x) => money(x, undefined, 0);
  set("ai", document.querySelector("#an-ai-out")?.textContent.trim() ? "Son rapor hazır · yenile" : "Sana özel öneriler için dokun");
  set("cats", d.cats.length ? `${d.cats[0].icon || ""} ${d.cats[0].name} ${m0(d.cats[0].value)} · %${Math.round((d.cats[0].value / d.expense) * 100)}` : "Gider yok");
  set("merchants", d.merchants.length ? `${d.merchants[0].name} · ${m0(d.merchants[0].value)}` : "Ekstre yükleyince görünür");
  set("subs", d.subs.length ? `${d.subs.length} ödeme · ~${m0(d.subs.reduce((a, x) => a + x.avg, 0))}/ay` : "Henüz tespit yok");
  set("kitchen", d.kitchen.products.length ? `${m0(d.kitchen.spend)}${d.kitchen.saving >= 1 ? ` · en uygun yerden −${m0(d.kitchen.saving)}` : ""}` : "Fiş taratınca çıkar");
  set("basket", d.receiptCount ? `${d.receiptCount} fiş · ${m0(d.receiptTotal)}` : "Fiş yok");
  set("products", d.products.length ? `En çok: ${d.products[0].name} ${m0(d.products[0].value)}` : "Fiş yok");
  set("ripoff", d.ripoffs.length ? `Fazladan ${m0(d.ripoffs.reduce((a, r) => a + r.extra, 0))} · ${d.ripoffs.length} alım` : "Şimdilik yok");
  set("prices", d.prices.length ? `${d.prices.length} ürün takipte` : "Aynı ürün 2 kez alınınca");
}

// ---------- Mutfak alışverişi ----------
const UNIT = { kg: "kg", L: "L", adet: "adet" };
const kitchenView = { all: false };
function renderKitchen(k) {
  const { $, esc, money, num } = ctx.helpers;
  const box = $("#an-kitchen");
  if (!k.products.length) {
    box.innerHTML = `<p class="muted">Henüz mutfak ürünü içeren fiş yok. Market fişlerini <b>İşlemler › Fiş tara</b> ile ekledikçe her ürünün kilo / litre / adet fiyatı çıkar ve en uygun yer gösterilir.</p>`;
    return;
  }
  const p2 = (x) => num(Math.round(x * 100) / 100);
  const head = `<div class="kit-sum">
      <div><span>Mutfak alışverişi</span><b>${esc(money(k.spend, undefined, 0))}</b><small>${k.products.length} ürün</small></div>
      <div class="${k.saving >= 1 ? "save" : ""}"><span>En uygun yerden alsaydın</span><b>${k.saving >= 1 ? "−" + esc(money(k.saving, undefined, 0)) : "—"}</b><small>${k.saving >= 1 ? `%${Math.round((k.saving / k.spend) * 100)} daha az` : "fark yok ya da karşılaştırma yok"}</small></div>
    </div>`;
  const stores = k.storeIndex.length >= 2
    ? `<h4>Mağazalar (aynı ürünler üzerinden)</h4>` + k.storeIndex.map((s, i) => `<div class="an-row"><span>${i === 0 ? "🏆 " : ""}${esc(s.store)}<small>${s.n} ortak ürün</small></span>
        <span class="r ${i === 0 ? "in" : "out"}">${s.ratio < 1.005 ? "en uygun" : `+%${Math.round((s.ratio - 1) * 100)} pahalı`}</span></div>`).join("")
    : "";
  const list = kitchenView.all ? k.products : k.products.slice(0, 12);
  const rows = list.map((p) => {
    const u = UNIT[p.kind];
    const cheaper = p.best && p.best.price < p.avg * 0.97;
    const brand = p.brands.length > 1 ? ` · en uygun marka <b>${esc(p.brands[0].brand)}</b> ${p2(p.brands[0].price)} ₺/${u}` : "";
    // Güncel market fiyatları: yalnızca bağlantı (veri çekilmez; marketfiyati.org.tr kullanım şartları gereği)
    const mf = `https://marketfiyati.org.tr/ara?q=${encodeURIComponent(p.name)}`;
    return `<tr><td class="desc"><b>${esc(p.name)}</b><br><small class="muted">${p.count} alım · son: ${esc(p.last.store)}${brand}</small>
      <br><a class="mf-link" href="${esc(mf)}" target="_blank" rel="noopener noreferrer">🔎 Güncel fiyatlar</a></td>
      <td class="num">${p2(p.avg)}<small class="muted"> ₺/${u}</small></td>
      <td class="num">${cheaper ? `<b class="in">${p2(p.best.price)}</b><br><small class="muted">${esc(p.best.store)}</small>` : p.seen > 1 ? '<small class="muted">zaten en uygun</small>' : '<small class="muted">tek fiyat</small>'}</td>
      <td class="num">${p.saving >= 1 ? `<b class="in">−${esc(money(p.saving, undefined, 0))}</b>` : ""}</td></tr>`;
  }).join("");
  box.innerHTML = head + stores + `<h4>Ürünlerin birim fiyatı</h4><div class="table-wrap"><table class="ledger kit-table">
      <tr><th>Ürün</th><th class="num">Ödediğin</th><th class="num">En uygun</th><th class="num">Fark</th></tr>${rows}</table></div>`
    + (k.products.length > 12 ? `<button class="btn small" type="button" id="kit-more">${kitchenView.all ? "Daha az göster" : `Tüm ürünler (${k.products.length})`}</button>` : "")
    + `<p class="muted small">Fiyatlar kendi fişlerinden; zam etkisi olmasın diye yalnızca birbirine yakın (±2 ay) tarihli fiyatlar karşılaştırılır. Farklı boyutlar kilo/litre başına çevrilir. "Güncel fiyatlar" bağlantısı TÜBİTAK BİLGEM'in marketfiyati.org.tr sitesini açar.</p>`;
  $("#kit-more")?.addEventListener("click", () => { kitchenView.all = !kitchenView.all; renderKitchen(k); });
}

// ---------- Yapay zeka stratejisi ----------
async function runAI() {
  const { $, esc, money, toast } = ctx.helpers;
  const d = compute();
  if (!d.expense) return toast("Bu dönemde analiz edilecek gider yok");
  const r0 = (x) => Math.round(x);
  const summary = {
    currency: ctx.state.profile.currency || "TRY",
    period: `${d.from} - ${d.to} (${d.n} ay)`,
    income: r0(d.income), expense: r0(d.expense), previousPeriodExpense: d.canCompare ? r0(d.prevExpense) : null,
    note: d.canCompare ? "" : "Kayıtlar yeni başladı; önceki dönem verisi eksik. Önceki dönemle kıyaslama ve 'artış/azalış' yorumu YAPMA.",
    categories: d.cats.map((c) => ({ name: c.name, amount: r0(c.value), ...(d.canCompare ? { previous: r0(c.prev) } : {}) })),
    topMerchants: d.merchants.slice(0, 15).map((m) => ({ name: m.name, category: m.cat, amount: r0(m.value), count: m.count })),
    subscriptions: d.subs.map((s) => ({ name: s.name, monthly: r0(s.avg) })),
    monthlyTrend: d.trend.map((t) => ({ month: t.month, expense: r0(t.value) })),
    receipts: { count: d.receiptCount, total: r0(d.receiptTotal),
      productGroups: d.productGroups.map((g) => ({ name: g.name, amount: r0(g.value) })),
      topProducts: d.products.slice(0, 20).map((p) => ({ name: p.name, amount: r0(p.value), times: p.count })) },
    priceIncreases: d.prices.filter((p) => p.change > 0.05).slice(0, 10).map((p) => ({ product: p.name, first: p.first.up, last: p.last.up })),
    overpaid: d.ripoffs.slice(0, 10).map((r) => ({ product: r.name, paid: r.paid, at: r.store, cheapest: r.best, cheapestAt: r.bestStore })),
    kitchenUnitPrices: d.kitchen.products.slice(0, 20).map((p) => ({ product: p.name, unit: p.kind, youPaid: Math.round(p.avg * 100) / 100,
      cheapest: Math.round(p.best.price * 100) / 100, cheapestAt: p.best.store, brands: p.brands.slice(0, 3), possibleSaving: r0(p.saving) })),
    storeComparison: d.kitchen.storeIndex.map((s) => ({ store: s.store, vsCheapestPct: Math.round((s.ratio - 1) * 100), products: s.n })),
    budgetLimits: ctx.state.categories.filter((c) => c.budget > 0).map((c) => ({ name: c.name, monthlyLimit: c.budget })),
  };
  const btn = $("#an-ai");
  btn.disabled = true;
  btn.textContent = "Analiz ediliyor…";
  try {
    const r = await ctx.fb.spendingStrategy(summary);
    const total = (r.actions || []).reduce((a, x) => a + (Number(x.savingMonthly) || 0), 0);
    const html = `<div class="ai-out">
      <p class="headline">${esc(r.headline || "")}${r.score != null ? `<span class="score">Bütçe sağlığı ${esc(r.score)}/100</span>` : ""}</p>
      ${(r.insights || []).map((i) => `<div class="ai-item"><b>🔎 ${esc(i.title)}</b>${esc(i.detail)}</div>`).join("")}
      <h4>Yapılacaklar</h4>
      ${(r.actions || []).map((a) => `<div class="ai-item"><b>✅ ${esc(a.title)}</b>${esc(a.detail)}${a.savingMonthly ? `<div class="save">≈ ${esc(money(a.savingMonthly, undefined, 0))}/ay tasarruf</div>` : ""}</div>`).join("")}
      ${total ? `<p class="headline">Toplam potansiyel: ≈ ${esc(money(total, undefined, 0))}/ay · ${esc(money(total * 12, undefined, 0))}/yıl</p>` : ""}
      <p class="muted small">${esc(new Date().toLocaleString("tr-TR"))} · ${esc(summary.period)}</p></div>`;
    $("#an-ai-out").innerHTML = html;
    { const el = document.querySelector(`[data-sum="ai"]`); if (el) el.textContent = "Son rapor hazır · yenile"; }
    try { localStorage.setItem(`ai-report-${ctx.state.user.uid}`, html); } catch {}
  } catch (err) {
    console.error(err);
    $("#an-ai-out").innerHTML = `<p class="error">Analiz yapılamadı: ${esc(String(err?.message || err).slice(0, 200))}</p>`;
  } finally {
    btn.disabled = false;
    btn.textContent = "Analiz et ve strateji öner";
  }
}

export function setup(c) {
  ctx = c;
  const { $ } = c.helpers;
  $("#an-range").addEventListener("change", render);
  $("#an-ai").addEventListener("click", runAI);
}
