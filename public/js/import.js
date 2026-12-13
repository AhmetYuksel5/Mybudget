// Ekstre (Excel/CSV/PDF/fotoğraf) içe aktarma ve fiş tarama
let ctx;
let parsed = []; // içe aktarılacak satırlar (tüm dosyalardan): {date, note, amount, type, account, file, dup…}
let files = []; // seçilen ekstreler: {name, account, rows, sheet?, headerIdx?}
let mapIdx = -1; // sütun eşleştirmesi gösterilen Excel/CSV dosyası
let skipped = 0; // özet satırı olduğu için alınmayan satır sayısı
let receipt = null;

import * as cat from "./categorize.js";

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

/** Başlık satırına göre sütunları ve tutar işaretini tahmin eder */
function guessMapping(sheet, fileName = "") {
  const headerIdx = detectHeader(sheet);
  const header = (sheet[headerIdx] || []).map((h, i) => String(h || `Sütun ${i + 1}`).trim());
  const find = (re) => header.findIndex((h) => re.test(h.toLocaleLowerCase("tr")));
  const di = find(/tarih/);
  const de = find(/açıklama|aciklama|işlem|islem|işyeri|isyeri|description|detay/);
  let ai = find(/^tutar|tutar|amount|borç|borc|miktar/);
  const ci = find(/alacak/);
  if (ai === ci) ai = find(/tutar|borç|borc/);
  // İşaret tahmini: pozitifler çoğunluktaysa kredi kartı ekstresi
  const vals = sheet.slice(headerIdx + 1).map((r) => parseNum(r[ai])).filter(Number.isFinite);
  // Başlıkta hesap türü açıkça yazıyorsa ona güvenilir: banka hesabında + giriş, kartta + harcamadır
  const head = sheet.slice(0, headerIdx + 1).flat().join(" ") + " " + fileName;
  const t = head.replace(/İ/g, "I").replace(/ı/g, "i");
  const isCard = /kredi ?kart|kart ekstre|card/i.test(t), isAcc = /vadesiz|hesap hareket|hesap d[oö]k[uü]m|iban|hesap no/i.test(t);
  const card = isCard !== isAcc ? isCard : vals.filter((v) => v > 0).length >= vals.filter((v) => v < 0).length;
  return { headerIdx, header, di, de, ai, ci, card };
}

function sheetToRows(sheet, m) {
  const out = [];
  for (const r of sheet.slice(m.headerIdx + 1)) {
    const date = parseDate(r[m.di]);
    if (!date) continue;
    let amt = m.ai >= 0 ? parseNum(r[m.ai]) : NaN;
    const credit = m.ci >= 0 ? parseNum(r[m.ci]) : NaN;
    let type;
    if (m.ci >= 0 && Number.isFinite(credit) && credit !== 0 && (!Number.isFinite(amt) || amt === 0)) {
      amt = Math.abs(credit); type = "income";
    } else if (Number.isFinite(amt) && amt !== 0) {
      type = m.card ? (amt > 0 ? "expense" : "income") : (amt < 0 ? "expense" : "income");
      amt = Math.abs(amt);
    } else continue;
    out.push({ date, note: String(m.de >= 0 ? r[m.de] : "").trim().slice(0, 200), amount: Math.round(amt * 100) / 100, type });
  }
  return out;
}

/** Tek Excel/CSV dosyasında sütun seçimlerini gösterir (yanlış tahmin düzeltilebilsin) */
function setupMapping(i) {
  const $ = ctx.helpers.$;
  mapIdx = i;
  const m = files[i].map;
  const opts = (sel) => `<option value="-1">—</option>` + m.header.map((h, k) => `<option value="${k}" ${k === sel ? "selected" : ""}>${ctx.helpers.esc(h)}</option>`).join("");
  $("#map-date").innerHTML = opts(m.di);
  $("#map-desc").innerHTML = opts(m.de);
  $("#map-amount").innerHTML = opts(m.ai);
  $("#map-credit").innerHTML = opts(m.ci);
  $("#map-sign").value = m.card ? "card" : "bank";
  $("#import-mapping").hidden = false;
}

function applyMapping() {
  const $ = ctx.helpers.$;
  const f = files[mapIdx];
  if (!f) return;
  Object.assign(f.map, { di: +$("#map-date").value, de: +$("#map-desc").value, ai: +$("#map-amount").value, ci: +$("#map-credit").value, card: $("#map-sign").value === "card" });
  f.rows = sheetToRows(f.sheet, f.map);
  finishParse();
}

// ---------- Ortak önizleme ----------
const TAGS = { "iş": "💼 iş · hesaba katılmaz", "öğrenildi": "öğrenildi", "fişten": "fişten", "düzenli": "planlıyla eşleşti", "transfer": "transfer", "nakit": "💵 nakit çekim · gider", "kredi": "🏦 kredi · gelir sayılmaz", "kredi taksidi": "🏦 kredi taksidi", "sözlük": "tahmin", "yapay zeka": "tahmin" };


