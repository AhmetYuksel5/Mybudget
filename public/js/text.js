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
  return stripPrefixes(String(text || "")).replace(/İ/g, "i").replace(/I/g, "i").toLocaleLowerCase("tr")
    .replace(/[^a-z0-9çğıöşü]+/gi, " ").trim()
    .split(" ").filter((w) => w.length > 1 && (CHAINS[w] || !/\d/.test(w)) && !NOISE.has(w) && !LEGAL.has(w));
}

// Bilinen zincirler: ekstre satırı ve fiş aynı isimde gruplansın
export const CHAINS = {
  migros: "Migros", macrocenter: "Macrocenter", bim: "BİM", a101: "A101", sok: "ŞOK", "şok": "ŞOK",
  carrefour: "CarrefourSA", carrefoursa: "CarrefourSA", metro: "Metro", file: "File", hakmar: "Hakmar",
  amzn: "Amazon", getir: "Getir", trendyol: "Trendyol", hepsiburada: "Hepsiburada", amazon: "Amazon", yemeksepeti: "Yemeksepeti",
  netflix: "Netflix", spotify: "Spotify", youtube: "YouTube", apple: "Apple", google: "Google", shell: "Shell",
  opet: "Opet", bp: "BP", total: "Total", starbucks: "Starbucks", ikea: "IKEA", teknosa: "Teknosa",
  turkcell: "Turkcell", vodafone: "Vodafone", enerjisa: "Enerjisa", igdas: "İGDAŞ", iski: "İSKİ", lcw: "LC Waikiki",
};
/** Okunur işyeri adı (eski ad, kısa ada yönlendirir) */
export const merchantName = (text) => shortName(text);

