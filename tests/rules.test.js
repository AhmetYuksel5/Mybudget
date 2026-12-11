// Güvenlik kuralları testleri: veriler yalnızca sahibine açık ve sunucuda yalnızca şifreli durur.
import { test, before, after, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, updateDoc, collection, getDocs, deleteDoc } from "firebase/firestore";

let env;
// Şifreli belge örneği (içeriği sunucu için anlamsız)
const sealed = { enc: "AAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB", v: 1 };
const vault = { v: 1, salt: "c2FsdA==", iter: 600000, pw: "aXY=.Y3Q=", rsalt: "cnNhbHQ=", riter: 200000, rc: "aXY=.Y3Q=" };
const plainTx = { type: "expense", amount: 125.5, categoryId: "c1", date: "2026-12-01", note: "Market" };

before(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-my-budget",
    firestore: { rules: readFileSync("firestore.rules", "utf8") },
  });
});
after(() => env.cleanup());
beforeEach(() => env.clearFirestore());

const as = (uid) => env.authenticatedContext(uid).firestore();
const COLS = ["transactions", "recurring", "categories", "merchantRules", "productRules"];

test("kullanıcı kendi şifreli kayıtlarını yazıp okuyabilir", async () => {
  const db = as("ali");
  for (const c of COLS) {
    await assertSucceeds(setDoc(doc(db, `users/ali/${c}/x1`), sealed));
    await assertSucceeds(getDoc(doc(db, `users/ali/${c}/x1`)));
    await assertSucceeds(getDocs(collection(db, `users/ali/${c}`)));
    await assertSucceeds(deleteDoc(doc(db, `users/ali/${c}/x1`)));
  }
});

test("kullanıcı başkasının verisini okuyamaz / yazamaz / silemez", async () => {
  await assertSucceeds(setDoc(doc(as("ali"), "users/ali"), { vault, ...sealed }));
  await assertSucceeds(setDoc(doc(as("ali"), "users/ali/transactions/t1"), sealed));
  const veli = as("veli");
  await assertFails(getDoc(doc(veli, "users/ali")));
  await assertFails(getDoc(doc(veli, "users/ali/transactions/t1")));
  await assertFails(getDocs(collection(veli, "users/ali/transactions")));
  await assertFails(setDoc(doc(veli, "users/ali/transactions/t2"), sealed));
  await assertFails(deleteDoc(doc(veli, "users/ali/transactions/t1")));
  await assertFails(updateDoc(doc(veli, "users/ali"), { "vault.pw": "x" }));
});

test("giriş yapmamış kullanıcı hiçbir şeye erişemez", async () => {
  const anon = env.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(anon, "users/ali")));
  await assertFails(getDoc(doc(anon, "users/ali/transactions/t1")));
  await assertFails(setDoc(doc(anon, "users/ali/transactions/t1"), sealed));
});

test("düz metin (şifresiz) veri kabul edilmez", async () => {
  const db = as("ali");
  await assertFails(setDoc(doc(db, "users/ali/transactions/a"), plainTx));
  await assertFails(setDoc(doc(db, "users/ali/transactions/b"), { ...sealed, amount: 125 }));
  await assertFails(setDoc(doc(db, "users/ali/transactions/c"), { enc: 5, v: 1 }));
  await assertFails(setDoc(doc(db, "users/ali/transactions/d"), { enc: sealed.enc }));
  await assertFails(setDoc(doc(db, "users/ali/categories/e"), { name: "Market", type: "expense" }));
  await assertFails(setDoc(doc(db, "users/ali/merchantRules/migros"), { categoryId: "c1", name: "MIGROS" }));
});

test("profil: kasa bilgisi + şifreli ayarlar; düz ayar yazılamaz", async () => {
  const db = as("ali");
  await assertSucceeds(setDoc(doc(db, "users/ali"), { vault, ...sealed }));
  await assertSucceeds(updateDoc(doc(db, "users/ali"), { "vault.migrated": true }));
  await assertSucceeds(setDoc(doc(db, "users/ali"), sealed, { merge: true }));
  await assertFails(setDoc(doc(db, "users/ali"), { vault, currency: "TRY" }));
  await assertFails(setDoc(doc(db, "users/ali"), sealed)); // kasa bilgisi olmadan
  await assertFails(setDoc(doc(db, "users/ali"), { vault: { ...vault, iter: 1000 }, ...sealed })); // zayıf şifre türetme
});

test("bilinmeyen koleksiyonlar ve kök dizin kapalı", async () => {
  await assertFails(setDoc(doc(as("ali"), "users/ali/notes/x"), sealed));
  await assertFails(setDoc(doc(as("ali"), "public/x"), sealed));
});
