// Otomatik kategorileme ve fiş ↔ ekstre eşleştirme mantığı (Firebase gerektirmez)
import { test } from "node:test";
import assert from "node:assert/strict";
import * as text from "../public/js/text.js";
import * as cat from "../public/js/categorize.js";

const cats = [
  { id: "market", name: "Market", type: "expense" }, { id: "temiz", name: "Temizlik", type: "expense" },
  { id: "ulasim", name: "Ulaşım", type: "expense" }, { id: "yeme", name: "Yeme-İçme", type: "expense" },
  { id: "diger", name: "Diğer", type: "expense" }, { id: "maas", name: "Maaş", type: "income" },
];
const state = { categories: cats, allTx: [], merchantRules: {}, productRules: {} };
cat.init({ fb: text, state });

test("işyeri anahtarı şube, şehir ve POS kodlarını atar", () => {
  assert.equal(text.merchantKey("MIGROS 4512 KADIKOY ISTANBUL TR"), "migros");
  assert.equal(text.merchantKey("Migros Ataşehir"), "migros");
  assert.equal(text.merchantKey("A101 YENI MAGAZACILIK"), "a101");
  assert.equal(text.merchantKey("AYSE KUAFOR 12 BEYOGLU"), "ayse kuafor");
  assert.equal(text.productKey("Süt Tam Yağlı 1 LT"), "sut tam yagli");
});

test("öğrenilmiş kural sözlükten önce gelir, en çok onaylanan kazanır", () => {
  state.merchantRules = { migros: { categoryId: "yeme", count: 1 } };
  assert.deepEqual(cat.merchantCategory("MIGROS 4512 KADIKOY", "expense"), { id: "yeme", src: "öğrenildi" });
  state.merchantRules = {};
  assert.deepEqual(cat.merchantCategory("MIGROS 4512 KADIKOY", "expense"), { id: "market", src: "sözlük" });
  state.merchantRules = { "ayse kuafor": { categoryId: "diger", count: 1 }, "ayse terzi": { categoryId: "yeme", count: 5 } };
  assert.equal(cat.ruleCategory("AYSE CICEKCI", "expense"), "yeme");
  assert.deepEqual(cat.merchantCategory("BILINMEYEN YER", "expense"), { id: null, src: null });
});

test("fiş kalemleri kategori alt tutarlarına bölünür, toplam fişe eşit", () => {
  state.productRules = { "camasir deterjani": { categoryId: "temiz", count: 2 } };
  const items = [
    { name: "SUT", product: "Süt tam yağlı 1 L", group: "Süt ürünleri", total: 40 },
    { name: "DETERJAN", product: "Çamaşır deterjanı 4 kg", group: "Temizlik", total: 200 },
    { name: "EKMEK", product: "Ekmek", group: "Fırın", total: 15, category: "Market" },
  ];
  items.forEach((i) => (i.categoryId = cat.itemCategory(i, "market").id));
  assert.deepEqual(items.map((i) => i.categoryId), ["market", "temiz", "market"]);
  const r = cat.buildSplits(items, 250); // 5 TL indirim: paylar fiş toplamına oranlanır
  assert.equal(r.categoryId, "temiz");
  assert.equal(r.splits.length, 2);
  assert.equal(Math.round(r.splits.reduce((a, p) => a + p.amount, 0) * 100) / 100, 250);
  assert.deepEqual(cat.txParts({ categoryId: "temiz", amount: 250, splits: r.splits }), r.splits);
  assert.deepEqual(cat.txParts({ categoryId: "market", amount: 10 }), [{ categoryId: "market", amount: 10 }]);
  assert.equal(cat.buildSplits([items[0]], 40).splits, null); // tek kategori bölünmez
});

test("ekstre satırı fişle eşleşir: aynı tutar, en fazla 3 gün, isim benzerliği", () => {
  state.allTx = [
    { id: "f1", type: "expense", amount: 245.5, date: "2026-12-10", source: "receipt", store: "Migros", categoryId: "market" },
    { id: "f2", type: "expense", amount: 245.5, date: "2026-12-11", source: "receipt", store: "BİM", categoryId: "market" },
    { id: "f3", type: "expense", amount: 99, date: "2026-12-01", source: "receipt", store: "Shell" },
    { id: "f4", type: "expense", amount: 60, date: "2026-12-10", source: "receipt", store: "Simit Sarayı", match: "both" },
  ];
  const m = cat.findReceiptFor({ type: "expense", amount: 245.5, date: "2026-12-11", note: "MIGROS 4512 KADIKOY" });
  assert.equal(m.tx.id, "f1"); // tarih bir gün uzak ama isim tutuyor
  assert.equal(m.ambiguous, false);
  assert.equal(cat.findReceiptFor({ type: "expense", amount: 99, date: "2026-12-06", note: "SHELL" }), null); // 5 gün
  assert.equal(cat.findReceiptFor({ type: "expense", amount: 60, date: "2026-12-10", note: "SIMIT" }), null); // zaten eşleşmiş
  assert.equal(cat.findReceiptFor({ type: "expense", amount: 245.5, date: "2026-12-11", note: "X" }, new Set(["f1"])).tx.id, "f2");
});

test("fiş, daha önce içe aktarılmış banka hareketini bulur", () => {
  state.allTx = [
    { id: "b1", type: "expense", amount: 122.5, date: "2026-12-11", source: "import", note: "BIM MAGAZALAR 2231", bankNote: "BIM MAGAZALAR 2231" },
    { id: "b2", type: "expense", amount: 122.5, date: "2026-12-12", source: "import", note: "OPET" },
  ];
  assert.equal(cat.findBankFor({ total: 122.5, date: "2026-12-10", store: "BİM" }).tx.id, "b1");
  assert.equal(cat.findBankFor({ total: 50, date: "2026-12-10", store: "BİM" }), null);
});

test("kategori değişince aynı işyerinin diğer kayıtları bulunur", () => {
  state.allTx = [
    { id: "a", type: "expense", amount: 10, date: "2026-12-01", note: "MIGROS 4512 KADIKOY", categoryId: "diger" },
    { id: "b", type: "expense", amount: 20, date: "2026-12-03", note: "MIGROS 0099 ATASEHIR", categoryId: "diger" },
    { id: "c", type: "expense", amount: 30, date: "2026-12-04", store: "Migros", note: "Migros fişi", categoryId: "diger", splits: [{ categoryId: "market", amount: 30 }] },
    { id: "d", type: "expense", amount: 40, date: "2026-12-05", note: "SHELL", categoryId: "diger" },
    { id: "e", type: "expense", amount: 50, date: "2026-12-06", note: "MIGROS", categoryId: "market" },
  ];
  assert.deepEqual(cat.similarTx(state.allTx[0], "market").map((t) => t.id), ["b"]);
});
