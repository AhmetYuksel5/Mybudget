// Uçtan uca şifreleme ("kasa").
// - Kullanıcının kasa şifresinden PBKDF2 ile bir anahtar türetilir; şifre hiçbir zaman sunucuya gitmez.
// - Asıl veri anahtarı rastgele üretilir ve bu türetilmiş anahtarla (ve ayrıca kurtarma koduyla) kilitlenip saklanır.
// - Tüm kayıtlar cihazda AES-256-GCM ile şifrelenir; Firestore'da yalnızca şifreli metin durur.
// - Uygulama sahibi dahil hiç kimse şifre veya kurtarma kodu olmadan içerikleri okuyamaz.

const te = new TextEncoder();
const td = new TextDecoder();
const PW_ITER = 600_000; // OWASP 2023+ önerisi (PBKDF2-HMAC-SHA256)
const RC_ITER = 200_000; // kurtarma kodu zaten yüksek entropili

let dataKey = null; // AES-GCM, dışa aktarılamaz
let macKey = null; // HMAC-SHA256, belge kimliklerini gizlemek için

const b64 = (u8) => {
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
};
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));

export const isUnlocked = () => !!dataKey;

async function deriveKek(secret, salt, iterations) {
  const base = await crypto.subtle.importKey("raw", te.encode(secret.normalize("NFKC")), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, base,
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

async function wrap(raw, kek) {
  const iv = rand(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, kek, raw));
  return `${b64(iv)}.${b64(ct)}`;
}

async function unwrap(str, kek) {
  const [iv, ct] = str.split(".").map(unb64);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, kek, ct));
}

async function useRaw(raw) {
  dataKey = await crypto.subtle.importKey("raw", raw.slice(0, 32), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  macKey = await crypto.subtle.importKey("raw", raw.slice(32, 64), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  raw.fill(0);
}

// Kurtarma kodu: 20 rastgele bayt → 32 karakter, 4'lü gruplar (karışan harfler yok)
const ALPH = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function newRecoveryCode() {
  const bytes = rand(20);
  let bits = 0, val = 0, out = "";
  for (const b of bytes) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) { out += ALPH[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  return out.match(/.{4}/g).join("-");
}
export const normalizeCode = (c) => String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Yeni kasa oluşturur. Dönen meta Firestore'a (şifresiz) yazılır; code kullanıcıya bir kez gösterilir. */
export async function createVault(password) {
  const raw = rand(64);
  const salt = rand(16), rsalt = rand(16);
  const code = newRecoveryCode();
  const meta = {
    v: 1, kdf: "PBKDF2-SHA256", cipher: "AES-256-GCM",
    salt: b64(salt), iter: PW_ITER, pw: await wrap(raw, await deriveKek(password, salt, PW_ITER)),
    rsalt: b64(rsalt), riter: RC_ITER, rc: await wrap(raw, await deriveKek(normalizeCode(code), rsalt, RC_ITER)),
    createdAt: Date.now(),
  };
  await useRaw(raw);
  return { meta, code };
}

/** Kasa şifresiyle açar. Yanlış şifrede hata fırlatır. */
export async function unlock(meta, password) {
  let raw;
  try {
    raw = await unwrap(meta.pw, await deriveKek(password, unb64(meta.salt), meta.iter));
  } catch {
    throw Object.assign(new Error("Kasa şifresi yanlış."), { code: "vault/wrong-password" });
  }
  await useRaw(raw);
}

/** Kurtarma koduyla açar ve yeni şifre belirler. Yeni meta döner (kaydedilmeli). */
export async function recover(meta, code, newPassword) {
  let raw;
  try {
    raw = await unwrap(meta.rc, await deriveKek(normalizeCode(code), unb64(meta.rsalt), meta.riter));
  } catch {
    throw Object.assign(new Error("Kurtarma kodu yanlış."), { code: "vault/wrong-code" });
  }
  const salt = rand(16);
  const next = { ...meta, salt: b64(salt), iter: PW_ITER, pw: await wrap(raw, await deriveKek(newPassword, salt, PW_ITER)), updatedAt: Date.now() };
  await useRaw(raw);
  return next;
}

/** Şifre değiştirir (mevcut şifre gerekir). Yeni meta döner. */
export async function changePassword(meta, oldPassword, newPassword) {
  let raw;
  try {
    raw = await unwrap(meta.pw, await deriveKek(oldPassword, unb64(meta.salt), meta.iter));
  } catch {
    throw Object.assign(new Error("Mevcut kasa şifresi yanlış."), { code: "vault/wrong-password" });
  }
  const salt = rand(16);
  const next = { ...meta, salt: b64(salt), iter: PW_ITER, pw: await wrap(raw, await deriveKek(newPassword, salt, PW_ITER)), updatedAt: Date.now() };
  raw.fill(0);
  return next;
}

/** Düz nesneyi şifreler → Firestore'a yazılacak { enc, v } */
export async function seal(obj) {
  if (!dataKey) throw Object.assign(new Error("Kasa kilitli."), { code: "vault/locked" });
  const iv = rand(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, dataKey, te.encode(JSON.stringify(obj))));
  return { enc: `${b64(iv)}.${b64(ct)}`, v: 1 };
}

const memo = new Map(); // aynı şifreli metni tekrar tekrar çözmemek için
/** Firestore belgesini çözer. Şifresiz (eski) belgeyi olduğu gibi döndürür. */
export async function open(data) {
  if (!data || typeof data.enc !== "string") return data || {};
  if (memo.has(data.enc)) return structuredClone(memo.get(data.enc));
  if (!dataKey) throw Object.assign(new Error("Kasa kilitli."), { code: "vault/locked" });
  const [iv, ct] = data.enc.split(".").map(unb64);
  const obj = JSON.parse(td.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, dataKey, ct)));
  if (memo.size > 20000) memo.clear();
  memo.set(data.enc, obj);
  return structuredClone(obj);
}

/** Metinden tahmin edilemeyen sabit belge kimliği (ör. işyeri adı sunucuda görünmesin) */
export async function blindId(text) {
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", macKey, te.encode(String(text))));
  return [...sig.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------- "Bu cihazda hatırla": dışa aktarılamaz anahtarlar IndexedDB'de ----------
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open("mybudget-vault", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("keys");
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idbDo(mode, fn) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction("keys", mode);
    const req = fn(tx.objectStore("keys"));
    tx.oncomplete = () => { db.close(); res(req?.result); };
    tx.onerror = () => { db.close(); rej(tx.error); };
  });
}
export const remember = (uid) => idbDo("readwrite", (s) => s.put({ dataKey, macKey }, uid)).catch(() => {});
export async function restore(uid) {
  try {
    const k = await idbDo("readonly", (s) => s.get(uid));
    if (k?.dataKey && k?.macKey) { dataKey = k.dataKey; macKey = k.macKey; return true; }
  } catch {}
  return false;
}
export async function lock(uid) {
  dataKey = null; macKey = null; memo.clear();
  if (uid) await idbDo("readwrite", (s) => s.delete(uid)).catch(() => {});
}
