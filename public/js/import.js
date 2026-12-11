// Ekstre (Excel/CSV/PDF/fotoğraf) içe aktarma ve fiş tarama
let ctx;
let parsed = []; // içe aktarılacak satırlar: {date, note, amount, type, dup}
let sheetRows = []; // Excel/CSV ham satırlar
let headerIdx = 0;
let receipt = null;

// İşyeri adına göre kategori tahmini (kategori adlarıyla eşleşir)
const KEYWORDS = [
  [/migros|a101|a-101|\bbim\b|şok|sok market|carrefour|file market|hakmar|macro|onur market|metro|kim market|bakkal|manav|kasap|fırın|firin|getir|istegelsin/i, "Market"],
  [/shell|opet|\bbp\b|petrol ofisi|\bpo\b|total|aytemiz|akaryakıt|otopark|hgs|ogs|köprü|otoyol|metro ist|istanbulkart|marti|uber|bitaksi|thy|pegasus|ajet/i, "Ulaşım"],
  [/elektrik|enerjisa|ck enerji|igdaş|igdas|doğalgaz|dogalgaz|iski|aski|su idaresi|turkcell|vodafone|türk telekom|turk telekom|superonline|netflix|spotify|youtube|digiturk|bein|apple\.com|google/i, "Faturalar"],
  [/yemeksepeti|trendyol yemek|getir yemek|restoran|restaurant|cafe|kafe|kahve|starbucks|burger|pizza|döner|doner|lokanta|simit/i, "Yeme-İçme"],
  [/eczane|hastane|klinik|tıp|tip merkezi|diş|dis hek|optik|medical/i, "Sağlık"],
  [/okul|kırtasiye|kirtasiye|kitap|udemy|kurs|üniversite|universite|d&r|eğitim/i, "Eğitim"],
  [/lcw|lc waikiki|defacto|koton|zara|h&m|mavi|boyner|flo|instreet|giyim|ayakkabı/i, "Giyim"],
  [/sinema|cinema|tiyatro|biletix|steam|playstation|oyun|eğlence/i, "Eğlence"],
  [/kira|aidat|site yönetim/i, "Kira / Aidat"],
  [/maaş|maas|ücret|salary/i, "Maaş"],
];

function guessCategory(text, type) {
  const cats = ctx.state.categories.filter((c) => c.type === type);
  for (const [re, name] of KEYWORDS) {
    if (re.test(text)) {
      const c = cats.find((x) => x.name.toLocaleLowerCase("tr") === name.toLocaleLowerCase("tr"));
      if (c) return c.id;
    }
  }
  return (cats.find((c) => /diğer/i.test(c.name)) || cats[cats.length - 1])?.id || "";
}