// Ödeme aracıları ve sanal POS önekleri: "IYZICO/TRENDYOL", "PAYTR*KOTON", "GOOGLE *YouTube"
const PROCESSOR = /^\s*(iyzico|iyz|paytr|param|papara|stripe|paypal|ipara|craftgate|ozan|hepsipay|sipay|moka|payu|parampos|sanal ?pos|pos|www\.)\s*[\/*\-:.]+\s*/i;
const PLATFORM = /^\s*(google|apple\.com\/bill|apple|amzn mktp|amzn|amazon|microsoft|msft|steam(games)?)\s*\*+\s*(?=\S)/i;
const TRANSFER_PREFIX = /^\s*((gelen|giden)\s+)?(eft|havale|fast|virman|swift)\s*(isl(emi)?|işl(emi)?)?\s*[-:\/]?\s*(gelen|giden)?\s*[-:\/]?\s*/i;
/** Ekstre açıklamasının başındaki aracı/platform/transfer öneklerini atar */
export function stripPrefixes(text) {
  let s = String(text || "");
  for (let i = 0; i < 3; i++) {
    const before = s;
    s = s.replace(PROCESSOR, "").replace(PLATFORM, "");
    if (s === before) break;
  }
  return s.replace(TRANSFER_PREFIX, "");
}

// Şirket unvanındaki yasal/sektörel ekler ve adres sözcükleri (kısa adda gösterilmez)
const LEGAL = new Set(["a", "s", "as", "aş", "anonim", "sirketi", "şirketi", "sirket", "şirket", "sti", "şti", "ltd", "limited",
  "tic", "ticaret", "san", "sanayi", "ve", "paz", "pazarlama", "ith", "ihr", "ithalat", "ihracat", "dis", "dış", "dıs",
  "magazacilik", "mağazacılık", "magazalari", "mağazaları", "magazasi", "mağazası", "hiz", "hizm", "hizmetleri", "ins", "inş",
  "tr", "tur", "turkey", "turkiye", "türkiye", "com", "www", "net", "org", "sube", "şube", "subesi", "şubesi", "merkez", "pos",
  "sanal", "online", "internet", "odeme", "ödeme", "islem", "işlem", "harcama", "alisveris", "alışveriş", "taksit", "taksitli"]);
const PLACES = new Set(["istanbul", "ankara", "izmir", "bursa", "antalya", "kocaeli", "adana", "konya", "gaziantep", "mersin",
  "kadikoy", "kadıköy", "besiktas", "beşiktaş", "sisli", "şişli", "beyoglu", "beyoğlu", "atasehir", "ataşehir", "uskudar", "üsküdar",
  "bakirkoy", "bakırköy", "maltepe", "kartal", "pendik", "umraniye", "ümraniye", "esenyurt", "beylikduzu", "beylikdüzü",
  "sariyer", "sarıyer", "fatih", "bagcilar", "bağcılar", "bahcelievler", "bahçelievler", "zeytinburnu", "avcilar", "avcılar",
  "kucukcekmece", "küçükçekmece", "buyukcekmece", "büyükçekmece", "basaksehir", "başakşehir", "eyup", "eyüp", "eyupsultan",
  "eyüpsultan", "gaziosmanpasa", "gaziosmanpaşa", "kagithane", "kağıthane", "levent", "mecidiyekoy", "mecidiyeköy", "taksim",
  "nisantasi", "nişantaşı", "etiler", "maslak", "sultanbeyli", "sancaktepe", "cekmekoy", "çekmeköy", "tuzla", "esenler",
  "gungoren", "güngören", "bayrampasa", "bayrampaşa", "silivri", "catalca", "çatalca", "arnavutkoy", "arnavutköy", "beykoz",
  "adalar", "sultangazi", "cankaya", "çankaya", "kecioren", "keçiören", "yenimahalle", "konak", "bornova", "karsiyaka", "karşıyaka",
  "nilufer", "nilüfer", "osmangazi", "muratpasa", "muratpaşa", "avm", "carsi", "çarşı", "cad", "cd", "sk", "sok", "mah", "no"]);

/** Ekstre/fiş açıklamasından kısa, okunur işyeri adı.
 *  "MIGROS TICARET A.S. 4512 KADIKOY ISTANBUL TR" -> "Migros", "IYZICO/TRENDYOL.COM" -> "Trendyol",
 *  "ABC GIDA SAN. VE TIC. LTD. STI." -> "Abc Gıda", "EFT - AHMET YUKSEL" -> "Ahmet Yuksel" */
export function shortName(text) {
  const raw = stripPrefixes(text)
    .replace(/\b\d{4}[\s*xX-]*\*{2,}[\s*xX\d-]*/g, " ") // kart maskesi 5528 **** **** 1234
    .replace(/\*+\d*/g, " ")
    .replace(/\.(com|net|org|tr)\b/gi, " ")
    .replace(/[|_#"'()\[\]{}]/g, " ");
  const words = raw.split(/[\s\/\\,;:*+-]+/).map((w) => w.replace(/^\.+|\.+$/g, "")).filter(Boolean);
  const out = [];
  for (const w of words) {
    const lw = w.replace(/İ/g, "i").replace(/I/g, "ı").toLocaleLowerCase("tr");
    const ascii = lw.replace(/ı/g, "i").replace(/\./g, "");
    if (/\d/.test(w) && !CHAINS[ascii]) continue; // POS/şube/tarih kodları
    if (LEGAL.has(ascii) || LEGAL.has(lw)) continue;
    if (out.length && (PLACES.has(ascii) || PLACES.has(lw))) continue; // ilk kelime değilse yer adı
    if (!out.length && CHAINS[ascii]) return CHAINS[ascii];
    if (ascii.length < 2) continue;
    out.push(w);
    if (out.length === 3) break;
  }
  if (!out.length) return String(text || "").trim().slice(0, 40);
  return out.map(titleWord).join(" ");
}
const ACRONYMS = new Set(["ATM", "BP", "PTT", "THY", "TEB", "ING", "QNB", "HGS", "OGS", "IKEA", "LCW", "KFC", "MAC", "DM", "TV", "SGK", "GİB", "GIB", "İSKİ", "İGDAŞ", "AVM"]);
/** "KREDI" -> "Kredi" (ASCII metinde Türkçe ı/İ dönüşümü yapılmaz), "ŞEKERCİ" -> "Şekerci", "ATM" aynen */
function titleWord(w) {
  return w.replace(/[A-Za-zÇĞİÖŞÜçğıöşü]+/g, (x) => {
    if (ACRONYMS.has(x.toUpperCase())) return x.toUpperCase();
    const tr = /[ÇĞİÖŞÜçğıöşü]/.test(x);
    const low = tr ? x.toLocaleLowerCase("tr") : x.toLowerCase();
    return (tr ? low.charAt(0).toLocaleUpperCase("tr") : low.charAt(0).toUpperCase()) + low.slice(1);
  });
}
/** Fiş ürünü anahtarı: "Süt tam yağlı 1 L" -> "sut tam yagli" (boyut/rakam atılır) */
export function productKey(name) {
  return String(name || "").replace(/İ/g, "i").replace(/I/g, "i").toLocaleLowerCase("tr")
    .replace(/[çğıöşü]/g, (c) => ({ ç: "c", ğ: "g", ı: "i", ö: "o", ş: "s", ü: "u" })[c])
    .replace(/[^a-z ]+/g, " ").split(" ").filter((w) => w.length > 1 && !["lt", "ml", "gr", "kg", "li", "lu", "lık", "luk", "adet"].includes(w))
    .slice(0, 4).join(" ").slice(0, 60);
}

/** Ekstre açıklamasındaki taksit bilgisi: "TAKSIT 2/6", "2/6 TAKSİT", "Taksit: 02/06", "TKS 3/12", "(2/6)" -> {n:2, of:6}; yoksa null */
export function parseInstallment(text) {
  const s = String(text || "").replace(/İ/g, "I").replace(/ı/g, "i");
  const pats = [
    /taks[i]?t\w*\D{0,8}?(\d{1,2})\s*[\/.]\s*(\d{1,2})(?!\d)/i,
    /(?<![\d\/.])(\d{1,2})\s*\/\s*(\d{1,2})\s*\.?\s*taks/i,
    /(?<![\d\/.])(\d{1,2})\s*\.\s*taks[i]?t\w*\s*\/\s*(\d{1,2})(?!\d)/i,
    /\btk?s\.?\s*(\d{1,2})\s*\/\s*(\d{1,2})(?!\d)/i,
    /\(\s*(\d{1,2})\s*\/\s*(\d{1,2})\s*\)/,
  ];
  for (const re of pats) {
    const m = s.match(re);
    if (!m) continue;
    const n = Number(m[1]), of = Number(m[2]);
    if (n >= 1 && of >= 2 && of <= 48 && n <= of) return { n, of };
  }
  return null;
}
