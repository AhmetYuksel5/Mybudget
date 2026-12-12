import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.0/firebase-app.js";
import {
  getAuth, connectAuthEmulator, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  getRedirectResult, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  sendPasswordResetEmail, updateProfile, signOut,
  reauthenticateWithPopup, reauthenticateWithCredential, EmailAuthProvider, deleteUser,
} from "https://www.gstatic.com/firebasejs/13.5.0/firebase-auth.js";
import {
  initializeFirestore, connectFirestoreEmulator, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, getDoc, setDoc, updateDoc, deleteDoc, getDocs, onSnapshot, writeBatch,
} from "https://www.gstatic.com/firebasejs/13.5.0/firebase-firestore.js";
import { firebaseConfig, AI_MODEL, RECAPTCHA_SITE_KEY } from "./firebase-config.js";
import { merchantKey, productKey } from "./text.js";
import * as vault from "./vault.js";
export { vault };
export { merchantKey, merchantWords, merchantName, productKey, shortName, parseInstallment } from "./text.js";

// Yerel geliştirme: localhost'ta ve ayar yoksa Firebase emülatörlerine bağlan (npm run serve).
const useEmulator = ["localhost", "127.0.0.1"].includes(location.hostname) && !firebaseConfig.apiKey;

async function loadConfig() {
  if (firebaseConfig.apiKey && firebaseConfig.projectId) return firebaseConfig;
  if (useEmulator) return { apiKey: "demo-key", projectId: "demo-my-budget", authDomain: "localhost", appId: "demo" };
  // Firebase Hosting üzerinde çalışırken ayarlar otomatik sağlanır.
  const res = await fetch("/__/firebase/init.json");
  if (!res.ok) throw new Error("Firebase ayarları bulunamadı. public/js/firebase-config.js dosyasını doldur.");
  return res.json();
}

const isStandalone = () =>
  window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;

const config = { ...(await loadConfig()) };
// Ana ekrana eklenmiş uygulamada (özellikle iPhone/iPad Safari) Google girişi yönlendirmeyle yapılır. Giriş sayfası
// başka bir alan adında (firebaseapp.com) olursa Safari giriş bilgisini uygulamaya geri vermez ve giriş ekranına
// dönülür. Bu yüzden Firebase Hosting'de çalışırken giriş, uygulamanın kendi adresi üzerinden yapılır.
// (Google Cloud > Kimlik bilgileri > OAuth istemcisinde https://<adres>/__/auth/handler yönlendirmesi izinli olmalı.)
if (!useEmulator && isStandalone() && /\.(web\.app|firebaseapp\.com)$/.test(location.hostname)) config.authDomain = location.host;
export const app = initializeApp(config);

// App Check: yapay zeka (AI Logic) istekleri yalnızca bu uygulamadan gelirse kabul edilir.
let appCheck = null;
if (!useEmulator && RECAPTCHA_SITE_KEY) {
  try {
    const ac = await import("https://www.gstatic.com/firebasejs/13.5.0/firebase-app-check.js");
    appCheck = ac.initializeAppCheck(app, {
      provider: new ac.ReCaptchaEnterpriseProvider(RECAPTCHA_SITE_KEY),
      isTokenAutoRefreshEnabled: true,
    });
  } catch (e) {
    console.warn("App Check başlatılamadı", e);
  }
}

export const auth = getAuth(app);
auth.languageCode = "tr";
if (useEmulator) connectAuthEmulator(auth, `http://${location.hostname}:9099`, { disableWarnings: true });

// Çevrimdışı çalışma: veriler cihazda önbelleğe alınır, bağlantı gelince eşitlenir.
let db;
try {
  db = initializeFirestore(app, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
  });
} catch {
  db = initializeFirestore(app, {});
}
if (useEmulator) connectFirestoreEmulator(db, location.hostname, 8080);
export { db };

// ---------- Kimlik doğrulama ----------

export function watchAuth(cb) {
  // Yönlendirmeli girişten dönüşte hata olursa (ör. izinli olmayan adres) kullanıcıya gösterilebilsin
  getRedirectResult(auth).catch((e) => { console.error("Google girişi tamamlanamadı", e); window.dispatchEvent(new CustomEvent("auth-redirect-error", { detail: e })); });
  return onAuthStateChanged(auth, cb);
}

