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
  [/harc[ıi]rah|yolluk|gündelik|gundelik/i, "Harcırah"],
];

// Fiş ürün grubu → olası kategori adları (kullanıcının kategorileri arasında ilk bulunan)
const GROUP_CATS = {
  "Temizlik": ["Temizlik", "Ev", "Market"], "Kişisel bakım": ["Kişisel bakım", "Kozmetik", "Sağlık", "Market"],
  "Bebek": ["Bebek", "Çocuk", "Market"], "Evcil hayvan": ["Evcil hayvan", "Market"], "Ev-Mutfak": ["Ev", "Ev eşyası", "Market"],
  "Alkol-Tütün": ["Alkol-Tütün", "Sigara", "Market"],
};

export const TRANSFER = "transfer";
export const WORK = "work"; // iş avansı / iş harcaması: hiçbir hesaba katılmaz (dir: "in" avans, "out" harcama) // transfer işlemlerinin sabit kategori kimliği
// Harcama ya da gelir olmayan para hareketleri: kart borcu ödemesi, kendi hesapların arası, yatırım
const TRANSFER_RE = /kredi ?kart[ıi]?(n[ıi]n)? ?(borc|borç)?[uü]? ?(ode|öde)|kart (ode|öde)m|kk ?(ode|öde)|(ode|öde)me.{0,12}(tesekkur|teşekkür)|hesaplar ?aras[ıi]|virman|kendi hesab|vadeli hesab|yat[ıi]r[ıi]m hesab|(doviz|döviz) (al|sat)|kart borcu/i;
export const isTransferText = (text) => TRANSFER_RE.test(String(text || "").replace(/İ/g, "I").replace(/ı/g, "i"));
// Nakit çekim (ATM): çekilen para nakit harcanır, "Nakit" kategorisinde gider sayılır
const CASH_RE = /\batm\b|nakit (cek|çek)|para (cek|çek)|bankamatik|nakit avans/i;
export const isCashText = (text) => CASH_RE.test(String(text || "").replace(/İ/g, "I").replace(/ı/g, "i"));
export const cashCat = () => catIdByName("Nakit", "expense");
// Kredi: banka hesabına giren kredi gelir değildir (borçtur); taksit ödemeleri "Kredi" kategorisinde sabit giderdir
export const LOAN = "loan";
const fold = (t) => String(t || "").replace(/İ/g, "i").replace(/I/g, "i").replace(/ı/g, "i").toLowerCase();
const LOAN_WORD = /kredi|\bkrd\b|ihtiyac kredi|tasit kredi|konut kredi/;
const NOT_LOAN = /kart|iade|faiz geri|puan|bonus|kredi notu|findeks/;
export const isLoanText = (text) => { const t = fold(text); return LOAN_WORD.test(t) && !NOT_LOAN.test(t); };
export const isLoanPayText = (text) => { const t = fold(text); return isLoanText(text) && /taksit|tahsil|odeme|ödeme|geri ode|anapara/.test(t); };
export const loanCat = () => catIdByName("Kredi", "expense");

const catsOf = (type) => ctx.state.categories.filter((c) => c.type === type);

// ---------- Alt kategoriler ----------
// Büyük kategoriler alt kategorilere ayrılır (Yeme-İçme › Kafe). Toplamlar üst kategoride birleşir.
const F = (t) => String(t || "").replace(/İ/g, "i").replace(/I/g, "i").replace(/ı/g, "i").toLowerCase()
  .replace(/[çğöşü]/g, (c) => ({ ç: "c", ğ: "g", ö: "o", ş: "s", ü: "u" })[c]);
