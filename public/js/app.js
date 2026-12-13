// My Budget — ana uygulama mantığı
import * as cat from "./categorize.js";
import * as ins from "./insights.js";
import * as G from "./groups.js";
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

let fb;
try {
  fb = await import("./firebase.js");
} catch (e) {
  console.error(e);
  $("#splash").innerHTML = `<div class="splash-error"><h2>Bağlantı kurulamadı</h2><p>${esc(e.message)}</p></div>`;
  throw e;
}

// ---------- Durum ----------
const state = {
  user: null,
  profile: { currency: "TRY", members: [] },
  categories: [],
  allTx: [], // tüm işlemler (gerçekleşen + planlanan)
  transactions: [], // seçili aydaki işlemler
  recurring: [],
  merchantRules: {},
  productRules: {},
  rulesLoaded: false,
  month: monthKey(new Date()), // "YYYY-MM"
  view: "dashboard",
  editingId: null,
};
let unsub = [];
cat.init({ fb, state });

// ---------- Yardımcılar ----------
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
function monthKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
function todayStr() {
  const d = new Date();
  return `${monthKey(d)}-${String(d.getDate()).padStart(2, "0")}`;
}
// ---------- Dönem (ayın başlangıç günü ayarı) ----------
// Bir dönem, başladığı ayın anahtarıyla anılır: başlangıç günü 15 ise "2026-12" = 15 Ara – 14 Oca.
const pad2 = (n) => String(n).padStart(2, "0");
const isoDate = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const startDay = () => Math.min(28, Math.max(1, Number(state.profile.periodStartDay) || 1));
function periodRange(key) {
  const sd = startDay();
  const [y, m] = key.split("-").map(Number);
  return { start: isoDate(new Date(y, m - 1, sd)), end: isoDate(new Date(y, m, sd - 1)) };
}
function periodOf(ds) {
  const d = Number(ds.slice(8, 10));
  return d >= startDay() ? ds.slice(0, 7) : shiftMonth(ds.slice(0, 7), -1);
}
const inPeriod = (ds, key) => { const r = periodRange(key); return ds >= r.start && ds <= r.end; };
function periodLabel(key) {
  const [y, m] = key.split("-").map(Number);
  if (startDay() === 1) return new Date(y, m - 1, 1).toLocaleDateString("tr-TR", { month: "long", year: "numeric" });
  const r = periodRange(key);
  const f = (ds, year) => { const [a, b, c] = ds.split("-").map(Number); return new Date(a, b - 1, c).toLocaleDateString("tr-TR", year ? { day: "numeric", month: "short", year: "numeric" } : { day: "numeric", month: "short" }); };
  return `${f(r.start)} – ${f(r.end, true)}`;
}

function shiftMonth(key, delta) {
  const [y, m] = key.split("-").map(Number);
  return monthKey(new Date(y, m - 1 + delta, 1));
}
const mainCur = () => state.profile.currency || "TRY";
function money(n, cur = mainCur(), digits) {
  const o = { style: "currency", currency: cur };
  if (digits !== undefined) { o.minimumFractionDigits = digits; o.maximumFractionDigits = digits; }
  return new Intl.NumberFormat("tr-TR", o).format(n || 0);
}
const num = (n) => new Intl.NumberFormat("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
/** 1 birim döviz kaç TL? */
function rateOf(cur) {
  if (!cur || cur === "TRY") return 1;
  return Number(state.profile.rates?.[cur]) || 0;
}
/** Tutarı ana para birimine çevirir. Kur girilmemişse 0 döner (uyarı gösterilir). */
function conv(amount, cur = "TRY") {
  if ((cur || "TRY") === mainCur()) return amount;
  const tl = amount * rateOf(cur);
  const r = rateOf(mainCur());
  return r ? tl / r : 0;
}
// Transfer (kart borcu ödemesi, hesaplar arası, nakit çekim) bakiyeyi değiştirmez: para yalnızca yer değiştirir
// Kredi girişi gelir değildir ama para hesaba girer: bakiyeyi artırır
const signed = (t) => (t.type === "transfer" || t.type === "work" ? 0 : t.type === "income" || t.type === "loan" ? 1 : -1) * conv(t.amount, t.currency);
const daysIn = (month) => { const [y, m] = month.split("-").map(Number); return new Date(y, m, 0).getDate(); };
function parseAmount(v) {
  // "1.234,56" veya "1234.56" ya da "1234,5" kabul et
  let s = String(v).trim().replace(/[\s₺$€£]|TL/gi, "");
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, ""); // "50.000" = elli bin
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN;
}
function fmtDate(s) {
  const [y, m, d] = s.split("-").map(Number);
  const opt = { day: "numeric", month: "short", ...(y !== new Date().getFullYear() ? { year: "numeric" } : {}) };
  return new Date(y, m - 1, d).toLocaleDateString("tr-TR", opt);
}
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove("show"), Math.max(2500, msg.length * 60));
}
const TRANSFER_CAT = { id: "transfer", name: "Transfer", icon: "↔", color: "#64748b" };
const WORK_CAT = { id: "work", name: "İş (hesaba katılmaz)", icon: "💼", color: "#78716c" };
const LOAN_CAT = { id: "loan", name: "Kredi (borç)", icon: "🏦", color: "#0369a1" };
const catById = (id) => (id === "transfer" ? TRANSFER_CAT : id === "work" ? WORK_CAT : id === "loan" ? LOAN_CAT : state.categories.find((c) => c.id === id)) || { name: "Silinmiş kategori", icon: "❔", color: "#94a3b8" };

const AUTH_ERRORS = {
  "auth/invalid-email": "Geçersiz e-posta adresi.",
  "auth/missing-password": "Şifre gerekli.",
  "auth/weak-password": "Şifre en az 6 karakter olmalı.",
  "auth/email-already-in-use": "Bu e-posta ile zaten bir hesap var. Giriş yapmayı dene.",
  "auth/invalid-credential": "E-posta veya şifre hatalı.",
  "auth/wrong-password": "E-posta veya şifre hatalı.",
  "auth/user-not-found": "Bu e-posta ile kayıtlı kullanıcı yok.",
  "auth/too-many-requests": "Çok fazla deneme yapıldı. Biraz sonra tekrar dene.",
  "auth/popup-closed-by-user": "Google penceresi kapatıldı.",
  "auth/network-request-failed": "İnternet bağlantısı yok.",
  "auth/unauthorized-domain": "Bu alan adı Firebase'de yetkili değil (Authentication > Settings > Authorized domains).",
  "auth/operation-not-allowed": "Bu giriş yöntemi Firebase Console'da etkin değil.",
};
window.addEventListener("auth-redirect-error", (e) => { const el = $("#auth-error"); if (el) el.textContent = "Google girişi tamamlanamadı: " + authMsg(e.detail); });
const authMsg = (e) => AUTH_ERRORS[e?.code] || e?.message || "Bir hata oluştu.";

// ---------- Giriş ekranı ----------
let authMode = "login";
$$("[data-auth-tab]").forEach((b) =>
  b.addEventListener("click", () => {
    authMode = b.dataset.authTab;
    $$("[data-auth-tab]").forEach((x) => x.classList.toggle("active", x === b));
    $("#name-field").hidden = authMode !== "register";
    $("#auth-submit").textContent = authMode === "register" ? "Kayıt ol" : "Giriş yap";
    $("#auth-form").password.autocomplete = authMode === "register" ? "new-password" : "current-password";
    $("#auth-error").textContent = "";
  }));

$("#auth-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const btn = $("#auth-submit");
  $("#auth-error").textContent = "";
  btn.disabled = true;
  try {
    if (authMode === "register") await fb.registerWithEmail(f.elements.name.value.trim(), f.email.value.trim(), f.password.value);
    else await fb.loginWithEmail(f.email.value.trim(), f.password.value);
  } catch (err) {
    $("#auth-error").textContent = authMsg(err);
  } finally {
    btn.disabled = false;
  }
});

$("#google-btn").addEventListener("click", async () => {
  $("#auth-error").textContent = "";
  try {
    await fb.loginWithGoogle();
  } catch (err) {
    $("#auth-error").textContent = authMsg(err);
  }
});

$("#forgot-btn").addEventListener("click", async () => {
  const email = $("#auth-form").email.value.trim();
  if (!email) {
    $("#auth-error").textContent = "Önce e-posta adresini yaz.";
    return;
  }
  try {
    await fb.resetPassword(email);
    toast("Şifre sıfırlama bağlantısı e-postana gönderildi.");
  } catch (err) {
    $("#auth-error").textContent = authMsg(err);
  }
});

// ---------- Oturum ----------
fb.watchAuth(async (user) => {
  unsub.forEach((u) => u());
  state.profileLoaded = state.txLoaded = false;
  unsub = [];
  state.user = user;
  $("#splash").hidden = true;

  if (!user) {
    vaultDone?.(false);
    $("#vault-screen").hidden = true;
    $("#auth-screen").hidden = false;
    $("#app-screen").hidden = true;
    return;
  }
  $("#auth-screen").hidden = true;
  $("#app-screen").hidden = true;
  $("#account-info").textContent = `${user.displayName || ""} ${user.email ? `(${user.email})` : ""}`.trim();

  // Önce kasa: anahtar açılmadan hiçbir kayıt okunmaz/yazılmaz
  const opened = await openVault(user);
  if (!opened || state.user !== user) return;
  $("#app-screen").hidden = false;

  try {
    await fb.ensureUserSetup(user);
  } catch (e) {
    console.error(e);
    toast("Hesap hazırlanamadı: " + (e.code || e.message));
  }
  unsub.push(fb.watchProfile(user.uid, (p) => {
    state.profile = { currency: "TRY", members: [], rates: {}, ...p };
    state.profileLoaded = true;
    migrateCash();
    migrateSubs();
    migrateGroups();
    migrateMatchDates();
    fillSettings();
    subscribeMonth();
  }));
  unsub.push(fb.watchCategories(user.uid, (cats) => {
    state.categories = cats;
    migrateCash();
    migrateSubs();
    migrateGroups();
    migrateMatchDates();
    render();
  }));
  $("#an-ai-out").innerHTML = "";
  unsub.push(fb.watchMerchantRules(user.uid, (r) => { state.merchantRules = r; state.rulesLoaded = true; cat.bootstrapRules(); }));
  unsub.push(fb.watchProductRules(user.uid, (r) => (state.productRules = r)));
  unsub.push(fb.watchRecurring(user.uid, (r) => {
    state.recurring = r;
    render();
  }));
  unsub.push(fb.watchAllTransactions(user.uid, (txs) => {
    state.allTx = txs;
    state.txLoaded = true;
    migrateCash();
    migrateSubs();
    migrateGroups();
    migrateMatchDates();
    autoMergeTwins();
    cat.bootstrapRules();
    render();
  }));
  subscribeMonth();
});

/** Nakit çekimler artık transfer değil, "Nakit" kategorisinde gider: kategori yoksa eklenir, eski ATM kayıtları bir kez çevrilir */
let cashBusy = false;
async function migrateCash() {
  if (cashBusy || !state.user || !state.profileLoaded || !state.txLoaded || !state.categories.length) return;
  if (cat.cashCat() && state.profile.cashMigrated) return;
  cashBusy = true;
  try {
    const id = await createCategory("Nakit", "expense", "💵");
    if (!state.profile.cashMigrated) {
      const old = state.allTx.filter((t) => t.type === "transfer" && cat.isCashText(t.bankNote || t.note));
      if (old.length) {
        await fb.setCategoryMany(state.user.uid, old.map((t) => t.id), id, "expense");
        new Map(old.map((t) => [fb.merchantKey(t.bankNote || t.note), t])).forEach((t, k) => k && cat.learnMerchant(t.bankNote || t.note, id));
        toast(`${old.length} nakit çekim artık "Nakit" gideri olarak sayılıyor`);
      }
      await fb.saveProfile(state.user.uid, { cashMigrated: true });
    }
  } catch (e) { console.error(e); } finally { cashBusy = false; }
}

/** Fişle eşleşen banka kayıtları eskiden fişin tarihine taşınıyordu (başka aya kayıp "kayboluyordu");
 *  tarih yeniden bankanın tarihine alınır, fişin tarihi receiptDate olarak saklanır. */
let matchDateBusy = false;
async function migrateMatchDates() {
  // Bir kez çalışır: sonradan elle değiştirilen tarihlere dokunulmaz
  if (matchDateBusy || !state.user || !state.profileLoaded || !state.txLoaded || state.profile.matchDateV1) return;
  matchDateBusy = true;
  try {
    const bad = state.allTx.filter((t) => t.match === "both" && t.bankDate && t.date !== t.bankDate);
    await fb.saveProfile(state.user.uid, { matchDateV1: true });
    if (!bad.length) return;
    await Promise.all(bad.map((t) => fb.updateTransaction(state.user.uid, t.id, { date: t.bankDate, receiptDate: t.receiptDate || t.date })));
    const months = [...new Set(bad.map((t) => new Date(t.bankDate + "T12:00").toLocaleDateString("tr-TR", { month: "long", year: "numeric" })))].join(", ");
    toast(`Fişle eşleşen ${bad.length} işlem banka tarihine geri alındı (${months})`);
  } catch (e) { console.error(e); } finally { matchDateBusy = false; }
}

/** Büyük kategoriler bir kez alt kategorilere ayrılır; mevcut kayıtlar işyerine göre uygun alt kategoriye taşınır */
let subsBusy = false;
async function migrateSubs() {
  if (subsBusy || !state.user || !state.profileLoaded || !state.txLoaded || !state.categories.length || state.profile.subcatsV1) return;
  subsBusy = true;
  try {
    for (const [pname, subs] of Object.entries(cat.DEFAULT_SUBS)) {
      const parent = state.categories.find((c) => c.type === "expense" && !c.parentId && c.name === pname);
      if (!parent) continue;
      for (const [name, icon] of subs) await createCategory(name, "expense", icon, parent.id);
    }
    const moves = new Map();
    state.allTx.filter((t) => t.type === "expense" && !t.splits?.length).forEach((t) => {
      const to = cat.refine(t.categoryId, t.store || t.bankNote || t.note);
      if (to && to !== t.categoryId) (moves.get(to) || moves.set(to, []).get(to)).push(t.id);
    });
    let n = 0;
    for (const [to, ids] of moves) { await fb.setCategoryMany(state.user.uid, ids, to); n += ids.length; }
    await fb.saveProfile(state.user.uid, { subcatsV1: true });
    if (n) toast(`Büyük kategoriler alt kategorilere ayrıldı: ${n} kayıt yerine yerleştirildi (ör. Yeme-İçme › Kafe)`);
  } catch (e) { console.error(e); } finally { subsBusy = false; }
}