export async function loginWithGoogle() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  // Ana ekrana eklenmiş (standalone) uygulamada popup sorun çıkarabilir -> yönlendirme kullan.
  if (isStandalone()) return signInWithRedirect(auth, provider);
  try {
    return await signInWithPopup(auth, provider);
  } catch (e) {
    if (e.code === "auth/popup-blocked" || e.code === "auth/operation-not-supported-in-this-environment") {
      return signInWithRedirect(auth, provider);
    }
    throw e;
  }
}

export const loginWithEmail = (email, pass) => signInWithEmailAndPassword(auth, email, pass);

export async function registerWithEmail(name, email, pass) {
  const cred = await createUserWithEmailAndPassword(auth, email, pass);
  if (name) await updateProfile(cred.user, { displayName: name });
  return cred;
}

export const resetPassword = (email) => sendPasswordResetEmail(auth, email);
/** Çıkışta bu cihazdaki kasa anahtarı da silinir */
export async function logout() {
  await vault.lock(auth.currentUser?.uid);
  return signOut(auth);
}

/** Hesabı ve kullanıcıya ait tüm verileri kalıcı olarak siler. */
export async function deleteAccount(askPassword) {
  const user = auth.currentUser;
  if (!user) throw new Error("Oturum yok.");
  // Firebase, hesap silmeden önce yakın zamanda giriş yapılmış olmasını ister.
  const isGoogle = user.providerData.some((p) => p.providerId === "google.com");
  if (isGoogle) {
    await reauthenticateWithPopup(user, new GoogleAuthProvider());
  } else {
    const pass = await askPassword();
    if (!pass) throw Object.assign(new Error("İptal edildi."), { code: "cancelled" });
    await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, pass));
  }
  const uid = user.uid;
  for (const col of [txCol(uid), recCol(uid), catCol(uid), ruleCol(uid), prodRuleCol(uid)]) {
    let snap = await getDocs(col);
    while (!snap.empty) {
      const batch = writeBatch(db);
      snap.docs.slice(0, 450).forEach((d) => batch.delete(d.ref));
      await batch.commit();
      snap = await getDocs(col);
    }
  }
  await deleteDoc(userDoc(uid));
  await vault.lock(uid);
  await deleteUser(user);
}

// ---------- Veri (yalnızca users/{uid}/...) — UÇTAN UCA ŞİFRELİ ----------
// Firestore'a yalnızca { enc, v } yazılır; içerik cihazda vault.js ile şifrelenir/çözülür.
const userDoc = (uid) => doc(db, "users", uid);
const txCol = (uid) => collection(db, "users", uid, "transactions");
const catCol = (uid) => collection(db, "users", uid, "categories");
const recCol = (uid) => collection(db, "users", uid, "recurring");
const ruleCol = (uid) => collection(db, "users", uid, "merchantRules");
const prodRuleCol = (uid) => collection(db, "users", uid, "productRules");

const REMOVE = Symbol("remove");
/** Bir alanı belgeden silmek için (ör. kategori elle değişince bölünmüş tutarlar) */
export const removeField = () => REMOVE;