/** Tüm dosyaların satırlarını birleştirir; tekrarları, transferleri, fiş ve planlı eşleşmeleri bulur */
function finishParse() {
  skipped = 0;
  parsed = files.flatMap((f, fi) => f.rows.filter((r) => {
    if (cat.isSummaryRow(r.note)) { skipped++; return false; }
    return true;
  }).map((r) => ({ ...r, account: f.account.trim().slice(0, 40), file: f.name, fileIdx: fi })))
    .sort((a, b) => a.date.localeCompare(b.date));
  cat.classifyRows(parsed);
  parsed.forEach(pickCategory);
  renderFiles();
  renderPreview();
  autoAi();
}

/** Dosya başına hesap adı (otomatik tahmin, değiştirilebilir) ve satır sayısı */
function renderFiles() {
  const { $, esc } = ctx.helpers;
  $("#import-files").innerHTML = files.map((f, i) => `<label class="field"><span>📄 ${esc(f.name)} · ${f.rows.length} hareket</span>
    <input data-acc="${i}" list="import-accounts" maxlength="40" value="${esc(f.account)}" placeholder="Hesap / kart adı (ör. Garanti kart *1234)" /></label>`).join("");
}

/** Satırın kategorisi: öğrenilmiş kural → eşleşen fiş → sözlük → yapay zeka (sonradan) */
function pickCategory(p) {
  if (p.work) return Object.assign(p, { categoryId: cat.WORK, src: "iş" });
  if (p.match && p.useMatch && p.match.type === cat.WORK) return Object.assign(p, { work: true, categoryId: cat.WORK, src: "iş" });
  if (p.transfer) return Object.assign(p, { categoryId: cat.TRANSFER, src: "transfer" });
  if (p.cash && cat.cashCat()) return Object.assign(p, { categoryId: cat.cashCat(), src: "nakit" });
  if (p.loan) return Object.assign(p, { categoryId: cat.LOAN, src: "kredi" });
  if (p.type === "expense" && !p.plan && cat.isLoanPayText(p.note) && cat.loanCat()) return Object.assign(p, { categoryId: cat.loanCat(), src: "kredi taksidi" });
  const m = cat.merchantCategory(p.note, p.type);
  if (m.id === cat.TRANSFER) return Object.assign(p, { transfer: true, why: "öğrenildi", categoryId: cat.TRANSFER, src: "transfer" });
  if (m.src === "öğrenildi") return Object.assign(p, { categoryId: m.id, src: m.src });
  if (p.match && p.useMatch) return Object.assign(p, { categoryId: p.match.categoryId, src: "fişten" });
  if (p.plan && p.usePlan) return Object.assign(p, { categoryId: (p.plan.recurring || p.plan.planned).categoryId, src: "düzenli" });
  if (m.id) return Object.assign(p, { categoryId: m.id, src: m.src });
  const ai = p.aiCategory && cat.catIdByName(p.aiCategory, p.type);
  if (ai) return Object.assign(p, { categoryId: ai, src: "yapay zeka" });
  return Object.assign(p, { categoryId: cat.otherCat(p.type), src: null });
}

function renderPreview() {
  const { $, esc, num } = ctx.helpers;
  const catOpts = (p) => cat.orderedCats(p.type)
    .map((c) => `<option value="${esc(c.id)}" ${c.id === p.categoryId ? "selected" : ""}>${esc(cat.catLabel(c))}</option>`).join("")
    + `<option value="${cat.TRANSFER}" ${p.transfer ? "selected" : ""}>↔ Transfer (harcama/gelir değil)</option>`
    + (p.type === "income" ? `<option value="${cat.LOAN}" ${p.categoryId === cat.LOAN ? "selected" : ""}>🏦 Kredi girişi (borç, gelir değil)</option>` : "")
    + `<option value="${cat.WORK}" ${p.work ? "selected" : ""}>💼 İş avansı / harcaması (hesaba katılmaz)</option>` + ctx.helpers.newCatOption;
  const planCell = (p, i) => !p.plan ? "" : `<br><label class="small"><input type="checkbox" data-plan="${i}" ${p.usePlan ? "checked" : ""} />
      📅 planlıyla eşleştir: ${esc(p.plan.recurring ? `${p.plan.recurring.name} (${p.plan.occurrence})` : `${p.plan.planned.note || ""} · ${p.plan.planned.date}`)}</label>`;
  const instCell = (p) => {
    if (!p.inst || p.dup) return "";
    const left = cat.futureInstallments(p).length;
    return ` <span class="tag">taksit ${p.inst.n}/${p.inst.of}${p.plan?.planned?.inst ? " · planlıyla eşleşti" : left ? ` · kalan ${left} taksit plana eklenecek` : ""}</span>`;
  };
  const whyCell = (p) => p.transfer && p.why ? `<br><small class="muted">↔ ${esc(p.why)}</small>` : "";
  const matchCell = (p, i) => !p.match ? "" : `<br><label class="small"><input type="checkbox" data-match="${i}" ${p.useMatch ? "checked" : ""} />
      🧾 fişle eşleştir: ${esc(p.match.store || p.match.note || "")} · ${esc(p.match.date)}${p.match.splits ? " · bölünmüş" : ""}</label>${p.ambiguous ? ' <span class="tag warn">birden çok aday</span>' : ""}`;
  $("#import-preview").innerHTML = `<tr><th></th><th>Tarih</th><th>Açıklama</th><th>Kategori</th><th class="num">Tutar</th></tr>` +
    parsed.map((p, i) => `<tr class="${p.dup ? "dup" : ""}">
      <td><input type="checkbox" data-inc="${i}" ${p.include ? "checked" : ""} /></td>
      <td>${esc(p.date)}</td><td class="desc">${esc(p.merchant || ctx.fb.shortName(p.note))}<br><small class="muted">${files.length > 1 ? `${esc(p.account || p.file)} · ` : ""}${esc(p.note)}</small>${p.src && !p.changed ? ` <span class="tag">${TAGS[p.src]}</span>` : ""}${p.dup ? ' <span class="tag">kayıtlı</span>' : ""}${instCell(p)}${matchCell(p, i)}${planCell(p, i)}${whyCell(p)}</td>
      <td><select data-cat="${i}" ${p.match && p.useMatch && p.match.splits && !p.changed ? "disabled" : ""}>${catOpts(p)}</select></td>
      <td class="num ${p.type === "income" ? "in" : "out"}">${p.type === "income" ? "+" : "−"}${num(p.amount)}</td></tr>`).join("");
  const dups = parsed.filter((p) => p.dup).length;
  const matched = parsed.filter((p) => p.match && p.useMatch).length;
  const pending = parsed.filter((p) => !p.src && !p.dup).length;
  const transfers = parsed.filter((p) => p.transfer && p.include).length;
  const plans = parsed.filter((p) => p.plan && p.usePlan && p.include).length;
  $("#import-status").textContent = (files.length > 1 ? `${files.length} dosya birleştirildi: ` : "") + `${parsed.length} hareket bulundu`
    + (skipped ? `, ${skipped} özet satırı (dönem borcu, devir vb.) alınmadı` : "")
    + (matched ? `, ${matched} tanesi fişle eşleşti (tek kayıt olarak sayılır)` : "")
    + (plans ? `, ${plans} tanesi planlı/düzenli kayıtla eşleşti` : "")
    + (transfers ? `, ${transfers} tanesi transfer (harcama sayılmaz)` : "")
    + (dups ? `, ${dups} tanesi zaten kayıtlı (işaretsiz)` : "")
    + (pending ? `, ${pending} tanesi yapay zekaya soruluyor…` : ".");
  $("#import-save").disabled = parsed.length === 0;
}

