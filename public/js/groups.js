// Kullanıcının sürükle-bırak ile kurduğu harcama grupları ve gruptan "ne topladığını" öğrenme.
// Saf fonksiyonlar (Firebase yok). Gruplar şifreli profilde saklanır: profile.txGroups
// Grup: { id, name, keys: [işyeri anahtarı], exclude: [anahtar], sector: "eczane" | null, stems: ["ecza"] }
import { merchantKey, merchantWords } from "./text.js";

/** Türkçe harfleri sadeleştirir: "ECZANESİ" -> "eczanesi", "Şifa" -> "sifa" */
export const fold = (s) => String(s || "").replace(/İ/g, "i").replace(/I/g, "i").toLocaleLowerCase("tr")
  .replace(/[çğıöşü]/g, (c) => ({ ç: "c", ğ: "g", ı: "i", ö: "o", ş: "s", ü: "u" })[c]);

// Sektörler: aynı sektörden iki farklı yer gruplanınca, o sektörün diğer yerleri de o gruba girer
export const SECTORS = [
  { id: "eczane", name: "Eczaneler", what: "eczaneleri", re: /eczane|\becza?\b|\beczn?\b|pharma|farmasi/ },
  { id: "akaryakit", name: "Akaryakıt", what: "akaryakıt istasyonlarını", re: /\bshell\b|\bopet\b|\bbp\b|petrol|\btotal(energies)?\b|aytemiz|lukoil|akaryakit|\bmoil\b|kadoil|sunpet|termopet/ },
  { id: "market", name: "Market", what: "marketleri", re: /migros|macrocenter|\bbim\b|a101|\bsok\b|carrefour|\bfile\b|hakmar|onur market|happy center|\bmarket\b|supermarket|bakkal|manav|kasap|sarkuteri/ },
  { id: "yemek", name: "Yeme-içme", what: "kafe ve restoranları", re: /\bcafe\b|kafe|kahve|coffee|starbucks|espresso|restoran|restaurant|lokanta|kebap|kebab|doner|burger|pizza|yemeksepeti|pide|simit|pastane|patisserie|firin|bufe|kofte|cigkof|tantuni|meyhane|\bbar\b|bistro|mantici|balik/ },
  { id: "giyim", name: "Giyim", what: "giyim mağazalarını", re: /\blcw?\b|waikiki|koton|defacto|\bzara\b|\bmavi\b|\bh ?& ?m\b|boyner|giyim|tekstil|ayakkabi|flo\b|network|vakko|beymen|colin|pull ?bear|bershka|mango|decathlon/ },
  { id: "ulasim", name: "Ulaşım", what: "ulaşım ve otopark harcamalarını", re: /ispark|otopark|\bhgs\b|\bogs\b|istanbulkart|taksi|\buber\b|bitaksi|\bmarti\b|otobus|metro ist|izban|ankarakart|vapur|ido\b|pegasus|thy\b|turk hava/ },
  { id: "elektronik", name: "Elektronik", what: "elektronik mağazalarını", re: /teknosa|media ?markt|vatan bilgisayar|\bvatan\b|apple store|samsung|xiaomi|gold bilgisayar/ },
  { id: "dijital", name: "Dijital abonelikler", what: "dijital abonelikleri", re: /netflix|spotify|youtube|disney|exxen|blutv|amazon prime|prime video|icloud|apple\.com|google one|chatgpt|openai|tod\b|gain\b|mubi/ },
  { id: "fatura", name: "Faturalar", what: "faturaları", re: /enerjisa|igdas|iski|aski|izsu|ck bogazici|turkcell|vodafone|turk ?telekom|superonline|turknet|millenicom|elektrik|dogalgaz|su idaresi/ },
  { id: "saglik", name: "Sağlık", what: "sağlık harcamalarını", re: /hastane|hastanesi|klinik|dis hekim|dis klin|dental|doktor|tip merkezi|optik|laboratuvar|medical|medikal|acibadem|medicana|memorial|florence/ },
  { id: "bakim", name: "Kişisel bakım", what: "kuaför ve bakım yerlerini", re: /kuafor|berber|guzellik|beauty|watsons|gratis|rossmann|\bdm\b|sephora|tirnak|spa\b/ },
  { id: "online", name: "Online alışveriş", what: "online alışverişleri", re: /trendyol|hepsiburada|amazon|\bn11\b|ciceksepeti|getir|morhipo|pazarama/ },
];
export const sectorOf = (text) => SECTORS.find((s) => s.re.test(fold(text)))?.id || null;
export const sectorById = (id) => SECTORS.find((s) => s.id === id) || null;

