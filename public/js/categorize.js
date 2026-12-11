// Otomatik kategorileme, öğrenme ve fiş ↔ banka ekstresi eşleştirme.
//
// Kategori şu sırayla bulunur (ilk bulunan kazanır):
//   1. öğrenilmiş kural   (kullanıcının daha önce kaydettiği işyeri → kategori)
//   2. eşleşen fiş        (fişteki ürünlerin kategorileri)
//   3. sözlük            (bilinen işyeri adları)
//   4. yapay zeka tahmini
// Kaydedilen her işlem kuralı günceller; aynı kategori onaylandıkça kural güçlenir.

let ctx;
export function init(c) { ctx = c; }

// ---------- Sözlük ----------
const KEYWORDS = [
  [/migros|a101|a-101|\bbim\b|şok|sok market|carrefour|file market|hakmar|macro|onur market|metro|kim market|bakkal|manav|kasap|fırın|firin|getir|istegelsin/i, "Market"],
  [/shell|opet|\bbp\b|petrol ofisi|\bpo\b|total|aytemiz|akaryakıt|otopark|hgs|ogs|köprü|otoyol|metro ist|istanbulkart|marti|uber|bitaksi|thy|pegasus|ajet/i, "Ulaşım"],
  [/elektrik|enerjisa|ck enerji|igdaş|igdas|doğalgaz|dogalgaz|iski|aski|su idaresi|turkcell|vodafone|türk telekom|turk telekom|superonline|netflix|spotify|youtube|digiturk|bein|apple\.com|google/i, "Faturalar"],
  [/yemeksepeti|trendyol yemek|getir yemek|restoran|restaurant|cafe|kafe|kahve|starbucks|burger|pizza|döner|doner|lokanta|simit/i, "Yeme-İçme"],
  [/eczane|hastane|klinik|tıp|tip merkezi|diş|dis hek|optik|medical/i, "Sağlık"],
  [/okul|kırtasiye|kirtasiye|kitap|udemy|kurs|üniversite|universite|d&r|eğitim/i, "Eğitim"],
  [/lcw|lc waikiki|defacto|koton|zara|h&m|mavi|boyner|flo|instreet|giyim|ayakkabı/i, "Giyim"],
  [/sinema|cinema|tiyatro|biletix|steam|playstation|oyun|eğlence/i, "Eğlence"],
  [/kira|aidat|site yönetim/i, "Kira / Aidat"],
  [/maaş|maas|ücret|salary/i, "Maaş"],
];

// Fiş ürün grubu → olası kategori adları (kullanıcının kategorileri arasında ilk bulunan)
const GROUP_CATS = {
  "Temizlik": ["Temizlik", "Ev", "Market"], "Kişisel bakım": ["Kişisel bakım", "Kozmetik", "Sağlık", "Market"],
  "Bebek": ["Bebek", "Çocuk", "Market"], "Evcil hayvan": ["Evcil hayvan", "Market"], "Ev-Mutfak": ["Ev", "Ev eşyası", "Market"],
  "Alkol-Tütün": ["Alkol-Tütün", "Sigara", "Market"],
};

const catsOf = (type) => ctx.state.categories.filter((c) => c.type === type);
const validCat = (id, type) => !!id && ctx.state.categories.some((c) => c.id === id && c.type === type);
const lower = (s) => String(s || "").toLocaleLowerCase("tr");

export function catIdByName(name, type) {
  const n = lower(name).trim();
  if (!n) return null;
  const cats = catsOf(type);
  return (cats.find((c) => lower(c.name) === n) || cats.find((c) => lower(c.name).includes(n) || n.includes(lower(c.name))))?.id || null;
}
export const otherCat = (type) => { const cats = catsOf(type); return (cats.find((c) => /diğer/i.test(c.name)) || cats[cats.length - 1])?.id || ""; };

// ---------- Öğrenilmiş kurallar ----------
/** Öğrenilmiş kural: tam anahtar, olmazsa aynı ilk kelime (en çok onaylanan) */
export function ruleCategory(text, type) {
  const rules = ctx.state.merchantRules || {};
  const key = ctx.fb.merchantKey(text);
  if (!key) return null;
  if (rules[key] && validCat(rules[key].categoryId, type)) return rules[key].categoryId;
  const first = key.split(" ")[0];
  if (first.length < 4) return null;
  let best = null;
  for (const [k, r] of Object.entries(rules)) {
    if (k.split(" ")[0] === first && validCat(r.categoryId, type) && (!best || (r.count || 1) > (best.count || 1))) best = r;
  }
  return best?.categoryId || null;
}

