import test from "node:test";
import assert from "node:assert/strict";
import { parseSize, unitInfo, analyzeKitchen } from "../public/js/kitchen.js";

test("boyut okunur: L, g, kg, 30'lu, 6x1,5 L", () => {
  assert.deepEqual(parseSize("Süt tam yağlı 1 L"), { kind: "L", size: 1 });
  assert.deepEqual(parseSize("Beyaz peynir 500 g"), { kind: "kg", size: 0.5 });
  assert.deepEqual(parseSize("Yumurta 30'lu"), { kind: "adet", size: 30 });
  assert.deepEqual(parseSize("Su 6x1,5 L"), { kind: "L", size: 9 });
  assert.equal(parseSize("Domates"), null);
});

test("birim fiyat: kg tartılı, paketli ve adet", () => {
  assert.equal(unitInfo({ product: "Domates", qty: 2, unit: "kg", total: 80 }).price, 40);
  const p = unitInfo({ product: "Beyaz peynir 500 g", qty: 2, total: 300 });
  assert.equal(p.kind, "kg"); assert.equal(p.price, 300);
  assert.equal(unitInfo({ product: "Ekmek", qty: 3, total: 45 }).price, 15);
  // farklı boyutlar aynı ürün anahtarında buluşur
  assert.equal(unitInfo({ product: "Süt 1 L", total: 40 }).key, unitInfo({ product: "Süt 500 ml", total: 25 }).key);
});

test("mutfak analizi: en ucuz yer, tasarruf, mağaza endeksi, enflasyon penceresi", () => {
  const it = (product, total, extra = {}) => ({ product, total, qty: 1, ...extra });
  const obs = [
    { date: "2026-11-02", store: "Migros", group: "Süt ürünleri", item: it("Süt 1 L", 50, { brand: "Sek" }) },
    { date: "2026-11-05", store: "A101", group: "Süt ürünleri", item: it("Süt 1 L", 40, { brand: "Pınar" }) },
    { date: "2026-11-10", store: "Migros", group: "Peynir-Kahvaltılık", item: it("Beyaz peynir 500 g", 200) },
    { date: "2026-11-12", store: "A101", group: "Peynir-Kahvaltılık", item: it("Beyaz peynir 1 kg", 360) },
    { date: "2026-11-12", store: "A101", group: "Temizlik", item: it("Deterjan", 300) },
    { date: "2026-03-01", store: "Şok", group: "Süt ürünleri", item: it("Süt 1 L", 20) }, // eski fiyat: kıyasa girmez
  ];
  const r = analyzeKitchen(obs, "2026-11-01", "2026-11-30");
  assert.equal(r.products.length, 2, "temizlik mutfak değil");
  const sut = r.products.find((p) => /Süt/.test(p.name));
  assert.equal(sut.best.store, "A101");
  assert.equal(sut.best.price, 40);
  assert.equal(Math.round(sut.saving), 10);
  const peynir = r.products.find((p) => /peynir/i.test(p.name));
  assert.equal(peynir.kind, "kg");
  assert.equal(Math.round(peynir.saving), 20); // 400 ₺/kg yerine 360 ₺/kg, 0,5 kg
  assert.equal(r.storeIndex[0].store, "A101");
  assert.equal(Math.round(r.saving), 30);
});

test("mağaza endeksi eski (enflasyon öncesi) fiyatı kullanmaz", () => {
  const it = (total) => ({ product: "Süt 1 L", total, qty: 1 });
  const obs = [
    { date: "2026-11-02", store: "Migros", group: "Süt ürünleri", item: it(50) },
    { date: "2026-11-05", store: "A101", group: "Süt ürünleri", item: it(40) },
    { date: "2026-11-06", store: "Migros", group: "Süt ürünleri", item: it(50) },
    { date: "2026-11-07", store: "A101", group: "Süt ürünleri", item: it(40) },
    { date: "2026-02-01", store: "Şok", group: "Süt ürünleri", item: it(20) },
  ];
  const r = analyzeKitchen(obs, "2026-11-01", "2026-11-30");
  assert.equal(r.storeIndex.length, 0, "tek ürünle mağaza sıralaması yapılmaz");
  assert.equal(r.products[0].stores, 2);
});