/** Kural, fiş veya sözlükle bulunamayan satırları yükleme anında yapay zekaya sınıflandırtır */
let aiRun = 0;
async function autoAi() {
  const { $ } = ctx.helpers;
  const todo = parsed.filter((p) => !p.src && !p.dup);
  if (!todo.length) return;
  const run = ++aiRun;
  const label = (p) => `[${p.type === "income" ? "gelir" : "gider"}] ${p.note}`;
  const cats = ctx.state.categories;
  try {
    const res = await ctx.fb.categorizeMerchants([...new Set(todo.map(label))],
      cats.filter((c) => c.type === "expense").map((c) => c.name), cats.filter((c) => c.type === "income").map((c) => c.name));
    if (run !== aiRun) return; // bu arada yeni dosya seçildi
    todo.forEach((p) => {
      const r = res[label(p)];
      if (r?.merchant) p.merchant = r.merchant.slice(0, 60);
      if (p.changed) return;
      const id = r && cat.catIdByName(r.category, p.type);
      p.categoryId = id || p.categoryId;
      p.src = "yapay zeka";
    });
    renderPreview();
  } catch (err) {
    console.error(err);
    if (run !== aiRun) return;
    todo.forEach((p) => (p.src = p.src || "sözlük"));
    renderPreview();
    $("#import-status").textContent += " Yapay zeka sınıflandıramadı (" + aiError(err) + "), bulunamayanlar Diğer'de.";
  }
}