function subscribeMonth() {
  // Kullanıcı başka bir döneme geçmediyse bugünün dönemini göster
  if (!state.monthTouched) state.month = periodOf(todayStr());
  render();
  $("#month-label").textContent = periodLabel(state.month);
}

$("#prev-month").addEventListener("click", () => { state.month = shiftMonth(state.month, -1); state.monthTouched = true; subscribeMonth(); });
$("#next-month").addEventListener("click", () => { state.month = shiftMonth(state.month, 1); state.monthTouched = true; subscribeMonth(); });
$("#logout-btn").addEventListener("click", () => fb.logout());
$("#delete-account-btn").addEventListener("click", async () => {
  if (!confirm("Hesabın ve tüm kayıtların kalıcı olarak silinecek. Bu işlem geri alınamaz. Devam edilsin mi?")) return;
  const btn = $("#delete-account-btn");
  btn.disabled = true;
  try {
    await fb.deleteAccount(async () => prompt("Onay için şifreni gir:"));
    toast("Hesabın ve verilerin silindi.");
  } catch (e) {
    if (e?.code !== "cancelled") toast(authMsg(e));
  } finally {
    btn.disabled = false;
  }
});

// ---------- Kasa (uçtan uca şifreleme) ----------
let vaultDone = null; // açık bekleyen kasa ekranını sonlandırır
let pendingVault = null; // kurulumda: { meta, code }
const showVaultStep = (step) => $$("[data-vault-step]").forEach((x) => (x.hidden = x.dataset.vaultStep !== step));
const vaultBusy = (on) => { $("#vault-busy").hidden = !on; $$("#vault-screen button").forEach((b) => (b.disabled = on)); };
const vaultMsg = (e) => ({ "vault/wrong-password": "Kasa şifresi yanlış.", "vault/wrong-code": "Kurtarma kodu yanlış." })[e?.code]
  || e?.message || "Bir hata oluştu.";

async function openVault(user) {
  const uid = user.uid;
  let raw;
  try {
    raw = await fb.getProfileRaw(uid);
  } catch (e) {
    console.error(e);
    toast("Bağlantı kurulamadı: " + (e.code || e.message));
    return false;
  }
  const meta = raw?.vault || null;
  // Bu cihazda hatırlanan anahtar varsa ve gerçekten bu kasaya aitse doğrudan aç
  if (meta && (await fb.vault.restore(uid))) {
    try {
      if (raw.enc) await fb.vault.open({ enc: raw.enc });
      await finishUnlock(uid, meta);
      return true;
    } catch {
      await fb.vault.lock(uid);
    }
  }
  $("#vault-screen").hidden = false;
  showVaultStep(meta ? "unlock" : "setup");
  const ok = await new Promise((res) => (vaultDone = res));
  vaultDone = null;
  $("#vault-screen").hidden = true;
  $$("#vault-screen form").forEach((f) => f.reset());
  return ok;
}

/** Eski (şifresiz) kayıtlar kaldıysa şifrele */
async function finishUnlock(uid, meta) {
  if (meta && meta.migrated === false) {
    $("#vault-progress").textContent = "Mevcut kayıtların şifreleniyor…";
    await fb.migrateLegacy(uid, (n) => ($("#vault-progress").textContent = `${n} kayıt şifrelendi…`));
  }
}

$("#vault-setup-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const err = $("#vault-setup-error");
  err.textContent = "";
  if (f.pw.value.length < 8) return (err.textContent = "Kasa şifresi en az 8 karakter olmalı.");
  if (f.pw.value !== f.pw2.value) return (err.textContent = "Şifreler aynı değil.");
  vaultBusy(true);
  try {
    pendingVault = await fb.vault.createVault(f.pw.value);
    $("#vault-code").textContent = pendingVault.code;
    $("#vault-code-ok").checked = false;
    showVaultStep("code");
  } catch (ex) {
    err.textContent = vaultMsg(ex);
  } finally {
    vaultBusy(false);
    $("#vault-code-done").disabled = true;
  }
});
$("#vault-code-ok").addEventListener("change", (e) => ($("#vault-code-done").disabled = !e.target.checked));
// Kurtarma kodunu saklama yolları: kopyala, dosya, kendine e-posta (e-posta, kullanıcının kendi posta uygulamasıyla gider; sunucumuzdan geçmez)
const rcText = (code) => `My Budget kurtarma kodu\n\n${code}\n\nHesap: ${state.user?.email || ""}\nTarih: ${new Date().toLocaleString("tr-TR")}\nUygulama: https://my-budget-0000.web.app\n\nKasa şifreni unutursan verilerini yalnızca bu kodla açabilirsin (giriş ekranında "Kurtarma kodu ile aç"). Kimseyle paylaşma; ekran görüntüsünü de paylaşma.\n`;
async function rcCopy(code) { try { await navigator.clipboard.writeText(code); toast("Kopyalandı"); } catch { toast("Kopyalanamadı, elle yaz."); } }
function rcSave(code) {
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([rcText(code)], { type: "text/plain" })), download: "my-budget-kurtarma-kodu.txt" });
  a.click();
  URL.revokeObjectURL(a.href);
}
function rcMail(code) {
  const to = state.user?.email || "";
  const a = Object.assign(document.createElement("a"), { href: `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent("My Budget kurtarma kodum")}&body=${encodeURIComponent(rcText(code))}` });
  document.body.appendChild(a); a.click(); a.remove();
  toast("Posta uygulaman açılıyor: gönder'e basmayı unutma");
}
$("#vault-code-copy").addEventListener("click", () => rcCopy(pendingVault.code));
$("#vault-code-save").addEventListener("click", () => rcSave(pendingVault.code));
$("#vault-code-mail").addEventListener("click", () => rcMail(pendingVault.code));
$("#vault-code-done").addEventListener("click", async () => {
  const uid = state.user.uid;
  vaultBusy(true);
  try {
    // Kasa önce kaydedilir, eski kayıtlar sonra şifrelenir (anahtar kaybolmadan veri kilitlenmez)
    await fb.initVault(uid, pendingVault.meta, (n) => ($("#vault-progress").textContent = `${n} kayıt şifrelendi…`));
    await fb.vault.remember(uid);
    pendingVault = null;
    vaultDone?.(true);
  } catch (ex) {
    console.error(ex);
    $("#vault-progress").textContent = "Kurulum tamamlanamadı: " + (ex.code || ex.message);
  } finally {
    vaultBusy(false);
  }
});

$("#vault-unlock-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const uid = state.user.uid;
  $("#vault-unlock-error").textContent = "";
  vaultBusy(true);
  try {
    const raw = await fb.getProfileRaw(uid);
    await fb.vault.unlock(raw.vault, f.pw.value);
    if (f.remember.checked) await fb.vault.remember(uid);
    await finishUnlock(uid, raw.vault);
    vaultDone?.(true);
  } catch (ex) {
    $("#vault-unlock-error").textContent = vaultMsg(ex);
  } finally {
    vaultBusy(false);
  }
});

$("#vault-recover-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const uid = state.user.uid;
  const err = $("#vault-recover-error");
  err.textContent = "";
  if (f.pw.value.length < 8) return (err.textContent = "Yeni kasa şifresi en az 8 karakter olmalı.");
  vaultBusy(true);
  try {
    const raw = await fb.getProfileRaw(uid);
    const next = await fb.vault.recover(raw.vault, f.code.value, f.pw.value);
    await fb.saveVaultMeta(uid, next);
    await fb.vault.remember(uid);
    await finishUnlock(uid, next);
    toast("Kasa açıldı, yeni şifren kaydedildi");
    vaultDone?.(true);
  } catch (ex) {
    err.textContent = vaultMsg(ex);
  } finally {
    vaultBusy(false);
  }
});
$$("[data-vault-go]").forEach((b) => b.addEventListener("click", () => showVaultStep(b.dataset.vaultGo)));
$$("[data-vault-logout]").forEach((b) => b.addEventListener("click", () => fb.logout()));

$("#vault-change-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const err = $("#vault-change-error");
  err.textContent = "";
  if (f.pw.value.length < 8) return (err.textContent = "Yeni kasa şifresi en az 8 karakter olmalı.");
  try {
    const raw = await fb.getProfileRaw(state.user.uid);
    const next = await fb.vault.changePassword(raw.vault, f.old.value, f.pw.value);
    await fb.saveVaultMeta(state.user.uid, next);
    f.reset();
    toast("Kasa şifresi değiştirildi");
  } catch (ex) {
    err.textContent = vaultMsg(ex);
  }
});
$("#vault-lock-btn").addEventListener("click", async () => {
  await fb.vault.lock(state.user.uid);
  location.reload();
});

// ---------- Yapay zeka izni ----------
// Yapay zekaya giden her istekten önce sorulur; izin Ayarlar'dan geri alınabilir.
fb.setAiGate(async (what) => {
  if (state.profile.aiConsent) return true;
  const which = what === "file" ? "Seçtiğin dosya" : "İlgili bilgiler (işyeri adları / harcama özeti)";
  const ok = confirm(`${which} okunmak için Google'ın yapay zeka servisine (Gemini) ŞİFRESİZ gönderilecek ve orada işlenecek.\n\nDiğer kayıtların şifreli kalır. Bu izni Ayarlar'dan istediğin zaman geri alabilirsin.\n\nİzin veriyor musun?`);
  if (ok) await fb.saveProfile(state.user.uid, { aiConsent: true });
  return ok;
});
$("#ai-consent").addEventListener("change", (e) =>
  fb.saveProfile(state.user.uid, { aiConsent: e.target.checked })
    .then(() => toast(e.target.checked ? "Yapay zeka özellikleri açık" : "Yapay zeka özellikleri kapalı")));

// ---------- Gezinme ----------
$$("[data-nav]").forEach((b) => b.addEventListener("click", () => {
  state.view = b.dataset.nav;
  $$("[data-nav]").forEach((x) => x.classList.toggle("active", x === b));
  $$(".view").forEach((v) => (v.hidden = v.dataset.view !== state.view));
  if (state.view === "budget") analysis?.render();
  window.scrollTo(0, 0);
}));

// ---------- Çizim ----------
function render() {
  if (!state.user) return;
  // Bu ayın listesi: en yeni üstte
  state.transactions = state.allTx.filter((t) => inPeriod(t.date, state.month)).sort((a, b) => b.date.localeCompare(a.date));
  const txs = state.transactions.filter((t) => !t.planned); // özet = gerçekleşenler
  const income = txs.filter((t) => t.type === "income").reduce((a, t) => a + conv(t.amount, t.currency), 0);
  const expense = txs.filter((t) => t.type === "expense").reduce((a, t) => a + conv(t.amount, t.currency), 0);
  $("#sum-income").textContent = money(income);
  $("#sum-expense").textContent = money(expense);
  $("#sum-balance").textContent = money(income - expense);
  $("#sum-balance").classList.toggle("neg", income - expense < 0);

  renderStory();
  renderReview();
  renderBreakdown(expense);
  renderMembers(expense);
  renderWork();
  renderLoans();
  $("#recent-list").innerHTML = state.transactions.filter((t) => !t.planned).slice(0, 5).map(txItem).join("") || emptyLi("Bu ay henüz işlem yok. + ile ekle.");
  renderTxList();
  renderBudget();
  renderCategories();
  renderMemberChips();
  renderLedger();
  renderRecurring();
  if (state.view === "budget") analysis?.render();
}

const emptyLi = (msg) => `<li class="empty">${esc(msg)}</li>`;

/** Teyit rozeti: banka+fiş eşleşmiş, yalnızca banka, yalnızca fiş (büyük ihtimalle nakit) */
function matchTag(t) {
  if (t.match === "both") return '<span class="tag ok">banka+fiş</span>';
  if (t.source === "receipt") return '<span class="tag">sadece fiş</span>';
  if (t.type === "work") return `<span class="tag">💼 iş ${t.dir === "in" ? "avansı" : "harcaması"}</span>`;
  if (t.type === "loan") return `<span class="tag">🏦 kredi · gelir değil${t.loan ? ` · ${t.loan.n} taksit` : " · plan yok"}</span>`;
  if (t.type === "transfer") return `<span class="tag">transfer${t.account ? " · " + esc(t.account) : ""}</span>`;
  if (t.source === "import") return `<span class="tag">${esc(t.account || "ekstre")}</span>`;
  return "";
}

/** Listede görünen ad: fiş mağazası, ekstre için kısaltılmış işyeri adı ("MIGROS TICARET A.S. 4512…" -> "Migros") */
function txName(t) {
  if (t.store) return t.store;
  if (t.type === "loan" && t.note && t.source !== "import") return t.note;
  if (t.source === "import" || t.bankNote) return fb.shortName(t.bankNote || t.note) || t.note;
  return "";
}

/** "Yeme-İçme › Kafe / Kahve" */
function catPath(id) {
  const r = cat.rootId(id), c = catById(id);
  return r !== id ? `${catById(r).name} › ${c.name}` : c.name;
}
function txItem(t) {
  const c = catById(t.categoryId);
  const name = txName(t);
  const sign = t.type === "income" || t.type === "loan" || (t.type === "work" && t.dir === "in") ? "+" : t.type === "transfer" ? "↔ " : "−";
  return `<li class="tx" data-id="${esc(t.id)}">
    <span class="tx-icon" style="background:${esc(c.color)}22">${esc(c.icon || "•")}</span>
    <span class="tx-main"><strong>${esc(name || c.name)}${t.planned ? '<span class="tag">plan</span>' : ""}${matchTag(t)}${t.inst ? `<span class="tag">taksit ${t.inst.n}/${t.inst.of}</span>` : ""}${t.splits?.length ? '<span class="tag">bölünmüş</span>' : ""}</strong>
      <small>${esc(fmtDate(t.date))}${name ? " · " + esc(t.splits?.length ? t.splits.map((p) => catById(p.categoryId).name).join(" + ") : catPath(t.categoryId)) : ""}${t.member ? " · " + esc(t.member) : ""}${t.note && t.note !== name && t.source !== "import" ? " · " + esc(t.note) : ""}</small></span>
    <span class="tx-amt ${t.type === "work" ? "work" : t.type}">${sign}${esc(money(t.amount, t.currency || "TRY"))}</span>
  </li>`;
}