// Kök çıkarırken anlamsız sayılan kelimeler
const GENERIC = new Set(["magaza", "sube", "merk", "merke", "merkez", "ticar", "sanay", "hizme", "pazar", "gida", "urunl", "isletm", "isle", "kadik", "istan", "ankar", "izmir", "online", "odeme", "islem"]);
/** İşyeri adındaki anlamlı kelimelerin 4-5 harflik kökleri: "YILDIZ ECZANESI" -> ["yildi", "ecza"] */
export function stemsOf(text) {
  return [...new Set(merchantWords(text).map(fold).filter((w) => w.length >= 4 && !/\d/.test(w))
    .map((w) => (w.length >= 6 ? w.slice(0, 5) : w.slice(0, 4))).filter((s) => !GENERIC.has(s)))];
}
const hasStem = (text, stem) => merchantWords(text).map(fold).some((w) => w.startsWith(stem));

/** Gruptaki işyerlerinin ortak özelliği: hepsi aynı sektördeyse sektör, en az iki farklı yerde geçen kök kelimeler.
 *  samples: grup üyelerinin örnek metinleri (anahtar başına bir tane) */
export function learn(samples) {
  const texts = samples.filter(Boolean);
  if (texts.length < 2) return { sector: null, stems: [] };
  const secs = texts.map(sectorOf);
  const sector = secs[0] && secs.every((s) => s === secs[0]) ? secs[0] : null;
  const count = new Map();
  texts.forEach((t) => stemsOf(t).forEach((s) => count.set(s, (count.get(s) || 0) + 1)));
  // Kök, grubun en az yarısında ve en az iki yerde geçmeli (yalnızca bir yere özgü kelime öğrenilmez)
  const stems = [...count].filter(([, n]) => n >= 2 && n >= texts.length / 2).map(([s]) => s).slice(0, 3);
  return { sector, stems };
}

/** Metnin girdiği grup: önce elle konulanlar, sonra öğrenilen sektör/kök. {group, auto} ya da null */
export function groupFor(text, groups = []) {
  const key = merchantKey(text);
  if (!key) return null;
  for (const g of groups) if (g.keys?.includes(key)) return { group: g, auto: false };
  for (const g of groups) {
    if (g.exclude?.includes(key)) continue;
    if ((g.sector && sectorOf(text) === g.sector) || g.stems?.some((s) => hasStem(text, s))) return { group: g, auto: true };
  }
  return null;
}

/** Yeni grup adı: sektör adı, ortak kök ya da iki yerin adı */
export function suggestName(features, names) {
  if (features.sector) return sectorById(features.sector).name;
  if (features.stems?.length) { const s = features.stems[0]; return s.charAt(0).toLocaleUpperCase("tr") + s.slice(1) + "…"; }
  return names.slice(0, 2).join(" + ").slice(0, 40);
}

/** Kullanıcıya söylenecek çıkarım: "Demek ki eczaneleri bir yerde topluyorsun" */
export function explain(features) {
  if (features.sector) return `Demek ki ${sectorById(features.sector).what} bir yerde topluyorsun`;
  if (features.stems?.length) return `Demek ki adında “${features.stems.join("”, “")}” geçen yerleri bir yerde topluyorsun`;
  return "";
}

/** Sürükle-bırak: kaynak anahtar(lar) hedef gruba ya da hedef işyeriyle yeni bir gruba.
 *  groups değiştirilmez, yeni dizi döner. samplesOf(keys) -> örnek metinler. Sonuç: {groups, group, before:Set(otomatik üye anahtarları)} */
export function drop(groups, { srcKeys, srcGroupId, targetGroupId, targetKey, targetName, srcNames = [] }, samplesOf) {
  let gs = groups.map((g) => ({ ...g, keys: [...(g.keys || [])], exclude: [...(g.exclude || [])], stems: [...(g.stems || [])] }));
  const src = gs.find((g) => g.id === srcGroupId);
  let keys = [...srcKeys];
  if (src) { keys = [...new Set([...src.keys, ...keys])]; }
  let target = gs.find((g) => g.id === targetGroupId);
  if (src && target && src.id === target.id) return null;
  if (!target) {
    target = { id: "g" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), name: "", keys: targetKey ? [targetKey] : [], exclude: [], sector: null, stems: [], created: Date.now() };
    gs.push(target);
  }
  // Kaynak başka gruplardan çıkar (bir işyeri tek grupta olur)
  gs.forEach((g) => { if (g !== target) g.keys = g.keys.filter((k) => !keys.includes(k)); });
  if (src) gs = gs.filter((g) => g.id !== src.id);
  target.keys = [...new Set([...target.keys, ...keys])];
  target.exclude = target.exclude.filter((k) => !target.keys.includes(k));
  const f = learn(samplesOf(target.keys));
  Object.assign(target, f);
  if (!target.name || target.autoName) { target.name = suggestName(f, [targetName, ...srcNames].filter(Boolean)); target.autoName = true; }
  gs = gs.filter((g) => g.keys.length);
  return { groups: gs, group: target };
}

/** Bir işyerini gruptan çıkarır; öğrenilen kurala bir daha takılmaması için istisnaya yazılır */
export function removeKey(groups, groupId, key) {
  return groups.map((g) => g.id !== groupId ? g : { ...g, keys: (g.keys || []).filter((k) => k !== key), exclude: [...new Set([...(g.exclude || []), key])] })
    .filter((g) => g.keys.length);
}
