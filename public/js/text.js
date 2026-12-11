// İşyeri ve ürün adlarını karşılaştırılabilir anahtara çeviren saf fonksiyonlar (Firebase bağımlılığı yok)

/** "MIGROS KADIKOY 3423 ISTANBUL" -> "migros"; zincir değilse ilk iki anlamlı kelime ("ayse kuafor") */
export function merchantKey(text) {
  const words = merchantWords(text);
  if (!words.length) return "";
  if (CHAINS[words[0]]) return words[0]; // aynı zincirin tüm şubeleri tek kural
  return words.slice(0, 2).join(" ").slice(0, 60);
}
// Ekstre açıklamalarında işyeri adını bozmayan ama anlam taşımayan kelimeler
const NOISE = new Set(["istanbul", "ankara", "izmir", "tr", "tur", "turkey", "turkiye", "pos", "sanal", "web", "www", "com",
  "ltd", "sti", "şti", "as", "a.s", "tic", "san", "ve", "magaza", "mağaza", "sube", "şube", "subesi", "şubesi"]);
/** Karşılaştırma için işyeri kelimeleri (Türkçe I/İ farkı, rakamlar ve şehir/şirket ekleri atılır) */
export function merchantWords(text) {
  // Ekstreler genelde büyük harf ASCII'dir ("NETFLIX"); Türkçe I/İ farkını yok say
  return String(text || "").replace(/İ/g, "i").replace(/I/g, "i").toLocaleLowerCase("tr")
    .replace(/[^a-z0-9çğıöşü]+/gi, " ").trim()
    .split(" ").filter((w) => w.length > 1 && (CHAINS[w] || !/\d/.test(w)) && !NOISE.has(w));
}

// Bilinen zincirler: ekstre satırı ve fiş aynı isimde gruplansın
export const CHAINS = {
  migros: "Migros", macrocenter: "Macrocenter", bim: "BİM", a101: "A101", sok: "ŞOK", "şok": "ŞOK",
  carrefour: "CarrefourSA", carrefoursa: "CarrefourSA", metro: "Metro", file: "File", hakmar: "Hakmar",
  getir: "Getir", trendyol: "Trendyol", hepsiburada: "Hepsiburada", amazon: "Amazon", yemeksepeti: "Yemeksepeti",
  netflix: "Netflix", spotify: "Spotify", youtube: "YouTube", apple: "Apple", google: "Google", shell: "Shell",
  opet: "Opet", bp: "BP", total: "Total", starbucks: "Starbucks", ikea: "IKEA", teknosa: "Teknosa",
  turkcell: "Turkcell", vodafone: "Vodafone", enerjisa: "Enerjisa", igdas: "İGDAŞ", iski: "İSKİ", lcw: "LC Waikiki",
};
/** Okunur işyeri adı: bilinen zincir ya da ilk iki kelime */
export function merchantName(text) {
  const key = merchantKey(text);
  if (!key) return "";
  const first = key.split(" ")[0];
  if (CHAINS[first]) return CHAINS[first];
  return key.replace(/(^|\s)\S/g, (c) => c.toLocaleUpperCase("tr"));
}
/** Fiş ürünü anahtarı: "Süt tam yağlı 1 L" -> "sut tam yagli" (boyut/rakam atılır) */
export function productKey(name) {
  return String(name || "").replace(/İ/g, "i").replace(/I/g, "i").toLocaleLowerCase("tr")
    .replace(/[çğıöşü]/g, (c) => ({ ç: "c", ğ: "g", ı: "i", ö: "o", ş: "s", ü: "u" })[c])
    .replace(/[^a-z ]+/g, " ").split(" ").filter((w) => w.length > 1 && !["lt", "ml", "gr", "kg", "li", "lu", "lık", "luk", "adet"].includes(w))
    .slice(0, 4).join(" ").slice(0, 60);
}