export const DEFAULT_SUBS = {
  "Yeme-İçme": [["Restoran", "🍽️", /restoran|restaurant|lokanta|kebap|kebab|doner|pide|balik|meyhane|kofte|manti|ocakbasi|cigkofte|lahmacun|steak|sushi/],
    ["Kafe / Kahve", "☕", /cafe|kafe|kahve|coffee|starbucks|espresso|caribou|gloria jean|nero|cay bahcesi/],
    ["Fast food", "🍔", /burger|mcdonald|\bkfc\b|popeyes|pizza|domino|little caesar|subway|arby|tavuk dunyasi|wrap/],
    ["Paket servis", "🛵", /yemeksepeti|getir ?yemek|trendyol ?yemek|migros ?yemek/],
    ["Fırın / Pastane", "🥐", /simit|firin|pastane|patisserie|unlu mamul|borek|baklava/]],
  "Ulaşım": [["Akaryakıt", "⛽", /shell|opet|\bbp\b|petrol|\btotal|aytemiz|lukoil|akaryakit|\bpo\b|kadoil|sunpet/],
    ["Toplu taşıma", "🚇", /istanbulkart|metro ist|ankarakart|izban|kentkart|belbim|vapur|\bido\b|marmaray/],
    ["Taksi / Uygulama", "🚕", /taksi|\buber\b|bitaksi|\bmarti\b|binbin/],
    ["Otopark / Yol", "🅿️", /otopark|ispark|\bhgs\b|\bogs\b|kopru|otoyol/],
    ["Uçak / Otobüs", "✈️", /\bthy\b|turk hava|pegasus|ajet|sunexpress|obilet|otobus|kamil koc|pamukkale tur/]],
  "Faturalar": [["Elektrik", "⚡", /elektrik|enerjisa|ck enerji|ck bogazici|bedas|ayedas|uedas/],
    ["Doğalgaz", "🔥", /dogalgaz|igdas|baskentgaz|izmirgaz|aksa/],
    ["Su", "💧", /iski|aski|izsu|su idaresi|buski/],
    ["Telefon / İnternet", "📶", /turkcell|vodafone|turk ?telekom|superonline|turknet|millenicom/],
    ["Dijital abonelik", "📺", /netflix|spotify|youtube|digiturk|bein|apple\.com|google|disney|exxen|blutv|icloud|prime/]],
  "Sağlık": [["Eczane", "💊", /eczane|\becz\b|pharma/], ["Doktor / Hastane", "🏥", /hastane|klinik|tip merkezi|medical|doktor|laboratuvar/],
    ["Diş", "🦷", /dis hek|dental/], ["Optik", "👓", /optik/]],
  "Market": [["Süpermarket", "🛒", /migros|a101|a-101|\bbim\b|\bsok\b|carrefour|\bfile\b|hakmar|macro|onur market|metro|kim market/],
    ["Manav / Kasap", "🥩", /manav|kasap|sarkuteri|bakkal/], ["Online market", "📦", /getir|istegelsin|trendyol ?go/]],
  "Kira / Aidat": [["Kira", "🏠", /kira/], ["Aidat", "🏢", /aidat|site yonetim|apartman yonetim/]],
  "Eğlence": [["Sinema / Etkinlik", "🎬", /sinema|cinema|tiyatro|biletix|passo|konser/], ["Oyun", "🎮", /steam|playstation|xbox|nintendo|oyun/]],
};
const SUB_RE = new Map(Object.values(DEFAULT_SUBS).flat().map(([n, , re]) => [n, re]));
const byId = (id) => ctx.state.categories.find((c) => c.id === id);
/** Üst kategori (yoksa kendisi); üstü silinmiş alt kategori kendi başına ana kategori sayılır */
export const rootId = (id) => { const c = byId(id); return c?.parentId && byId(c.parentId) ? c.parentId : id; };
export const childrenOf = (id) => ctx.state.categories.filter((c) => c.parentId === id);
const isMain = (c) => !c.parentId || !byId(c.parentId);
/** Seçim listeleri için sıra: her ana kategorinin hemen altında alt kategorileri */
export function orderedCats(type) {
  const cats = catsOf(type);
  return cats.filter(isMain).flatMap((m) => [m, ...cats.filter((c) => c.parentId === m.id)]);
}
export const catLabel = (c) => (c.parentId && byId(c.parentId) ? "\u00a0\u00a0\u00a0↳ " : "") + (c.icon ? c.icon + " " : "") + c.name;
/** Ana kategori seçildiyse işyeri adına göre uygun alt kategori ("Ulaşım" + SHELL -> "Akaryakıt") */
export function refine(id, text) {
  if (!id) return id;
  const kids = childrenOf(id);
  if (!kids.length) return id;
  const t = F(text);
  return kids.find((k) => SUB_RE.get(k.name)?.test(t))?.id || id;
}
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
  if (rules[key]?.categoryId === TRANSFER) return TRANSFER; // kullanıcı bunu transfer olarak öğretmiş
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
  if (r) return { id: refine(r, text), src: "öğrenildi" };
  const k = keywordCategory(text, type);
  if (k) return { id: refine(k, text), src: "sözlük" };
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
const FAR_DAYS = 45; // fiş tarihi okunamadıysa/yanlışsa: aynı kuruşlu tutar ya da benzer isimle daha geniş arama

