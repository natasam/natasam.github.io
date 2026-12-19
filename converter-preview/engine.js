// Statement engine: PDF -> rows of a table, in the browser. Nothing is sent anywhere.
// Rule: the engine decides structure (columns, rows, what is a header or footer); it never changes a value.
import * as pdfjs from './vendor/pdf.min.mjs';
pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs', import.meta.url).href;

const MONTHS = { jan: 1, feb: 2, mar: 3, mär: 3, apr: 4, may: 5, mai: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, okt: 10, nov: 11, dec: 12, dez: 12 };
const PAGE_NO = /^\W*(page|seite|blatt|s\.|p\.)?\s*#+(\s*(of|von|\/)\s*#+)?\W*$/i;
const OPENING = /(alter|anfangs|vortrag|opening|previous|beginning|brought forward|saldo vom|kontostand am)/i;
const CLOSING = /(neuer|end|schluss|closing|ending|carried forward|new balance)/i;

/** "1.234,56", "1,234.56", "1.250,00-", "89,90 S", "3.180,00 H", "(45.00)", "120.00 CR" -> number, else null. */
export function parseAmount(text) {
  let t = String(text).trim().replace(/[€$£]|EUR|USD|GBP|CHF/gi, '').replace(/\u2212/g, '-').trim();
  if (!/\d/.test(t)) return null;
  let sign = 1;
  const suffix = t.match(/\s*(S|H|CR|DR|C|D|-|\+)$/i);
  if (suffix && /\d/.test(t.slice(0, suffix.index))) {
    const s = suffix[1].toUpperCase();
    if (s === 'S' || s === 'DR' || s === 'D' || s === '-') sign = -1;
    t = t.slice(0, suffix.index).trim();
  }
  if (/^\(.*\)$/.test(t)) { sign = -1; t = t.slice(1, -1); }
  if (/^[+-]/.test(t)) { if (t[0] === '-') sign = -sign; t = t.slice(1).trim(); }
  t = t.replace(/[\s']/g, '');
  if (!/^\d{1,3}([.,]\d{3})*([.,]\d{1,2})?$|^\d+([.,]\d{1,2})?$/.test(t)) return null;
  const c = t.lastIndexOf(','), d = t.lastIndexOf('.');
  if (c >= 0 && d >= 0) t = c > d ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
  else if (c >= 0) t = /,\d{1,2}$/.test(t) ? t.replace(',', '.') : t.replace(/,/g, '');
  else if (d >= 0 && !/\.\d{1,2}$/.test(t)) t = t.replace(/\./g, '');
  const n = Number(t);
  return Number.isFinite(n) ? sign * n : null;
}

/** Date text -> {y,m,d} (y may be null when the statement prints only day and month), else null. */
export function parseDate(text, dayFirst = true) {
  const t = String(text).trim();
  let m;
  if ((m = t.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})?$/))) return mk(m[3], m[2], m[1]);
  if ((m = t.match(/^(\d{4})-(\d{2})-(\d{2})$/))) return mk(m[1], m[2], m[3]);
  if ((m = t.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4}|\d{2})$/))) return dayFirst ? mk(m[3], m[2], m[1]) : mk(m[3], m[1], m[2]);
  if ((m = t.match(/^(\d{1,2})\.?\s+([A-Za-zä]{3,4})\.?,?\s+(\d{4}|\d{2})$/)) && MONTHS[m[2].toLowerCase()]) return mk(m[3], MONTHS[m[2].toLowerCase()], m[1]);
  if ((m = t.match(/^([A-Za-zä]{3,4})\.?\s+(\d{1,2}),?\s+(\d{4})$/)) && MONTHS[m[1].toLowerCase()]) return mk(m[3], MONTHS[m[1].toLowerCase()], m[2]);
  return null;
  function mk(y, mo, d) {
    y = y == null || y === '' ? null : Number(y) + (String(y).length === 2 ? 2000 : 0); mo = Number(mo); d = Number(d);
    return mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? { y, m: mo, d } : null;
  }
}