const plain = new Map(); // belge yolu -> çözülmüş son içerik (kısmi güncellemeler için)
async function decode(snap) {
  const obj = await vault.open(snap.data());
  plain.set(snap.ref.path, obj);
  return obj;
}
function merge(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === REMOVE) delete out[k];
    else out[k] = v;
  }
  return out;
}
async function current(ref) {
  if (plain.has(ref.path)) return plain.get(ref.path);
  const snap = await getDoc(ref);
  return snap.exists() ? decode(snap) : {};
}
async function put(ref, obj) {
  const sealed = await vault.seal(obj);
  plain.set(ref.path, obj);
  return setDoc(ref, sealed);
}
const patchDoc = async (ref, data) => put(ref, merge(await current(ref), data));
/** [ref, içerik] çiftlerini 400'lük parçalar halinde şifreli yazar; del: silinecek ref'ler */
async function batchPut(entries, del = []) {
  const ops = [...entries.map((e) => ["set", ...e]), ...del.map((r) => ["del", r])];
  for (let i = 0; i < ops.length; i += 400) {
    const batch = writeBatch(db);
    for (const [op, ref, obj] of ops.slice(i, i + 400)) {
      if (op === "del") batch.delete(ref);
      else { batch.set(ref, await vault.seal(obj)); plain.set(ref.path, obj); }
    }
    await batch.commit();
  }
}
/** Bir koleksiyonu canlı izler, belgeleri çözerek verir */
function watchCol(col, cb, sortFn) {
  let seq = 0;
  return onSnapshot(col, async (s) => {
    const my = ++seq;
    try {
      const list = await Promise.all(s.docs.map(async (d) => ({ ...(await decode(d)), id: d.id })));
      if (my === seq) cb(sortFn ? list.sort(sortFn) : list);
    } catch (e) {
      console.error("Kayıtlar çözülemedi", e);
    }
  }, (err) => console.error(err));
}
// Firestore zaman damgalarını şifreli içerikte sayıya çevir
const ms = (v) => (v && typeof v.toMillis === "function" ? v.toMillis() : v);
function cleanLegacy(d) {
  const out = { ...d };
  for (const k of ["createdAt", "updatedAt"]) if (k in out) out[k] = ms(out[k]);
  return out;
}

// ---------- Kasa (şifreleme anahtarı) ----------
/** Profil belgesindeki kasa bilgisi (şifresiz; içinde yalnızca kilitli anahtarlar var) */
export async function getVaultMeta(uid) {
  const s = await getDoc(userDoc(uid));
  return s.exists() ? s.data().vault || null : null;
}
export const saveVaultMeta = (uid, meta) => updateDoc(userDoc(uid), { vault: meta });
/** Profil belgesinin ham hali (kasa bilgisi + şifreli ayarlar) */
export async function getProfileRaw(uid) {
  const s = await getDoc(userDoc(uid));
  return s.exists() ? s.data() : null;
}

/** İlk kurulum: kasayı kaydeder, sonra eski şifresiz verileri şifreler */
export async function initVault(uid, meta, onProgress) {
  const snap = await getDoc(userDoc(uid));
  const old = snap.exists() ? snap.data() : {};
  // Ad/e-posta zaten giriş sisteminde; ayarlar şifrelenir
  const { vault: _v, enc: _e, v: _n, displayName: _d, email: _m, createdAt: _c, updatedAt: _u, ...settings } = old;
  // Kasa bilgisi ve şifreli ayarlar TEK yazmada: anahtar kaybolmadan hiçbir veri şifrelenmez
  await setDoc(userDoc(uid), { vault: { ...meta, migrated: false }, ...(await vault.seal(settings)) });
  plain.set(userDoc(uid).path, settings);
  await migrateLegacy(uid, onProgress);
}

/** Şifresiz (eski) belgeleri şifreli hale getirir. Yarıda kalırsa bir sonraki açılışta devam eder. */
export async function migrateLegacy(uid, onProgress = () => {}) {
  let done = 0;
  for (const col of [txCol(uid), recCol(uid), catCol(uid)]) {
    const s = await getDocs(col);
    const legacy = s.docs.filter((d) => typeof d.data().enc !== "string");
    await batchPut(legacy.map((d) => [d.ref, cleanLegacy(d.data())]));
    done += legacy.length;
    onProgress(done);
  }
  // Kural belgelerinin kimliği işyeri/ürün adıydı: adı gizli kimliğe taşı
  for (const [col, kind] of [[ruleCol(uid), "m"], [prodRuleCol(uid), "p"]]) {
    const s = await getDocs(col);
    const legacy = s.docs.filter((d) => typeof d.data().enc !== "string");
    const entries = await Promise.all(legacy.map(async (d) => [doc(col, await vault.blindId(`${kind}:${d.id}`)), { key: d.id, ...cleanLegacy(d.data()) }]));
    await batchPut(entries, legacy.map((d) => d.ref));
    done += legacy.length;
    onProgress(done);
  }
  await updateDoc(userDoc(uid), { "vault.migrated": true });
}