function parseDate(v) {
  if (v == null || v === "") return null;
  if (v instanceof Date && !isNaN(v)) return iso(v);
  if (typeof v === "number" && v > 20000 && v < 80000) { // Excel seri tarih
    return iso(new Date(Math.round((v - 25569) * 86400000)));
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/);
  if (m) {
    const y = m[3].length === 2 ? "20" + m[3] : m[3];
    return `${y}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  }
  return null;
}
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function parseNum(v) {
  if (typeof v === "number") return v;
  if (v == null) return NaN;
  let s = String(v).replace(/[^\d,.\-+]/g, "");
  if (!s) return NaN;
  const neg = /^-|-$/.test(s) || /\(.*\)/.test(String(v));
  s = s.replace(/[-+]/g, "");
  if (s.includes(",") && s.lastIndexOf(",") > s.lastIndexOf(".")) s = s.replace(/\./g, "").replace(",", ".");
  else s = s.replace(/,/g, "");
  const n = Number(s);
  return Number.isFinite(n) ? (neg ? -n : n) : NaN;
}

// ---------- Excel / CSV ----------
async function readSheet(file) {
  const XLSX = await import("https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs");
  const buf = await file.arrayBuffer();
  let wb;
  if (/\.csv$/i.test(file.name)) {
    // Türk bankaları çoğunlukla ; ayraçlı ve Windows-1254/UTF-8 CSV verir
    let text = new TextDecoder("utf-8").decode(buf);
    if (text.includes("�")) text = new TextDecoder("windows-1254").decode(buf);
    wb = XLSX.read(text, { type: "string", raw: true, FS: text.split("\n")[0].includes(";") ? ";" : "," });
  } else {
    wb = XLSX.read(buf, { cellDates: true });
  }
  const ws = wb.Sheets[wb.SheetNames[0]];
  return XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: "" });
}

function detectHeader(rows) {
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const line = rows[i].map((c) => String(c).toLocaleLowerCase("tr")).join("|");
    if (/tarih/.test(line) && /(tutar|borç|borc|alacak|miktar)/.test(line)) return i;
  }
  return 0;
}

function setupMapping() {
  const $ = ctx.helpers.$;
  headerIdx = detectHeader(sheetRows);
  const header = sheetRows[headerIdx].map((h, i) => String(h || `Sütun ${i + 1}`).trim());
  const opts = (sel) => `<option value="-1">—</option>` + header.map((h, i) => `<option value="${i}" ${i === sel ? "selected" : ""}>${ctx.helpers.esc(h)}</option>`).join("");
  const find = (re) => header.findIndex((h) => re.test(h.toLocaleLowerCase("tr")));
  const dateI = find(/tarih/);
  const descI = find(/açıklama|aciklama|işlem|islem|işyeri|isyeri|description|detay/);
  let amountI = find(/^tutar|tutar|amount|borç|borc|miktar/);
  const creditI = find(/alacak/);
  if (amountI === creditI) amountI = find(/tutar|borç|borc/);
  $("#map-date").innerHTML = opts(dateI);
  $("#map-desc").innerHTML = opts(descI);
  $("#map-amount").innerHTML = opts(amountI);
  $("#map-credit").innerHTML = opts(creditI);
  // İşaret tahmini: pozitifler çoğunluktaysa kredi kartı ekstresi
  const vals = sheetRows.slice(headerIdx + 1).map((r) => parseNum(r[amountI])).filter(Number.isFinite);
  $("#map-sign").value = vals.filter((v) => v > 0).length >= vals.filter((v) => v < 0).length ? "card" : "bank";
  $("#import-mapping").hidden = false;
  applyMapping();
}

function applyMapping() {
  const $ = ctx.helpers.$;
  const di = +$("#map-date").value, de = +$("#map-desc").value, ai = +$("#map-amount").value, ci = +$("#map-credit").value;
  const card = $("#map-sign").value === "card";
  parsed = [];
  for (const r of sheetRows.slice(headerIdx + 1)) {
    const date = parseDate(r[di]);
    if (!date) continue;
    let amt = ai >= 0 ? parseNum(r[ai]) : NaN;
    const credit = ci >= 0 ? parseNum(r[ci]) : NaN;
    let type;
    if (ci >= 0 && Number.isFinite(credit) && credit !== 0 && (!Number.isFinite(amt) || amt === 0)) {
      amt = Math.abs(credit); type = "income";
    } else if (Number.isFinite(amt) && amt !== 0) {
      type = card ? (amt > 0 ? "expense" : "income") : (amt < 0 ? "expense" : "income");
      amt = Math.abs(amt);
    } else continue;
    parsed.push({ date, note: String(de >= 0 ? r[de] : "").trim().slice(0, 200), amount: Math.round(amt * 100) / 100, type });
  }
  finishParse();
}

// ---------- Ortak önizleme ----------
function finishParse() {
  const { $, esc, num } = ctx.helpers;
  const existing = new Set(ctx.state.allTx.map((t) => `${t.date}|${t.amount}|${t.type}`));
  parsed.forEach((p) => {
    p.dup = existing.has(`${p.date}|${p.amount}|${p.type}`);
    p.include = !p.dup;
    p.categoryId = guessCategory(p.note, p.type);
  });
  const catOpts = (p) => ctx.state.categories.filter((c) => c.type === p.type)
    .map((c) => `<option value="${esc(c.id)}" ${c.id === p.categoryId ? "selected" : ""}>${esc(c.icon || "")} ${esc(c.name)}</option>`).join("");
  $("#import-preview").innerHTML = `<tr><th></th><th>Tarih</th><th>Açıklama</th><th>Kategori</th><th class="num">Tutar</th></tr>` +
    parsed.map((p, i) => `<tr class="${p.dup ? "dup" : ""}">
      <td><input type="checkbox" data-inc="${i}" ${p.include ? "checked" : ""} /></td>
      <td>${esc(p.date)}</td><td class="desc">${esc(p.note)}</td>
      <td><select data-cat="${i}">${catOpts(p)}</select></td>
      <td class="num ${p.type === "income" ? "in" : "out"}">${p.type === "income" ? "+" : "−"}${num(p.amount)}</td></tr>`).join("");
  const dups = parsed.filter((p) => p.dup).length;
  $("#import-status").textContent = `${parsed.length} hareket bulundu` + (dups ? `, ${dups} tanesi zaten kayıtlı görünüyor (işaretsiz).` : ".");
  $("#import-save").disabled = parsed.length === 0;
}

// ---------- Kurulum ----------
export function setup(c) {
  ctx = c;
  const { $, esc, toast } = c.helpers;
  const dlg = $("#import-dialog");

  $("#import-btn").addEventListener("click", () => {
    parsed = []; sheetRows = [];
    $("#import-file").value = "";
    $("#import-mapping").hidden = true;
    $("#import-preview").innerHTML = "";
    $("#import-status").textContent = "";
    $("#import-save").disabled = true;
    const members = c.state.profile.members || [];
    $("#import-member").innerHTML = `<option value="">—</option>` + members.map((m) => `<option>${esc(m)}</option>`).join("");
    dlg.showModal();
  });
  $("#import-cancel").addEventListener("click", () => dlg.close());

  $("#import-file").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    $("#import-mapping").hidden = true;
    $("#import-preview").innerHTML = "";
    try {
      if (/\.(csv|xlsx|xls)$/i.test(file.name)) {
        $("#import-status").textContent = "Dosya okunuyor…";
        sheetRows = await readSheet(file);
        setupMapping();
      } else {
        $("#import-status").textContent = "Yapay zeka ekstreyi okuyor… (birkaç saniye sürebilir)";
        const res = await c.fb.scanStatement(file);
        parsed = (res.transactions || [])
          .map((t) => ({ date: parseDate(t.date), note: String(t.description || "").slice(0, 200), amount: Math.round(Math.abs(t.amount) * 100) / 100, type: t.type === "income" ? "income" : "expense" }))
          .filter((t) => t.date && t.amount > 0);
        finishParse();
      }
    } catch (err) {
      console.error(err);
      $("#import-status").textContent = "Okunamadı: " + aiError(err);
    }
  });
  ["#map-date", "#map-desc", "#map-amount", "#map-credit", "#map-sign"].forEach((s) => $(s).addEventListener("change", applyMapping));
  $("#import-preview").addEventListener("change", (e) => {
    if (e.target.dataset.inc) parsed[+e.target.dataset.inc].include = e.target.checked;
    if (e.target.dataset.cat) parsed[+e.target.dataset.cat].categoryId = e.target.value;
  });

  $("#import-save").addEventListener("click", async () => {
    const member = $("#import-member").value;
    const currency = $("#import-currency").value;
    const list = parsed.filter((p) => p.include && p.categoryId).map((p) => ({
      type: p.type, amount: p.amount, currency, categoryId: p.categoryId, date: p.date, note: p.note, member, planned: false, source: "import",
    }));
    if (!list.length) return toast("Seçili satır yok");
    $("#import-save").disabled = true;
    try {
      await c.fb.importTransactions(c.state.user.uid, list);
      toast(`${list.length} hareket içe aktarıldı`);
      dlg.close();
    } catch (err) {
      toast("Hata: " + (err.code || err.message));
      $("#import-save").disabled = false;
    }
  });

  // ---------- Fiş tarama ----------
  const rdlg = $("#receipt-dialog");
  $("#receipt-btn").addEventListener("click", () => {
    receipt = null;
    $("#receipt-file").value = "";
    $("#receipt-result").innerHTML = "";
    $("#receipt-status").textContent = "";
    $("#receipt-save").disabled = true;
    rdlg.showModal();
  });
  $("#receipt-cancel").addEventListener("click", () => rdlg.close());
  $("#receipt-file").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    $("#receipt-status").textContent = "Fiş okunuyor…";
    $("#receipt-result").innerHTML = "";
    try {
      receipt = await c.fb.scanReceipt(file);
      receipt.date = parseDate(receipt.date) || c.helpers.todayStr();
      const items = (receipt.items || []).slice(0, 200);
      const sum = items.reduce((a, i) => a + (Number(i.total) || 0), 0);
      const total = Number(receipt.total) || sum;
      receipt.total = Math.round(total * 100) / 100;
      receipt.items = items;
      const cats = c.state.categories.filter((x) => x.type === "expense");
      const catId = guessCategory(receipt.store || "", "expense");
      $("#receipt-result").innerHTML = `
        <div class="rates">
          <label class="field"><span>Mağaza</span><input id="r-store" value="${esc(receipt.store || "")}" maxlength="100" /></label>
          <label class="field"><span>Tarih</span><input id="r-date" type="date" value="${esc(receipt.date)}" /></label>
          <label class="field"><span>Toplam ₺</span><input id="r-total" inputmode="decimal" value="${String(receipt.total).replace(".", ",")}" /></label>
          <label class="field"><span>Kategori</span><select id="r-cat">${cats.map((x) => `<option value="${esc(x.id)}" ${x.id === catId ? "selected" : ""}>${esc(x.icon || "")} ${esc(x.name)}</option>`).join("")}</select></label>
        </div>
        ${Math.abs(sum - total) > 1 && sum > 0 ? `<p class="error">Kalemlerin toplamı (${c.helpers.num(sum)}) fiş toplamıyla tutmuyor; kontrol et.</p>` : ""}
        ${c.helpers.itemsTable(items)}`;
      $("#receipt-status").textContent = `${items.length} kalem okundu.`;
      $("#receipt-save").disabled = false;
    } catch (err) {
      console.error(err);
      $("#receipt-status").textContent = "Okunamadı: " + aiError(err);
    }
  });
  $("#receipt-save").addEventListener("click", async () => {
    const total = c.helpers.parseAmount($("#r-total").value);
    if (!(total > 0)) return toast("Toplam geçersiz");
    const store = $("#r-store").value.trim();
    const items = receipt.items.map((i) => ({
      name: String(i.name || "").slice(0, 120), qty: Number(i.qty) || null, unit: String(i.unit || "").slice(0, 10),
      unitPrice: Number(i.unitPrice) || null, total: Number(i.total) || null,
    }));
    try {
      await c.fb.addTransaction(c.state.user.uid, {
        type: "expense", amount: total, currency: "TRY", categoryId: $("#r-cat").value, date: $("#r-date").value,
        note: store ? `${store} fişi` : "Fiş", store: store.slice(0, 100), items, member: "", planned: false, source: "receipt",
      });
      toast("Fiş kaydedildi");
      rdlg.close();
    } catch (err) {
      toast("Hata: " + (err.code || err.message));
    }
  });
}

function aiError(err) {
  const m = String(err?.message || err);
  if (/api-not-enabled|not enabled|SERVICE_DISABLED|firebasevertexai|firebaseml/i.test(m))
    return "Yapay zeka özelliği Firebase'de açık değil (Firebase Console > AI Logic > Başlayın).";
  if (/quota|429|RESOURCE_EXHAUSTED/i.test(m)) return "Yapay zeka kotası doldu, biraz sonra tekrar dene.";
  return m.slice(0, 200);
}