async function pageRows(page) {
  const view = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const words = [];
  for (const it of content.items) {
    if (!it.str || !it.str.trim()) continue;
    const x = it.transform[4], h = it.height || Math.abs(it.transform[3]) || 9, top = view.height - it.transform[5] - h;
    // A run can hold several words; cut it at spaces so columns can be found, sharing the width by characters.
    const per = it.width / Math.max(1, it.str.length);
    let pos = 0;
    for (const part of it.str.split(/(\s+)/)) {
      if (part.trim()) words.push({ text: part, x0: x + pos * per, x1: x + (pos + part.length) * per, top, h });
      pos += part.length;
    }
  }
  const rows = [];
  for (const w of words.sort((a, b) => a.top - b.top || a.x0 - b.x0)) {
    const row = rows.find(r => Math.abs(r.top - w.top) <= 0.45 * Math.max(r.h, w.h));
    if (row) row.words.push(w); else rows.push({ top: w.top, h: w.h, words: [w], H: view.height, W: view.width, page: page.pageNumber });
  }
  for (const r of rows) {
    r.words.sort((a, b) => a.x0 - b.x0);
    r.text = r.words.map(w => w.text).join(' ');
    r.parts = []; let cur = [r.words[0].text];
    for (let i = 1; i < r.words.length; i++) {
      if (r.words[i].x0 - r.words[i - 1].x1 > 30) { r.parts.push(cur.join(' ')); cur = []; }
      cur.push(r.words[i].text);
    }
    r.parts.push(cur.join(' '));
  }
  return rows.sort((a, b) => a.top - b.top);
}

function dropFurniture(pages) {
  const seen = new Map(), key = t => t.replace(/\d+/g, '#').trim().toLowerCase();
  const edge = r => r.top < 0.08 * r.H || r.top + r.h > 0.94 * r.H;
  for (const rows of pages) for (const k of new Set(rows.filter(edge).flatMap(r => r.parts.map(key)))) seen.set(k, (seen.get(k) || 0) + 1);
  const need = Math.max(2, 0.4 * pages.length);
  return pages.map(rows => rows.filter(r => !(edge(r) && r.parts.map(key).every(k => seen.get(k) >= need || PAGE_NO.test(k)))));
}

/** Column edges: x positions that stay empty down the rows that carry an amount. */
function findCuts(dataRows, width) {
  const covered = new Float32Array(Math.ceil(width) + 2);
  for (const r of dataRows) for (const w of r.words) for (let x = Math.floor(w.x0); x <= Math.ceil(w.x1); x++) covered[x]++;
  const limit = 0.04 * dataRows.length, cuts = [];
  for (let x = 0; x < covered.length;) {
    if (covered[x] > limit) { x++; continue; }
    const start = x; while (x < covered.length && covered[x] <= limit) x++;
    if (x - start >= 7 && start > 0 && x < covered.length) cuts.push((start + x) / 2);
  }
  return cuts;
}

const cellsOf = (row, cuts) => {
  const cells = Array(cuts.length + 1).fill('');
  for (const w of row.words) {
    const i = cuts.filter(c => (w.x0 + w.x1) / 2 > c).length;
    cells[i] = (cells[i] + ' ' + w.text).trim();
  }
  return cells;
};