function bar(label, icon, color, value, total, extra = "") {
  const pct = total > 0 ? Math.min(100, (value / total) * 100) : 0;
  return `<div class="bar-row">
    <div class="bar-head"><span>${esc(icon || "")} ${esc(label)}</span><span>${esc(money(value))}${extra}</span></div>
    <div class="bar"><div style="width:${pct.toFixed(1)}%;background:${esc(color)}"></div></div>
  </div>`;
}

/** Kategoriye göre giderler: ana kategoriler tek satır, dokununca alt kategoriler açılır */
const openCats = new Set();
function renderBreakdown(total) {
  const by = {};
  state.transactions.filter((t) => t.type === "expense" && !t.planned).forEach((t) =>
    cat.txParts(t).forEach((p) => (by[p.categoryId] = (by[p.categoryId] || 0) + conv(p.amount, t.currency))));
  const roots = {};
  Object.entries(by).forEach(([id, v]) => { const r = cat.rootId(id); (roots[r] ||= { total: 0, parts: {} }).total += v; roots[r].parts[id] = v; });
  const rows = Object.entries(roots).sort((a, b) => b[1].total - a[1].total);
  $("#cat-breakdown").innerHTML = rows.length
    ? rows.map(([id, g]) => {
        const c = catById(id);
        const parts = Object.entries(g.parts).sort((a, b) => b[1] - a[1]);
        const split = parts.length > 1 || parts[0][0] !== id;
        const open = split && openCats.has(id);
        const head = `<div class="cat-main${split ? " has-sub" : ""}" ${split ? `data-cat-toggle="${esc(id)}" role="button" tabindex="0" aria-expanded="${open}"` : ""}>`
          + bar(c.name, c.icon, c.color, g.total, total, ` <small class="muted">%${Math.round((g.total / total) * 100)}</small>${split ? ` <span class="chev">${open ? "▾" : "▸"}</span>` : ""}`) + "</div>";
        const subs = open ? `<div class="cat-subs">${parts.map(([sid, v]) => {
          const sc = sid === id ? { name: "Genel (alt kategorisiz)", icon: "•", color: c.color } : catById(sid);
          return bar(sc.name, sc.icon, sc.color, v, g.total, ` <small class="muted">%${Math.round((v / g.total) * 100)}</small>`);
        }).join("")}</div>` : "";
        return head + subs;
      }).join("")
    : `<p class="muted small">Bu ay gider yok.</p>`;
}
$("#cat-breakdown").addEventListener("click", (e) => {
  const id = e.target.closest("[data-cat-toggle]")?.dataset.catToggle;
  if (!id) return;
  openCats.has(id) ? openCats.delete(id) : openCats.add(id);
  renderBreakdown(state.transactions.filter((t) => t.type === "expense" && !t.planned).reduce((a, t) => a + conv(t.amount, t.currency), 0));
});
$("#cat-breakdown").addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target.dataset.catToggle) { e.preventDefault(); e.target.click(); } });

/** İş avansı özeti: alınan − harcanan = kalan (iade edilecek) ya da eksi ise şirketten alacak */
function renderWork() {
  const all = state.allTx.filter((t) => t.type === "work" && !t.planned);
  $("#work-card").hidden = all.length === 0;
  if (!all.length) return;
  const sum = (list, dir) => list.filter((t) => t.dir === dir).reduce((a, t) => a + conv(t.amount, t.currency), 0);
  const cur = state.transactions.filter((t) => t.type === "work" && !t.planned);
  const inAll = sum(all, "in"), outAll = sum(all, "out"), left = inAll - outAll;
  $("#work-summary").innerHTML = `<table class="ledger">
    <tr><th></th><th class="num">Bu dönem</th><th class="num">Toplam</th></tr>
    <tr><td>Alınan avans</td><td class="num in">${esc(money(sum(cur, "in")))}</td><td class="num in">${esc(money(inAll))}</td></tr>
    <tr><td>İşe harcanan</td><td class="num out">${esc(money(sum(cur, "out")))}</td><td class="num out">${esc(money(outAll))}</td></tr>
    <tr><td><b>${left >= 0 ? "Elde kalan (iade / sonraki işe)" : "Cepten konan (şirketten alacak)"}</b></td><td></td><td class="num"><b>${esc(money(Math.abs(left)))}</b></td></tr>
  </table>`;
}

/** Krediler: ödenen/kalan taksit, kalan borç, sonraki taksit */
function renderLoans() {
  const loans = state.allTx.filter((t) => t.type === "loan").sort((a, b) => b.date.localeCompare(a.date));
  $("#loan-card").hidden = loans.length === 0;
  if (!loans.length) return;
  const today = todayStr();
  $("#loan-summary").innerHTML = loans.map((l) => {
    const name = esc(l.note || txName(l) || "Kredi");
    if (!l.loan) return `<div class="loan-row" data-loan="${esc(l.id)}"><b>${name}</b> · ${esc(money(l.amount, l.currency || "TRY", 0))}
      <span class="tag warn">ödeme planı yok</span> <button class="link small" type="button" data-loan-open="${esc(l.id)}">Planı gir</button></div>`;
    const inst = state.allTx.filter((t) => t.loanId === l.id);
    const open = inst.filter((t) => t.planned).sort((a, b) => a.date.localeCompare(b.date));
    const paid = l.loan.n - open.length;
    const left = open.reduce((a, t) => a + conv(t.amount, t.currency), 0);
    const next = open.find((t) => t.date >= today) || open[0];
    const pct = Math.round((paid / l.loan.n) * 100);
    return `<div class="loan-row"><div class="bar-head"><span><b>${name}</b> · ${l.loan.n} taksitin ${paid}'${paid === 0 ? "ı" : "i"} ödendi</span>
      <button class="link small" type="button" data-loan-open="${esc(l.id)}">Düzenle</button></div>
      <div class="bar"><div style="width:${pct}%;background:#0369a1"></div></div>
      <small class="muted">Kalan borç ${esc(money(left, undefined, 0))}${next ? ` · sonraki taksit ${esc(fmtDate(next.date))} ${esc(money(next.amount, next.currency || "TRY", 0))}` : " · bitti 🎉"}
      · toplam faiz+masraf ${esc(money(Math.max(0, l.loan.n * l.loan.pay - l.amount), undefined, 0))}</small></div>`;
  }).join("");
}
$("#loan-summary").addEventListener("click", (e) => {
  const id = e.target.closest("[data-loan-open]")?.dataset.loanOpen;
  const t = id && state.allTx.find((x) => x.id === id);
  if (t) openTx(t);
});

function renderMembers(total) {
  const by = {};
  state.transactions.filter((t) => t.type === "expense" && t.member && !t.planned).forEach((t) => (by[t.member] = (by[t.member] || 0) + conv(t.amount, t.currency)));
  const rows = Object.entries(by).sort((a, b) => b[1] - a[1]);
  $("#member-card").hidden = rows.length === 0;
  $("#member-breakdown").innerHTML = rows.map(([m, v]) => bar(m, "👤", "#0f766e", v, total)).join("");
}

function renderTxList() {
  const q = G.fold($("#search").value.trim());
  const type = $("#type-filter").value;
  // Arama tüm aylarda yapılır: başka aya düşmüş bir kayıt da bulunur. Banka açıklaması, fiş ürünleri ve tutar da aranır.
  const qn = q.replace(/\./g, "").replace(",", ".");
  const list = (q ? state.allTx : state.transactions).filter((t) => {
    if (type && t.type !== type) return false;
    if (!q) return true;
    const hay = `${cat.txParts(t).map((p) => catById(p.categoryId).name).join(" ")} ${t.store || ""} ${t.note || ""} ${t.bankNote || ""} ${t.member || ""} ${(t.items || []).map((i) => `${i.name || ""} ${i.product || ""}`).join(" ")}`;
    const hay2 = G.fold(hay);
    return hay2.includes(q) || (/^\d+(\.\d+)?$/.test(qn) && String(t.amount).startsWith(qn));
  });
  if (!list.length) return ($("#tx-list").innerHTML = emptyLi(q ? "Hiçbir ayda bulunamadı." : "Kayıt bulunamadı."));
  if (q) {
    list.sort((a, b) => (a.date < b.date ? 1 : -1));
    const head = `<li class="muted small" style="list-style:none;padding:.4rem .2rem">Tüm aylarda ${list.length} sonuç${list.length > 200 ? " (ilk 200)" : ""}</li>`;
    return ($("#tx-list").innerHTML = head + list.slice(0, 200).map(txItem).join(""));
  }
  if ($("#tx-view").value === "flat") return ($("#tx-list").innerHTML = list.map(txItem).join(""));
  if ($("#tx-view").value === "kind") { $("#group-hint").hidden = true; return ($("#tx-list").innerHTML = renderKinds(list)); }
  // Kategori görünümü: ana kategori → alt kategori → kayıtlar. Gruplar kategorilerin ta kendisidir (Özet ve Analiz ile aynı)
  $("#group-hint").hidden = !!state.profile.dndUsed;
  $("#tx-list").innerHTML = catTree(list).map(renderNode).join("");
}
const openGroups = new Set();
const SPECIAL = { transfer: "Hesaplar arası transferler", work: "İş avansı / harcamaları", loan: "Krediler" };
/** Listeyi kategori ağacına çevirir */
function catTree(list) {
  const nodes = new Map();
  for (const t of list) {
    const key = t.planned ? "plan" : SPECIAL[t.type] ? t.type : `c:${t.type}:${cat.rootId(t.categoryId)}`;
    if (!nodes.has(key)) {
      const rid = key.startsWith("c:") ? cat.rootId(t.categoryId) : null;
      const c = rid ? catById(rid) : key === "plan" ? { name: "Planlananlar", icon: "📅", color: "#94a3b8" } : { ...catById(t.type), name: SPECIAL[t.type] };
      nodes.set(key, { key, cat: c, catId: rid, type: t.type, list: [], subs: new Map() });
    }
    const n = nodes.get(key);
    n.list.push(t);
    if (n.catId && t.categoryId !== n.catId) (n.subs.get(t.categoryId) || n.subs.set(t.categoryId, []).get(t.categoryId)).push(t);
  }
  const sum = (l) => l.reduce((a, t) => a + conv(t.amount, t.currency), 0);
  const out = [...nodes.values()];
  out.forEach((n) => (n.total = sum(n.list)));
  const rank = (n) => (!n.catId ? 2 : n.type === "income" ? 1 : 0);
  return out.sort((a, b) => rank(a) - rank(b) || b.total - a.total);
}
function nodeHead(c, list, type, total, extra = "") {
  const sign = type === "income" || type === "loan" ? "+" : type === "expense" ? "−" : "";
  return `<summary><span class="tx-icon" style="background:${esc(c.color || "#94a3b8")}22">${esc(c.icon || "•")}</span>
    <span class="tx-main"><strong>${esc(c.name)}</strong><small>${list.length} işlem${extra} · son ${esc(fmtDate(list.reduce((a, t) => (t.date > a ? t.date : a), "")))}</small></span>
    <span class="tx-amt ${type === "work" ? "work" : type}">${type === "transfer" ? "↔" : sign + esc(money(total))}</span><span class="chev" aria-hidden="true">▸</span></summary>`;
}
/** Sürüklenebilir kayıt: aynı işyerinin tüm kayıtları birlikte taşınır */
function dragItem(t) {
  const m = ins.merchantOf(t);
  const html = txItem(t);
  if (t.planned || !["expense", "income"].includes(t.type) || t.splits?.length || m.key.startsWith("cat:")) return html;
  return html.replace('<li class="tx"', `<li class="tx" data-drag="tx" data-mkey="${esc(m.key)}" data-mname="${esc(m.name)}" data-cat="${esc(t.categoryId)}" data-type="${t.type}"`);
}
function renderNode(n) {
  const sum = (l) => l.reduce((a, t) => a + conv(t.amount, t.currency), 0);
  const byDate = (l) => [...l].sort((a, b) => b.date.localeCompare(a.date));
  let inner;
  if (n.subs.size) {
    const subs = [...n.subs].map(([sid, l]) => [sid, l, sum(l)]).sort((a, b) => b[2] - a[2]);
    const direct = n.list.filter((t) => t.categoryId === n.catId);
    if (direct.length) subs.push([n.catId, direct, sum(direct), true]);
    inner = subs.map(([sid, l, total, general]) => {
      const c = general ? { name: "Genel (alt kategorisiz)", icon: "•", color: n.cat.color } : catById(sid);
      const k = (general ? "g:" : "s:") + sid;
      return `<li class="tx-sub" data-drop-cat="${esc(sid)}"><details data-group="${esc(k)}" ${openGroups.has(k) ? "open" : ""}>
        ${nodeHead(c, l, n.type, total)}<ul class="tx-list">${byDate(l).map(dragItem).join("")}</ul></details></li>`;
    }).join("");
  } else inner = byDate(n.list).map(dragItem).join("");
  const extra = n.type === "transfer" ? " · harcama sayılmaz" : n.type === "work" ? " · hesaba katılmaz" : n.type === "loan" ? " · gelir sayılmaz" : n.subs.size ? ` · ${n.subs.size} alt kategori` : "";
  return `<li class="tx-group"${n.catId ? ` data-drop-cat="${esc(n.catId)}"` : ""}><details data-group="${esc(n.key)}" ${openGroups.has(n.key) ? "open" : ""}>
    ${nodeHead(n.cat, n.list, n.type, n.total, extra)}<ul class="tx-list">${inner}</ul></details></li>`;
}