const DEFAULT_CATEGORIES = [
  { name: "Market", type: "expense", icon: "🛒", color: "#22c55e" },
  { name: "Faturalar", type: "expense", icon: "💡", color: "#f59e0b" },
  { name: "Kira / Aidat", type: "expense", icon: "🏠", color: "#6366f1" },
  { name: "Ulaşım", type: "expense", icon: "🚗", color: "#0ea5e9" },
  { name: "Yeme-İçme", type: "expense", icon: "🍽️", color: "#ef4444" },
  { name: "Sağlık", type: "expense", icon: "💊", color: "#14b8a6" },
  { name: "Eğitim", type: "expense", icon: "📚", color: "#8b5cf6" },
  { name: "Giyim", type: "expense", icon: "👕", color: "#ec4899" },
  { name: "Eğlence", type: "expense", icon: "🎉", color: "#f97316" },
  { name: "Nakit", type: "expense", icon: "💵", color: "#84cc16" },
  { name: "Kredi", type: "expense", icon: "🏦", color: "#0369a1" },
  { name: "Diğer", type: "expense", icon: "📦", color: "#64748b" },
  { name: "Maaş", type: "income", icon: "💼", color: "#16a34a" },
  { name: "Ek Gelir", type: "income", icon: "💰", color: "#0d9488" },
  { name: "Diğer Gelir", type: "income", icon: "➕", color: "#4b5563" },
];

/** Kasa açıldıktan sonra çağrılır: ilk girişte varsayılan kategorileri (şifreli) oluşturur */
export async function ensureUserSetup(user) {
  const cats = await getDocs(catCol(user.uid));
  if (!cats.empty) return;
  await batchPut(DEFAULT_CATEGORIES.map((c, i) => [doc(catCol(user.uid)), { ...c, budget: 0, order: i, createdAt: Date.now() }]));
}

// ---------- Profil / ayarlar (şifreli) ----------
export const watchProfile = (uid, cb) => {
  let seq = 0;
  return onSnapshot(userDoc(uid), async (s) => {
    const my = ++seq;
    const d = s.data() || {};
    try {
      const obj = typeof d.enc === "string" ? await vault.open({ enc: d.enc }) : {};
      plain.set(userDoc(uid).path, obj);
      if (my === seq) cb(obj);
    } catch (e) {
      console.error("Ayarlar çözülemedi", e);
    }
  });
};
export async function saveProfile(uid, data) {
  const ref = userDoc(uid);
  const obj = merge(plain.get(ref.path) || {}, { ...data, updatedAt: Date.now() });
  plain.set(ref.path, obj);
  return setDoc(ref, await vault.seal(obj), { merge: true }); // merge: kasa bilgisi korunur
}

// ---------- Kategoriler ----------
export const watchCategories = (uid, cb) => watchCol(catCol(uid), cb, (a, b) => (a.order ?? 0) - (b.order ?? 0));
export async function addCategory(uid, data) {
  const ref = doc(catCol(uid));
  await put(ref, { ...data, createdAt: Date.now() });
  return ref;
}
export const updateCategory = (uid, id, data) => patchDoc(doc(catCol(uid), id), data);
export const deleteCategory = (uid, id) => deleteDoc(doc(catCol(uid), id));

// ---------- İşlemler ----------
const byDate = (a, b) => (a.date || "").localeCompare(b.date || "");
/** Tüm işlemleri canlı izler (döküm/bakiye hesabı için). Tarihe göre sıralama cihazda yapılır. */
export const watchAllTransactions = (uid, cb) => watchCol(txCol(uid), cb, byDate);

export async function getAllTransactions(uid) {
  const s = await getDocs(txCol(uid));
  const list = await Promise.all(s.docs.map(async (d) => ({ ...(await decode(d)), id: d.id })));
  return list.sort((a, b) => byDate(b, a));
}

export async function addTransaction(uid, data) {
  const ref = doc(txCol(uid));
  await put(ref, { ...data, createdAt: Date.now() });
  return ref;
}
/** Birden çok işlemin kategorisini tek seferde değiştirir (benzer işyerleri) */
export async function setCategoryMany(uid, ids, categoryId, type) {
  const entries = await Promise.all(ids.map(async (id) => {
    const ref = doc(txCol(uid), id);
    return [ref, merge(await current(ref), { categoryId, ...(type ? { type } : {}), updatedAt: Date.now() })];
  }));
  await batchPut(entries);
}
export const updateTransaction = (uid, id, data) => patchDoc(doc(txCol(uid), id), { ...data, updatedAt: Date.now() });
export const deleteTransaction = (uid, id) => deleteDoc(doc(txCol(uid), id));