export async function readStatement(data) {
  const pdf = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
  let pages = [];
  for (let i = 1; i <= pdf.numPages; i++) pages.push(await pageRows(await pdf.getPage(i)));
  const totalWords = pages.flat().reduce((n, r) => n + r.words.length, 0);
  if (totalWords < 5) return { error: 'scan', pages: pdf.numPages };
  pages = dropFurniture(pages);
  const all = pages.flat();
  const hasAmount = r => r.words.some((w, i) => i > 0 && /[.,]\d{2}\D{0,3}$/.test(w.text) && parseAmount(w.text) !== null);
  const hasDate = r => [1, 2, 3].some(n => parseDate(r.words.slice(0, n).map(w => w.text).join(' ')));
  const dataRows = all.filter(r => hasAmount(r) && hasDate(r));
  if (dataRows.length < 2) return { error: 'no-table', pages: pdf.numPages };
  const cuts = findCuts(dataRows, Math.max(...all.map(r => r.W)));
  const ncol = cuts.length + 1;

  // Roles of the columns, from the rows that are certainly transactions.
  const grid = dataRows.map(r => cellsOf(r, cuts));
  const share = (i, test) => grid.filter(c => test(c[i])).length / grid.length;
  const dateCols = [...Array(ncol).keys()].filter(i => share(i, c => parseDate(c)) > 0.6);
  const numCols = [...Array(ncol).keys()].filter(i => !dateCols.includes(i) && share(i, c => c === '' || parseAmount(c) !== null) > 0.9 && grid.some(c => /[.,]\d{2}\D{0,3}$/.test(c[i]) && parseAmount(c[i]) !== null));
  const textCols = [...Array(ncol).keys()].filter(i => !dateCols.includes(i) && !numCols.includes(i));

  let header = null, opening = null, closing = null, skipped = 0;
  const rows = [], src = [];
  const firstData = all.indexOf(dataRows[0]);
  for (let i = 0; i < all.length; i++) {
    const r = all[i], cells = cellsOf(r, cuts);
    const isData = dateCols.some(c => parseDate(cells[c])) && numCols.some(c => parseAmount(cells[c]) !== null);
    if (isData) { rows.push(cells); src.push({ page: r.page, top: r.top }); continue; }
    // Amounts on a line that is not a transaction (opening and closing balance); "2.544,63 S" is two words.
    const nums = r.words.map((w, k) => /[.,]\d{2}/.test(w.text) ? parseAmount(w.text + (/^(S|H|CR|DR|-)$/i.test(r.words[k + 1]?.text ?? '') ? ' ' + r.words[k + 1].text : '')) : null).filter(n => n !== null);
    if (nums.length && OPENING.test(r.text) && !CLOSING.test(r.text) && opening === null) { opening = nums[nums.length - 1]; continue; }
    if (nums.length && CLOSING.test(r.text)) { closing = nums[nums.length - 1]; continue; }
    if (cells.join(' ') === (header || []).join(' ')) continue;  // header repeated on a later page
    if (i < firstData) {
      if (!nums.length && cells.filter(Boolean).length >= Math.min(3, ncol)) header = cells;
      continue;
    }
    // A line without date and amount directly under a transaction continues its description.
    const onlyText = !nums.length && textCols.some(c => cells[c]) && dateCols.every(c => !cells[c]);
    const prev = all[i - 1];
    if (onlyText && rows.length && prev && prev.page === r.page && r.top - prev.top < 2.2 * r.h) {
      const last = rows[rows.length - 1];
      for (const c of textCols) if (cells[c]) last[c] = (last[c] + ' ' + cells[c]).trim();
      continue;
    }
    skipped++;
  }
  if (!header || header.length !== ncol) header = Array.from({ length: ncol }, (_, i) => dateCols.includes(i) ? 'Date' : numCols.includes(i) ? 'Amount' : 'Description');

  // Day/month order for 03/04/2026-style dates: decided by a value that can only be a day.
  const slash = rows.flatMap(r => dateCols.map(c => r[c].match(/^(\d{1,2})[\/-](\d{1,2})[\/-]\d{2,4}$/))).filter(Boolean);
  const dayFirst = !slash.some(m => Number(m[2]) > 12) || slash.some(m => Number(m[1]) > 12);
  const ambiguousDates = slash.length > 0 && !slash.some(m => Number(m[1]) > 12 || Number(m[2]) > 12);

  const typed = rows.map(r => r.map((c, i) => dateCols.includes(i) ? (parseDate(c, dayFirst) ? { date: parseDate(c, dayFirst), text: c } : c)
    : numCols.includes(i) ? (parseAmount(c) ?? c) : c));
  return { header, rows: typed, src, dateCols, numCols, textCols, opening, closing, skipped, pages: pdf.numPages, ambiguousDates, check: checkBalance(typed, numCols, opening, closing) };
}