function keywordCategory(text, type) {
  text = String(text || "").replace(/İ/g, "I").replace(/ı/g, "i");
  for (const [re, name] of KEYWORDS) if (re.test(text)) { const id = catIdByName(name, type); if (id) return id; }
  return null;
}

/** İşyeri adından kategori: {id, src} — src: "öğrenildi" | "sözlük" | null */
export function merchantCategory(text, type) {
  const r = ruleCategory(text, type);
  if (r) return { id: r, src: "öğrenildi" };
  const k = keywordCategory(text, type);
  if (k) return { id: k, src: "sözlük" };
  return { id: null, src: null };
}

/** Fiş ürününün kategorisi: öğrenilmiş ürün kuralı → yapay zeka önerisi → ürün grubu → mağazanın kategorisi */
export function itemCategory(item, storeCatId) {
  const rules = ctx.state.productRules || {};
  const key = ctx.fb.productKey(item.product || item.name);
  if (key && rules[key] && validCat(rules[key].categoryId, "expense")) return { id: rules[key].categoryId, src: "öğrenildi" };
  const ai = catIdByName(item.category, "expense");
  if (ai) return { id: ai, src: "tahmin" };
  for (const n of GROUP_CATS[item.group] || []) { const id = catIdByName(n, "expense"); if (id) return { id, src: "tahmin" }; }
  return { id: storeCatId || catIdByName("Market", "expense") || otherCat("expense"), src: "tahmin" };
}

/** Fiş kalemlerinden kategori alt tutarları. Kalemler toplamı fiş toplamına oranlanır (indirim/yuvarlama).
 *  Dönen: { categoryId: en büyük pay, splits: [{categoryId, amount}] | null (tek kategori) } */
export function buildSplits(items, total) {
  const by = new Map();
  items.forEach((i) => { const v = Number(i.total) || 0; if (i.categoryId && v > 0) by.set(i.categoryId, (by.get(i.categoryId) || 0) + v); });
  const sum = [...by.values()].reduce((a, b) => a + b, 0);
  if (!by.size || !(sum > 0)) return { categoryId: null, splits: null };
  let parts = [...by.entries()].map(([categoryId, v]) => ({ categoryId, amount: Math.round((v / sum) * total * 100) / 100 }))
    .sort((a, b) => b.amount - a.amount);
  const diff = Math.round((total - parts.reduce((a, p) => a + p.amount, 0)) * 100) / 100;
  parts[0].amount = Math.round((parts[0].amount + diff) * 100) / 100; // kuruş farkı en büyük paya
  parts = parts.filter((p) => p.amount > 0);
  return { categoryId: parts[0].categoryId, splits: parts.length > 1 ? parts : null };
}

/** Bir işlemin kategori payları (bölünmüşse alt tutarlar, değilse tek pay) */
export function txParts(t) {
  if (Array.isArray(t.splits) && t.splits.length) return t.splits;
  return [{ categoryId: t.categoryId, amount: t.amount }];
}

// ---------- Fiş ↔ banka eşleştirme ----------
const dayDiff = (a, b) => Math.abs((new Date(a) - new Date(b)) / 86400000);
const MAX_DAYS = 3; // banka harcamayı genelde 0-2 gün sonra işler

/** İki işyeri adının benzerliği 0..1 (ortak anlamlı kelime oranı; zincir adı aynıysa 1) */
export function nameSimilarity(a, b) {
  const ka = ctx.fb.merchantKey(a), kb = ctx.fb.merchantKey(b);
  if (ka && ka === kb) return 1;
  const wa = new Set(ctx.fb.merchantWords(a)), wb = new Set(ctx.fb.merchantWords(b));
  if (!wa.size || !wb.size) return 0;
  let common = 0;
  wa.forEach((w) => { if (wb.has(w) || [...wb].some((x) => x.length >= 4 && (x.startsWith(w) || w.startsWith(x)))) common++; });
  return common / Math.min(wa.size, wb.size);
}