// ---------- Türe göre: fişteki ürünler mutfak / kahvaltılık / sebze ... diye gruplanır ----------
const KINDS = [
  { name: "Mutfak · Yiyecek", icon: "🍽️", color: "#16a34a", groups: {
    "Meyve-Sebze": "🥦", "Et-Tavuk-Balık": "🍗", "Süt ürünleri": "🥛", "Peynir-Kahvaltılık": "🧀", "Yumurta": "🥚",
    "Ekmek-Fırın": "🥖", "Temel gıda": "🍝", "Yağ": "🫒", "Dondurulmuş-Hazır yemek": "🍱", "Atıştırmalık-Tatlı": "🍫" } },
  { name: "İçecek", icon: "🥤", color: "#0ea5e9", groups: { "İçecek": "🥤", "Çay-Kahve": "☕", "Alkol-Tütün": "🍷" } },
  { name: "Ev · Temizlik", icon: "🧽", color: "#8b5cf6", groups: { "Temizlik": "🧴", "Ev-Mutfak": "🍳", "Poşet": "🛍️" } },
  { name: "Bakım · Bebek", icon: "🧼", color: "#ec4899", groups: { "Kişisel bakım": "🪥", "Bebek": "🍼" } },
  { name: "Evcil hayvan", icon: "🐾", color: "#f59e0b", groups: { "Evcil hayvan": "🐾" } },
  { name: "Diğer ürünler", icon: "📦", color: "#94a3b8", groups: { "Diğer": "📦" } },
];
function renderKinds(list) {
  const withItems = list.filter((t) => t.type === "expense" && !t.planned && t.items?.length);
  const noItems = list.filter((t) => t.type === "expense" && !t.planned && !t.items?.length).length;
  const tree = KINDS.map((k) => ({ ...k, subs: new Map(), total: 0, count: 0 }));
  const kindOf = (g) => tree.find((k) => k.groups[g]) || tree[tree.length - 1];
  for (const t of withItems) for (const i of t.items) {
    const g = i.group && KINDS.some((k) => k.groups[i.group]) ? i.group : "Diğer";
    const k = kindOf(g);
    const amt = conv(Number(i.total) || 0, t.currency);
    const sub = k.subs.get(g) || k.subs.set(g, { total: 0, prods: new Map() }).get(g);
    const pk = fb.productKey(i.product || i.name) || i.name;
    const pr = sub.prods.get(pk) || sub.prods.set(pk, { name: i.product || i.name || "Ürün", total: 0, qty: 0, unit: i.unit || "", n: 0, last: t, stores: new Set() }).get(pk);
    pr.total += amt; pr.qty += Number(i.qty) || 1; pr.n++; pr.stores.add(t.store || txName(t) || "");
    if (t.date > pr.last.date) pr.last = t;
    sub.total += amt; k.total += amt; k.count++;
  }
  const head = (icon, color, name, small, total) => `<summary><span class="tx-icon" style="background:${esc(color)}22">${esc(icon)}</span>
    <span class="tx-main"><strong>${esc(name)}</strong><small>${small}</small></span>
    <span class="tx-amt expense">−${esc(money(total))}</span><span class="chev" aria-hidden="true">▸</span></summary>`;
  const qtyTxt = (p) => { const q = (Math.round(p.qty * 100) / 100).toLocaleString("tr-TR"); return /kg|lt|l\b/i.test(p.unit) ? `${q} ${p.unit}` : `${q} adet`; };
  const out = tree.filter((k) => k.count).sort((a, b) => b.total - a.total).map((k) => {
    const subs = [...k.subs].sort((a, b) => b[1].total - a[1].total).map(([g, sub]) => {
      const prods = [...sub.prods.values()].sort((a, b) => b.total - a.total).map((p) => `<li class="tx" data-id="${esc(p.last.id)}">
        <span class="tx-main"><strong>${esc(p.name)}</strong><small>${esc(qtyTxt(p))} · ${p.n} kez · ${esc([...p.stores].filter(Boolean).join(", "))} · son ${esc(fmtDate(p.last.date))}</small></span>
        <span class="tx-amt expense">−${esc(money(p.total))}</span></li>`).join("");
      const key = "k:" + g;
      return `<li class="tx-sub"><details data-group="${esc(key)}" ${openGroups.has(key) ? "open" : ""}>
        ${head(k.groups[g], k.color, g, `${sub.prods.size} ürün`, sub.total)}<ul class="tx-list">${prods}</ul></details></li>`;
    }).join("");
    const key = "K:" + k.name;
    return `<li class="tx-group"><details data-group="${esc(key)}" ${openGroups.has(key) ? "open" : ""}>
      ${head(k.icon, k.color, k.name, `${k.count} ürün satırı · ${k.subs.size} tür`, k.total)}<ul class="tx-list">${subs}</ul></details></li>`;
  }).join("");
  const note = noItems ? `<li class="muted small" style="list-style:none;padding:.5rem .2rem">🧾 Fişi olmayan ${noItems} harcama burada görünmez: ürün türleri fişten okunur. Market fişlerini tarattıkça bu liste dolar.</li>` : "";
  return out ? out + note : emptyLi("Bu ay fişli harcama yok. 🧾 Fiş tara ile market fişlerini eklersen ürünler türlerine göre (sebze, kahvaltılık, temizlik…) burada toplanır.");
}

// ---------- Sürükle-bırak ile kategori değiştirme ----------
// Bir kaydı basılı tut (fareyle sürükle), bir kategorinin ya da başka bir kaydın üstüne bırak:
// o işyerinin tüm kayıtları o kategoriye geçer, kural öğrenilir; benzer yerler de (ör. diğer eczaneler) birlikte taşınır.
const dnd = { pending: null, active: null, ghost: null, target: null, scroll: 0, justDropped: 0 };
const txListEl = $("#tx-list");
const newZone = $("#cat-new");
function dndStart(row, x, y) {
  dnd.active = row;
  row.classList.add("dragging");
  const g = document.createElement("div");
  g.className = "drag-ghost";
  g.textContent = row.dataset.mname || "";
  document.body.append(g);
  dnd.ghost = g;
  newZone.hidden = false;
  document.body.classList.add("is-dragging");
  navigator.vibrate?.(20);
  dndMove(x, y);
}
function dndMove(x, y) {
  dnd.ghost.style.transform = `translate(${x + 12}px, ${y - 20}px)`;
  const el = document.elementFromPoint(x, y);
  let t = el?.closest("#cat-new") || el?.closest("#tx-list .tx[data-cat], #tx-list [data-drop-cat]");
  if (t && t !== newZone) {
    const to = t.dataset.cat || t.dataset.dropCat;
    if (t === dnd.active || to === dnd.active.dataset.cat || catById(to).type !== dnd.active.dataset.type) t = null;
  }
  if (t !== dnd.target) { dnd.target?.classList.remove("drop-target"); t?.classList.add("drop-target"); dnd.target = t; }
  dnd.scroll = y < 90 ? -12 : y > innerHeight - 140 ? 12 : 0;
}
setInterval(() => { if (dnd.active && dnd.scroll) scrollBy(0, dnd.scroll); }, 30);
async function dndEnd(cancel) {
  clearTimeout(dnd.pending?.timer);
  dnd.pending = null;
  const src = dnd.active, target = cancel ? null : dnd.target;
  if (!src) return;
  dnd.active = null;
  src.classList.remove("dragging");
  dnd.target?.classList.remove("drop-target");
  dnd.target = null;
  dnd.ghost?.remove();
  newZone.hidden = true;
  document.body.classList.remove("is-dragging");
  dnd.justDropped = performance.now();
  if (target) await applyDrop(src, target).catch((e) => toast("Taşınamadı: " + (e.code || e.message)));
}
/** Bir işyerinin kayıtlarını kategoriye taşır ve kuralı öğrenir; taşınan kayıt sayısını döndürür */
async function moveMerchant(key, to, type) {
  const txs = state.allTx.filter((t) => t.type === type && !t.splits?.length && ins.merchantOf(t).key === key);
  const ids = txs.filter((t) => t.categoryId !== to).map((t) => t.id);
  if (ids.length) await fb.setCategoryMany(state.user.uid, ids, to);
  if (txs[0]) cat.learnMerchant(ins.textOf(txs[0]), to);
  return ids.length;
}
async function applyDrop(src, target) {
  const { mkey, mname, type } = src.dataset;
  const from = src.dataset.cat;
  let to;
  if (target === newZone) {
    const root = cat.rootId(from);
    const top = root === cat.otherCat(type) || type === "income";
    const name = prompt(top ? `${mname} için yeni kategorinin adı` : `“${catById(root).name}” altında yeni alt kategorinin adı (${mname} buraya taşınacak)`, "")?.trim();
    if (!name) return;
    to = await createCategory(name.slice(0, 40), type, top ? "📁" : "", top ? "" : root);
  } else to = target.dataset.cat || target.dataset.dropCat;
  if (!to || to === from) return;
  await moveMerchant(mkey, to, type);
  // Hedef kategorideki yerlerin ortak özelliği (sektör / ortak kelime) öğrenilir; "Diğer"de ya da aynı ana kategorinin
  // genelinde duran benzer yerler de buraya taşınır. Kullanıcının başka bir kategoriye koyduğu yerlere dokunulmaz.
  const members = new Set([mkey]);
  state.allTx.forEach((t) => { if (t.categoryId === to) members.add(ins.merchantOf(t).key); });
  const f = members.size >= 2 ? G.learn(ins.samplesOf([...members])) : { sector: null, stems: [] };
  const moved = [];
  if (f.sector || f.stems.length) {
    const rule = [{ id: "x", keys: [], exclude: [], ...f }];
    const loose = new Set([cat.otherCat(type), cat.rootId(to)]);
    const seen = new Set(members);
    for (const t of state.allTx) {
      const m = ins.merchantOf(t);
      if (t.type !== type || t.planned || seen.has(m.key) || m.key.startsWith("cat:") || !loose.has(t.categoryId) || t.categoryId === to) continue;
      seen.add(m.key);
      if (G.groupFor(ins.textOf(t), rule)?.auto) { await moveMerchant(m.key, to, type); moved.push(m.name); }
    }
  }
  const why = G.explain(f);
  toast(`${mname} → ${catPath(to)}.` + (why ? ` ${why} 👍` : "")
    + (moved.length ? ` Benzer ${moved.length} yer daha buraya taşındı: ${moved.slice(0, 3).join(", ")}${moved.length > 3 ? "…" : ""}` : ""));
  const rid = cat.rootId(to);
  openGroups.add(`c:${type}:${rid}`);
  if (!state.profile.dndUsed) fb.saveProfile(state.user.uid, { dndUsed: true }).catch(console.error);
}
// Dokunmatik: 0,4 sn basılı tutunca sürükleme başlar; önce kaydırılırsa normal kaydırma olur
txListEl.addEventListener("touchstart", (e) => {
  const row = e.target.closest("[data-drag]");
  if (!row || e.touches.length > 1 || e.target.closest("button")) return;
  const { clientX: x, clientY: y } = e.touches[0];
  dnd.pending = { row, x, y, timer: setTimeout(() => { if (dnd.pending?.row === row) dndStart(row, dnd.pending.x, dnd.pending.y); }, 400) };
}, { passive: true });
document.addEventListener("touchmove", (e) => {
  const { clientX: x, clientY: y } = e.touches[0];
  if (dnd.active) { e.preventDefault(); dndMove(x, y); return; }
  if (dnd.pending && Math.hypot(x - dnd.pending.x, y - dnd.pending.y) > 10) { clearTimeout(dnd.pending.timer); dnd.pending = null; }
}, { passive: false });
document.addEventListener("touchend", () => dndEnd(false));
document.addEventListener("touchcancel", () => dndEnd(true));
txListEl.addEventListener("contextmenu", (e) => { if (e.target.closest("[data-drag]")) e.preventDefault(); });
// Fare: basılıyken 6 pikselden fazla hareket edince sürükleme başlar
txListEl.addEventListener("mousedown", (e) => {
  const row = e.target.closest("[data-drag]");
  if (!row || e.button !== 0 || e.target.closest("button")) return;
  dnd.pending = { row, x: e.clientX, y: e.clientY, mouse: true };
});
document.addEventListener("mousemove", (e) => {
  if (dnd.active) return dndMove(e.clientX, e.clientY);
  if (dnd.pending?.mouse && Math.hypot(e.clientX - dnd.pending.x, e.clientY - dnd.pending.y) > 6) { e.preventDefault(); dndStart(dnd.pending.row, e.clientX, e.clientY); }
});
document.addEventListener("mouseup", () => dndEnd(false));
document.addEventListener("keydown", (e) => { if (e.key === "Escape") dndEnd(true); });
// Bırakmanın ardından gelen tıklama kaydı açmasın / grubu açıp kapatmasın
document.addEventListener("click", (e) => {
  if (performance.now() - dnd.justDropped < 400) { e.stopPropagation(); e.preventDefault(); }
}, true);

/** Eski sürümdeki "gruplar" kategoriye dönüştürülür (iki ayrı sınıflandırma kalmasın) */
let groupsBusy = false;
async function migrateGroups() {
  const groups = state.profile.txGroups;
  if (groupsBusy || !groups?.length || !state.txLoaded || !state.categories.length || !state.profile.subcatsV1) return;
  groupsBusy = true;
  try {
    let n = 0;
    for (const g of groups) {
      const txs = state.allTx.filter((t) => t.type === "expense" && !t.planned && G.groupFor(ins.textOf(t), [g]));
      const catIds = new Set(txs.map((t) => t.categoryId));
      if (!txs.length || catIds.size === 1) continue; // zaten tek kategoride
      const roots = new Set(txs.map((t) => cat.rootId(t.categoryId)));
      const root = roots.size === 1 ? [...roots][0] : "";
      const parent = root && root !== cat.otherCat("expense") ? root : "";
      const to = cat.catIdByName(g.name, "expense") || await createCategory(g.name, "expense", parent ? "" : "📁", parent);
      for (const key of new Set(txs.map((t) => ins.merchantOf(t).key))) n += await moveMerchant(key, to, "expense");
    }
    await fb.saveProfile(state.user.uid, { txGroups: [] });
    if (n) toast(`Kurduğun gruplar kategoriye dönüştürüldü (${n} kayıt). Artık tek sınıflandırma var: kategoriler.`);
  } catch (e) { console.error(e); } finally { groupsBusy = false; }
}
$("#tx-list").addEventListener("toggle", (e) => {
  const k = e.target.dataset?.group;
  if (k) e.target.open ? openGroups.add(k) : openGroups.delete(k);
}, true);
$("#tx-view").addEventListener("change", renderTxList);