/** Does the table add up? Tries the layouts statements use and reports the one that fits. */
export function checkBalance(rows, numCols, opening, closing) {
  const v = (r, c) => (typeof r[c] === 'number' ? r[c] : null);
  const eq = (a, b) => Math.abs(a - b) < 0.005;
  const modes = [];
  if (numCols.length >= 2) {
    const bal = numCols[numCols.length - 1], rest = numCols.slice(0, -1);
    const delta = [r => rest.reduce((s, c) => s + (v(r, c) ?? 0), 0)];
    if (rest.length === 2) { delta.push(r => (v(r, rest[1]) ?? 0) - Math.abs(v(r, rest[0]) ?? 0)); delta.push(r => Math.abs(v(r, rest[0]) ?? 0) - (v(r, rest[1]) ?? 0)); }
    if (rest.length === 1) delta.push(r => -(v(r, rest[0]) ?? 0));
    for (const d of delta) {
      const bad = [];
      for (let i = 1; i < rows.length; i++) {
        const p = v(rows[i - 1], bal), b = v(rows[i], bal);
        if (p === null || b === null || !eq(p + d(rows[i]), b)) bad.push(i);
      }
      const first = v(rows[0], bal), startsRight = opening === null || first === null || eq(opening + d(rows[0]), first);
      modes.push({ kind: 'running', checked: rows.length - 1, bad, startsRight, endsRight: closing === null || eq(v(rows[rows.length - 1], bal) ?? NaN, closing), balanceCol: bal });
    }
  }
  const best = modes.sort((a, b) => a.bad.length - b.bad.length)[0];
  if (best && best.bad.length <= 0.2 * rows.length) return best;
  if (opening !== null && closing !== null && numCols.length) {
    for (const cols of [numCols, numCols.slice(0, 1)]) {
      const sum = rows.reduce((s, r) => s + cols.reduce((t, c) => t + (v(r, c) ?? 0), 0), 0);
      if (eq(opening + sum, closing)) return { kind: 'total', checked: rows.length, bad: [], startsRight: true, endsRight: true };
    }
    return { kind: 'total', checked: rows.length, bad: [], startsRight: true, endsRight: false, totalMismatch: true };
  }
  return { kind: 'none', checked: 0, bad: [] };
}

// ---------- export ----------
const iso = d => `${d.y ?? '0000'}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
export function toCsv(result, { delimiter = ',', decimal = '.' } = {}) {
  const q = s => /["\n\r]/.test(s) || s.includes(delimiter) ? '"' + s.replace(/"/g, '""') + '"' : s;
  const cell = c => typeof c === 'number' ? c.toFixed(2).replace('.', decimal) : c && c.date ? (c.date.y ? iso(c.date) : c.text) : String(c);
  return '\ufeff' + [result.header, ...result.rows].map(r => r.map(c => q(cell(c))).join(delimiter)).join('\r\n') + '\r\n';
}

export function toXlsx(result, sheetName = 'Statement') {
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  const col = i => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s; return s; };
  const serial = d => Math.round((Date.UTC(d.y, d.m - 1, d.d) - Date.UTC(1899, 11, 30)) / 86400000);
  const row = (cells, r, head) => `<row r="${r}">` + cells.map((c, i) => {
    const ref = `${col(i)}${r}`;
    if (typeof c === 'number') return `<c r="${ref}" s="2"><v>${c}</v></c>`;
    if (c && c.date) return c.date.y ? `<c r="${ref}" s="1"><v>${serial(c.date)}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${esc(c.text)}</t></is></c>`;
    return `<c r="${ref}" t="inlineStr"${head ? ' s="3"' : ''}><is><t xml:space="preserve">${esc(c)}</t></is></c>`;
  }).join('') + '</row>';
  const widths = result.header.map((h, i) => Math.min(60, Math.max(11, ...[h, ...result.rows.map(r => r[i])].map(c => String(c && c.date ? c.text : c).length + 2))));
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${row(result.header, 1, true)}${result.rows.map((r, i) => row(r, i + 2)).join('')}</sheetData></worksheet>`;
  const files = {
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${esc(sheetName).slice(0, 31)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="4"><xf/><xf numFmtId="14" applyNumberFormat="1"/><xf numFmtId="164" applyNumberFormat="1"/><xf fontId="1" applyFont="1"/></cellXfs></styleSheet>`,
    'xl/worksheets/sheet1.xml': sheet,
  };
  const enc = new TextEncoder();
  return globalThis.fflate.zipSync(Object.fromEntries(Object.entries(files).map(([k, s]) => [k, enc.encode(s)])));
}