// ---------- Kurulum ----------
export function setup(c) {
  ctx = c;
  cat.init(c);
  const { $, esc, toast } = c.helpers;
  const dlg = $("#import-dialog");

  $("#import-btn").addEventListener("click", () => {
    parsed = []; files = []; mapIdx = -1;
    $("#import-files").innerHTML = "";
    c.helpers.$$(".import-input").forEach((i) => (i.value = ""));
    $("#import-mapping").hidden = true;
    $("#import-preview").innerHTML = "";
    $("#import-status").textContent = "";
    $("#import-save").disabled = true;
    const members = c.state.profile.members || [];
    $("#import-member").innerHTML = `<option value="">—</option>` + members.map((m) => `<option>${esc(m)}</option>`).join("");
    const accounts = [...new Set(c.state.allTx.map((t) => t.account).filter(Boolean))];
    $("#import-accounts").innerHTML = accounts.map((a) => `<option value="${esc(a)}"></option>`).join("");
    dlg.showModal();
  });
  $("#import-cancel").addEventListener("click", () => dlg.close());

  const onImportFile = async (e) => {
    const list = [...e.target.files];
    if (!list.length) return;
    e.target.value = ""; // aynı dosya tekrar seçilebilsin
    $("#import-mapping").hidden = true;
    $("#import-preview").innerHTML = "";
    const errors = [];
    for (const [k, file] of list.entries()) {
      if (files.some((f) => f.name === file.name && f.size === file.size)) continue; // aynı dosya iki kez eklenmez
      $("#import-status").textContent = `${list.length > 1 ? `${k + 1}/${list.length} · ` : ""}${file.name} okunuyor…`;
      try {
        if (/\.(csv|xlsx|xls)$/i.test(file.name)) {
          const sheet = await readSheet(file);
          const map = guessMapping(sheet, file.name);
          const head = sheet.slice(0, map.headerIdx + 1).flat().join(" ");
          files.push({ name: file.name, size: file.size, sheet, map, rows: sheetToRows(sheet, map), account: cat.guessAccount(file.name, head) });
        } else {
          $("#import-status").textContent += " (yapay zeka okuyor, birkaç saniye sürebilir)";
          const res = await c.fb.scanStatement(file, c.state.categories.map((x) => x.name));
          const rows = (res.transactions || [])
            .map((t) => ({ date: parseDate(t.date), note: String(t.description || "").slice(0, 200), amount: Math.round(Math.abs(t.amount) * 100) / 100, type: t.type === "income" ? "income" : "expense", aiCategory: t.category }))
            .filter((t) => t.date && t.amount > 0);
          files.push({ name: file.name, size: file.size, rows, account: cat.guessAccount(file.name, res.bank, res.account) });
        }
      } catch (err) {
        console.error(err);
        errors.push(`${file.name}: ${aiError(err)}`);
      }
    }
    // Tek Excel dosyası varsa sütun seçimleri gösterilir
    const sheets = files.map((f, i) => (f.sheet ? i : -1)).filter((i) => i >= 0);
    if (files.length === 1 && sheets.length === 1) setupMapping(sheets[0]);
    if (files.length) finishParse();
    if (errors.length) $("#import-status").textContent += " Okunamayan: " + errors.join(" · ");
  };
  c.helpers.$$(".import-input").forEach((inp) => inp.addEventListener("change", onImportFile));
  ["#map-date", "#map-desc", "#map-amount", "#map-credit", "#map-sign"].forEach((s) => $(s).addEventListener("change", applyMapping));
  // Hesap adı değişince tekrar ve transfer kontrolü yeniden yapılır
  $("#import-files").addEventListener("change", (e) => {
    if (e.target.dataset.acc == null) return;
    files[+e.target.dataset.acc].account = e.target.value;
    finishParse();
  });
  $("#import-preview").addEventListener("change", async (e) => {
    if (e.target.dataset.inc) parsed[+e.target.dataset.inc].include = e.target.checked;
    if (e.target.dataset.cat) {
      const p = parsed[+e.target.dataset.cat];
      let id = e.target.value;
      if (id === c.helpers.NEW_CAT) {
        id = await c.helpers.askNewCategory(p.type);
        if (!id) return renderPreview(); // vazgeçildi: eski seçim geri gelir
      }
      p.work = id === cat.WORK;
      p.transfer = id === cat.TRANSFER;
      if (p.transfer && !p.why) p.why = "elle seçildi";
      p.categoryId = id;
      p.changed = true;
      if (p.work) p.src = "iş";
      // Aynı işyerinden gelen diğer satırlar da (elle seçilmediyse) aynı kategoriye geçer; iş işaretlemesi yayılmaz
      const key = p.work ? "" : c.fb.merchantKey(p.note);
      let n = 0;
      if (key) parsed.forEach((o) => {
        if (o !== p && !o.changed && o.type === p.type && !(o.match && o.useMatch && o.match.splits)
          && c.fb.merchantKey(o.note) === key && o.categoryId !== p.categoryId) {
          o.categoryId = p.categoryId; o.work = false; o.transfer = p.transfer; o.why = p.transfer ? "öğrenildi" : ""; o.src = p.transfer ? "transfer" : "öğrenildi"; n++;
        }
      });
      renderPreview();
      if (n) toast(`Aynı yerden ${n} satır daha değişti`);
    }
    if (e.target.dataset.plan) {
      const p = parsed[+e.target.dataset.plan];
      p.usePlan = e.target.checked;
      if (!p.changed) pickCategory(p);
      renderPreview();
    }
    if (e.target.dataset.match) {
      const p = parsed[+e.target.dataset.match];
      p.useMatch = e.target.checked;
      if (!p.changed) pickCategory(p);
      renderPreview();
    }
  });

  $("#import-save").addEventListener("click", async () => {
    const member = $("#import-member").value;
    const currency = $("#import-currency").value;
    const uid = c.state.user.uid;
    const rows = parsed.filter((p) => p.include && p.categoryId);
    if (!rows.length) return toast("Seçili satır yok");
    // Kayıtta kısa ad görünür, ekstredeki tam metin bankNote'ta saklanır
    const noteOf = (p) => (p.merchant || c.fb.shortName(p.note) || p.note).slice(0, 200);
    // Fişle eşleşen satır yeni kayıt açmaz: fiş kaydı bankayla teyit edilir
    const useReceipt = (p) => !p.transfer && p.match && p.useMatch;
    const usePlanned = (p) => !p.transfer && !p.work && !useReceipt(p) && p.plan?.planned && p.usePlan;
    const toMatch = rows.filter(useReceipt);
    const toPlanned = rows.filter(usePlanned);
    const list = rows.filter((p) => !useReceipt(p) && !usePlanned(p)).map((p) => {
      const isLoan = !p.work && !p.transfer && p.categoryId === cat.LOAN;
      const t = { type: p.work ? cat.WORK : p.transfer ? "transfer" : isLoan ? cat.LOAN : p.type, amount: p.amount, currency,
        categoryId: p.work ? cat.WORK : p.transfer ? cat.TRANSFER : p.categoryId,
        date: p.date, note: noteOf(p), bankNote: p.note.slice(0, 200), match: "bank", member, planned: false, source: "import" };
      if (p.work) t.dir = p.type === "income" ? "in" : "out";
      if (p.account) t.account = p.account;
      if (p.inst && !p.transfer && !p.work) t.inst = p.inst;
      // Düzenli gelir/gider (maaş, kira…) bu ay gerçekleşti: planlanan satır gerçek kayda dönüşür
      if (!p.transfer && !p.work && p.plan?.recurring && p.usePlan) Object.assign(t, { recurringId: p.plan.recurring.id, occurrence: p.plan.occurrence });
      return t;
    });
    // Taksitli alışverişlerin kalan taksitleri ileri tarihli planlı kayıt olur (dökümde ve bakiyede görünür)
    const instRows = rows.filter((p) => p.inst && !p.transfer && !p.work);
    const ik = (i) => `${i.m}|${i.of}|${Math.round(i.a)}|${i.n}`;
    const realInst = new Set(instRows.map((p) => ik(p.inst)));
    const instPlans = new Map();
    instRows.forEach((p) => cat.futureInstallments(p).forEach((f) => {
      const k = ik(f.inst);
      if (realInst.has(k) || instPlans.has(k)) return;
      instPlans.set(k, { type: "expense", amount: p.amount, currency, categoryId: p.categoryId, date: f.date,
        note: `${noteOf(p)} · taksit ${f.inst.n}/${f.inst.of}`.slice(0, 200), member, planned: true, source: "installment", inst: f.inst,
        ...(p.account ? { account: p.account } : {}) });
    }));
    list.push(...instPlans.values());
    // Başka hesaptaki karşılığı da transfere çevrilir (ör. kart ekstresindeki "ödeme" girişi)
    const pairs = rows.filter((p) => p.transfer && p.pair && p.pair.type !== "transfer").map((p) => p.pair.id);
    $("#import-save").disabled = true;
    const before = c.state.allTx.length;
    try {
      await Promise.all(toPlanned.map((p) => c.fb.updateTransaction(uid, p.plan.planned.id, {
        planned: false, date: p.date, amount: p.amount, bankNote: p.note.slice(0, 200), match: "bank", source: "import",
        ...(p.changed ? { categoryId: p.categoryId } : {}), ...(p.account ? { account: p.account } : {}),
      })));
      if (pairs.length) await c.fb.setCategoryMany(uid, [...new Set(pairs)], cat.TRANSFER, "transfer");
      await Promise.all(toMatch.map((p) => {
        // Tarih bankanınki olur (kayıt ekstredeki ayında kalsın); fişin tarihi ayrıca saklanır
        const upd = { match: "both", bankNote: p.note.slice(0, 200), bankDate: p.date, date: p.date, amount: p.amount,
          ...(p.match.date !== p.date ? { receiptDate: p.match.receiptDate || p.match.date } : {}), ...(p.account ? { account: p.account } : {}) };
        // Kullanıcı kategoriyi elle değiştirdiyse fişin bölünmesi kaldırılır
        if (p.changed) Object.assign(upd, p.work ? { type: cat.WORK, dir: "out", categoryId: cat.WORK, splits: c.fb.removeField() }
          : { categoryId: p.categoryId, splits: c.fb.removeField() });
        if (member && !p.match.member) upd.member = member;
        return c.fb.updateTransaction(uid, p.match.id, upd);
      }));
      if (list.length) await c.fb.importTransactions(uid, list);
      // Kaydedilen her satırdan öğren (aynı işyeri bir kez)
      const learn = new Map();
      rows.filter((p) => !p.work).forEach((p) => learn.set(c.fb.merchantKey(p.note), p));
      learn.forEach((p, key) => key && cat.learnMerchant(p.note, p.transfer ? cat.TRANSFER : p.categoryId));
      const nT = rows.filter((p) => p.transfer).length;
      dlg.close();
      // Yeni kayıtlar listeye düşünce (şifre çözme bitince) kaç tanesine bakılması gerektiği söylenir
      for (let i = 0; i < 30 && c.state.allTx.length < before + list.length - 1 && list.length; i++) await new Promise((r) => setTimeout(r, 100));
      const periods = [...new Set(rows.map((p) => c.helpers.periodOf(p.date)))];
      const nReview = c.helpers.reviewCount?.(periods) || 0;
      toast(`${list.length - instPlans.size} hareket eklendi` + (toMatch.length ? `, ${toMatch.length} fiş bankayla teyit edildi` : "")
        + (toPlanned.length ? `, ${toPlanned.length} planlı kayıt gerçekleşti` : "") + (nT ? `, ${nT} transfer` : "") + (instPlans.size ? `, ${instPlans.size} gelecek taksit plana eklendi` : "")
        + (rows.some((p) => p.categoryId === cat.LOAN) ? ". 🏦 Kredi girişi bulundu: ödeme planını Bakılacaklar'dan gir" : "")
        + (nReview ? `. ${nReview} tanesine bakman gerekiyor (Özet › Bakılacaklar)` : ". Bakılacak bir şey yok 👍"));
    } catch (err) {
      toast("Hata: " + (err.code || err.message));
      $("#import-save").disabled = false;
    }
  });

  // ---------- Fiş tarama ----------
  const rdlg = $("#receipt-dialog");
  $("#receipt-btn").addEventListener("click", () => {
    receipt = null;
    c.helpers.$$(".receipt-input").forEach((i) => (i.value = ""));
    $("#receipt-result").innerHTML = "";
    $("#receipt-status").textContent = "";
    $("#receipt-save").disabled = true;
    rdlg.showModal();
  });
  $("#receipt-cancel").addEventListener("click", () => rdlg.close());
  const onReceiptFile = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    e.target.value = "";
    $("#receipt-status").textContent = "Fiş okunuyor…";
    $("#receipt-result").innerHTML = "";
    $("#receipt-save").disabled = true;
    try {
      const expCats = c.state.categories.filter((x) => x.type === "expense");
      receipt = await c.fb.scanReceipt(file, expCats.map((x) => x.name));
      const read = parseDate(receipt.date);
      receipt.dateMissing = !read;
      receipt.date = read || c.helpers.todayStr();
      const items = (receipt.items || []).slice(0, 200);
      const sum = items.reduce((a, i) => a + (Number(i.total) || 0), 0);
      receipt.total = Math.round((Number(receipt.total) || sum) * 100) / 100;
      receipt.sum = sum;
      const storeCat = cat.merchantCategory(receipt.chain || receipt.store, "expense").id;
      items.forEach((i) => { const r = cat.itemCategory(i, storeCat); i.categoryId = r.id; i.src = r.src; });
      receipt.items = items;
      receipt.storeCat = storeCat;
      renderReceipt();
      $("#receipt-save").disabled = false;
    } catch (err) {
      console.error(err);
      $("#receipt-status").textContent = "Okunamadı: " + aiError(err);
    }
  };

  function renderReceipt() {
    const { num } = c.helpers;
    // Yeniden çizerken elle düzeltilen mağaza/tarih/toplam kaybolmasın
    if ($("#r-store")) {
      receipt.store = $("#r-store").value;
      receipt.date = $("#r-date").value || receipt.date;
      const t = c.helpers.parseAmount($("#r-total").value);
      if (t > 0) receipt.total = t;
    }
    const opts = (sel) => cat.orderedCats("expense").map((x) => `<option value="${esc(x.id)}" ${x.id === sel ? "selected" : ""}>${esc(cat.catLabel(x))}</option>`).join("") + c.helpers.newCatOption;
    const m = cat.findBankFor({ total: receipt.total, date: receipt.date, store: receipt.chain || receipt.store });
    receipt.bank = m;
    if (receipt.useBank === undefined) receipt.useBank = !!m && !m.ambiguous;
    if (receipt.work === undefined) receipt.work = m?.tx.type === cat.WORK; // banka kaydı zaten iş olarak işaretliyse
    $("#receipt-result").innerHTML = `
      <div class="rates">
        <label class="field"><span>Mağaza</span><input id="r-store" value="${esc(receipt.store || "")}" maxlength="100" /></label>
        <label class="field"><span>Tarih${receipt.dateMissing ? ' <small class="warn-text">okunamadı, kontrol et</small>' : ""}</span><input id="r-date" type="date" value="${esc(receipt.date)}" /></label>
        <label class="field"><span>Toplam ₺</span><input id="r-total" inputmode="decimal" value="${String(receipt.total).replace(".", ",")}" /></label>
      </div>
      ${m ? `<p class="small"><label><input type="checkbox" id="r-match" ${receipt.useBank ? "checked" : ""} /> 🏦 Banka kaydıyla eşleştir: <b>${esc(m.tx.note || "")}</b> · ${esc(m.tx.date)} · ${num(m.tx.amount)} ₺</label>
        ${m.ambiguous ? '<span class="tag warn">birden çok aday</span>' : ""}${m.far ? `<br><small class="warn-text">Tarihler farklı (fiş ${esc(receipt.date)}, banka ${esc(m.tx.date)}) ama tutar kuruşuna kadar aynı. Aynı harcamaysa işaretli bırak; kayıt bankanın tarihinde kalır.</small>` : ""}<br><small class="muted">Eşleşince tek harcama olarak sayılır, fiş bankayı teyit eder.</small></p>`
        : `<p class="muted small">Bu fişe uyan banka hareketi henüz yok. Ekstre yüklenince otomatik eşleşir.</p>`}
      <p class="small"><label><input type="checkbox" id="r-work" ${receipt.work ? "checked" : ""} /> 💼 İş harcaması (iş avansından, hiçbir hesaba katılmaz)</label></p>
      <p id="r-sumwarn"></p>
      <div id="r-split"></div>
      <div class="r-items">${receipt.items.map((i, k) => itemRow(i, k, opts)).join("")}</div>
      <button class="btn btn-sm" type="button" id="r-add">＋ Ürün ekle</button>
      <p class="muted small">Ürün adına, miktara, tutara, türe ve kategoriye dokunup düzeltebilirsin; yanlış okunan satırı 🗑 ile sil.</p>`;
    renderSplit();
    updateSum();
    $("#receipt-status").textContent = `${receipt.items.length} kalem okundu.`;
  }

  // Düzenlenebilir fiş satırı
  const UNITS = [["", "adet"], ["kg", "kg"], ["lt", "L"]];
  function itemRow(i, k, opts) {
    const { esc } = c.helpers;
    const n = (v) => (v == null || v === "" ? "" : String(v).replace(".", ","));
    const unit = /^kg/i.test(i.unit || "") ? "kg" : /^(lt|l|litre)$/i.test(i.unit || "") ? "lt" : "";
    const groups = c.fb.PRODUCT_GROUPS.map((g) => `<option ${g === (i.group || "Diğer") ? "selected" : ""}>${esc(g)}</option>`).join("");
    return `<div class="r-item" data-k="${k}">
      <div class="r-row"><input class="r-name" data-f="product" value="${esc(i.product || i.name || "")}" placeholder="Ürün adı" maxlength="80" aria-label="Ürün adı" />
        <button class="btn small r-del" type="button" data-del="${k}" aria-label="Satırı sil">🗑</button></div>
      <div class="r-row">
        <input class="r-qty" data-f="qty" inputmode="decimal" value="${n(i.qty)}" placeholder="1" aria-label="Miktar" />
        <select data-f="unit" aria-label="Birim">${UNITS.map(([v, l]) => `<option value="${v}" ${v === unit ? "selected" : ""}>${l}</option>`).join("")}</select>
        <input class="r-amt" data-f="total" inputmode="decimal" value="${n(i.total)}" placeholder="Tutar" aria-label="Tutar" /><span class="muted">₺</span>
      </div>
      <div class="r-row">
        <select data-f="group" aria-label="Tür">${groups}</select>
        <select data-item="${k}" aria-label="Kategori">${opts(i.categoryId)}</select>
      </div>
      ${i.brand || i.src === "öğrenildi" || (i.name && i.product && i.name !== i.product) ? `<small class="muted">${i.name && i.name !== i.product ? "Fişte: " + esc(i.name) : ""}${i.brand ? " · " + esc(i.brand) : ""}${i.src === "öğrenildi" ? ' <span class="tag">öğrenildi</span>' : ""}</small>` : ""}
    </div>`;
  }
  function updateSum() {
    const { num } = c.helpers;
    receipt.sum = receipt.items.reduce((a, i) => a + (Number(i.total) || 0), 0);
    const t = currentTotal();
    const el = $("#r-sumwarn");
    if (!el) return;
    if (receipt.sum > 0 && Math.abs(receipt.sum - t) > 1) {
      el.className = "error small";
      el.innerHTML = `Kalemlerin toplamı ${num(receipt.sum)} ₺, fiş toplamı ${num(t)} ₺. <button class="btn small" type="button" id="r-fix-total">Toplamı ${num(receipt.sum)} ₺ yap</button>`;
    } else { el.className = ""; el.textContent = ""; }
  }

  function currentTotal() {
    const t = c.helpers.parseAmount($("#r-total")?.value);
    return t > 0 ? t : receipt.total;
  }
  function renderSplit() {
    const { money } = c.helpers;
    const { splits, categoryId } = cat.buildSplits(receipt.items, currentTotal());
    const parts = splits || (categoryId ? [{ categoryId, amount: currentTotal() }] : []);
    $("#r-split").innerHTML = parts.length ? `<p class="small"><b>Kategorilere dağılım:</b> ${
      parts.map((p) => { const k = c.helpers.catById(p.categoryId); return `${esc(k.icon || "")} ${esc(k.name)} ${esc(money(p.amount))}`; }).join(" · ")}</p>` : "";
  }

  $("#receipt-result").addEventListener("change", async (e) => {
    if (e.target.dataset.item) {
      const i = receipt.items[+e.target.dataset.item];
      let id = e.target.value;
      if (id === c.helpers.NEW_CAT) {
        id = await c.helpers.askNewCategory("expense");
        if (!id) return renderReceipt();
      }
      i.categoryId = id;
      i.src = "elle";
      // Fişte aynı ürün birden çok satırdaysa hepsi değişir
      const k = c.fb.productKey(i.product || i.name);
      let n = 0;
      receipt.items.forEach((o) => { if (o !== i && o.src !== "elle" && k && c.fb.productKey(o.product || o.name) === k) { o.categoryId = i.categoryId; n++; } });
      renderReceipt();
    }
    if (e.target.id === "r-match") receipt.useBank = e.target.checked;
    if (e.target.id === "r-work") receipt.work = e.target.checked;
    if (e.target.id === "r-total") { renderSplit(); updateSum(); }
    const f = e.target.dataset.f;
    if (f) {
      const i = receipt.items[+e.target.closest(".r-item").dataset.k];
      if (f === "product") {
        i.product = e.target.value.trim();
        if (!i.name) i.name = i.product;
        // Ad değiştiyse ve kategori elle seçilmediyse öğrenilmiş kural / tahmin yeniden denenir
        if (i.src !== "elle") { const r = cat.itemCategory({ ...i, category: "" }, receipt.storeCat); i.categoryId = r.id; i.src = r.src; e.target.closest(".r-item").querySelector("[data-item]").value = r.id; }
      } else if (f === "qty") i.qty = c.helpers.parseAmount(e.target.value) || null;
      else if (f === "unit") i.unit = e.target.value;
      else if (f === "total") i.total = c.helpers.parseAmount(e.target.value) || null;
      else if (f === "group") i.group = e.target.value;
      i.unitPrice = null; // kaydederken miktar ve tutardan yeniden hesaplanır
      renderSplit();
      updateSum();
    }
    if (e.target.id === "r-date") { receipt.date = e.target.value; receipt.dateMissing = false; receipt.useBank = undefined; renderReceipt(); }
  });

  $("#receipt-result").addEventListener("click", (e) => {
    if (e.target.closest("#r-add")) {
      receipt.items.push({ name: "", product: "", group: "Diğer", qty: 1, unit: "", total: null, categoryId: receipt.storeCat || cat.otherCat("expense"), src: "elle" });
      renderReceipt();
      const rows = document.querySelectorAll(".r-item .r-name");
      rows[rows.length - 1]?.focus();
    } else if (e.target.closest("[data-del]")) {
      receipt.items.splice(+e.target.closest("[data-del]").dataset.del, 1);
      renderReceipt();
    } else if (e.target.closest("#r-fix-total")) {
      receipt.total = Math.round(receipt.sum * 100) / 100;
      $("#r-total").value = String(receipt.total).replace(".", ",");
      receipt.useBank = undefined; // tutar değişti: banka eşleşmesi yeniden aranır
      renderReceipt();
    }
  });
  c.helpers.$$(".receipt-input").forEach((inp) => inp.addEventListener("change", onReceiptFile));
  $("#receipt-save").addEventListener("click", async () => {
    const total = c.helpers.parseAmount($("#r-total").value);
    if (!(total > 0)) return toast("Toplam geçersiz");
    const store = $("#r-store").value.trim();
    const items = receipt.items.filter((i) => (i.product || i.name || "").trim() || Number(i.total) > 0).map((i) => ({
      name: String(i.name || "").slice(0, 120), product: String(i.product || i.name || "").slice(0, 80),
      brand: String(i.brand || "").slice(0, 40), group: String(i.group || "Diğer").slice(0, 40),
      qty: Number(i.qty) || null, unit: String(i.unit || "").slice(0, 10),
      unitPrice: Number(i.unitPrice) || (Number(i.total) && Number(i.qty) ? Math.round((i.total / i.qty) * 100) / 100 : null),
      total: Number(i.total) || null, categoryId: i.categoryId || null,
    }));
    const date = $("#r-date").value;
    const chain = String(receipt.chain || store).slice(0, 100);
    const { splits, categoryId } = cat.buildSplits(items, total);
    const mainCat = categoryId || receipt.storeCat || cat.otherCat("expense");
    const uid = c.state.user.uid;
    try {
      const bank = receipt.useBank && receipt.bank?.tx;
      const work = !!receipt.work;
      // İş harcaması: kategori dağılımı ve öğrenme yok, tutar avans hesabına gider
      const kind = work ? { type: cat.WORK, dir: "out", categoryId: cat.WORK } : null;
      if (bank && work) {
        await c.fb.updateTransaction(uid, bank.id, { ...kind, store: chain, items, splits: c.fb.removeField(),
          match: "both", bankNote: bank.bankNote || bank.note, bankDate: bank.date, receiptDate: date });
        toast("İş harcaması banka kaydıyla eşleşti");
      } else if (work) {
        await c.fb.addTransaction(uid, { ...kind, amount: total, currency: "TRY", date, note: store ? `${store} fişi` : "Fiş",
          store: chain, items, member: "", planned: false, source: "receipt", match: "receipt" });
        toast("İş harcaması kaydedildi");
      } else if (bank) {
        // Banka kaydı tutarın kaynağıdır; fiş mağazayı, ürünleri ve kategori dağılımını ekler
        await c.fb.updateTransaction(uid, bank.id, {
          store: chain, items, categoryId: mainCat, splits: splits || c.fb.removeField(),
          match: "both", bankNote: bank.bankNote || bank.note, bankDate: bank.date, receiptDate: date,
        });
        toast("Fiş banka kaydıyla eşleşti");
      } else {
        const data = { type: "expense", amount: total, currency: "TRY", categoryId: mainCat, date,
          note: store ? `${store} fişi` : "Fiş", store: chain, items, member: "", planned: false, source: "receipt", match: "receipt",
          // Önerilen banka eşleşmesini kullanıcı bilerek kaldırdıysa otomatik birleştirilmez
          ...(receipt.bank && !receipt.useBank ? { noMerge: true } : {}) };
        if (splits) data.splits = splits;
        await c.fb.addTransaction(uid, data);
        toast("Fiş kaydedildi");
      }
      if (work) return rdlg.close();
      // Ürün ve mağaza kategorilerini öğren
      const seen = new Set();
      items.forEach((i) => { const k = c.fb.productKey(i.product || i.name); if (k && !seen.has(k)) { seen.add(k); cat.learnProduct(i.product || i.name, i.categoryId); } });
      cat.learnMerchant(chain, mainCat);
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
