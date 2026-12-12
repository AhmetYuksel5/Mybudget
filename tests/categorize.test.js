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

test("kart borcu ödemesi ve hesaplar arası para transfer, nakit çekim gider sayılır", () => {
  assert.equal(cat.isTransferText("ATM NAKIT CEKIM"), false);
  assert.equal(cat.isCashText("ATM NAKIT CEKIM 1234 BEYOGLU"), true);
  assert.equal(cat.isCashText("MIGROS"), false);
  for (const t of ["KREDI KARTI ODEMESI 5528****1234", "Kredi Kartı Borç Ödeme", "ODEMENIZ ICIN TESEKKUR EDERIZ", "HESAPLAR ARASI VIRMAN"])
    assert.equal(cat.isTransferText(t), true, t);
  for (const t of ["MIGROS 4512 KADIKOY", "NETFLIX.COM", "SHELL OTOMATIK"]) assert.equal(cat.isTransferText(t), false, t);
  state.merchantRules = { "ahmet yuksel": { categoryId: "transfer", count: 2 } };
  assert.equal(cat.ruleCategory("AHMET YUKSEL FAST", "expense"), "transfer");
});

test("başka hesaptaki ters hareket transferin karşılığı olarak bulunur", () => {
  state.allTx = [
    { id: "k1", type: "income", amount: 15000, date: "2026-12-05", source: "import", account: "Bonus kart", note: "ODEME - TESEKKURLER" },
    { id: "k2", type: "income", amount: 15000, date: "2026-12-05", source: "import", account: "Garanti hesap", note: "MAAS" },
  ];
  const row = { type: "expense", amount: 15000, date: "2026-12-05", note: "KK BORC ODEME" };
  assert.equal(cat.findTransferPair(row, "Garanti hesap").tx.id, "k1");
  assert.equal(cat.findTransferPair({ ...row, amount: 999 }, "Garanti hesap"), null);
});

test("banka hareketi düzenli ödemenin bu ayki tekrarını ya da planlı kaydı gerçekleştirir", () => {
  state.recurring = [{ id: "r1", name: "Maaş", type: "income", amount: 30000, currency: "TRY", categoryId: "maas", day: 15, startMonth: "2026-12", endMonth: null, skips: [] }];
  state.allTx = [{ id: "p1", type: "expense", amount: 1200, date: "2026-12-20", planned: true, categoryId: "diger", note: "Elektrik" }];
  const m = cat.findPlannedFor({ type: "income", amount: 30000, date: "2026-12-14" });
  assert.equal(m.recurring.id, "r1"); assert.equal(m.occurrence, "2026-12");
  assert.equal(cat.findPlannedFor({ type: "income", amount: 30000, date: "2026-12-28" }), null); // 13 gün uzak
  state.allTx.push({ id: "x", recurringId: "r1", occurrence: "2026-12", type: "income", amount: 30000, date: "2026-12-15" });
  assert.equal(cat.findPlannedFor({ type: "income", amount: 30000, date: "2026-12-14" }), null); // bu ay zaten gerçekleşmiş
  assert.equal(cat.findPlannedFor({ type: "expense", amount: 1215, date: "2026-12-19" }).planned.id, "p1"); // %2 içinde
});

test("banka hesabı + kart ekstresi birlikte yüklenince birleşir", () => {
  state.merchantRules = {}; state.recurring = [];
  state.allTx = [{ id: "f9", type: "expense", amount: 245.5, date: "2026-12-10", source: "receipt", store: "Migros", categoryId: "market" }];
  const bank = [
    { date: "2026-12-01", amount: 30000, type: "income", note: "MAAS ODEMESI YESIL TESIS" },
    { date: "2026-12-05", amount: 15000, type: "expense", note: "KREDI KARTI ODEMESI 5528****1234" },
    { date: "2026-12-06", amount: 2000, type: "expense", note: "ATM NAKIT CEKIM 1234 BEYOGLU" },
    { date: "2026-12-08", amount: 5000, type: "expense", note: "FAST GIDEN - AHMET YUKSEL" },
    { date: "2026-12-11", amount: 245.5, type: "expense", note: "MIGROS TICARET A.S. 4512 KADIKOY" },
  ].map((r) => ({ ...r, account: "Garanti hesap", file: "hesap.xlsx" }));
  const card = [
    { date: "2026-12-05", amount: 15000, type: "income", note: "ODEMENIZ ICIN TESEKKUR EDERIZ" },
    { date: "2026-12-07", amount: 180, type: "expense", note: "IYZICO/TRENDYOL.COM ISTANBUL" },
    { date: "2026-12-08", amount: 5000, type: "income", note: "FAST GELEN AHMET YUKSEL" }, // kendi hesabından karta
  ].map((r) => ({ ...r, account: "Bonus kart *1234", file: "kart.pdf" }));
  const rows = cat.classifyRows([...bank, ...card]);
  const by = (n) => rows.find((r) => r.note.startsWith(n));
  assert.equal(by("KREDI KARTI").transfer, true);
  assert.equal(by("ODEMENIZ").transfer, true);
  assert.equal(by("ATM").transfer, false); // nakit çekim: "Nakit" gideri
  assert.equal(by("ATM").cash, true);
  assert.equal(by("FAST GIDEN").transfer, true); // karşılığı karttaki FAST GELEN
  assert.equal(by("FAST GELEN").transfer, true);
  assert.equal(by("MIGROS").match.id, "f9"); // fişle tek kayıt
  assert.equal(by("IYZICO").transfer, false);
  assert.equal(by("MAAS").transfer, false);
  assert.equal(rows.filter((r) => r.dup).length, 0);
});

