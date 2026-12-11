import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.0/firebase-app.js";
import {
  getAuth, connectAuthEmulator, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  getRedirectResult, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  sendPasswordResetEmail, updateProfile, signOut,
  reauthenticateWithPopup, reauthenticateWithCredential, EmailAuthProvider, deleteUser,
} from "https://www.gstatic.com/firebasejs/13.5.0/firebase-auth.js";
import {
  initializeFirestore, connectFirestoreEmulator, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, addDoc, setDoc, updateDoc, deleteDoc, getDocs, query, where,
  orderBy, onSnapshot, serverTimestamp, writeBatch, increment, deleteField,
} from "https://www.gstatic.com/firebasejs/13.5.0/firebase-firestore.js";
import { firebaseConfig, AI_MODEL, RECAPTCHA_SITE_KEY } from "./firebase-config.js";
import { merchantKey, productKey } from "./text.js";
export { merchantKey, merchantWords, merchantName, productKey } from "./text.js";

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

const config = await loadConfig();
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
const isStandalone = () =>
  window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;

export function watchAuth(cb) {
  getRedirectResult(auth).catch(() => {});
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
export const logout = () => signOut(auth);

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
  await deleteUser(user);
}

// ---------- Veri (yalnızca users/{uid}/...) ----------
const userDoc = (uid) => doc(db, "users", uid);
const txCol = (uid) => collection(db, "users", uid, "transactions");
const catCol = (uid) => collection(db, "users", uid, "categories");
const recCol = (uid) => collection(db, "users", uid, "recurring");
const ruleCol = (uid) => collection(db, "users", uid, "merchantRules");
const prodRuleCol = (uid) => collection(db, "users", uid, "productRules");
/** Bir alanı belgeden silmek için (ör. kategori elle değişince bölünmüş tutarlar) */
export const removeField = () => deleteField();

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
  { name: "Diğer", type: "expense", icon: "📦", color: "#64748b" },
  { name: "Maaş", type: "income", icon: "💼", color: "#16a34a" },
  { name: "Ek Gelir", type: "income", icon: "💰", color: "#0d9488" },
  { name: "Diğer Gelir", type: "income", icon: "➕", color: "#4b5563" },
];

export async function ensureUserSetup(user) {
  const cats = await getDocs(catCol(user.uid));
  if (!cats.empty) return;
  const batch = writeBatch(db);
  batch.set(userDoc(user.uid), {
    displayName: user.displayName || "",
    email: user.email || "",
    currency: "TRY",
    members: [],
    createdAt: serverTimestamp(),
  }, { merge: true });
  DEFAULT_CATEGORIES.forEach((c, i) => {
    batch.set(doc(catCol(user.uid)), { ...c, budget: 0, order: i, createdAt: serverTimestamp() });
  });
  await batch.commit();
}

export const watchProfile = (uid, cb) => onSnapshot(userDoc(uid), (s) => cb(s.data() || {}));
export const saveProfile = (uid, data) =>
  setDoc(userDoc(uid), { ...data, updatedAt: serverTimestamp() }, { merge: true });

export const watchCategories = (uid, cb) =>
  onSnapshot(query(catCol(uid), orderBy("order")), (s) =>
    cb(s.docs.map((d) => ({ id: d.id, ...d.data() }))));

export const addCategory = (uid, data) => addDoc(catCol(uid), { ...data, createdAt: serverTimestamp() });
export const updateCategory = (uid, id, data) => updateDoc(doc(catCol(uid), id), data);
export const deleteCategory = (uid, id) => deleteDoc(doc(catCol(uid), id));

/** Belirli tarih aralığındaki kayıtları canlı izler. start/end: "YYYY-MM-DD" */
export const watchTransactions = (uid, start, end, cb) =>
  onSnapshot(
    query(txCol(uid), where("date", ">=", start), where("date", "<=", end), orderBy("date", "desc")),
    (s) => cb(s.docs.map((d) => ({ id: d.id, ...d.data() }))),
    (err) => console.error(err),
  );

