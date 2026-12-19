import { readStatement, toCsv, toXlsx } from './engine.js';

const out = document.getElementById('out'), drop = document.getElementById('drop'), pick = document.getElementById('pick');
const fmt = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

function statusOf(r) {
  const c = r.check;
  if (c.kind === 'none') return ['warn', 'No balance to check against on this statement. Please compare a few rows with the original.'];
  if (c.kind === 'total') return c.totalMismatch
    ? ['bad', `The rows do not add up: opening ${fmt.format(r.opening)} plus all rows is not the printed closing balance ${fmt.format(r.closing)}. A row may be missing or misread.`]
    : ['ok', `The numbers add up: opening ${fmt.format(r.opening)} plus ${r.rows.length} rows equals the printed closing balance ${fmt.format(r.closing)}.`];
  const notes = [];
  if (!c.startsRight) notes.push('the first row does not follow from the opening balance');
  if (!c.endsRight) notes.push('the last balance differs from the printed closing balance');
  if (c.bad.length || notes.length) return [c.bad.length > 3 ? 'bad' : 'warn', `${c.bad.length} of ${c.checked} rows do not follow from the row before${notes.length ? '; ' + notes.join('; ') : ''}. They are marked below.`];
  return ['ok', `The numbers add up: each of the ${c.checked + 1} rows follows from the balance before it${r.closing !== null ? ' and ends at the printed closing balance' : ''}.`];
}

function download(bytes, name, type) {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = el('a', { href: url, download: name }); document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function render(name, r) {
  const card = el('section', { className: 'file' });
  if (r.error) {
    card.append(el('h2', {}, name), el('div', { className: 'status bad', textContent: r.error === 'scan'
      ? 'This PDF is a scan (a picture of the pages), so there is no text to read. Scans are not supported in this preview.'
      : r.error === 'no-table' ? 'No transaction table found in this PDF.' : 'This file could not be read: ' + r.error }));
    return card;
  }
  const [cls, msg] = statusOf(r);
  card.append(el('h2', {}, name, el('span', { textContent: `${r.pages} page${r.pages > 1 ? 's' : ''} · ${r.rows.length} rows${r.skipped ? ` · ${r.skipped} other lines left out` : ''}` })),
    el('div', { className: 'status ' + cls, textContent: msg + (r.ambiguousDates ? ' Dates like 03/04 could be day/month or month/day; read as day/month.' : '') }));
  const table = el('table'), bad = new Set(r.check.bad);
  table.append(el('thead', {}, el('tr', {}, ...r.header.map((h, i) => el('th', { textContent: h, className: r.numCols.includes(i) ? 'num' : '' })))));
  const body = el('tbody');
  r.rows.forEach((row, i) => body.append(el('tr', { className: bad.has(i) ? 'flag' : '' }, ...row.map((c, k) =>
    el('td', { className: r.numCols.includes(k) ? 'num' : '', textContent: typeof c === 'number' ? fmt.format(c) : c && c.date ? c.text : c })))));
  table.append(body);
  const base = name.replace(/\.pdf$/i, '');
  card.append(el('div', { className: 'scroll' }, table), el('div', { className: 'actions' },
    el('button', { className: 'btn', textContent: 'Download Excel', onclick: () => download(toXlsx(r), base + '.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') }),
    el('button', { className: 'btn ghost', textContent: 'Download CSV', onclick: () => download(toCsv(r), base + '.csv', 'text/csv') }),
    el('small', { textContent: 'Dates and amounts are real dates and numbers in Excel.' })));
  return card;
}

async function handle(files) {
  for (const f of files) {
    const wait = el('section', { className: 'file' }, el('h2', {}, f.name, el('span', { textContent: 'reading…' })));
    out.prepend(wait);
    let r;
    try { r = await readStatement(new Uint8Array(await f.arrayBuffer())); }
    catch (e) { r = { error: e && e.name === 'PasswordException' ? 'it is password-protected' : String(e && e.message || e) }; }
    window.__last = r;
    wait.replaceWith(render(f.name, r));
  }
}

pick.addEventListener('change', () => { handle([...pick.files]); pick.value = ''; });
for (const ev of ['dragenter', 'dragover']) drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); });
for (const ev of ['dragleave', 'drop']) drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); });
drop.addEventListener('drop', e => handle([...e.dataTransfer.files].filter(f => /pdf$/i.test(f.type) || /\.pdf$/i.test(f.name))));
window.__convert = async bytes => readStatement(bytes);
