// Mutfak alışverişi: fiş kalemlerinden birim fiyat (₺/kg, ₺/L, ₺/adet), mağaza ve marka karşılaştırması.
// Saf fonksiyonlar: test edilebilir, DOM ya da Firebase kullanmaz.

/** Mutfağa giren ürün grupları (alkol/tütün hariç) */
export const KITCHEN_GROUPS = new Set([
  "Meyve-Sebze", "Et-Tavuk-Balık", "Süt ürünleri", "Peynir-Kahvaltılık", "Yumurta", "Ekmek-Fırın",
  "Temel gıda", "Yağ", "Atıştırmalık-Tatlı", "İçecek", "Çay-Kahve", "Dondurulmuş-Hazır yemek",
]);

const fold = (s) => String(s || "").replace(/İ/g, "i").replace(/I/g, "i").toLocaleLowerCase("tr")
  .replace(/[çğıöşü]/g, (c) => ({ ç: "c", ğ: "g", ı: "i", ö: "o", ş: "s", ü: "u" })[c]);
const numOf = (s) => Number(String(s).replace(",", "."));

const SIZE_RE = /(\d+(?:[.,]\d+)?)\s*(kg|kilo|gr|gram|g|lt|litre|l|ml|cl)(?![a-zçğıöşü])/i;
const PACK_RE = /(\d+)\s*['’]?\s*(lu|lü|li|lı|adet|ad)(?![a-zçğıöşü])/i;
const MULTI_RE = /(\d+)\s*[x×]\s*(\d+(?:[.,]\d+)?)\s*(kg|gr|g|lt|l|ml|cl)(?![a-zçğıöşü])/i;

/** Ürün adındaki boyut: {kind: "kg"|"L"|"adet", size} ya da null. "Süt 1 L", "Peynir 500 g", "Yumurta 30'lu", "Su 6x1,5 L" */
export function parseSize(text) {
  const t = String(text || "");
  const conv = (v, u) => {
    u = u.toLowerCase();
    if (u === "kg" || u === "kilo") return { kind: "kg", size: v };
    if (u === "gr" || u === "gram" || u === "g") return { kind: "kg", size: v / 1000 };
    if (u === "lt" || u === "litre" || u === "l") return { kind: "L", size: v };
    if (u === "ml") return { kind: "L", size: v / 1000 };
    if (u === "cl") return { kind: "L", size: v / 100 };
    return null;
  };
  const mm = t.match(MULTI_RE);
  if (mm) { const r = conv(numOf(mm[2]), mm[3]); if (r) return { ...r, size: r.size * Number(mm[1]) }; }
  const m = t.match(SIZE_RE);
  if (m) { const r = conv(numOf(m[1]), m[2]); if (r && r.size > 0) return r; }
  const p = t.match(PACK_RE);
  if (p && Number(p[1]) > 1) return { kind: "adet", size: Number(p[1]) };
  return null;
}

/** Boyutsuz ürün adı: karşılaştırma anahtarı ve gösterim için */
export function baseName(text) {
  return String(text || "").replace(MULTI_RE, " ").replace(SIZE_RE, " ").replace(PACK_RE, " ").replace(/\s+/g, " ").trim();
}

/** Bir fiş kalemi için normalize birim fiyat: {key, name, kind, price, amount} ya da null.
 *  price: ₺/kg, ₺/L ya da ₺/adet; amount: alınan miktar (o birimde) */
export function unitInfo(i) {
  const total = Number(i.total) || 0;
  if (!(total > 0)) return null;
  const name = i.product || i.name || "";
  const qty = Number(i.qty) > 0 ? Number(i.qty) : 1;
  const unit = fold(i.unit);
  let kind, amount;
  if (/^(kg|kilo)/.test(unit)) { kind = "kg"; amount = qty; }
  else if (/^(gr|g)$/.test(unit)) { kind = "kg"; amount = qty / 1000; }
  else if (/^(lt|l|litre)$/.test(unit)) { kind = "L"; amount = qty; }
  else {
    const s = parseSize(name) || parseSize(i.name);
    if (s) { kind = s.kind; amount = s.size * qty; }
    else { kind = "adet"; amount = qty; }
  }
  if (!(amount > 0)) return null;
  const base = baseName(name) || name;
  const key = fold(base).replace(/[^a-z0-9 ]+/g, " ").split(" ").filter((w) => w.length > 1).slice(0, 4).join(" ");
  if (!key) return null;
  return { key: `${key}|${kind}`, name: base, kind, price: total / amount, amount };
}

const dayNum = (ds) => { const [y, m, d] = ds.split("-").map(Number); return Date.UTC(y, m - 1, d) / 864e5; };

/**
 * Mutfak analizi.
 * obs: [{date, store, brand, group, item}] tüm fişlerden; from/to: dönem (YYYY-MM-DD).
 * Enflasyon yüzünden yalnızca ±WINDOW gün içindeki fiyatlarla kıyaslanır.
 */
export function analyzeKitchen(obs, from, to, WINDOW = 60) {
  const rows = [];
  for (const o of obs) {
    if (!KITCHEN_GROUPS.has(o.group)) continue;
    const u = unitInfo(o.item);
    if (!u) continue;
    rows.push({ ...u, date: o.date, store: o.store || "?", brand: o.item.brand || "", total: Number(o.item.total) || 0 });
  }
  const byKey = new Map();
  rows.forEach((r) => (byKey.get(r.key) || byKey.set(r.key, []).get(r.key)).push(r));

  const products = [];
  let spend = 0, saving = 0;
  const storeRatios = new Map(); // mağaza -> [fiyat / o dönemdeki en ucuz]
  for (const list of byKey.values()) {
    const inPer = list.filter((r) => r.date >= from && r.date <= to);
    if (!inPer.length) continue;
    let pSpend = 0, pSave = 0, pAmount = 0, best = null;
    for (const r of inPer) {
      const near = list.filter((o) => Math.abs(dayNum(o.date) - dayNum(r.date)) <= WINDOW);
      const b = near.reduce((a, o) => (o.price < a.price ? o : a), r);
      if (!best || b.price < best.price) best = b;
      pSpend += r.total; pAmount += r.amount;
      if (b.price < r.price * 0.97) pSave += (r.price - b.price) * r.amount;
    }
    // Mağaza endeksi: aynı ürünün aynı dönemdeki en ucuzuna göre
    const recent = list.filter((r) => dayNum(r.date) >= dayNum(from) - WINDOW && r.date <= to);
    const stores = new Set(recent.map((r) => r.store));
    if (stores.size > 1) {
      const minP = Math.min(...recent.map((r) => r.price));
      const perStore = new Map();
      recent.forEach((r) => (perStore.get(r.store) || perStore.set(r.store, []).get(r.store)).push(r.price));
      perStore.forEach((ps, s) => { const avg = ps.reduce((a, b) => a + b, 0) / ps.length; (storeRatios.get(s) || storeRatios.set(s, []).get(s)).push(avg / minP); });
    }
    const last = [...inPer].sort((a, b) => b.date.localeCompare(a.date))[0];
    const brands = new Map();
    recent.forEach((r) => { if (r.brand) { const x = brands.get(r.brand); if (!x || r.price < x) brands.set(r.brand, r.price); } });
    products.push({
      key: list[0].key, name: last.name, kind: last.kind, avg: pSpend / pAmount, last, best, spend: pSpend, saving: pSave,
      count: inPer.length, seen: recent.length, stores: stores.size,
      brands: [...brands].sort((a, b) => a[1] - b[1]).map(([brand, price]) => ({ brand, price })),
    });
    spend += pSpend; saving += pSave;
  }
  products.sort((a, b) => b.saving - a.saving || b.spend - a.spend);
  const storeIndex = [...storeRatios].filter(([, r]) => r.length >= 2)
    .map(([store, r]) => ({ store, ratio: r.reduce((a, b) => a + b, 0) / r.length, n: r.length }))
    .sort((a, b) => a.ratio - b.ratio);
  return { products, spend, saving, storeIndex, compared: products.filter((p) => p.seen > 1).length };
}
