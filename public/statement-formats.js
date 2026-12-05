// Statement files that are not CSV, turned into CSV text ON THIS DEVICE, so the rest of the pipeline (the server's src/audit.ts on the default path,
// the redactor and the on-device finder on the opt-in path) reads them like any CSV export. Nothing here talks to a server.
//   Excel (.xlsx)                    -> xlsxToCsv(bytes): the first worksheet, cells as they show (text, numbers, dates as YYYY-MM-DD)
//   ISO 20022 camt.052/053/054 (XML) -> camtToCsv(text): one row per booking: Date, Description, Debit, Credit, Currency
//   PDF text or OCR words            -> itemsCsv(items, { yDown }): one row per transaction line (Date, Description, Amount); a description
//                                       that wraps onto the next line(s) is joined to its transaction (mergeWrapped)
// Pure functions, no DOM. Works in the browser (window.SZFormats) and in Node tests (globalThis.SZFormats).
(function (root) {
  'use strict';

  const csvCell = (v) => { const s = String(v == null ? '' : v); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const toCsv = (rows) => rows.map((r) => r.map(csvCell).join(',')).join('\n');
  /** File (or {name, type}) -> is it an Excel workbook / an XML file? Old .xls files are recognised too, to say they cannot be read. */
  const isXlsx = (f) => /\.xlsx?$/i.test(f.name || '') || f.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const isXml = (f) => /\.xml$/i.test(f.name || '') || /^(?:application|text)\/xml$/.test(f.type || '');

  // ================================================================ Excel (.xlsx)
  // An .xlsx file is a zip of XML files. Only what a statement needs is read: the shared strings, the cell styles (to tell a date from a
  // number) and the first worksheet. No formulas are evaluated: a formula cell shows the value Excel saved with it.
  const u16 = (b, o) => b[o] | (b[o + 1] << 8);
  const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  /** The zip's file list: name -> { method, offset, size } (from the central directory at the end of the file). */
  function zipEntries(b) {
    let end = -1;
    for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (u32(b, i) === 0x06054b50) { end = i; break; }
    if (end < 0) throw new Error('That Excel file could not be opened (it is not an .xlsx file, or it is damaged). Save it again as .xlsx or CSV.');
    const out = new Map();
    let p = u32(b, end + 16);
    for (let n = u16(b, end + 10); n > 0 && u32(b, p) === 0x02014b50; n--) {
      const nameLen = u16(b, p + 28), extra = u16(b, p + 30), comment = u16(b, p + 32);
      const name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nameLen));
      out.set(name, { method: u16(b, p + 10), size: u32(b, p + 20), local: u32(b, p + 42) });
      p += 46 + nameLen + extra + comment;
    }
    return out;
  }
  // Limits against a hostile or broken file (a "zip bomb", a sheet with a row number in the billions): what is read stays small.
  const MAX_UNZIPPED = 30 * 1024 * 1024, MAX_ROW = 100000, MAX_COL = 200, MAX_CELLS = 1000000, MAX_XML_CHARS = 30 * 1024 * 1024;
  const TOO_BIG = 'That file is too large to read here. Save the statement as CSV (or with fewer months) and try again.';
  /** Inflates a raw deflate stream and stops, with an error, as soon as more than budget.left bytes have come out (the budget is shared by all parts of one workbook). */
  async function inflateRaw(bytes, budget) {
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const parts = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > budget.left) { await reader.cancel().catch(() => {}); throw new Error(TOO_BIG); }
      parts.push(value);
    }
    budget.left -= total;
    const out = new Uint8Array(total);
    let at = 0;
    for (const part of parts) { out.set(part, at); at += part.length; }
    return out;
  }
  async function zipText(b, entries, name, budget) {
    const e = entries.get(name);
    if (!e) return null;
    if (u32(b, e.local) !== 0x04034b50) throw new Error('That Excel file is damaged.');
    const start = e.local + 30 + u16(b, e.local + 26) + u16(b, e.local + 28), data = b.subarray(start, start + e.size);
    if (e.method === 0) { if (data.length > budget.left) throw new Error(TOO_BIG); budget.left -= data.length; return new TextDecoder().decode(data); }
    if (e.method === 8) return new TextDecoder().decode(await inflateRaw(data, budget));
    throw new Error('That Excel file uses a compression this page cannot read. Save it again as .xlsx or CSV.');
  }
  const unescapeXml = (s) => s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(lt|gt|amp|quot|apos));/gi, (m, d, x, n) => (d ? String.fromCodePoint(+d) : x ? String.fromCodePoint(parseInt(x, 16)) : { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[n.toLowerCase()]));
  const attr = (attrs, name) => { const m = new RegExp('(?:^|\\s)' + name + '="([^"]*)"').exec(attrs); return m ? unescapeXml(m[1]) : null; };
  /**
   * The elements called `name` (any namespace prefix) in xml, in order, found in ONE pass with indexOf: no regex backtracking, so a hostile file with thousands of
   * unclosed tags cannot make it quadratic. Returns [{ attrs, inner, raw }]; inner is '' for <x/>. An element without a closing tag ends the search.
   * Elements of the same name inside each other are not nested (the first closing tag ends it), like the lazy regexes this replaces.
   */
  function tags(xml, name) {
    const out = [];
    let i = 0;
    for (;;) {
      i = xml.indexOf('<', i);
      if (i < 0) break;
      let j = i + 1;
      while (j < xml.length && !' \t\r\n/>'.includes(xml[j])) j++;
      const tag = xml.slice(i + 1, j), local = tag.slice(tag.lastIndexOf(':') + 1);
      if (!tag || tag[0] === '/' || tag[0] === '!' || tag[0] === '?' || local !== name) { i = j; continue; }
      const gt = xml.indexOf('>', j);
      if (gt < 0) break;
      const attrs = xml.slice(j, xml[gt - 1] === '/' ? gt - 1 : gt);
      if (xml[gt - 1] === '/') { out.push({ at: i, attrs, inner: '', raw: xml.slice(i, gt + 1) }); i = gt + 1; continue; }
      const close = '</' + tag + '>', end = xml.indexOf(close, gt + 1);
      if (end < 0) break;
      out.push({ at: i, attrs, inner: xml.slice(gt + 1, end), raw: xml.slice(i, end + close.length) });
      i = end + close.length;
    }
    return out;
  }
  /** xml without the elements called `name` (see tags). */
  function without(xml, name) {
    let out = '', at = 0;
    for (const t of tags(xml, name)) { out += xml.slice(at, t.at); at = t.at + t.raw.length; }
    return out + xml.slice(at);
  }
  /** Only the text of xml: every tag cut out, in one pass. */
  function textOf(xml) {
    let out = '', i = 0;
    for (;;) {
      const lt = xml.indexOf('<', i);
      if (lt < 0) return out + xml.slice(i);
      out += xml.slice(i, lt);
      const gt = xml.indexOf('>', lt);
      if (gt < 0) return out;
      i = gt + 1;
    }
  }
  /** The text of a string item (<si> or <is>): every <t> run, without the phonetic guides (<rPh>). */
  const runText = (xml) => tags(without(xml, 'rPh'), 't').map((t) => unescapeXml(t.inner)).join('');
  /** Built-in number formats that show a date (14-17, 22, and the East Asian ones 27-36, 50-58). Times alone (18-21, 45-47) are not dates. */
  const BUILTIN_DATE = new Set([14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
  const isDateFormat = (code) => { const c = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, ''); return /[dy]/i.test(c) || (/m/i.test(c) && !/[hs]/i.test(c) && !/0|#/.test(c)); };
  /** Excel day number -> YYYY-MM-DD (1900 system: day 60 is the 29 February 1900 that never was; 1904 system for old Mac files). */
  function serialDate(n, date1904) {
    const ms = Math.round((date1904 ? n + 1462 : n < 61 ? n + 1 : n) * 864e5) + Date.UTC(1899, 11, 30);
    return new Date(ms).toISOString().slice(0, 10);
  }
  /** A number as a statement prints it: money with two decimals, whole numbers as they are. */
  const numberText = (n) => (Number.isInteger(n) ? String(n) : Math.abs(n * 100 - Math.round(n * 100)) < 1e-6 ? n.toFixed(2) : String(n));
  const colIndex = (ref) => { const m = /^([A-Z]+)/.exec(ref || ''); if (!m) return -1; let n = 0; for (const c of m[1]) n = n * 26 + c.charCodeAt(0) - 64; return n - 1; };

  /** The cells of the first worksheet, as rows of strings. bytes: the .xlsx file (Uint8Array or ArrayBuffer). */
  async function xlsxRows(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (b[0] === 0xd0 && b[1] === 0xcf) throw new Error('Old Excel files (.xls) cannot be read here. Open it in Excel and save it as .xlsx or CSV.');
    if (u32(b, 0) !== 0x04034b50) throw new Error('That Excel file could not be opened (it is not an .xlsx file, or it is damaged). Save it again as .xlsx or CSV.');
    const z = zipEntries(b);
    const budget = { left: MAX_UNZIPPED };
    const book = await zipText(b, z, 'xl/workbook.xml', budget), rels = await zipText(b, z, 'xl/_rels/workbook.xml.rels', budget);
    const shared = await zipText(b, z, 'xl/sharedStrings.xml', budget), styles = await zipText(b, z, 'xl/styles.xml', budget);
    // the first sheet of the workbook (its tab order), found through the relationships; else the lowest-numbered sheet file
    let sheetPath = null;
    const first = book && tags(book, 'sheet')[0];
    const rid = first && (attr(first.attrs, 'r:id') || attr(first.attrs, '[\\w]+:id'));
    if (rid && rels) {
      for (const m of tags(rels, 'Relationship')) {
        if (attr(m.attrs, 'Id') !== rid) continue;
        const t = attr(m.attrs, 'Target') || '';
        sheetPath = t.startsWith('/') ? t.slice(1) : 'xl/' + t.replace(/^\.\//, '');
      }
    }
    if (!sheetPath || !z.has(sheetPath)) sheetPath = [...z.keys()].filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort((p, q) => parseInt(p.slice(19), 10) - parseInt(q.slice(19), 10))[0];
    const sheet = sheetPath && await zipText(b, z, sheetPath, budget);
    if (!sheet) throw new Error('That Excel file has no worksheet.');
    const strings = shared ? tags(shared, 'si').map((t) => runText(t.inner)) : [];
    const date1904 = !!book && /date1904="(?:1|true)"/.test((tags(book, 'workbookPr')[0] || { attrs: '' }).attrs);
    // style index -> is it a date format?
    const custom = new Map();
    if (styles) for (const m of tags(styles, 'numFmt')) custom.set(+attr(m.attrs, 'numFmtId'), attr(m.attrs, 'formatCode') || '');
    const xfs = styles ? (tags(styles, 'cellXfs')[0] || { inner: '' }).inner : '';
    const dateStyle = tags(xfs, 'xf').map((m) => { const id = +(attr(m.attrs, 'numFmtId') || 0); return custom.has(id) ? isDateFormat(custom.get(id)) : BUILTIN_DATE.has(id); });

    const data = (tags(sheet, 'sheetData')[0] || { inner: '' }).inner;
    const rows = [];
    let cellCount = 0;
    for (const rm of tags(data, 'row')) {
      const r = +(attr(rm.attrs, 'r') || rows.length + 1) - 1;
      if (!(r >= 0) || r >= MAX_ROW) throw new Error(TOO_BIG);
      const cells = [];
      let next = 0;
      for (const cm of tags(rm.inner, 'c')) {
        const a = cm.attrs, body = cm.inner;
        let i = colIndex(attr(a, 'r')); if (i < 0) i = next; next = i + 1;
        if (i >= MAX_COL || ++cellCount > MAX_CELLS) throw new Error(TOO_BIG);
        const t = attr(a, 't') || 'n', v = ((tags(body, 'v')[0]) || {}).inner;
        let s = '';
        if (t === 's') s = strings[+v] ?? '';
        else if (t === 'inlineStr') s = runText(((tags(body, 'is')[0]) || {}).inner || '');
        else if (t === 'str' || t === 'e') s = v != null ? unescapeXml(v) : '';
        else if (t === 'b') s = v === '1' ? 'TRUE' : v === '0' ? 'FALSE' : '';
        else if (t === 'd') s = v != null ? unescapeXml(v).slice(0, 10) : '';
        else if (v != null && v !== '') {
          const n = Number(v);
          s = !Number.isFinite(n) ? unescapeXml(v) : dateStyle[+(attr(a, 's') || 0)] && n > 0 && n < 2958466 ? serialDate(n, date1904) : numberText(n);
        }
        cells[i] = s.replace(/\r\n?/g, '\n');
      }
      rows[r] = Array.from(cells, (c) => c ?? '');
    }
    return Array.from(rows, (r) => r || []);
  }
  /** .xlsx bytes -> CSV text (comma separated, quoted where needed). Empty rows stay empty lines (they end a table, as in a CSV export). */
  async function xlsxToCsv(bytes) {
    const rows = await xlsxRows(bytes);
    if (!rows.some((r) => r.some((c) => c.trim()))) throw new Error('That Excel file is empty (its first worksheet has no cells).');
    return toCsv(rows.map((r) => { let n = r.length; while (n && !r[n - 1]) n--; return r.slice(0, n); }));
  }

  // ================================================================ ISO 20022 camt.052 / camt.053 / camt.054
  // The XML statement every Swiss bank delivers. One row per booking (<Ntry>); a batch booking whose transactions carry their own amounts gives one row
  // per transaction. The description is the other party (the creditor of a payment, the debtor of a credit), the remittance text and the bank's
  // additional texts. The account owner (<Acct><Ownr>) is not in any row.
  const CAMT = /<(?:\w+:)?(?:BkToCstmrStmt|BkToCstmrAcctRpt|BkToCstmrDbtCdtNtfctn)\b/;
  const isCamt = (text) => CAMT.test(text || '');
  function camtRows(xml) {
    if (!isCamt(xml)) throw new Error('That XML file is not a bank statement in the ISO 20022 format (camt.052, camt.053 or camt.054).');
    if (xml.length > MAX_XML_CHARS) throw new Error(TOO_BIG);
    // Every search below goes through tags()/textOf()/without(): one pass each, so a hostile file cannot make this slow.
    let x = '', at = 0;   // the XML without its comments
    for (;;) { const c = xml.indexOf('<!--', at); if (c < 0) { x += xml.slice(at); break; } const e = xml.indexOf('-->', c + 4); x += xml.slice(at, c); if (e < 0) break; at = e + 3; }
    const one = (s, path) => { let cur = s; for (const tag of path) { const t = tags(cur, tag)[0]; if (!t) return ''; cur = t.inner; } return unescapeXml(textOf(cur)).replace(/\s+/g, ' ').trim(); };
    const all = (s, tag) => tags(s, tag).map((t) => t.inner);
    const date = (s, tag) => one(s, [tag, 'Dt']) || one(s, [tag, 'DtTm']).slice(0, 10);
    const party = (tx, role) => one(tx, ['RltdPties', role, 'Pty', 'Nm']) || one(tx, ['RltdPties', role, 'Nm']) || one(tx, ['RltdPties', 'Ultmt' + role, 'Pty', 'Nm']) || one(tx, ['RltdPties', 'Ultmt' + role, 'Nm']);
    const amount = (s) => { const t = tags(s, 'Amt').find((e) => e.inner.trim() && !e.inner.includes('<')); return t ? { v: t.inner.trim(), ccy: attr(t.attrs, 'Ccy') || '' } : null; };
    const rows = [];
    const entries = all(x, 'Ntry');
    if (entries.length > MAX_ROW) throw new Error(TOO_BIG);
    for (const ntry of entries) {
      const dt = tags(ntry, 'NtryDtls'), last = dt[dt.length - 1];
      const head = last ? ntry.slice(0, dt[0].at) + ntry.slice(last.at + last.raw.length) : ntry;   // the text after the details (AddtlNtryInf) stays
      const sts = one(head, ['Sts', 'Cd']) || one(head, ['Sts']);
      if (/^(?:PDNG|INFO|FUTR)$/.test(sts)) continue;   // not booked (pending, for information, future)
      const ind = one(head, ['CdtDbtInd']), amt = amount(head);
      const day = date(head, 'BookgDt') || date(head, 'ValDt');
      if (!amt || !day) continue;
      const extra = one(head, ['AddtlNtryInf']);
      const txs = all(ntry, 'TxDtls');
      const describe = (tx, dir) => {
        const parts = [party(tx, dir === 'DBIT' ? 'Cdtr' : 'Dbtr'), ...all(tx, 'Ustrd').map((u) => unescapeXml(u).replace(/\s+/g, ' ').trim()), one(tx, ['AddtlTxInf'])];
        return parts;
      };
      const push = (dir, a, parts) => {
        const seen = new Set(), text = parts.filter((p) => p && !seen.has(p.toLowerCase()) && seen.add(p.toLowerCase())).join(' ');
        rows.push([day, text || one(head, ['BkTxCd', 'Prtry', 'Cd']) || 'Booking', dir === 'DBIT' ? a.v : '', dir === 'CRDT' ? a.v : '', a.ccy]);
      };
      // own amounts per transaction (a collective booking): one row each; otherwise one row for the entry
      const own = txs.map((tx) => { const d = tags(tx, 'AmtDtls')[0]; return amount(d ? without(d.raw, 'InstdAmt') : without(without(tx, 'RltdPties'), 'RmtInf')); });
      if (txs.length > 1 && own.every(Boolean)) txs.forEach((tx, i) => { const dir = one(tx, ['CdtDbtInd']) || ind; push(dir, own[i], describe(tx, dir)); });
      else push(ind, amt, [...(txs[0] ? describe(txs[0], ind) : []), extra]);
    }
    if (!rows.length) throw new Error('That camt XML file has no booked transactions.');
    return [['Date', 'Description', 'Debit', 'Credit', 'Currency'], ...rows];
  }
  const camtToCsv = (xml) => toCsv(camtRows(xml));

  // ================================================================ PDF text / OCR words -> rows
  const RAW_DATE = /^(?:\d{4}-\d{2}-\d{2}|\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{1,2}\.? [A-Za-zà-û]{3,9}\.? \d{2,4})(?=\s|$)/;
  const RAW_AMOUNT = /^[-+(]?\s?(?:[A-Z]{3}\s?|[$€£]\s?)?-?(?:\d{1,3}(?:[ '.,  ]\d{3})+|\d+)[.,]\d{2}\s?(?:[$€£]|[A-Z]{3}|CR|DR|-)?\)?$/;
  // Debit / credit / balance column titles of a statement table (words as banks print them).
  const COL_DEBIT = /^(?:debit|debits|soll|belastung|belastungen|lastschrift|withdrawals?|paid out|money out|d[eé]bit|retrait|retraits|uscite|addebiti)$/i;
  const COL_CREDIT = /^(?:credit|credits|haben|gutschrift|gutschriften|deposits?|paid in|money in|cr[eé]dit|d[eé]p[oô]t|entrate|accrediti)$/i;
  const COL_BALANCE = /^(?:balance|saldo|solde|kontostand)$/i;
  // Lines that end a description, never continue one: page footers, totals, carried-forward and balance lines, the next table's titles.
  const NOT_CONTINUATION = /^(?:page|seite|pagina|total|totale?|summe|subtotal|zwischensumme|saldo|solde|balance|kontostand|übertrag|uebertrag|report|carried|brought|opening|closing|anfangssaldo|schlusssaldo|date\b|datum\b|data\b)/i;
  const median = (xs) => { const s = xs.filter((v) => v > 0).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };

  /** Text items ({str, x, y, w, h, page}) -> lines ({page, y, h, items, text}), top to bottom. yDown: OCR coordinates (y grows downwards). */
  function groupLines(items, opts = {}) {
    const its = items.filter((it) => it.str && it.str.trim()).map((it) => ({ ...it, y: opts.yDown ? -it.y : it.y }))
      .sort((a, b) => a.page - b.page || b.y - a.y || a.x - b.x);
    const tol = Math.max(2.5, median(its.map((it) => it.h || 0)) * 0.5);
    const lines = [];
    for (const it of its) { const l = lines[lines.length - 1]; if (l && l.page === it.page && Math.abs(l.y - it.y) <= tol) l.items.push(it); else lines.push({ page: it.page, y: it.y, items: [it] }); }
    for (const l of lines) {
      l.items.sort((a, b) => a.x - b.x);
      l.h = median(l.items.map((i) => i.h || 0));
      l.x = l.items[0].x;
      l.text = l.items.map((i) => i.str.replace(/\s+/g, ' ').trim()).join(' ');
    }
    return lines;
  }

  /**
   * The line merger. lines: from groupLines, each marked { row } when it is a transaction (row = { descX, description }).
   * A line that is not a transaction continues the transaction above it when: it is on the same page, right below it (the gap is at most 1.6 lines),
   * it starts in the description column (not left of where the description starts), it holds no amount and no date, and it is not a footer,
   * a total or a balance line. Each continuation line is added to the description; a line that does not continue ends the run.
   * Returns the rows, in order.
   */
  function mergeWrapped(lines) {
    const rows = [], gaps = [];
    for (let i = 1; i < lines.length; i++) if (lines[i].page === lines[i - 1].page) gaps.push(lines[i - 1].y - lines[i].y);
    const step = median(gaps) || 12;
    let open = null, lastY = 0;
    for (const l of lines) {
      if (l.row) { rows.push(l.row); open = l; lastY = l.y; continue; }
      const words = l.text.split(' ');
      const continues = open && l.page === open.page && lastY - l.y > 0 && lastY - l.y <= Math.max(step, l.h || 0) * 1.6
        && l.x >= open.row.descX - Math.max(3, (l.h || 0) * 0.5) && !RAW_DATE.test(l.text) && !NOT_CONTINUATION.test(l.text)
        && !words.some((w, k) => RAW_AMOUNT.test(w) || (k + 1 < words.length && RAW_AMOUNT.test(w + ' ' + words[k + 1])));
      if (continues) { open.row.description = (open.row.description + ' ' + l.text).trim(); lastY = l.y; } else open = null;
    }
    return rows;
  }

  /**
   * PDF text items or OCR words -> the smallest CSV that lets the server work: one row per transaction line (a line that starts with a date and
   * holds an amount): the date as written, the words between them (plus wrapped lines, see mergeWrapped), the amount. Nothing is cleaned or dropped
   * on purpose. Lines that are not a transaction (the address block, the balance, page footers) are not rows, so they are not sent.
   * DIRECTION: an amount keeps its sign as printed ("-18.90", "18.90-", "(18.90)", "18.90 DR"). If the table has separate Debit and Credit columns
   * (and maybe a Balance column), the amount is read by its column: money out gets a "-", money in a "+", the balance is skipped. Without columns or
   * signs the amounts are sent as written, and the server (src/audit.ts) then asks which sign means money out instead of guessing.
   * Returns null when no transaction line was found.
   */
  function itemsCsv(items, opts = {}) {
    const lines = groupLines(items, opts);
    // The column titles: the first line that has both a debit and a credit title.
    let cols = null;
    for (const l of lines) {
      const at = (re) => l.items.find((i) => re.test(i.str.trim()));
      const d = at(COL_DEBIT), c = at(COL_CREDIT), b = at(COL_BALANCE);
      if (d && c) { cols = [['-', d], ['+', c], ...(b ? [['', b]] : [])].map(([sign, i]) => ({ sign, r: i.x + i.w, c: i.x + i.w / 2 })); break; }
    }
    const columnOf = (i) => cols.map((k) => ({ k, d: Math.min(Math.abs(k.r - (i.x + i.w)), Math.abs(k.c - (i.x + i.w / 2))) })).sort((p, q) => p.d - q.d)[0].k.sign;
    for (const l of lines) {
      const d = RAW_DATE.exec(l.text);
      if (!d) continue;
      const rest = l.text.slice(d[0].length).trim().split(' ');
      const at = rest.findIndex((w, i) => RAW_AMOUNT.test(w) || (i + 1 < rest.length && RAW_AMOUNT.test(w + ' ' + rest[i + 1]) && /^[$€£]$|^[A-Z]{3}$/.test(rest[i + 1])));
      if (at < 0) continue;
      let amount = RAW_AMOUNT.test(rest[at]) ? rest[at] : rest[at] + ' ' + rest[at + 1];
      const cells = cols ? l.items.filter((i) => RAW_AMOUNT.test(i.str.trim())) : [];
      if (cells.length) {
        const money = cells.map((i) => ({ str: i.str.trim(), sign: columnOf(i) })).find((m) => m.sign);   // the first one that is not the balance
        if (!money) continue;
        amount = money.sign === '-' ? (money.str.startsWith('-') ? money.str : '-' + money.str.replace(/^\+\s?/, '')) : '+' + money.str.replace(/^[-+]\s?/, '');
      }
      // where the description starts: the first item that is not part of the date
      let pos = 0, descX = null;
      for (const it of l.items) {
        const s = it.str.replace(/\s+/g, ' ').trim(), end = pos + s.length;
        if (pos >= d[0].length) { descX = it.x; break; }
        if (end > d[0].length) { descX = it.x + (it.w || 0) * (d[0].length + 1 - pos) / s.length; break; }   // the date and the description in one item
        pos = end + 1;
      }
      if (descX == null) descX = l.items[0].x;
      l.row = { date: d[0], description: rest.slice(0, at).join(' '), amount, descX };
    }
    const rows = mergeWrapped(lines);
    if (!rows.length) return null;
    return 'Date,Description,Amount\n' + rows.map((r) => [r.date, r.description, r.amount].map(csvCell).join(',')).join('\n');
  }

  root.SZFormats = { xlsxRows, xlsxToCsv, camtRows, camtToCsv, isCamt, isXlsx, isXml, itemsCsv, groupLines, mergeWrapped, toCsv, serialDate };
})(typeof window !== 'undefined' ? window : globalThis);