// ---------- Fiş kaydı ↔ bankadaki aynı harcama ----------
function receiptTwinInfo(tx) {
  const m = cat.bankTwinOf(tx);
  if (!m) return `<p class="small muted">Yalnızca fiş var; ekstre yüklenince bankayla eşleşir. Eşleşmezse nakit harcamadır.</p>`;
  return `<p class="small warn-box">🏦🧾 Bankada aynı tutarda bir kayıt var: <b>${esc(m.tx.bankNote || m.tx.note || "")}</b> · ${esc(fmtDate(m.tx.date))} · ${esc(money(m.tx.amount, m.tx.currency || "TRY"))}.
    Aynı harcamaysa birleştir, tek harcama sayılsın.${m.ambiguous ? " (Birden çok aday var, kontrol et.)" : ""}
    <br><button class="btn small btn-primary" type="button" data-merge="${esc(tx.id)}" data-into="${esc(m.tx.id)}">Birleştir</button></p>`;
}
/** Fiş kaydını bankadaki karşılığına taşır (ürünler, mağaza, kategori dağılımı), fiş kaydını siler. Tarih bankanınki kalır. */
async function mergeReceipt(rid, bid, quiet = false) {
  const r = state.allTx.find((t) => t.id === rid), b = state.allTx.find((t) => t.id === bid);
  if (!r || !b) return;
  const uid = state.user.uid;
  if (r.source === "manual") {
    // Elle girilen kayıt: kullanıcının seçtiği kategori, kişi ve açıklama banka kaydına geçer
    await fb.updateTransaction(uid, b.id, { categoryId: state.categories.some((c) => c.id === r.categoryId) ? r.categoryId : b.categoryId, ...(r.note ? { store: r.note } : {}), ...(r.member && !b.member ? { member: r.member } : {}),
      ...(r.recurringId ? { recurringId: r.recurringId, occurrence: r.occurrence } : {}) });
    await fb.deleteTransaction(uid, r.id);
    if (!quiet) toast(`Birleştirildi: elle girdiğin kayıt ${fmtDate(b.date)} tarihli banka kaydıyla tek harcama oldu`);
    return;
  }
  const upd = { store: r.store || r.note || "", items: r.items || [], match: "both", bankNote: b.bankNote || b.note || "", bankDate: b.date, receiptDate: r.receiptDate || r.date,
    // Fiş ürünleri birden çok kategoriye bölünmüşse o dağılım; tek kategoriyse bankadaki (öğrenilmiş) kategori korunur
    ...(r.type === cat.WORK ? { type: cat.WORK, dir: "out", categoryId: cat.WORK, splits: fb.removeField() }
      : r.splits?.length ? { categoryId: r.categoryId, splits: r.splits }
      : { categoryId: b.type === "expense" && !/diğer/i.test(catById(b.categoryId).name) ? b.categoryId : r.categoryId, splits: fb.removeField() }),
    ...(r.member && !b.member ? { member: r.member } : {}) };
  await fb.updateTransaction(uid, b.id, upd);
  await fb.deleteTransaction(uid, r.id);
  if (quiet) return;
  toast(`Birleştirildi: ${fmtDate(b.date)} tarihli banka kaydı artık fişin ürünlerini taşıyor, tek harcama sayılıyor`);
}
/** Farklı yollardan gelen aynı harcama (fiş + banka) kendiliğinden birleştirilir.
 *  Kullanıcının bilerek ayrı tuttuğu (noMerge) ya da "sorun yok" dediği fişlere dokunulmaz; belirsiz adaylar gözden geçir'e düşer. */
let autoMergeBusy = false;
async function autoMergeTwins() {
  if (autoMergeBusy || !state.user || !state.txLoaded) return;
  const used = new Set();
  const pairs = [];
  for (const t of state.allTx) {
    if (t.noMerge || t.reviewed) continue;
    const m = cat.bankTwinOf(t);
    if (!m || m.ambiguous || used.has(m.tx.id)) continue;
    used.add(m.tx.id);
    pairs.push([t, m.tx]);
  }
  if (!pairs.length) return;
  autoMergeBusy = true;
  try {
    for (const [r, b] of pairs) await mergeReceipt(r.id, b.id, true);
    toast(pairs.length === 1
      ? `Aynı harcama iki yerden gelmişti (${pairs[0][0].source === "manual" ? "elle + banka" : "fiş + banka"}: ${txName(pairs[0][1]) || pairs[0][1].bankNote || ""} ${money(pairs[0][1].amount, pairs[0][1].currency || "TRY")}); birleştirdim, tek harcama sayılıyor`
      : `${pairs.length} harcama iki ayrı yoldan (fiş/elle + banka) gelmişti; birleştirdim, her biri tek harcama sayılıyor`);
  } catch (e) { console.error(e); } finally { autoMergeBusy = false; }
}
document.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-merge]");
  if (!btn) return;
  btn.disabled = true;
  try {
    await mergeReceipt(btn.dataset.merge, btn.dataset.into);
    if (btn.closest("dialog")?.open) btn.closest("dialog").close();
  } catch (err) { toast("Hata: " + (err.code || err.message)); btn.disabled = false; }
});

// ---------- "Bu ay ne oldu?" ----------
function renderStory() {
  const d = ins.summary();
  const lines = [];
  const per = periodLabel(d.month);
  if (!d.income && !d.expense && !d.loanIn) {
    $("#story").innerHTML = `<p class="muted">${esc(per)} döneminde henüz gerçekleşen kayıt yok. Ekstre yükleyince burada sade bir özet göreceksin.</p>`;
  } else {
    lines.push(`<b>${esc(per)}</b>: ${esc(money(d.income))} gelir, ${esc(money(d.expense))} gider (${d.count} harcama).`);
    if (d.canCompare && d.prevExp > 0 && d.expense > 0) {
      const diff = d.expense - d.prevExp, pct = Math.round((Math.abs(diff) / d.prevExp) * 100);
      const ref = d.sameDays ? "Geçen dönemin aynı günlerine göre" : "Geçen döneme göre";
      if (pct >= 3) lines.push(`${ref} <b class="${diff > 0 ? "out" : "in"}">${esc(money(Math.abs(diff), undefined, 0))} ${diff > 0 ? "daha fazla" : "daha az"}</b> harcadın (%${pct}).`);
      else lines.push(`Harcaman ${d.sameDays ? "geçen dönemin aynı günleriyle" : "geçen dönemle"} hemen hemen aynı.`);
    }
    if (d.top) { const c = catById(d.top[0]); lines.push(`En çok ${esc(c.icon || "")} <b>${esc(c.name)}</b>: ${esc(money(d.top[1], undefined, 0))} (%${Math.round((d.top[1] / d.expense) * 100)}).`); }
    if (d.rise && d.rise[1] >= Math.max(200, d.rise[2] * 0.15) && d.rise[0] !== d.top?.[0]) {
      const c = catById(d.rise[0]); lines.push(`En çok artan: ${esc(c.icon || "")} <b>${esc(c.name)}</b> (+${esc(money(d.rise[1], undefined, 0))}).`);
    }
    if (d.loanIn > 0) lines.push(`🏦 Kredi girişi ${esc(money(d.loanIn, undefined, 0))}: gelir sayılmadı, taksitleri her ay sabit gider.`);
    if (d.cash > 0) lines.push(`💵 Nakit çektiğin: <b>${esc(money(d.cash, undefined, 0))}</b> (giderin %${Math.max(1, Math.round((d.cash / d.expense) * 100))}).`);
    if (d.biggest) lines.push(`En büyük tek harcama: <b>${esc(txName(d.biggest) || catById(d.biggest.categoryId).name)}</b> ${esc(money(d.biggest.amount, d.biggest.currency || "TRY", 0))} (${esc(fmtDate(d.biggest.date))}).`);
    let html = `<ul class="story">${lines.map((l) => `<li>${l}</li>`).join("")}</ul>`;
    if (d.expense > 0) {
      const fp = Math.round((d.fixed / d.expense) * 100);
      html += `<div class="split-bar" role="img" aria-label="Sabit %${fp}, değişken %${100 - fp}"><span class="fixed" style="width:${fp}%"></span><span class="var" style="width:${100 - fp}%"></span></div>
        <div class="split-legend"><span><i class="dot fixed"></i>Sabit (kira, fatura, taksit, abonelik) <b>${esc(money(d.fixed, undefined, 0))}</b></span>
        <span><i class="dot var"></i>Kontrol edebildiğin kısım <b>${esc(money(d.variable, undefined, 0))}</b></span></div>`;
    }
    $("#story").innerHTML = html;
  }
  if (d.daily) {
    const x = d.daily;
    const until = x.horizon ? `Sonraki gelire${x.nextName ? ` (${esc(x.nextName)})` : ""} ${x.days} gün var` : `Dönem sonuna ${x.days} gün var`;
    const extra = x.plannedOut > 0 ? ` (bekleyen ${esc(money(x.plannedOut, undefined, 0))} planlı ödeme düşüldü)` : "";
    $("#story").insertAdjacentHTML("beforeend", x.left >= 0
      ? `<div class="allowance"><span>${until}${extra}.</span><strong>Günde ${esc(money(x.perDay, undefined, 0))}</strong><small>harcayabilirsin · kalan ${esc(money(x.left, undefined, 0))}</small></div>`
      : `<div class="allowance neg"><span>${until}${extra}.</span><strong>${esc(money(-x.left, undefined, 0))} açık</strong><small>bu dönemin geliri planlı ödemeleri karşılamıyor</small></div>`);
  }
}

// ---------- Bakılacaklar ----------
let reviewAll = false;
function renderReview() {
  const q = ins.reviewQueue();
  $("#review-card").hidden = q.length === 0;
  $("#review-count").textContent = q.length;
  const shown = reviewAll ? q : q.slice(0, 5);
  $("#review-list").innerHTML = shown.map((r) => {
    const t = r.tx;
    return `<li class="review" data-kind="${r.kind}">
      <div class="rv-main"><b>${esc(r.label)}</b>
        <span>${esc(txName(t) || catById(t.categoryId).name)} · ${esc(money(t.amount, t.currency || "TRY"))} · ${esc(fmtDate(t.date))}</span>
        ${r.text ? `<small class="muted">${esc(r.text)}</small>` : ""}</div>
      <div class="rv-act">
        <button class="btn small" type="button" data-rv-ok="${esc(t.id)}" title="Sorun yok">✓</button>
        ${r.kind === "loanincome" ? "" : `<button class="btn small" type="button" data-rv-open="${esc(t.id)}">${r.kind === "uncat" ? "Kategori seç" : r.kind === "loanplan" ? "Planı gir" : "Aç"}</button>`}
        ${r.kind === "loanincome" ? `<button class="btn small" type="button" data-rv-loan="${esc(t.id)}">🏦 Krediye çevir</button>` : ""}
        ${r.kind === "twin" ? (() => { const m = cat.bankTwinOf(t); return m ? `<button class="btn small btn-primary" type="button" data-merge="${esc(t.id)}" data-into="${esc(m.tx.id)}">Birleştir</button>` : ""; })() : ""}
        ${r.kind === "dup" ? `<button class="btn small btn-danger" type="button" data-rv-del="${esc(t.id)}">Sil</button>` : ""}
      </div></li>`;
  }).join("");
  $("#review-more").hidden = q.length <= 5;
  $("#review-more").textContent = reviewAll ? "Daha az göster" : `Tümünü göster (${q.length})`;
}
$("#review-more").addEventListener("click", () => { reviewAll = !reviewAll; renderReview(); });
$("#review-all-ok").addEventListener("click", async () => {
  const q = ins.reviewQueue();
  if (!q.length || !confirm(`${q.length} kaydın hepsi gözden geçirildi olarak işaretlensin mi?`)) return;
  await Promise.all(q.map((r) => fb.updateTransaction(state.user.uid, r.tx.id, { reviewed: true })));
  toast("Hepsi onaylandı");
});
$("#review-list").addEventListener("click", async (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  const uid = state.user.uid;
  if (b.dataset.rvOk) { b.disabled = true; await fb.updateTransaction(uid, b.dataset.rvOk, { reviewed: true }); }
  else if (b.dataset.rvLoan) { const t = state.allTx.find((x) => x.id === b.dataset.rvLoan); if (t) openTx(t, { asLoan: true }); }
  else if (b.dataset.rvOpen) { const t = state.allTx.find((x) => x.id === b.dataset.rvOpen); if (t) openTx(t); }
  else if (b.dataset.rvDel && confirm("Bu kayıt silinsin mi? (Çift çekim değilse vazgeç)")) { await fb.deleteTransaction(uid, b.dataset.rvDel); toast("Silindi"); }
});
$("#search").addEventListener("input", renderTxList);
$("#type-filter").addEventListener("change", renderTxList);

function renderBudget() {
  queueMicrotask(budgetSum);
  const spent = {};
  state.transactions.filter((t) => t.type === "expense" && !t.planned).forEach((t) =>
    cat.txParts(t).forEach((p) => { const r = cat.rootId(p.categoryId); spent[r] = (spent[r] || 0) + conv(p.amount, t.currency); }));
  // Limitler ana kategoriler için: alt kategorilerin harcaması üst kategoride toplanır
  const cats = cat.orderedCats("expense").filter((c) => cat.rootId(c.id) === c.id);
  $("#budget-list").innerHTML = cats.map((c) => {
    const s = spent[c.id] || 0;
    const b = c.budget || 0;
    const pct = b > 0 ? (s / b) * 100 : 0;
    const color = b === 0 ? c.color : pct >= 100 ? "#dc2626" : pct >= 80 ? "#f59e0b" : "#16a34a";
    return `<div class="budget-row">
      <div class="bar-head">
        <span>${esc(c.icon || "")} ${esc(c.name)}</span>
        <span class="budget-input">${esc(money(s))} /
          <input type="text" inputmode="decimal" data-budget="${esc(c.id)}" value="${b || ""}" placeholder="limit" aria-label="${esc(c.name)} limiti" /></span>
      </div>
      <div class="bar"><div style="width:${Math.min(100, pct).toFixed(1)}%;background:${color}"></div></div>
      ${b > 0 && s > b ? `<small class="error">Limit ${esc(money(s - b))} aşıldı</small>` : ""}
    </div>`;
  }).join("");
}

