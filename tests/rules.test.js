// Güvenlik kuralları testleri: kullanıcılar birbirinin verisine erişemez.
import { test, before, after, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, collection, getDocs, deleteDoc } from "firebase/firestore";

let env;
const tx = { type: "expense", amount: 125.5, categoryId: "c1", date: "2026-12-01", note: "Market", member: "Eşim" };

before(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-my-budget",
    firestore: { rules: readFileSync("firestore.rules", "utf8") },
  });
});
after(() => env.cleanup());
beforeEach(() => env.clearFirestore());

const as = (uid) => env.authenticatedContext(uid).firestore();

test("kullanıcı kendi işlemini yazıp okuyabilir", async () => {
  const db = as("ali");
  await assertSucceeds(setDoc(doc(db, "users/ali/transactions/t1"), tx));
  await assertSucceeds(getDoc(doc(db, "users/ali/transactions/t1")));
  await assertSucceeds(getDocs(collection(db, "users/ali/transactions")));
  await assertSucceeds(deleteDoc(doc(db, "users/ali/transactions/t1")));
});

test("kullanıcı başkasının verisini okuyamaz / yazamaz", async () => {
  await assertSucceeds(setDoc(doc(as("ali"), "users/ali/transactions/t1"), tx));
  const veli = as("veli");
  await assertFails(getDoc(doc(veli, "users/ali/transactions/t1")));
  await assertFails(getDocs(collection(veli, "users/ali/transactions")));
  await assertFails(setDoc(doc(veli, "users/ali/transactions/t2"), tx));
  await assertFails(deleteDoc(doc(veli, "users/ali/transactions/t1")));
  await assertFails(getDoc(doc(veli, "users/ali")));
});

test("giriş yapmamış kullanıcı hiçbir şeye erişemez", async () => {
  const anon = env.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(anon, "users/ali/transactions/t1")));
  await assertFails(setDoc(doc(anon, "users/ali/transactions/t1"), tx));
});

test("geçersiz işlem verisi reddedilir", async () => {
  const db = as("ali");
  await assertFails(setDoc(doc(db, "users/ali/transactions/a"), { ...tx, amount: -5 }));
  await assertFails(setDoc(doc(db, "users/ali/transactions/b"), { ...tx, type: "hack" }));
  await assertFails(setDoc(doc(db, "users/ali/transactions/c"), { ...tx, date: "dün" }));
  await assertFails(setDoc(doc(db, "users/ali/transactions/d"), { ...tx, extra: 1 }));
  await assertFails(setDoc(doc(db, "users/ali/transactions/e"), { ...tx, note: "x".repeat(201) }));
});

test("kategori ve profil kuralları", async () => {
  const db = as("ali");
  await assertSucceeds(setDoc(doc(db, "users/ali/categories/c1"), { name: "Market", type: "expense", icon: "🛒", color: "#22c55e", budget: 5000, order: 0 }));
  await assertFails(setDoc(doc(db, "users/ali/categories/c2"), { name: "", type: "expense" }));
  await assertSucceeds(setDoc(doc(db, "users/ali"), { currency: "TRY", members: ["Eşim"] }));
  await assertFails(setDoc(doc(db, "users/ali"), { isAdmin: true }));
});

test("kök dizinde başka koleksiyon yok", async () => {
  await assertFails(setDoc(doc(as("ali"), "public/x"), { a: 1 }));
});

test("planlı, dövizli ve fişli işlemler + düzenli ödemeler", async () => {
  const db = as("ali");
  await assertSucceeds(setDoc(doc(db, "users/ali/transactions/p1"), { ...tx, currency: "USD", planned: true, source: "receipt",
    store: "Migros", items: [{ name: "Süt", qty: 1, price: 45 }] }));
  await assertSucceeds(setDoc(doc(db, "users/ali/transactions/p2"), { ...tx, recurringId: "r1", occurrence: "2026-12" }));
  await assertFails(setDoc(doc(db, "users/ali/transactions/p3"), { ...tx, occurrence: "12/2026" }));
  const r = { name: "Maaş", type: "income", amount: 80000, currency: "TRY", categoryId: "c9", day: 15, startMonth: "2026-12", endMonth: null, skips: [] };
  await assertSucceeds(setDoc(doc(db, "users/ali/recurring/r1"), r));
  await assertFails(setDoc(doc(db, "users/ali/recurring/r2"), { ...r, day: 40 }));
  await assertFails(getDoc(doc(as("veli"), "users/ali/recurring/r1")));
  await assertSucceeds(setDoc(doc(db, "users/ali"), { rates: { USD: 42.5 }, balanceCurrency: "USD", openingBalance: 5000, openingDate: "2026-12-01" }));
});

test("işyeri kategori kuralları yalnızca sahibine açık", async () => {
  await assertSucceeds(setDoc(doc(as("ali"), "users/ali/merchantRules/migros kadikoy"), { categoryId: "c1", name: "MIGROS KADIKOY" }));
  await assertFails(setDoc(doc(as("ali"), "users/ali/merchantRules/x"), { categoryId: "c1", hack: true }));
  await assertFails(getDoc(doc(as("veli"), "users/ali/merchantRules/migros kadikoy")));
});

test("ay başlangıç günü 1-28 arası olmalı", async () => {
  const db = as("ali");
  await assertSucceeds(setDoc(doc(db, "users/ali"), { periodStartDay: 15 }));
  await assertFails(setDoc(doc(db, "users/ali"), { periodStartDay: 31 }));
  await assertFails(setDoc(doc(db, "users/ali"), { periodStartDay: "15" }));
});

test("fiş-ekstre eşleşmesi, bölünmüş tutarlar ve öğrenme sayacı", async () => {
  const db = as("ali");
  await assertSucceeds(setDoc(doc(db, "users/ali/transactions/m1"), { ...tx, source: "receipt", match: "both",
    bankNote: "MIGROS 4512 KADIKOY", bankDate: "2026-12-02",
    splits: [{ categoryId: "c1", amount: 100 }, { categoryId: "c2", amount: 25.5 }] }));
  await assertFails(setDoc(doc(db, "users/ali/transactions/m2"), { ...tx, match: "belki" }));
  await assertFails(setDoc(doc(db, "users/ali/transactions/m3"), { ...tx, bankDate: "2 Aralık" }));
  await assertSucceeds(setDoc(doc(db, "users/ali/merchantRules/migros"), { categoryId: "c1", name: "MIGROS", count: 3 }));
  await assertFails(setDoc(doc(db, "users/ali/merchantRules/x"), { categoryId: "c1", count: -1 }));
  await assertSucceeds(setDoc(doc(db, "users/ali/productRules/sut tam yagli 1 l"), { categoryId: "c1", name: "Süt tam yağlı 1 L", count: 1 }));
  await assertFails(setDoc(doc(db, "users/ali/productRules/x"), { categoryId: "c1", hack: true }));
  await assertFails(getDoc(doc(as("veli"), "users/ali/productRules/sut tam yagli 1 l")));
});