/** Toplu içe aktarma (ekstre). 400'lük parçalar halinde şifreli yazar. */
export async function importTransactions(uid, list) {
  const now = Date.now();
  await batchPut(list.map((t) => [doc(txCol(uid)), { ...t, createdAt: now }]));
}

// ---------- Düzenli ödemeler / gelirler ----------
export const watchRecurring = (uid, cb) => watchCol(recCol(uid), cb);
export async function addRecurring(uid, data) {
  const ref = doc(recCol(uid));
  await put(ref, { ...data, createdAt: Date.now() });
  return ref;
}
export const updateRecurring = (uid, id, data) => patchDoc(doc(recCol(uid), id), { ...data, updatedAt: Date.now() });
export const deleteRecurring = (uid, id) => deleteDoc(doc(recCol(uid), id));

// ---------- Öğrenilmiş işyeri / ürün → kategori kuralları ----------
// Belge kimliği işyeri adından türetilen gizli bir değer; ad yalnızca şifreli içerikte (key) durur.
const rulesMap = (list) => Object.fromEntries(list.map((r) => [r.key || r.id, r]));
export const watchMerchantRules = (uid, cb) => watchCol(ruleCol(uid), (l) => cb(rulesMap(l)));
export const watchProductRules = (uid, cb) => watchCol(prodRuleCol(uid), (l) => cb(rulesMap(l)));
/** İşyeri → kategori kuralını öğrenir. Aynı kategori tekrar onaylandıkça sayaç artar, farklıysa kural değişir. */
export function saveMerchantRule(uid, text, categoryId, cur) {
  const key = merchantKey(text);
  if (!key || !categoryId) return Promise.resolve();
  return saveRule(ruleCol(uid), "m", key, text, categoryId, cur);
}
export function saveProductRule(uid, name, categoryId, cur) {
  const key = productKey(name);
  if (!key || !categoryId) return Promise.resolve();
  return saveRule(prodRuleCol(uid), "p", key, name, categoryId, cur);
}
async function saveRule(col, kind, key, text, categoryId, cur) {
  const same = cur && cur.categoryId === categoryId;
  const ref = doc(col, await vault.blindId(`${kind}:${key}`));
  return put(ref, { key, categoryId, name: String(text).slice(0, 100), count: same ? (Number(cur.count) || 1) + 1 : 1, updatedAt: Date.now() });
}

/** Fiş kalemleri için ürün grupları (analizde kullanılır) */
export const PRODUCT_GROUPS = [
  "Meyve-Sebze", "Et-Tavuk-Balık", "Süt ürünleri", "Peynir-Kahvaltılık", "Yumurta", "Ekmek-Fırın",
  "Temel gıda", "Yağ", "Atıştırmalık-Tatlı", "İçecek", "Çay-Kahve", "Dondurulmuş-Hazır yemek",
  "Temizlik", "Kişisel bakım", "Bebek", "Evcil hayvan", "Alkol-Tütün", "Ev-Mutfak", "Poşet", "Diğer",
];

// ---------- Yapay zeka ile fiş / ekstre okuma (Firebase AI Logic + Gemini) ----------
let _ai;
async function aiModule() {
  if (!_ai) {
    const m = await import("https://www.gstatic.com/firebasejs/13.5.0/firebase-ai.js");
    const ai = m.getAI(app, { backend: new m.GoogleAIBackend(), useLimitedUseAppCheckTokens: true });
    _ai = { m, ai };
  }
  return _ai;
}

// Uygulama, kullanıcıdan izin isteyen bir fonksiyon verir (setAiGate). İzin yoksa istek gönderilmez.
let aiGate = async () => true;
export const setAiGate = (fn) => { aiGate = fn; };
async function checkAiGate(what) {
  if (!(await aiGate(what))) throw Object.assign(new Error("Yapay zeka kullanımına izin verilmedi."), { code: "ai/declined" });
}

async function askGemini(prompt, file, schemaFn, what = "file") {
  await checkAiGate(what);
  const { m, ai } = await aiModule();
  const model = m.getGenerativeModel(ai, {
    model: AI_MODEL,
    generationConfig: { responseMimeType: "application/json", responseSchema: schemaFn(m.Schema) },
  });
  const data = await fileToBase64(file);
  const res = await model.generateContent([prompt, { inlineData: { data: data.base64, mimeType: data.mimeType } }]);
  return JSON.parse(res.response.text());
}