/** Tüm işlemleri canlı izler (döküm/bakiye hesabı için). */
export const watchAllTransactions = (uid, cb) =>
  onSnapshot(query(txCol(uid), orderBy("date", "asc")),
    (s) => cb(s.docs.map((d) => ({ id: d.id, ...d.data() }))),
    (err) => console.error(err));

export const getAllTransactions = async (uid) =>
  (await getDocs(query(txCol(uid), orderBy("date", "desc")))).docs.map((d) => ({ id: d.id, ...d.data() }));

export const addTransaction = (uid, data) => addDoc(txCol(uid), { ...data, createdAt: serverTimestamp() });
/** Birden çok işlemin kategorisini tek seferde değiştirir (benzer işyerleri) */
export async function setCategoryMany(uid, ids, categoryId) {
  for (let i = 0; i < ids.length; i += 400) {
    const batch = writeBatch(db);
    ids.slice(i, i + 400).forEach((id) => batch.update(doc(txCol(uid), id), { categoryId, updatedAt: serverTimestamp() }));
    await batch.commit();
  }
}
export const updateTransaction = (uid, id, data) =>
  updateDoc(doc(txCol(uid), id), { ...data, updatedAt: serverTimestamp() });
export const deleteTransaction = (uid, id) => deleteDoc(doc(txCol(uid), id));

/** Toplu içe aktarma (ekstre). 400'lük parçalar halinde yazar. */
export async function importTransactions(uid, list) {
  for (let i = 0; i < list.length; i += 400) {
    const batch = writeBatch(db);
    list.slice(i, i + 400).forEach((t) => batch.set(doc(txCol(uid)), { ...t, createdAt: serverTimestamp() }));
    await batch.commit();
  }
}

// ---------- Düzenli ödemeler / gelirler ----------
export const watchRecurring = (uid, cb) =>
  onSnapshot(recCol(uid), (s) => cb(s.docs.map((d) => ({ id: d.id, ...d.data() }))));
export const addRecurring = (uid, data) => addDoc(recCol(uid), { ...data, createdAt: serverTimestamp() });
export const updateRecurring = (uid, id, data) => updateDoc(doc(recCol(uid), id), { ...data, updatedAt: serverTimestamp() });
export const deleteRecurring = (uid, id) => deleteDoc(doc(recCol(uid), id));

// ---------- Öğrenilmiş işyeri → kategori kuralları ----------
export const watchMerchantRules = (uid, cb) =>
  onSnapshot(ruleCol(uid), (s) => cb(Object.fromEntries(s.docs.map((d) => [d.id, d.data()]))));
/** İşyeri → kategori kuralını öğrenir. Aynı kategori tekrar onaylandıkça sayaç artar, farklıysa kural değişir. */
export function saveMerchantRule(uid, text, categoryId, current) {
  const key = merchantKey(text);
  if (!key || !categoryId) return Promise.resolve();
  return saveRule(ruleCol(uid), key, text, categoryId, current);
}
function saveRule(col, key, text, categoryId, current) {
  const same = current && current.categoryId === categoryId;
  return setDoc(doc(col, key.replace(/\//g, " ")), {
    categoryId, name: String(text).slice(0, 100),
    count: same ? increment(1) : 1, updatedAt: serverTimestamp(),
  }, { merge: true });
}
export const watchProductRules = (uid, cb) =>
  onSnapshot(prodRuleCol(uid), (s) => cb(Object.fromEntries(s.docs.map((d) => [d.id, d.data()]))));
export function saveProductRule(uid, name, categoryId, current) {
  const key = productKey(name);
  if (!key || !categoryId) return Promise.resolve();
  return saveRule(prodRuleCol(uid), key, name, categoryId, current);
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

async function askGemini(prompt, file, schemaFn) {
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
Her hareket için category alanına şu kategorilerden en uygununu yaz: ${categoryNames.join(", ") || "Diğer"}.`,
  file,
  (S) => S.object({ properties: {
    transactions: S.array({ items: S.object({ properties: {
      date: S.string(), description: S.string(), amount: S.number(), type: S.enumString({ enum: ["expense", "income"] }),
      category: S.string(),
    }, optionalProperties: ["category"] }) }),
  } }),
);

async function askGeminiText(prompt, schemaFn) {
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