/** Bir harf farkı (eksik/fazla/değişik) olan uzun kelimeler aynı sayılır: "naglihan" ~ "nagihan" */
function nearWord(a, b) {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/** İki işyeri adının benzerliği 0..1 (ortak anlamlı kelime oranı; zincir adı aynıysa 1) */
export function nameSimilarity(a, b) {
  const ka = ctx.fb.merchantKey(a), kb = ctx.fb.merchantKey(b);
  if (ka && ka === kb) return 1;
  const wa = new Set(ctx.fb.merchantWords(a)), wb = new Set(ctx.fb.merchantWords(b));
  if (!wa.size || !wb.size) return 0;
  let common = 0;
  wa.forEach((w) => { if (wb.has(w) || [...wb].some((x) => (x.length >= 4 && (x.startsWith(w) || w.startsWith(x))) || nearWord(w, x))) common++; });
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
    .filter((t) => (t.type === "expense" || (t.type === WORK && t.dir === "out")) && !t.planned && t.source === "receipt" && t.match !== "both" && !used.has(t.id))
    .map((t) => ({ t, score: score(row.amount, row.date, row.note, t, t.store || t.note) }))
    .filter((c) => c.score >= 0));
}

/** Uzak tarihli aday: tutar kuruşuna kadar aynı ve (kuruşlu tutar ya da benzer isim) */
function farScore(amountA, dateA, nameA, t, nameB) {
  if (Math.abs(t.amount - amountA) >= 0.01) return -1;
  const d = dayDiff(t.date, dateA);
  if (d > FAR_DAYS) return -1;
  const sim = nameSimilarity(nameA, nameB);
  const kurus = Math.round(amountA * 100) % 100 !== 0;
  if (sim < 0.5 && !kurus) return -1;
  return 1 + sim - d / 100;
}

/** Okunan fiş için daha önce içe aktarılmış (henüz fişi olmayan) banka hareketini bulur.
 *  Yakın tarihte yoksa, fiş tarihi okunamamış/yanlış olabilir: 45 güne kadar aynı tutarlı kayda bakar (far: true). */