/** Analiz kutucuğunun tek satırlık özeti */
function setTileSum(key, text) { const el = document.querySelector(`[data-sum="${key}"]`); if (el) el.textContent = text; }
function budgetSum() {
  const lim = state.categories.filter((c) => c.type === "expense" && c.budget > 0);
  if (!lim.length) return setTileSum("budget", "Limit yok · koymak için dokun");
  const spent = {};
  state.transactions.filter((t) => t.type === "expense" && !t.planned).forEach((t) =>
    cat.txParts(t).forEach((p) => { const r = cat.rootId(p.categoryId); spent[r] = (spent[r] || 0) + conv(p.amount, t.currency); }));
  const over = lim.filter((c) => (spent[c.id] || 0) > c.budget).length;
  setTileSum("budget", `${lim.length} limit${over ? ` · ⚠️ ${over} aşıldı` : " · hepsi limit içinde"}`);
}

// ---------- Analiz: kutucuk → pencere ----------
const anModal = $("#an-modal");
let anOpen = null; // pencerede gösterilen bölüm
function openTile(key) {
  const sec = document.querySelector(`.tile-bodies [data-body="${key}"], #an-modal [data-body="${key}"]`);
  if (!sec) return;
  $("#an-modal-title").textContent = sec.dataset.title;
  anModal.querySelector(".an-modal-body").replaceChildren(sec);
  anOpen = sec;
  anModal.showModal();
  anModal.querySelector(".an-modal-body").scrollTop = 0;
}
anModal.addEventListener("close", () => { if (anOpen) document.querySelector(".tile-bodies").appendChild(anOpen); anOpen = null; });
$("#an-modal-close").addEventListener("click", () => anModal.close());
anModal.addEventListener("click", (e) => { if (e.target === anModal) anModal.close(); }); // dışına dokununca kapanır
document.querySelector(".an-tiles").addEventListener("click", (e) => { const t = e.target.closest("[data-tile]"); if (t) openTile(t.dataset.tile); });

$("#budget-list").addEventListener("change", async (e) => {
  const id = e.target.dataset.budget;
  if (!id) return;
  const v = e.target.value.trim() === "" ? 0 : parseAmount(e.target.value);
  if (!(v >= 0)) return toast("Geçersiz tutar");
  await fb.updateCategory(state.user.uid, id, { budget: v });
  toast("Limit kaydedildi");
});

function renderCategories() {
  const group = (type, title) => {
    const chip = (c) => `<span class="chip" style="border-color:${esc(c.color)}">${esc(c.icon || "")} ${esc(c.name)}
        <button data-del-cat="${esc(c.id)}" aria-label="${esc(c.name)} sil">×</button></span>`;
    const mains = cat.orderedCats(type).filter((c) => cat.rootId(c.id) === c.id);
    return `<h4>${title}</h4><div class="cat-tree">${mains.map((m) => {
      const kids = cat.childrenOf(m.id);
      return `<div class="cat-node">${chip(m)}${kids.length ? `<div class="chips sub">${kids.map(chip).join("")}</div>` : ""}</div>`;
    }).join("")}</div>`;
  };
  $("#cat-list").innerHTML = group("expense", "Gider") + group("income", "Gelir");
  const roots = state.categories.filter((c) => cat.rootId(c.id) === c.id).length;
  setTileSum("catmgmt", `${roots} ana · ${state.categories.length - roots} alt kategori`);
  // Yeni kategori formunda üst kategori seçimi (türe göre)
  const pf = $("#cat-form [name=parent]");
  if (pf) {
    const type = $("#cat-form [name=type]").value, cur = pf.value;
    pf.innerHTML = `<option value="">Ana kategori</option>` + cat.orderedCats(type).filter((c) => cat.rootId(c.id) === c.id)
      .map((c) => `<option value="${esc(c.id)}" ${c.id === cur ? "selected" : ""}>↳ ${esc(c.icon || "")} ${esc(c.name)} altına</option>`).join("");
  }
}

$("#cat-list").addEventListener("click", async (e) => {
  const id = e.target.dataset.delCat;
  if (!id) return;
  const c = catById(id);
  const kids = cat.childrenOf(id);
  if (!confirm(`"${c.name}" kategorisi silinsin mi? (Mevcut işlemler silinmez)${kids.length ? `\n${kids.length} alt kategorisi ana kategori olarak kalır.` : ""}`)) return;
  await fb.deleteCategory(state.user.uid, id);
});

const PALETTE = ["#22c55e", "#f59e0b", "#6366f1", "#0ea5e9", "#ef4444", "#14b8a6", "#8b5cf6", "#ec4899", "#f97316", "#64748b"];
/** Kategori ekler; aynı adda varsa onu döndürür. Yeni kategori listelere hemen düşsün diye yerel duruma da eklenir. */
async function createCategory(name, type, icon, parentId = "") {
  const same = state.categories.find((c) => c.type === type && c.name.toLocaleLowerCase("tr") === name.toLocaleLowerCase("tr")
    && (c.parentId || "") === (parentId || ""));
  if (same) return same.id;
  const order = Math.max(0, ...state.categories.map((c) => c.order || 0)) + 1;
  const parent = parentId && state.categories.find((c) => c.id === parentId);
  const data = { name, type, icon: icon || parent?.icon || "•", color: parent?.color || PALETTE[order % PALETTE.length], budget: 0, order,
    ...(parent ? { parentId } : {}) };
  const ref = await fb.addCategory(state.user.uid, data);
  if (!state.categories.some((c) => c.id === ref.id)) state.categories = [...state.categories, { id: ref.id, ...data }];
  return ref.id;
}
$("#cat-form [name=type]").addEventListener("change", renderCategories);
$("#cat-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const name = f.elements.name.value.trim();
  if (!name) return;
  await createCategory(name, f.type.value, f.icon.value.trim(), f.elements.parent?.value || "");
  f.reset();
  toast("Kategori eklendi");
});

// Kategori listelerindeki "Yeni kategori…" seçeneği: küçük pencere açar, eklenen kategorinin id'sini döndürür
const NEW_CAT = "__new__";
const newCatOption = `<option value="${NEW_CAT}">➕ Yeni kategori…</option>`;
const ncDlg = $("#newcat-dialog");
let ncResolve = null;
function askNewCategory(type) {
  const f = $("#newcat-form");
  f.reset();
  $("#newcat-error").textContent = "";
  $("#newcat-title").textContent = type === "income" ? "Yeni gelir kategorisi" : "Yeni gider kategorisi";
  ncDlg.dataset.type = type;
  ncDlg.showModal();
  setTimeout(() => f.elements.name.focus(), 50);
  return new Promise((res) => (ncResolve = res));
}
function ncDone(id) { const r = ncResolve; ncResolve = null; ncDlg.close(); r?.(id); }
$("#newcat-cancel").addEventListener("click", () => ncDone(null));
ncDlg.addEventListener("cancel", () => ncDone(null));
$("#newcat-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const name = f.elements.name.value.trim();
  if (!name) return;
  try {
    const id = await createCategory(name, ncDlg.dataset.type, f.icon.value.trim());
    toast(`"${name}" kategorisi eklendi`);
    render();
    ncDone(id);
  } catch (err) {
    $("#newcat-error").textContent = "Eklenemedi: " + (err.code || err.message);
  }
});

function renderMemberChips() {
  const members = state.profile.members || [];
  $("#member-list").innerHTML = members.map((m) =>
    `<span class="chip">👤 ${esc(m)} <button data-del-member="${esc(m)}" aria-label="${esc(m)} sil">×</button></span>`).join("")
    || `<p class="muted small">Henüz üye yok.</p>`;
}

$("#member-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = e.target.elements.name.value.trim();
  const members = state.profile.members || [];
  if (!name || members.includes(name)) return;
  await fb.saveProfile(state.user.uid, { members: [...members, name] });
  e.target.reset();
});
$("#member-list").addEventListener("click", async (e) => {
  const m = e.target.dataset.delMember;
  if (!m) return;
  await fb.saveProfile(state.user.uid, { members: (state.profile.members || []).filter((x) => x !== m) });
});

// ---------- Ayarlar: para birimi, kur, açılış bakiyesi ----------
function fillSettings() {
  const p = state.profile;
  $("#ai-consent").checked = !!p.aiConsent;
  $("#period-start").value = String(startDay());
  $("#period-example").textContent = startDay() === 1 ? "Şu an: takvim ayı (1'inden ayın son gününe)." : `Bu dönem: ${periodLabel(periodOf(todayStr()))}`;
  $("#currency").value = p.currency || "TRY";
  ["USD", "EUR", "GBP"].forEach((c) => {
    const el = $(`#rate-${c}`);
    if (document.activeElement !== el) el.value = p.rates?.[c] ? String(p.rates[c]).replace(".", ",") : "";
  });
  // Yalnızca kayıtlı değer değiştiyse alanları güncelle (yazılmakta olanı silme)
  const key = `${p.openingBalance}|${p.openingDate}`;
  if (fillSettings.lastOpening !== key) {
    fillSettings.lastOpening = key;
    $("#opening-balance").value = p.openingBalance ? String(p.openingBalance).replace(".", ",") : "";
    $("#opening-date").value = p.openingDate || "";
  }
}
$("#currency").addEventListener("change", (e) => fb.saveProfile(state.user.uid, { currency: e.target.value }));
$("#period-start").innerHTML = Array.from({ length: 28 }, (_, i) => `<option value="${i + 1}">${i + 1}${i === 0 ? " (takvim ayı)" : ""}</option>`).join("");
$("#period-start").addEventListener("change", async (e) => {
  const v = Number(e.target.value);
  state.monthTouched = false; // bugünün dönemine dön
  await fb.saveProfile(state.user.uid, { periodStartDay: v });
  toast(v === 1 ? "Aylar takvim ayına göre" : `Aylar her ayın ${v}'inden başlıyor`);
});
["USD", "EUR", "GBP"].forEach((c) => $(`#rate-${c}`).addEventListener("change", (e) => {
  const v = parseAmount(e.target.value);
  const rates = { ...(state.profile.rates || {}) };
  if (v > 0) rates[c] = v; else delete rates[c];
  fb.saveProfile(state.user.uid, { rates }).then(() => toast("Kur kaydedildi"));
}));
$("#fetch-rates").addEventListener("click", async () => {
  try {
    const r = await (await fetch("https://open.er-api.com/v6/latest/TRY")).json();
    const rates = {};
    ["USD", "EUR", "GBP"].forEach((c) => { if (r.rates?.[c]) rates[c] = Math.round((1 / r.rates[c]) * 10000) / 10000; });
    await fb.saveProfile(state.user.uid, { rates });
    toast("Kurlar güncellendi");
  } catch {
    toast("Kurlar alınamadı, elle gir.");
  }
});
$("#save-opening").addEventListener("click", async () => {
  const raw = $("#opening-balance").value.trim();
  const v = raw === "" ? 0 : parseAmount(raw);
  if (!Number.isFinite(v)) return toast("Geçersiz tutar");
  const date = $("#opening-date").value || todayStr();
  await fb.saveProfile(state.user.uid, { openingBalance: v, openingDate: date });
  toast("Açılış bakiyesi kaydedildi");
});

// ---------- Hareket dökümü (Excel tarzı, yürüyen bakiye) ----------
/** Belirli ay aralığı için tüm hareketleri (gerçek + düzenli ödemelerden üretilen sanal) döndürür. */
function buildEvents(untilMonth) {
  const events = state.allTx.filter((t) => t.type !== "transfer" && t.type !== "work").map((t) => ({ ...t, kind: "tx" }));
  const cur = periodRange(periodOf(todayStr())).start.slice(0, 7);
  for (const r of state.recurring) {
    // Sanal satırlar yalnızca bu aydan itibaren üretilir; geçmiş aylar gerçek kayıtlardan gelir.
    let m = r.startMonth > cur ? r.startMonth : cur;
    while (m <= untilMonth && (!r.endMonth || m <= r.endMonth)) {
      const done = state.allTx.some((t) => t.recurringId === r.id && t.occurrence === m);
      if (!done && !(r.skips || []).includes(m)) {
        const day = String(Math.min(r.day, daysIn(m))).padStart(2, "0");
        events.push({
          kind: "virtual", id: `${r.id}:${m}`, recurringId: r.id, occurrence: m, date: `${m}-${day}`,
          type: r.type, amount: r.amount, currency: r.currency || "TRY", categoryId: r.categoryId,
          note: r.name, member: r.member || "", planned: true,
        });
      }
      m = shiftMonth(m, 1);
    }
  }
  // Aynı gün: önce gerçekleşenler, sonra planlananlar; gelir önce
  return events.sort((a, b) => a.date.localeCompare(b.date)
    || (a.planned === b.planned ? 0 : a.planned ? 1 : -1)
    || (a.type === b.type ? 0 : a.type === "income" ? -1 : 1));
}