function score(amountA, dateA, nameA, t, nameB) {
  if (Math.abs(t.amount - amountA) >= 0.01) return -1;
  const d = dayDiff(t.date, dateA);
  if (d > MAX_DAYS) return -1;
  return (MAX_DAYS - d) + 3 * nameSimilarity(nameA, nameB);
}

function pick(cands) {
  cands.sort((a, b) => b.score - a.score);
  if (!cands.length) return null;
  // İki aday aynı puandaysa belirsiz: kullanıcıya sorulur
  return { tx: cands[0].t, score: cands[0].score, ambiguous: cands.length > 1 && cands[1].score === cands[0].score };
}

/** Ekstre satırı için daha önce kaydedilmiş (henüz bankayla eşleşmemiş) fişi bulur */
export function findReceiptFor(row, used = new Set()) {
  if (row.type !== "expense") return null;
  return pick(ctx.state.allTx
    .filter((t) => t.type === "expense" && !t.planned && t.source === "receipt" && t.match !== "both" && !used.has(t.id))
    .map((t) => ({ t, score: score(row.amount, row.date, row.note, t, t.store || t.note) }))
    .filter((c) => c.score >= 0));
}

/** Okunan fiş için daha önce içe aktarılmış (henüz fişi olmayan) banka hareketini bulur */
export function findBankFor(rec) {
  return pick(ctx.state.allTx
    .filter((t) => t.type === "expense" && !t.planned && t.source === "import" && t.match !== "both" && !t.items?.length)
    .map((t) => ({ t, score: score(rec.total, rec.date, rec.store, t, t.bankNote || t.note) }))
    .filter((c) => c.score >= 0));
}

// ---------- Öğrenme ----------
const uid = () => ctx.state.user.uid;
/** Kaydedilen bir işlemden işyeri kuralı öğrenir (elle girilen notlar dahil) */
export function learnMerchant(text, categoryId) {
  const key = ctx.fb.merchantKey(text);
  if (!key || !categoryId) return;
  ctx.fb.saveMerchantRule(uid(), text, categoryId, (ctx.state.merchantRules || {})[key]).catch(console.error);
}
/** Fiş ürününün kategorisini öğrenir */
export function learnProduct(name, categoryId) {
  const key = ctx.fb.productKey(name);
  if (!key || !categoryId) return;
  ctx.fb.saveProductRule(uid(), name, categoryId, (ctx.state.productRules || {})[key]).catch(console.error);
}

let bootstrapped = false;
/** Kural yoksa geçmiş kayıtlardan bir kez öğrenir: her işyeri için en çok kullanılan kategori */
export function bootstrapRules() {
  if (bootstrapped || !ctx.state.rulesLoaded || !ctx.state.allTx.length) return;
  bootstrapped = true;
  const rules = ctx.state.merchantRules || {};
  const tally = new Map(); // key -> {text, cats: Map(catId -> n)}
  ctx.state.allTx.filter((t) => !t.planned && !t.recurringId && (t.store || t.note) && !t.splits).forEach((t) => {
    for (const text of [t.store, t.bankNote, t.source === "manual" ? null : t.note]) {
      const key = ctx.fb.merchantKey(text);
      if (!key || rules[key]) continue;
      const o = tally.get(key) || { text, cats: new Map() };
      o.cats.set(t.categoryId, (o.cats.get(t.categoryId) || 0) + 1);
      tally.set(key, o);
    }
  });
  let n = 0;
  for (const [, o] of tally) {
    if (n++ >= 150) break;
    const [catId] = [...o.cats.entries()].sort((a, b) => b[1] - a[1])[0];
    learnMerchant(o.text, catId);
  }
}

/** Aynı işyerine ait diğer kayıtlar (bölünmüş fişler ve planlı/düzenli kayıtlar hariç) */
export function similarTx(t, categoryId) {
  const keys = new Set([t.store, t.bankNote, t.note].map((x) => ctx.fb.merchantKey(x)).filter(Boolean));
  if (!keys.size) return [];
  return ctx.state.allTx.filter((o) => o.id !== t.id && o.type === t.type && !o.planned && !o.recurringId
    && !o.splits?.length && o.categoryId !== categoryId
    && [o.store, o.bankNote, o.note].some((x) => keys.has(ctx.fb.merchantKey(x))));
}