/** Fiş fotoğrafından mağaza, tarih, ürünler ve toplamı çıkarır. */
export const scanReceipt = (file, expenseCats = []) => askGemini(
  `Bu bir Türkiye'den alışveriş fişi/faturası. Mağaza adını, tarihi (YYYY-MM-DD), genel toplamı (TL) ve her ürün satırını çıkar.
Ürün adlarını fişte yazdığı gibi ama okunur şekilde yaz (name); miktarı (adet ya da kg) ve birim fiyatı ve satır toplamını ver.
İndirimleri ayrı ürün olarak değil, ilgili ürünün satır toplamına yansıtarak yaz. Okuyamadığın alanı boş bırak.
Her ürün için ayrıca:
- product: farklı marketlerin fişlerinde aynı ürünü eşleştirebilmek için sade, standart Türkçe ürün adı + boyut
  (örn. "SEK SUT 1LT YAGLI" -> "Süt tam yağlı 1 L", "YUMURTA 30LU L" -> "Yumurta 30'lu", "DOMATES KG" -> "Domates"). Marka yazma.
- brand: marka (varsa, yoksa boş)
- group: şu gruplardan biri: ${PRODUCT_GROUPS.join(", ")}
- chain: mağazanın zincir adı (Migros, A101, BİM, ŞOK, CarrefourSA, Macrocenter, Metro, File, Hakmar... yoksa mağaza adı)
- category: ürünün bütçe kategorisi, şunlardan biri: ${expenseCats.join(", ") || "Diğer"}
  (aynı fişte farklı kategoriler olabilir; örn. marketten alınan deterjan ile süt farklı kategorilerde olabilir)
- cardLast4: fişte kartın son 4 hanesi yazıyorsa (örn. "****1234") o 4 hane, yoksa boş`,
  file,
  (S) => S.object({
    properties: {
      store: S.string(), chain: S.string(), date: S.string(), total: S.number(),
      items: S.array({ items: S.object({ properties: {
        name: S.string(), product: S.string(), brand: S.string(), group: S.enumString({ enum: PRODUCT_GROUPS }),
        qty: S.number(), unit: S.string(), unitPrice: S.number(), total: S.number(), category: S.string(),
      }, optionalProperties: ["unit", "unitPrice", "qty", "brand", "category"] }) }),
      cardLast4: S.string(),
    },
    optionalProperties: ["date", "store", "chain", "cardLast4"],
  }),
);

/** Kredi kartı / banka ekstresi (PDF veya fotoğraf) içindeki hareketleri çıkarır. */
export const scanStatement = (file, categoryNames = []) => askGemini(
  `Bu bir Türk bankasına ait kredi kartı ekstresi veya hesap dökümü. İçindeki TÜM harcama/ödeme/iade hareketlerini sırayla çıkar.
Her hareket için: tarih (YYYY-MM-DD), açıklama (işyeri adı), tutar (pozitif sayı, TL), tür:
harcama/borç ise "expense", iade/ödeme/para girişi ise "income". Taksitli işlemlerde bu ekstreye düşen taksit tutarını yaz ve açıklamaya "taksit x/y" ekle.
Dönem borcu, asgari ödeme, faiz oranı gibi özet satırlarını hareket olarak ekleme.
Her hareket için category alanına şu kategorilerden en uygununu yaz: ${categoryNames.join(", ") || "Diğer"}.
Ayrıca bank alanına bankanın adını, account alanına belgenin türünü ve görünüyorsa kart/hesap numarasının son 4 hanesini yaz (örn. "kredi kartı **** 1234" ya da "vadesiz hesap").`,
  file,
  (S) => S.object({ properties: {
    transactions: S.array({ items: S.object({ properties: {
      date: S.string(), description: S.string(), amount: S.number(), type: S.enumString({ enum: ["expense", "income"] }),
      category: S.string(),
    }, optionalProperties: ["category"] }) }),
    bank: S.string(), account: S.string(),
  }, optionalProperties: ["bank", "account"] }),
);