test("aynı hesabın çakışan iki ekstresi ve özet satırları", () => {
  state.allTx = [];
  const a = { date: "2026-11-30", amount: 99, type: "expense", note: "NETFLIX.COM", account: "Bonus kart", file: "kasim.pdf" };
  const rows = cat.classifyRows([a, { ...a, file: "aralik.pdf" }, { ...a, account: "Axess kart", file: "axess.pdf" }]);
  assert.deepEqual(rows.map((r) => r.dup), [false, true, false]);
  assert.equal(cat.isSummaryRow("ÖNCEKİ DÖNEM BORCU"), true);
  assert.equal(cat.isSummaryRow("DEVIR BAKIYE"), true);
  assert.equal(cat.isSummaryRow("Asgari Ödeme Tutarı"), true);
  assert.equal(cat.isSummaryRow("MIGROS KADIKOY"), false);
});

test("hesap adı dosya adından ve başlıktan tahmin edilir", () => {
  assert.equal(cat.guessAccount("Garanti_Bonus_Ekstre_Aralik.pdf"), "Garanti kart");
  assert.equal(cat.guessAccount("hesap_hareketleri.xlsx", "T. IS BANKASI VADESIZ HESAP IBAN TR12"), "İş Bankası hesap");
  assert.equal(cat.guessAccount("ekstre.pdf", "Yapı Kredi", "kredi kartı **** 4417"), "Yapı Kredi kart *4417");
  assert.equal(cat.guessAccount("dosya.xlsx", "Tarih Açıklama Tutar"), "");
});

test("şirket adları kısaltılır", () => {
  assert.equal(text.shortName("MIGROS TICARET A.S. 4512 KADIKOY ISTANBUL TR"), "Migros");
  assert.equal(text.shortName("IYZICO/TRENDYOL.COM ISTANBUL TR"), "Trendyol");
  assert.equal(text.shortName("ABC GIDA SAN. VE TIC. LTD. STI."), "Abc Gida");
  assert.equal(text.shortName("GOOGLE *YouTube Premium"), "YouTube");
  assert.equal(text.shortName("KREDI KARTI ODEMESI 5528****1234"), "Kredi Karti Odemesi");
});

test("iş harcaması fişi bankayla eşleşir, iş kayıtları tekrar kontrolünde yönüyle sayılır", () => {
  state.allTx = [
    { id: "w1", type: "work", dir: "out", amount: 850, date: "2026-12-15", source: "receipt", store: "Koçtaş", categoryId: "work" },
    { id: "w2", type: "work", dir: "in", amount: 10000, date: "2026-12-14", source: "import", account: "Garanti hesap", note: "IS AVANSI" },
  ];
  assert.equal(cat.findReceiptFor({ type: "expense", amount: 850, date: "2026-12-16", note: "KOCTAS BURSA" }).tx.id, "w1");
  const rows = cat.classifyRows([{ date: "2026-12-14", amount: 10000, type: "income", note: "IS AVANSI", account: "Garanti hesap", file: "h.xlsx" }]);
  assert.equal(rows[0].dup, true);
});

test("taksit bilgisi ekstre açıklamasından okunur, tarihler yanlışlıkla taksit sanılmaz", () => {
  assert.deepEqual(text.parseInstallment("TEKNOSA KADIKOY TAKSİT 2/6"), { n: 2, of: 6 });
  assert.deepEqual(text.parseInstallment("3/12 TAKSIT VATAN"), { n: 3, of: 12 });
  assert.deepEqual(text.parseInstallment("Taksit: 02/06 IKEA"), { n: 2, of: 6 });
  assert.equal(text.parseInstallment("SATIS 12/11/2026"), null);
  assert.equal(text.parseInstallment("MIGROS 4512"), null);
  assert.equal(text.parseInstallment("taksit 7/6"), null);
});