export function findBankFor(rec) {
  const pool = ctx.state.allTx
    .filter((t) => (t.type === "expense" || (t.type === WORK && t.dir === "out")) && !t.planned && t.source === "import" && t.match !== "both" && !t.items?.length && t.id !== rec.id);
  const near = pick(pool.map((t) => ({ t, score: score(rec.total, rec.date, rec.store, t, t.bankNote || t.note) })).filter((c) => c.score >= 0));
  if (near) return near;
  const far = pick(pool.map((t) => ({ t, score: farScore(rec.total, rec.date, rec.store, t, t.bankNote || t.note) })).filter((c) => c.score >= 0));
  return far && { ...far, far: true };
}
/** Kaydedilmiş, bankayla eşleşmemiş bir fiş kaydının bankadaki karşılığı (aynı harcamanın iki kez sayılması) */
export function bankTwinOf(t) {
  if (t.planned || t.match === "both" || !(t.type === "expense" || (t.type === WORK && t.dir === "out"))) return null;
  if (t.source === "receipt") return findBankFor({ id: t.id, total: t.amount, date: t.receiptDate || t.date, store: t.store || t.note });
  // Elle girilen harcama + aynı harcamanın ekstreden gelen kaydı: yalnızca yakın tarih ve (benzer isim ya da aynı ana kategori)
  if (t.source === "manual" && !t.items?.length) {
    const m = findBankFor({ id: t.id, total: t.amount, date: t.date, store: t.note || "" });
    if (!m || m.far) return null;
    const sim = nameSimilarity(t.note || "", m.tx.bankNote || m.tx.note || "");
    return sim >= 0.5 || rootId(t.categoryId) === rootId(m.tx.categoryId) ? m : null;
  }
  return null;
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
  ctx.state.allTx.filter((t) => t.type !== WORK && !t.planned && !t.recurringId && (t.store || t.note) && !t.splits).forEach((t) => {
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

// ---------- Banka hesabı ↔ kart ↔ düzenli ödemeler ----------
const TRANSFERISH = /havale|eft|fast|virman|transfer|(ode|öde)me|hesab|kart/i;

/** Ters yönlü aynı tutarlı hareket (başka hesap, en fazla 2 gün): biri çıkış biri giriş ise kendi paran yer değiştirmiştir.
 *  others: aynı yüklemedeki diğer satırlar [{type, amount, date, note, account}] */
export function findTransferPair(row, account, others = []) {
  if (row.type === TRANSFER) return null;
  const opp = row.type === "expense" ? "income" : "expense";
  const ok = (o, oAcc, oNote) => o.type === opp && Math.abs(o.amount - row.amount) < 0.01 && dayDiff(o.date, row.date) <= 2
    && (!account || !oAcc || oAcc !== account) && (TRANSFERISH.test(row.note) || TRANSFERISH.test(oNote) || isTransferText(oNote));
  const tx = ctx.state.allTx.find((t) => !t.planned && t.source === "import" && ok(t, t.account, t.bankNote || t.note));
  if (tx) return { tx };
  const r = others.find((o) => o !== row && !o.dup && (o.file !== row.file || (o.account || "") !== (account || "")) && ok(o, o.account, o.note));
  return r ? { row: r } : null;
}

/** Düzenli ödeme/gelirin (maaş, kira…) bu aya ait, henüz gerçekleşmemiş tekrarı ya da elle girilmiş planlı kayıt */
export function findPlannedFor(row, used = new Set()) {
  if (row.type === TRANSFER) return null;
  const close = (a) => Math.abs(a - row.amount) <= Math.max(1, row.amount * 0.02); // küçük farklar (kur, kesinti) tolere edilir
  for (const r of ctx.state.recurring || []) {
    if (r.type !== row.type || !close(r.amount) || (r.currency || "TRY") !== "TRY") continue;
    for (const occ of [row.date.slice(0, 7), shiftMonth(row.date.slice(0, 7), -1), shiftMonth(row.date.slice(0, 7), 1)]) {
      if (occ < r.startMonth || (r.endMonth && occ > r.endMonth) || (r.skips || []).includes(occ)) continue;
      const due = `${occ}-${String(Math.min(r.day, daysInMonth(occ))).padStart(2, "0")}`;
      const key = `${r.id}|${occ}`;
      if (dayDiff(due, row.date) > 5 || used.has(key)) continue;
      if (ctx.state.allTx.some((t) => t.recurringId === r.id && t.occurrence === occ)) continue;
      return { recurring: r, occurrence: occ, key };
    }
  }
  const t = ctx.state.allTx.find((t) => t.planned && t.type === row.type && close(t.amount) && dayDiff(t.date, row.date) <= 5 && !used.has(t.id));
  return t ? { planned: t, key: t.id } : null;
}

function shiftMonth(m, n) { const [y, mo] = m.split("-").map(Number); const d = new Date(y, mo - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; }
function daysInMonth(m) { const [y, mo] = m.split("-").map(Number); return new Date(y, mo, 0).getDate(); }

// ---------- Birden çok ekstreyi birleştirme ----------
const norm = (t) => String(t || "").replace(/İ/g, "I").replace(/ı/g, "i");
// Ekstrelerdeki özet satırları: hareket değil, içeri alınmaz
const SUMMARY_RE = /(önceki|onceki|gecen|geçen) d[oö]nem|d[oö]nem (borcu|bor[cç]u|i[cç]i harcama)|hesap kesim|asgari (ödeme|odeme)|toplam (borç|borc|tutar|harcama|alacak)|kullan[ıi]labilir limit|devreden|devir bakiye|acilis bakiye|açılış bakiye|kapan[ıi]s bakiye|kapanış bakiye|son ödeme tarihi|son odeme tarihi|ekstre (borcu|tutar)/i;
export const isSummaryRow = (text) => SUMMARY_RE.test(norm(text));

const BANKS = [
  [/garanti|bonus/i, "Garanti"], [/yap[ıi] ?kredi|world ?card|worldcard/i, "Yapı Kredi"], [/akbank|axess|wings/i, "Akbank"],
  [/i[sş] ?bank|maximum|t[uü]rkiye i[sş]/i, "İş Bankası"], [/ziraat|bankkart/i, "Ziraat"], [/halkbank|paraf/i, "Halkbank"],
  [/vak[ıi]f ?bank|vakifbank/i, "VakıfBank"], [/qnb|finansbank|cardfinans/i, "QNB"], [/enpara/i, "Enpara"],
  [/deniz ?bank|bonus ?flas/i, "DenizBank"], [/\bteb\b/i, "TEB"], [/\bing\b/i, "ING"], [/kuveyt/i, "Kuveyt Türk"],
  [/papara/i, "Papara"], [/hsbc/i, "HSBC"], [/odea/i, "Odeabank"], [/fibabanka/i, "Fibabanka"], [/albaraka/i, "Albaraka"],
];
/** Dosya adı ve ekstrenin başlık metninden "Garanti kart *1234" gibi hesap adı tahmini; bulunamazsa "" */
export function guessAccount(...texts) {
  const t = norm(texts.filter(Boolean).join(" "));
  const bank = BANKS.find(([re]) => re.test(t))?.[1] || "";
  const card = /kredi ?kart|kart ekstre|hesap [oö]zeti|bonus|axess|world|maximum|paraf|bankkart|card/i.test(t);
  const acc = /vadesiz|hesap hareket|hesap d[oö]k[uü]m|iban|hesap no/i.test(t);
  const last4 = t.match(/\d{4}[\s*xX-]*\*{2,}[\s*xX-]*(\d{4})/)?.[1] || t.match(/\*{2,}\s?(\d{4})/)?.[1] || "";
  if (!bank && !last4) return "";
  const kind = card && !acc ? "kart" : acc && !card ? "hesap" : card ? "kart" : "";
  return [bank || "Banka", kind, last4 ? "*" + last4 : ""].filter(Boolean).join(" ").slice(0, 40);
}

/** Yüklenen satırları (bir ya da birden çok dosyadan) mevcut kayıtlarla ve birbirleriyle ilişkilendirir.
 *  Her satır: {date, amount, type, note, account, file}. Sonuç satırlara yazılır:
 *  dup (zaten kayıtlı), transfer + why + pair/pairRow, match (fiş), plan (düzenli/planlı) */
export function classifyRows(rows) {
  const imported = new Map(); // "tarih|tutar|tür" -> hesap adları
  ctx.state.allTx.filter((t) => t.source === "import" || t.match === "both").forEach((t) => {
    for (const ty of t.type === TRANSFER ? ["expense", "income"] : t.type === WORK ? [t.dir === "in" ? "income" : "expense"] : [t.type]) {
      const k = `${t.bankDate || t.date}|${t.amount}|${ty}`;
      (imported.get(k) || imported.set(k, new Set()).get(k)).add(t.account || "");
    }
  });
  const used = new Set(), usedPlan = new Set();
  rows.forEach((p) => {
    const accs = imported.get(`${p.date}|${p.amount}|${p.type}`);
    // Hesap adı biliniyorsa yalnızca aynı hesaptaki aynı hareket tekrar sayılır
    p.dup = !!accs && (!p.account || accs.has("") || accs.has(p.account));
    Object.assign(p, { include: !p.dup, match: null, pair: null, pairRow: null, plan: null, transfer: false, why: "", changed: false, inst: null, cash: false, loan: false });
  });
  // Aynı hesabın çakışan iki ekstresi (ör. Kasım ve Aralık dökümünde ortak günler): ikinci kopya alınmaz
  const seen = new Map();
  rows.forEach((p) => {
    if (p.dup) return;
    const k = `${p.account || ""}|${p.date}|${p.amount}|${p.type}|${norm(p.note).toLowerCase()}`;
    const first = seen.get(k);
    if (first && first.file !== p.file) Object.assign(p, { dup: true, include: false });
    else if (!first) seen.set(k, p);
  });
  rows.forEach((p) => {
    if (p.dup) return;
    const learned = ruleCategory(p.note, p.type) === TRANSFER;
    const pair = findTransferPair(p, p.account, rows);
    if (learned) Object.assign(p, { transfer: true, why: "öğrenildi" });
    else if (p.type === "expense" && isCashText(p.note)) { p.cash = true; return; }
    else if (p.type === "income" && isLoanText(p.note) && !isTransferText(p.note)) { p.loan = true; return; }
    else if (isTransferText(p.note)) Object.assign(p, { transfer: true, why: "kart ödemesi / hesaplar arası" });
    if (pair?.tx) Object.assign(p, { transfer: true, pair: pair.tx, why: `karşılığı ${pair.tx.account || "diğer hesap"}: ${pair.tx.bankNote || pair.tx.note}` });
    else if (pair?.row) Object.assign(p, { transfer: true, pairRow: pair.row, why: `karşılığı ${pair.row.account || pair.row.file}: ${pair.row.note}` });
    if (p.transfer) return;
    // Taksitli alışveriş: daha önce planlanmış aynı taksit varsa onunla eşleşir (yeni kayıt açılmaz)
    const inst = p.type === "expense" ? ctx.fb.parseInstallment(p.note) : null;
    if (inst) {
      p.inst = { ...inst, m: ctx.fb.merchantKey(p.note), a: p.amount };
      const t = findInstallment(p.inst, (t) => t.planned && !usedPlan.has(t.id));
      if (t) { p.plan = { planned: t, key: t.id }; p.usePlan = true; usedPlan.add(t.id); return; }
    }
    const m = findReceiptFor(p, used);
    if (m) { p.match = m.tx; p.ambiguous = m.ambiguous; p.useMatch = !m.ambiguous; used.add(m.tx.id); return; }
    const pl = findPlannedFor(p, usedPlan);
    if (pl) { p.plan = pl; p.usePlan = true; usedPlan.add(pl.key); }
  });
  return rows;
}

// ---------- Taksitler ----------
const sameInst = (a, b) => a.m === b.m && a.of === b.of && Math.abs((a.a || 0) - (b.a || 0)) <= Math.max(1, (b.a || 0) * 0.03);
/** Aynı alışverişin n. taksidi (kayıtlı ya da planlı) */
export function findInstallment(inst, filter = () => true, n = inst.n) {
  return ctx.state.allTx.find((t) => t.inst && t.inst.n === n && sameInst(t.inst, inst) && filter(t)) || null;
}
/** Taksitli satırdan sonraki taksitlerin planlı kayıtları (zaten kayıtlı olanlar hariç). Tarih: her ay aynı gün */
export function futureInstallments(row) {
  const inst = row.inst;
  if (!inst || inst.n >= inst.of) return [];
  const [y, mo, d] = row.date.split("-").map(Number);
  const out = [];
  for (let k = inst.n + 1; k <= inst.of; k++) {
    if (findInstallment(inst, () => true, k)) continue;
    const m = shiftMonth(`${y}-${String(mo).padStart(2, "0")}`, k - inst.n);
    const date = `${m}-${String(Math.min(d, daysInMonth(m))).padStart(2, "0")}`;
    out.push({ date, inst: { ...inst, n: k } });
  }
  return out;
}