function renderLedger() {
  const months = Number($("#ledger-range").value) || 3;
  const from = state.month;
  const to = shiftMonth(from, months - 1);
  const start = periodRange(from).start;
  const end = periodRange(to).end;
  const today = todayStr();
  const openDate = state.profile.openingDate || "0000-00-00";
  const events = buildEvents(end.slice(0, 7)).filter((e) => e.date >= openDate);

  let bal = Number(state.profile.openingBalance) || 0;
  let missingRate = false;
  const rows = [];
  for (const e of events) {
    if (e.date > end) break;
    if (e.currency && e.currency !== "TRY" && !rateOf(e.currency)) missingRate = true;
    bal += signed(e);
    e.balance = bal;
    if (e.date >= start) rows.push(e);
  }
  const startBal = rows.length ? rows[0].balance - signed(rows[0]) : bal;

  // Kullanılan döviz sütunları
  const curs = [...new Set(rows.map((r) => r.currency || "TRY").filter((c) => c !== "TRY"))];
  const sym = { USD: "$", EUR: "€", GBP: "£" };
  const head = `<tr><th>Gün</th><th>Açıklama</th><th class="num">Gider ₺</th><th class="num">Gelir ₺</th>${
    curs.map((c) => `<th class="num">Gelir ${sym[c] || c}</th><th class="num">Gider ${sym[c] || c}</th>`).join("")
  }<th class="num">Bakiye ${esc(sym[mainCur()] || "₺")}</th></tr>`;
  const ncol = 5 + curs.length * 2;

  let html = head;
  let lastMonth = "";
  let todayShown = today < start || today > end;
  const showEmpty = $("#ledger-empty-days").checked;
  let runBal = startBal;
  const pushToday = () => { html += `<tr class="today-row"><td colspan="${ncol}">▼ Bugün (${esc(fmtDate(today))}) — bakiye ${esc(money(runBal))}</td></tr>`; todayShown = true; };
  const emptyRow = (d) => `<tr><td>${esc(d)}</td><td class="desc"></td>${"<td></td>".repeat(2 + curs.length * 2)}<td class="num bal ${runBal < 0 ? "neg" : ""}">${esc(money(runBal, mainCur(), 0))}</td></tr>`;

  const rowsByMonth = {};
  rows.forEach((r) => (rowsByMonth[periodOf(r.date)] ||= []).push(r));
  const crossMonth = startDay() !== 1;
  for (let m = from; m <= to; m = shiftMonth(m, 1)) {
    html += `<tr class="month-row"><td colspan="${ncol}">${esc(periodLabel(m))}</td></tr>`;
    const list = rowsByMonth[m] || [];
    let i = 0;
    const pr = periodRange(m);
    for (let dt = new Date(pr.start + "T12:00"); isoDate(dt) <= pr.end; dt.setDate(dt.getDate() + 1)) {
      const ds = isoDate(dt);
      // Dönem iki aya yayılıyorsa gün sütununda ay da yazsın ("3 Oca")
      const d = crossMonth ? fmtDate(ds) : String(dt.getDate());
      if (!todayShown && ds > today) pushToday();
      let any = false;
      while (i < list.length && list[i].date === ds) {
        const e = list[i++];
        any = true;
        runBal = e.balance;
        const cur = e.currency || "TRY";
        const a = num(e.amount);
        const ety = e.type === "loan" ? "income" : e.type;
        const cell = (c, type) => (cur === c && ety === type ? `<td class="num ${type === "income" ? "in" : "out"}">${a}</td>` : "<td></td>");
        const c = catById(e.categoryId);
        const desc = txName(e) || e.note || c.name;
        html += `<tr class="clickable ${e.planned ? "planned" : ""}" data-ledger="${esc(e.id)}" data-kind="${e.kind}">
          <td>${d}</td>
          <td class="desc">${esc(desc)}${e.member ? ` <span class="tag">${esc(e.member)}</span>` : ""}${e.kind === "virtual" ? '<span class="tag">↻ düzenli</span>' : e.planned ? '<span class="tag">plan</span>' : ""}</td>
          ${cell("TRY", "expense")}${cell("TRY", "income")}
          ${curs.map((x) => cell(x, "income") + cell(x, "expense")).join("")}
          <td class="num bal ${e.balance < 0 ? "neg" : ""}">${esc(money(e.balance, mainCur(), 0))}</td></tr>`;
      }
      if (!any && showEmpty) html += emptyRow(d);
      if (!todayShown && ds === today) pushToday();
    }
  }
  $("#ledger-table").innerHTML = html;

  // Özet kartları: bugünkü bakiye, dönem sonu, en düşük nokta
  const upToToday = events.filter((e) => e.date <= today && e.date <= end);
  const nowBal = (upToToday.length ? upToToday[upToToday.length - 1].balance : undefined)
    ?? (Number(state.profile.openingBalance) || 0);
  const future = rows.filter((e) => e.date > today);
  let low = { balance: nowBal, date: today };
  future.forEach((e) => { if (e.balance < low.balance) low = e; });
  const endBal = rows.length ? rows[rows.length - 1].balance : startBal;
  $("#ledger-summary").innerHTML = `
    <div class="card stat balance"><span>Bugünkü bakiye</span><strong class="${nowBal < 0 ? "neg" : ""}">${esc(money(nowBal, mainCur(), 0))}</strong></div>
    <div class="card stat ${low.balance < 0 ? "expense" : "income"}"><span>En sıkışık gün</span><strong>${esc(money(low.balance, mainCur(), 0))}</strong><small>${esc(fmtDate(low.date))}${low.balance > 0 ? " · bu kadar serbest paran var" : " · açık veriyorsun!"}</small></div>
    <div class="card stat balance"><span>Dönem sonu</span><strong class="${endBal < 0 ? "neg" : ""}">${esc(money(endBal, mainCur(), 0))}</strong><small>${esc(fmtDate(end))}</small></div>
    ${missingRate ? `<p class="error" style="grid-column:1/-1">Bazı dövizli hareketlerin kuru girilmemiş; Ayarlar'dan kur gir.</p>` : ""}`;
  $$(".neg", $("#ledger-summary")).forEach((x) => x.classList.add("neg"));
}
$("#ledger-range").addEventListener("change", renderLedger);
$("#ledger-empty-days").addEventListener("change", renderLedger);

$("#ledger-table").addEventListener("click", (e) => {
  const tr = e.target.closest("tr[data-ledger]");
  if (!tr) return;
  if (tr.dataset.kind === "virtual") {
    const [rid, occ] = tr.dataset.ledger.split(":");
    const r = state.recurring.find((x) => x.id === rid);
    if (r) openVirtual(r, occ);
  } else {
    const tx = state.allTx.find((t) => t.id === tr.dataset.ledger);
    if (tx) openTx(tx);
  }
});

function renderRecurring() {
  const sym = (c) => c || "TRY";
  $("#recurring-list").innerHTML = state.recurring
    .sort((a, b) => a.day - b.day)
    .map((r) => {
      const c = catById(r.categoryId);
      return `<li class="tx" data-recurring="${esc(r.id)}">
        <span class="tx-icon" style="background:${esc(c.color)}22">${esc(c.icon || "•")}</span>
        <span class="tx-main"><strong>${esc(r.name)}</strong>
          <small>Her ayın ${r.day}. günü · ${esc(r.startMonth)}${r.endMonth ? " → " + esc(r.endMonth) : " → süresiz"}${r.member ? " · " + esc(r.member) : ""}</small></span>
        <span class="tx-amt ${r.type}">${r.type === "income" ? "+" : "−"}${esc(money(r.amount, sym(r.currency)))}</span>
      </li>`;
    }).join("") || emptyLi("Henüz düzenli gelir/gider yok.");
}
$("#recurring-list").addEventListener("click", (e) => {
  const li = e.target.closest("[data-recurring]");
  if (!li) return;
  const r = state.recurring.find((x) => x.id === li.dataset.recurring);
  if (r && confirm(`"${r.name}" düzenli kaydı silinsin mi? (Geçmişte gerçekleşen kayıtlar kalır)`)) fb.deleteRecurring(state.user.uid, r.id);
});

// ---------- İşlem formu ----------
const dlg = $("#tx-dialog");
const txForm = $("#tx-form");

function fillCategoryOptions(type, selected) {
  // Kredi: kategori yerine ödeme planı alanları
  const loan = type === "loan";
  $("#loan-field").hidden = !loan;
  if (loan) {
    $("#work-field").hidden = true; $("#repeat-field").hidden = true; txForm.work.checked = false;
    txForm.categoryId.closest(".field").hidden = true;
    txForm.categoryId.innerHTML = `<option value="loan" selected>🏦 Kredi</option>`;
    if (!txForm.loanFirst.value && txForm.date.value) txForm.loanFirst.value = loanDate(txForm.date.value, 1);
    lastCat = "loan";
    loanCalc();
    return;
  }
  // Transferin ve iş avansı/harcamasının kategorisi yok; tekrarlama da anlamsız
  $("#work-field").hidden = type === "transfer";
  const tr = type === "transfer" || (txForm.work.checked && type !== "transfer");
  txForm.categoryId.closest(".field").hidden = tr;
  $("#repeat-field").hidden = tr || !!state.editingId || !!virtualCtx;
  if (tr) {
    const w = type !== "transfer";
    txForm.categoryId.innerHTML = w ? `<option value="work" selected>💼 İş</option>` : `<option value="transfer" selected>↔ Transfer</option>`;
    lastCat = txForm.categoryId.value;
    return;
  }
  txForm.categoryId.innerHTML = cat.orderedCats(type).map((c) =>
    `<option value="${esc(c.id)}" ${c.id === selected ? "selected" : ""}>${esc(cat.catLabel(c))}</option>`).join("") + newCatOption;
  lastCat = txForm.categoryId.value;
}

let virtualCtx = null; // düzenli ödemeden açılan form: { r, occ }
let lastCat = ""; // "Yeni kategori…" vazgeçilirse geri dönülecek seçim
let catTouched = false; // kullanıcı kategoriyi kendisi seçtiyse otomatik tahmin üzerine yazmaz

function openTx(tx = null, opts = {}) {
  virtualCtx = opts.virtual || null;
  state.editingId = tx?.id || null;
  $("#tx-title").textContent = virtualCtx ? "Planlanan düzenli hareket" : tx ? "İşlemi düzenle" : "Yeni işlem";
  $("#tx-delete").hidden = !state.editingId;
  $("#tx-skip").hidden = !virtualCtx;
  $("#tx-stop").hidden = !virtualCtx;
  $("#tx-error").textContent = "";
  const isWork = tx?.type === "work";
  const type = isWork ? (tx.dir === "in" ? "income" : "expense") : tx?.type || "expense";
  txForm.type.value = opts.asLoan ? "loan" : type;
  txForm.work.checked = isWork;
  const lp = tx?.loan;
  const nextMonth = (ds) => { const m = shiftMonth(ds.slice(0, 7), 1); return `${m}-${String(Math.min(Number(ds.slice(8, 10)), daysIn(m))).padStart(2, "0")}`; };
  txForm.loanN.value = lp?.n || "";
  txForm.loanPay.value = lp ? String(lp.pay).replace(".", ",") : "";
  txForm.loanFirst.value = lp?.first || (tx?.date ? nextMonth(tx.date) : "");
  txForm.loanPaid.value = lp?.paid ?? "";
  txForm.loanPaid.dataset.auto = lp ? "" : "1";
  fillCategoryOptions(txForm.type.value, tx?.categoryId);
  catTouched = !!tx;
  txForm.amount.value = tx ? String(tx.amount).replace(".", ",") : "";
  txForm.currency.value = tx?.currency || "TRY";
  const defaultDate = inPeriod(todayStr(), state.month) ? todayStr() : periodRange(state.month).start;
  txForm.date.value = tx?.date || defaultDate;
  txForm.note.value = tx?.note || "";
  txForm.planned.checked = virtualCtx ? false : !!tx?.planned;
  $("#planned-field").hidden = !!virtualCtx;
  txForm.repeat.checked = false;
  txForm.endMonth.value = "";
  $("#repeat-field").hidden = !!tx;
  $("#end-month-field").hidden = true;
  const members = state.profile.members || [];
  $("#tx-member-field").hidden = members.length === 0;
  txForm.member.innerHTML = `<option value="">—</option>` +
    members.map((m) => `<option ${m === tx?.member ? "selected" : ""}>${esc(m)}</option>`).join("");
  const items = tx?.items || [];
  const splitInfo = tx?.splits?.length ? `<p class="small"><b>Kategorilere dağılım:</b> ${tx.splits.map((p) => { const k = catById(p.categoryId); return `${esc(k.icon || "")} ${esc(k.name)} ${esc(money(p.amount, tx.currency || "TRY"))}`; }).join(" · ")}<br><small class="muted">Kategoriyi değiştirirsen tamamı seçtiğin kategoriye geçer.</small></p>` : "";
  const matchInfo = tx?.match === "both" ? `<p class="small">🏦🧾 Banka ve fiş eşleşti${tx.bankNote ? `: ${esc(tx.bankNote)}` : ""}${tx.bankDate ? ` · ${esc(fmtDate(tx.bankDate))}` : ""}${tx.receiptDate && tx.receiptDate !== tx.date ? ` · fiş tarihi ${esc(fmtDate(tx.receiptDate))}` : ""}</p>`
    : tx?.source === "receipt" || (tx?.source === "manual" && cat.bankTwinOf(tx)) ? receiptTwinInfo(tx)
    : tx?.source === "import" ? `<p class="small muted">🏦 ${esc(tx.account || "Ekstre")}${tx.bankNote ? ` · ${esc(tx.bankNote)}` : ""}</p>` : "";
  // Transferin diğer hesaptaki karşılığı
  const twin = tx?.type === "transfer" && state.allTx.find((o) => o.id !== tx.id && o.type === "transfer" && Math.abs(o.amount - tx.amount) < 0.01
    && Math.abs((new Date(o.date) - new Date(tx.date)) / 86400000) <= 2 && (o.account || "") !== (tx.account || ""));
  const twinInfo = tx?.type === "transfer" ? `<p class="small">↔ Transfer: harcama ya da gelir sayılmaz.${twin ? ` Karşılığı: ${esc(twin.account || "diğer hesap")} · ${esc(twin.bankNote || twin.note || "")} · ${esc(fmtDate(twin.date))}` : ""}</p>` : "";
  $("#tx-items").innerHTML = twinInfo + matchInfo + splitInfo + (items.length ? `<b>Fiş kalemleri</b>${itemsTable(items)}` : "");
  $("#tx-items").hidden = !$("#tx-items").innerHTML;
  $("#tx-form").querySelector('[value="save"]').textContent = virtualCtx ? "Gerçekleşti olarak kaydet" : "Kaydet";
  dlg.showModal();
  if (!tx) setTimeout(() => txForm.amount.focus(), 50);
}