test("taksitli satırın kalan taksitleri her ay aynı gün planlanır, kayıtlı olanlar atlanır", () => {
  state.allTx = [];
  const rows = [{ date: "2026-11-30", amount: 500, type: "expense", note: "TEKNOSA TAKSIT 2/4", file: "a" }];
  cat.classifyRows(rows);
  assert.deepEqual({ n: rows[0].inst.n, of: rows[0].inst.of, m: rows[0].inst.m }, { n: 2, of: 4, m: "teknosa" });
  assert.deepEqual(cat.futureInstallments(rows[0]).map((f) => f.date), ["2026-12-30", "2027-01-30"]);
  // 3. taksit zaten planlı: bir sonraki ekstrede o planla eşleşir, yeniden planlanmaz
  state.allTx = [{ id: "p3", planned: true, type: "expense", amount: 500, date: "2026-12-30", inst: { n: 3, of: 4, m: "teknosa", a: 500 } }];
  assert.deepEqual(cat.futureInstallments(rows[0]).map((f) => f.inst.n), [4]);
  const next = [{ date: "2026-12-29", amount: 500, type: "expense", note: "TEKNOSA TAKSIT 3/4", file: "b" }];
  cat.classifyRows(next);
  assert.equal(next[0].plan?.planned?.id, "p3");
  state.allTx = [];
});

test("iki farklı eczane gruplanınca diğer eczaneler de o gruba girer", async () => {
  const G = await import("../public/js/groups.js");
  const samples = { "deniz eczanesi": "DENIZ ECZANESI KADIKOY", yildiz: "YILDIZ ECZ. ATASEHIR" };
  const r = G.drop([], { srcKeys: ["yildiz"], targetKey: "deniz eczanesi", targetName: "Deniz Eczanesi", srcNames: ["Yildiz"] }, (ks) => ks.map((k) => samples[k]));
  assert.equal(r.group.sector, "eczane");
  assert.equal(r.group.name, "Eczaneler");
  assert.match(G.explain(r.group), /eczaneleri/);
  assert.equal(G.groupFor("SIFA ECZANESI BEYOGLU", r.groups).auto, true);
  assert.equal(G.groupFor("MIGROS KADIKOY", r.groups), null);
  // Kullanıcı bir eczaneyi gruptan çıkarırsa o bir daha otomatik eklenmez
  const g2 = G.removeKey(r.groups, r.group.id, "sifa eczanesi");
  assert.equal(G.groupFor("SIFA ECZANESI BEYOGLU", g2), null);
  assert.equal(G.groupFor("HAYAT ECZANESI", g2).auto, true);
  // Ortak sektörü olmayan iki yer yalnızca kendileri gruplanır
  const r2 = G.drop([], { srcKeys: ["netflix"], targetKey: "migros", targetName: "Migros", srcNames: ["Netflix"] }, (ks) => ks.map((k) => k.toUpperCase()));
  assert.equal(r2.group.sector, null);
  assert.equal(G.groupFor("BIM ATASEHIR", r2.groups), null);
});

test("kredi girişi gelir sayılmaz, kredi taksidi ve kredi kartı ödemesi ayrılır", () => {
  state.allTx = []; state.recurring = []; state.merchantRules = {};
  assert.equal(cat.isLoanText("IHTIYAC KREDISI KULLANDIRIM 123456"), true);
  assert.equal(cat.isLoanText("KREDI KARTI ODEMESI"), false);
  assert.equal(cat.isLoanPayText("KREDİ TAKSİT TAHSİLATI 3/24"), true);
  assert.equal(cat.isLoanPayText("MIGROS"), false);
  const rows = cat.classifyRows([
    { date: "2026-12-02", amount: 100000, type: "income", note: "BIREYSEL KREDI KULLANDIRIM", file: "h" },
    { date: "2026-12-03", amount: 60000, type: "income", note: "MAAS ODEMESI", file: "h" },
    { date: "2026-12-04", amount: 5000, type: "expense", note: "KREDI KARTI ODEMESI", file: "h" },
  ]);
  assert.equal(rows[0].loan, true);
  assert.equal(rows[1].loan, false);
  assert.equal(rows[2].loan, false);
  assert.equal(rows[2].transfer, true);
});

test("ana kategori seçilince işyerine göre alt kategoriye iner, toplamlar üst kategoride birleşir", () => {
  const saved = state.categories;
  state.categories = [...cats, { id: "ul", name: "Ulaşım", type: "expense" }, { id: "akar", name: "Akaryakıt", type: "expense", parentId: "ul" },
    { id: "yk", name: "Kafe / Kahve", type: "expense", parentId: "yeme" }];
  state.merchantRules = {};
  assert.equal(cat.refine("ul", "SHELL MASLAK"), "akar");
  assert.equal(cat.refine("ul", "ISPARK"), "ul"); // uygun alt kategori yoksa ana kategoride kalır
  assert.equal(cat.merchantCategory("STARBUCKS KADIKOY", "expense").id, "yk");
  assert.equal(cat.rootId("akar"), "ul");
  assert.equal(cat.rootId("ul"), "ul");
  assert.deepEqual(cat.orderedCats("expense").map((c) => c.id).slice(0, 5), ["market", "temiz", "ulasim", "yeme", "yk"]);
  state.categories = saved;
});