async function askGeminiText(prompt, schemaFn, what = "text") {
  await checkAiGate(what);
  const { m, ai } = await aiModule();
  const model = m.getGenerativeModel(ai, {
    model: AI_MODEL,
    generationConfig: { responseMimeType: "application/json", responseSchema: schemaFn(m.Schema) },
  });
  const res = await model.generateContent(prompt);
  return JSON.parse(res.response.text());
}

/** İşyeri adlarını (ekstre açıklamaları) verilen kategorilere ayırır. Yalnızca işyeri adları gönderilir. */
export async function categorizeMerchants(names, expenseCats, incomeCats) {
  const out = {};
  for (let i = 0; i < names.length; i += 120) {
    const chunk = names.slice(i, i + 120);
    const res = await askGeminiText(
      `Aşağıdakiler Türkiye'deki banka/kredi kartı ekstresinden işyeri açıklamaları. Her birini en uygun kategoriye ata.
Gider kategorileri: ${expenseCats.join(", ")}
Gelir kategorileri: ${incomeCats.join(", ")}
Satırın türü köşeli parantezde verildi; o türün kategorilerinden birini seç. Emin değilsen "Diğer" içeren kategoriyi seç.
Ayrıca merchant alanına işyerinin okunur, sade adını yaz (örn. "MIGROS KADIKOY 3423" -> "Migros", "TRENDYOL.COM" -> "Trendyol").

${chunk.map((n, j) => `${j + 1}. ${n}`).join("\n")}`,
      (S) => S.object({ properties: { results: S.array({ items: S.object({ properties: {
        index: S.integer(), category: S.string(), merchant: S.string(),
      } }) }) } }),
    );
    (res.results || []).forEach((r) => {
      const n = chunk[r.index - 1];
      if (n) out[n] = { category: r.category, merchant: r.merchant };
    });
  }
  return out;
}

/** Harcama özetinden tasarruf analizi ve strateji üretir. Ham kayıt değil, yalnızca özet gönderilir. */
export const spendingStrategy = (summary) => askGeminiText(
  `Sen Türkiye'de yaşayan bir ailenin bütçe danışmanısın. Aşağıda ailenin harcama özeti (JSON) var. Tutarlar ${summary.currency}.
Somut, rakama dayalı, uygulanabilir bir analiz yap. Genel geçer tavsiye ("bütçe yapın") verme; verideki gerçek kalemlere atıf yap.
Özellikle: artan kategoriler, en çok harcanan işyerleri, abonelikler, aynı ürünü farklı yerlerden pahalı alma ("kazık"),
ürün gruplarında aşırılık, market sepeti alışkanlıkları ve gelir-gider dengesi.
kitchenUnitPrices (₺/kg, ₺/L, ₺/adet) ve storeComparison varsa: hangi ürünü hangi mağazadan / hangi markadan almanın
daha uygun olduğunu ürün ürün söyle; yalnızca verideki fiyatlara dayan, piyasa fiyatı uydurma.
"note" alanı kıyaslama yapma diyorsa önceki dönemle kıyaslama yapma.
Her öneri için tahmini aylık tasarrufu (savingMonthly, sayı) ver. Türkçe yaz, samimi ama net ol.

${JSON.stringify(summary)}`,
  (S) => S.object({ properties: {
    headline: S.string(),
    score: S.integer(),
    insights: S.array({ items: S.object({ properties: { title: S.string(), detail: S.string() } }) }),
    actions: S.array({ items: S.object({ properties: {
      title: S.string(), detail: S.string(), savingMonthly: S.number(),
    } }) }),
  } }),
);

async function fileToBase64(file) {
  let blob = file;
  // Dosya seçiciden gelen bazı dosyalarda tür boş olabilir: uzantıdan bul
  const ext = (file.name || "").split(".").pop().toLowerCase();
  const byExt = { pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", heic: "image/heic", heif: "image/heif" };
  const mime = file.type || byExt[ext] || "application/octet-stream";
  // Büyük fotoğrafları küçült (hız + maliyet); tarayıcı açamazsa (ör. HEIC) olduğu gibi gönder
  if (mime.startsWith("image/") && file.size > 900_000) try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.85));
  } catch { blob = file; }
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return { base64: btoa(bin), mimeType: blob === file ? mime : blob.type };
}