// ---------- Kredi ----------
function loanCalc() {
  const amount = parseAmount(txForm.amount.value), n = Number(txForm.loanN.value), pay = parseAmount(txForm.loanPay.value);
  const first = txForm.loanFirst.value;
  // Geçmişte başlamış kredide bugüne kadarki taksitler ödenmiş sayılır (kullanıcı değiştirebilir)
  if (first && n && txForm.loanPaid.dataset.auto) {
    let k = 0; for (let i = 0; i < n; i++) if (loanDate(first, i) < todayStr()) k++;
    txForm.loanPaid.value = k;
  }
  const total = n * pay;
  $("#loan-calc").innerHTML = n && pay > 0
    ? `Toplam geri ödeme <b>${esc(money(total, undefined, 0))}</b>${amount > 0 ? ` · faiz + masraf <b>${esc(money(Math.max(0, total - amount), undefined, 0))}</b> (%${Math.round(((total - amount) / amount) * 100)})` : ""}${first ? ` · son taksit ${esc(new Date(loanDate(first, n - 1) + "T12:00").toLocaleDateString("tr-TR", { month: "long", year: "numeric" }))}` : ""}`
    : "Bankanın ödeme planındaki taksit sayısını ve aylık taksidi yaz.";
}
const loanDate = (first, i) => { const m = shiftMonth(first.slice(0, 7), i); return `${m}-${String(Math.min(Number(first.slice(8, 10)), daysIn(m))).padStart(2, "0")}`; };
["loanN", "loanPay", "loanFirst", "amount"].forEach((n) => txForm[n].addEventListener("input", () => txForm.type.value === "loan" && loanCalc()));
txForm.loanPaid.addEventListener("input", () => { txForm.loanPaid.dataset.auto = ""; });

async function saveLoan(amount) {
  const n = Math.round(Number(txForm.loanN.value)), pay = parseAmount(txForm.loanPay.value), first = txForm.loanFirst.value;
  const paid = Math.min(n, Math.max(0, Math.round(Number(txForm.loanPaid.value) || 0)));
  if (!(n >= 1)) return ($("#tx-error").textContent = "Taksit sayısını yaz.");
  if (!(pay > 0)) return ($("#tx-error").textContent = "Aylık taksit tutarını yaz.");
  if (!first) return ($("#tx-error").textContent = "İlk taksit tarihini seç.");
  const uid = state.user.uid;
  const name = txForm.note.value.trim() || "Kredi";
  const data = { type: "loan", amount, currency: txForm.currency.value, categoryId: "loan", date: txForm.date.value, note: name,
    member: txForm.member.value, planned: false, loan: { n, pay, first, paid } };
  dlg.close();
  try {
    let id = state.editingId;
    if (id) await fb.updateTransaction(uid, id, { ...data, dir: fb.removeField(), splits: fb.removeField() });
    else id = (await fb.addTransaction(uid, { ...data, source: "manual" })).id;
    // Ödenmemiş eski plan silinir, yenisi kurulur; gerçekleşmiş (ekstreyle eşleşmiş) taksitlere dokunulmaz
    const existing = state.allTx.filter((t) => t.loanId === id);
    await Promise.all(existing.filter((t) => t.planned).map((t) => fb.deleteTransaction(uid, t.id)));
    const done = new Set(existing.filter((t) => !t.planned).map((t) => t.inst?.n));
    const catId = await createCategory("Kredi", "expense", "🏦");
    const list = [];
    for (let i = paid + 1; i <= n; i++) {
      if (done.has(i)) continue;
      list.push({ type: "expense", amount: pay, currency: data.currency, categoryId: catId, date: loanDate(first, i - 1),
        note: `${name} taksidi ${i}/${n}`.slice(0, 200), member: data.member, planned: true, source: "loan", loanId: id,
        inst: { n: i, of: n, m: "loan:" + id, a: pay } });
    }
    if (list.length) await fb.importTransactions(uid, list);
    toast(`Kredi kaydedildi: gelir sayılmadı, ${list.length} taksit sabit gider olarak plana eklendi`);
  } catch (err) { toast("Kaydedilemedi: " + (err.code || err.message)); }
}

function openVirtual(r, occ) {
  const day = String(Math.min(r.day, daysIn(occ))).padStart(2, "0");
  openTx({ type: r.type, amount: r.amount, currency: r.currency, categoryId: r.categoryId,
    date: `${occ}-${day}`, note: r.name, member: r.member }, { virtual: { r, occ } });
}

function itemsTable(items) {
  return `<table class="ledger"><tr><th>Ürün</th><th class="num">Miktar</th><th class="num">Birim</th><th class="num">Tutar</th></tr>${
    items.map((i) => `<tr><td class="desc">${esc(i.product || i.name)}<br><small class="muted">${i.categoryId ? esc(catById(i.categoryId).name) + " · " : ""}${esc(i.group || "")}${i.brand ? " · " + esc(i.brand) : ""}${i.product && i.product !== i.name ? " · " + esc(i.name) : ""}</small></td><td class="num">${i.qty ?? ""} ${esc(i.unit || "")}</td>
      <td class="num">${i.unitPrice != null ? num(i.unitPrice) : ""}</td><td class="num">${i.total != null ? num(i.total) : ""}</td></tr>`).join("")
  }</table>`;
}

$$('input[name="type"]', txForm).forEach((r) => r.addEventListener("change", () => fillCategoryOptions(txForm.type.value)));
txForm.work.addEventListener("change", () => fillCategoryOptions(txForm.type.value, state.allTx.find((t) => t.id === state.editingId)?.categoryId));
txForm.categoryId.addEventListener("change", async () => {
  catTouched = true;
  if (txForm.categoryId.value !== NEW_CAT) return (lastCat = txForm.categoryId.value);
  const id = await askNewCategory(txForm.type.value);
  fillCategoryOptions(txForm.type.value, id || lastCat);
});
// Açıklama yazılınca öğrenilmiş kurala ya da sözlüğe göre kategori otomatik seçilir
txForm.note.addEventListener("input", () => {
  if (catTouched) return;
  if (txForm.type.value === "transfer" || txForm.work.checked) return;
  const m = cat.merchantCategory(txForm.note.value, txForm.type.value);
  if (m.id === "transfer") { txForm.type.value = "transfer"; fillCategoryOptions("transfer"); }
  else if (m.id) txForm.categoryId.value = m.id;
});
txForm.repeat.addEventListener("change", () => ($("#end-month-field").hidden = !txForm.repeat.checked));
$("#add-btn").addEventListener("click", () => openTx());
$("#tx-cancel").addEventListener("click", () => dlg.close());

document.addEventListener("click", (e) => {
  const li = e.target.closest(".tx[data-id]");
  if (!li) return;
  const tx = state.allTx.find((t) => t.id === li.dataset.id);
  if (tx) openTx(tx);
});

txForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const amount = parseAmount(txForm.amount.value);
  if (!(amount > 0)) return ($("#tx-error").textContent = "Geçerli bir tutar gir.");
  if (txForm.type.value === "loan") return saveLoan(amount);
  if (!txForm.categoryId.value) return ($("#tx-error").textContent = "Kategori seç.");
  if (!txForm.date.value) return ($("#tx-error").textContent = "Tarih seç.");
  const uid = state.user.uid;
  const data = {
    type: txForm.type.value,
    amount,
    currency: txForm.currency.value,
    categoryId: txForm.categoryId.value,
    date: txForm.date.value,
    note: txForm.note.value.trim(),
    member: txForm.member.value,
    planned: txForm.planned.checked,
  };
  // İş avansı (gelir yönü) / iş harcaması (gider yönü): ayrı tür, hiçbir hesaba girmez
  if (txForm.work.checked && data.type !== "transfer") Object.assign(data, { dir: data.type === "income" ? "in" : "out", type: "work", categoryId: "work" });
  else if (state.editingId) data.dir = fb.removeField();
  let p;
  let similar = [];
  if (!state.editingId && !virtualCtx && txForm.repeat.checked && data.type !== "work") {
    const endMonth = txForm.endMonth.value || null;
    p = fb.addRecurring(uid, {
      name: data.note || catById(data.categoryId).name, type: data.type, amount, currency: data.currency,
      categoryId: data.categoryId, day: Number(data.date.slice(8, 10)), startMonth: data.date.slice(0, 7),
      endMonth, member: data.member, skips: [],
    });
    toast("Düzenli kayıt eklendi — Döküm'de görünür");
  } else if (virtualCtx) {
    p = fb.addTransaction(uid, { ...data, planned: false, recurringId: virtualCtx.r.id, occurrence: virtualCtx.occ, source: "manual" });
    toast("Gerçekleşti olarak kaydedildi");
  } else if (state.editingId) {
    const old = state.allTx.find((t) => t.id === state.editingId);
    // Kategori elle değişince fişin kategori bölünmesi kalkar ve işyeri yeni kategoriyi öğrenir
    if (old && (old.categoryId !== data.categoryId || old.type !== data.type)) {
      if (old.splits) data.splits = fb.removeField();
      // İş kayıtları işyerine bağlanmaz: aynı mağazadan kişisel alışveriş de yapılabilir
      if (data.type !== "work" && old.type !== "work" && old.type !== "loan") {
        cat.learnMerchant(old.store || old.bankNote || old.note, data.categoryId);
        similar = cat.similarTx(old, data.categoryId).map((t) => t.id);
      }
    }
    // Tutar değiştiyse kategori payları yeni tutara oranlanır
    else if (old?.splits?.length && Math.abs(old.amount - amount) >= 0.01) {
      const parts = old.splits.map((p) => ({ categoryId: p.categoryId, amount: Math.round((p.amount / old.amount) * amount * 100) / 100 }));
      parts[0].amount = Math.round((parts[0].amount + amount - parts.reduce((x, p) => x + p.amount, 0)) * 100) / 100;
      data.splits = parts;
    }
    p = fb.updateTransaction(uid, state.editingId, data);
    if (similar.length) {
      p = Promise.all([p, fb.setCategoryMany(uid, similar, data.categoryId, data.type !== old.type ? data.type : undefined)]);
      toast(`Güncellendi, aynı yerden ${similar.length} kayıt daha ${catById(data.categoryId).name} oldu`);
    } else toast("Güncellendi");
  } else {
    p = fb.addTransaction(uid, { ...data, source: "manual" });
    if (data.note && !data.planned && data.type !== "work") cat.learnMerchant(data.note, data.categoryId); // elle girilenden de öğren
    toast("Eklendi");
  }
  dlg.close();
  if (!inPeriod(data.date, state.month) && state.view !== "ledger") {
    state.month = periodOf(data.date);
    state.monthTouched = true;
    subscribeMonth();
  }
  p.catch((err) => toast("Kaydedilemedi: " + (err.code || err.message)));
});

$("#tx-delete").addEventListener("click", async () => {
  if (!state.editingId || !confirm("Bu işlem silinsin mi?")) return;
  const plans = state.allTx.filter((t) => t.loanId === state.editingId && t.planned);
  if (plans.length) plans.forEach((t) => fb.deleteTransaction(state.user.uid, t.id).catch(console.error)); // ödenmemiş taksit planı da gider
  fb.deleteTransaction(state.user.uid, state.editingId).catch((err) => toast("Silinemedi: " + err.code));
  dlg.close();
  toast("Silindi");
});
$("#tx-skip").addEventListener("click", () => {
  if (!virtualCtx) return;
  const { r, occ } = virtualCtx;
  fb.updateRecurring(state.user.uid, r.id, { skips: [...(r.skips || []), occ] });
  dlg.close();
  toast("Bu ay atlandı");
});
$("#tx-stop").addEventListener("click", () => {
  if (!virtualCtx) return;
  const { r, occ } = virtualCtx;
  if (!confirm(`"${r.name}" tekrarı ${occ} ayından itibaren durdurulsun mu?`)) return;
  const prev = shiftMonth(occ, -1);
  const p = prev < r.startMonth ? fb.deleteRecurring(state.user.uid, r.id) : fb.updateRecurring(state.user.uid, r.id, { endMonth: prev });
  p.catch((err) => toast("Hata: " + err.code));
  dlg.close();
});

// ---------- CSV dışa aktarma ----------
$("#export-btn").addEventListener("click", async () => {
  const all = await fb.getAllTransactions(state.user.uid);
  const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows = [["Tarih", "Tür", "Kategori", "Tutar", "Birim", "Durum", "Kişi", "Açıklama"].map(q).join(";")];
  all.forEach((t) => rows.push([t.date, t.type === "income" ? "Gelir" : t.type === "transfer" ? "Transfer" : t.type === "work" ? (t.dir === "in" ? "İş avansı" : "İş harcaması") : "Gider", catById(t.categoryId).name,
    String(t.amount).replace(".", ","), t.currency || "TRY", t.planned ? "Planlanan" : "Gerçekleşti", t.member, t.note].map(q).join(";")));
  const blob = new Blob(["﻿" + rows.join("\n")], { type: "text/csv;charset=utf-8" });
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `butce-${todayStr()}.csv` });
  a.click();
  URL.revokeObjectURL(a.href);
});

// ---------- PWA ----------
const helpers = { rootId: cat.rootId, buildEvents, txParts: cat.txParts, NEW_CAT, newCatOption, askNewCategory, $, $$, esc, toast, parseAmount, num, money, conv, catById, todayStr, itemsTable, periodRange, periodOf, periodLabel, inPeriod };
ins.init({ fb, state, helpers, cat });
helpers.comparable = ins.comparable;
helpers.dataStart = ins.dataStart;
helpers.reviewCount = (periods) => periods.reduce((a, p) => a + ins.reviewQueue(p).length, 0);
import("./import.js").then((m) => m.setup({ fb, state, helpers }));
let analysis = null;
import("./analysis.js").then((m) => { m.setup({ fb, state, helpers }); analysis = m; render(); });

let installPrompt = null;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  installPrompt = e;
  $("#install-card").hidden = false;
});
$("#install-btn").addEventListener("click", async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  $("#install-card").hidden = true;
});
if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("/sw.js").catch(console.error);
}
