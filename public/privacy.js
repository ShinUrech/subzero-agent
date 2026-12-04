// The privacy step around the anonymizer: reads the chosen files on this device and shows what will leave it.
// window.SZPrivacy.read(files) -> anonymizer result; SZPrivacy.panel(result, opts) -> DOM node with the review.
// These two are the older anonymizer path (no longer used by app.js). When the user ticks "Remove my personal details on my device first" (the opt-in), app.js
// uses the redactor below instead: SZPrivacy.checkAny, readStatements / readSample and redactedPanel (with opts.product and opts.feedback), as /pilot does.
// window.SZPrivacy.readRaw(files) -> CSV texts, the DEFAULT path: the file is sent as it is. It never touches window.SZAnon (the anonymizer).
// Error messages never carry a file name (the pilot stores them): `error.file` is the index of the file, the page adds the name on its own screen.
// Nothing here talks to a server. PDFs are read with pdf.js from /vendor (loaded only when a PDF is chosen).
(() => {
  const h = (tag, props = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) { if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v !== false && v != null) e.setAttribute(k, v); }
    for (const c of kids.flat()) { if (c === false || c == null || c === true) continue; e.append(c instanceof Node ? c : document.createTextNode(String(c))); }
    return e;
  };
  // A flat lock, ink strokes (17:1 on the green banner), drawn here because the CSP has no inline styles and an emoji would bring its own colours.
  const lockIcon = () => {
    const NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg');
    for (const [k, v] of [['viewBox', '0 0 24 24'], ['aria-hidden', 'true'], ['focusable', 'false'], ['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '2'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round']]) s.setAttribute(k, v);
    for (const [tag, attrs] of [['rect', { x: 4, y: 11, width: 16, height: 10, rx: 1 }], ['path', { d: 'M8 11V7a4 4 0 0 1 8 0v4' }]]) { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); s.append(e); }
    return h('div', { class: 'pv-lock', 'aria-hidden': 'true' }, s);
  };
  // The list scrolls inside the review: while more rows are below, the .more class fades the bottom edge (entry.css) so a clipped row reads as "scroll", not as a cut.
  const moreCue = (list) => {
    const upd = () => list.classList.toggle('more', list.scrollTop + list.clientHeight < list.scrollHeight - 2);
    list.addEventListener('scroll', upd, { passive: true });
    if (typeof ResizeObserver === 'function') new ResizeObserver(upd).observe(list); else requestAnimationFrame(upd);
    return list;
  };
  const MAX_FILE = 5_000_000;
  const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
  const isCsv = (f) => /\.(csv|txt|tsv)$/i.test(f.name) || /^(text\/(csv|plain|tab-separated-values)|application\/vnd\.ms-excel)$/.test(f.type);

  let pdfjs = null;
  /** The text items of a PDF ({str, x, y, w, page}), read with pdf.js in this browser. */
  async function pdfItems(file) {
    if (!pdfjs) {
      pdfjs = await import('/vendor/pdfjs/pdf.min.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';
    }
    // pdf.js 6: the loading task (not the document) is what gets destroyed to free memory and the worker's copy.
    const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false, disableFontFace: true, verbosity: 0 });
    const items = [];
    try {
      const doc = await task.promise;
      for (let p = 1; p <= Math.min(doc.numPages, 40); p++) {
        const tc = await (await doc.getPage(p)).getTextContent();
        for (const it of tc.items) if (it.str) items.push({ str: it.str, x: it.transform[4], y: it.transform[5], w: it.width, page: p });
      }
    } finally { task.destroy().catch(() => {}); }
    if (!items.length) throw new Error('That PDF has no text (it may be a scan). Export a CSV or a text PDF from your e-banking instead.');
    return items;
  }
  async function pdfLines(file) { return SZAnon.groupPdfItems(await pdfItems(file)); }

  // ---- the default path: the file as it is. No anonymizer here, on purpose (a test checks that SZAnon is never called). ----
  /** Bytes -> text: UTF-8 first, then UTF-16 (BOM) or Windows-1252 (some Swiss banks). */
  function decodeText(buf) {
    const b = new Uint8Array(buf);
    if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2));
    if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2));
    try { return new TextDecoder('utf-8', { fatal: true }).decode(b).replace(/^\uFEFF/, ''); } catch { return new TextDecoder('windows-1252').decode(b); }
  }
  const RAW_DATE = /^(?:\d{4}-\d{2}-\d{2}|\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{1,2}\.? [A-Za-z\u00e0-\u00fb]{3,9}\.? \d{2,4})(?=\s|$)/;
  const RAW_AMOUNT = /^[-+(]?\s?(?:[A-Z]{3}\s?|[$\u20ac\u00a3]\s?)?-?(?:\d{1,3}(?:[ '.,\u202f\u00a0]\d{3})+|\d+)[.,]\d{2}\s?(?:[$\u20ac\u00a3]|[A-Z]{3}|CR|DR|-)?\)?$/;
  // Debit / credit / balance column titles of a statement table (words as banks print them).
  const COL_DEBIT = /^(?:debit|debits|soll|belastung|belastungen|lastschrift|withdrawals?|paid out|money out|d[eé]bit|retrait|retraits|uscite|addebiti)$/i;
  const COL_CREDIT = /^(?:credit|credits|haben|gutschrift|gutschriften|deposits?|paid in|money in|cr[eé]dit|d[eé]p[oô]t|entrate|accrediti)$/i;
  const COL_BALANCE = /^(?:balance|saldo|solde|kontostand)$/i;
  const csvCell = (v) => (/[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v);
  /**
   * A PDF as the smallest CSV that lets the server work: one row per text line that starts with a date and holds an amount
   * (date as written, the words between them, the amount). Nothing is cleaned or dropped on purpose: names inside descriptions stay, and so do one-off
   * payments. Lines that are not a transaction (the address block, the balance, page footers) are not rows, so they are not sent; a description that wraps
   * onto a second line loses that second line.
   * DIRECTION: an amount keeps its sign as the PDF prints it ("-18.90", "18.90-", "(18.90)", "18.90 DR"). If the table has separate Debit and Credit columns
   * (and maybe a Balance column), the amount is read by its column: money out gets a "-", money in a "+", the balance is skipped. Without columns or signs
   * the amounts are sent as written, and the server (src/audit.ts) then asks which sign means money out instead of guessing.
   */
  async function pdfCsv(file) {
    const items = (await pdfItems(file)).filter((it) => it.str.trim()).sort((a, b) => a.page - b.page || b.y - a.y || a.x - b.x);
    const lines = [];
    for (const it of items) { const l = lines[lines.length - 1]; if (l && l.page === it.page && Math.abs(l.y - it.y) <= 2.5) l.items.push(it); else lines.push({ page: it.page, y: it.y, items: [it] }); }
    for (const l of lines) l.items.sort((a, b) => a.x - b.x);
    // The column titles: the first line that has both a debit and a credit title.
    let cols = null;
    for (const l of lines) {
      const at = (re) => l.items.find((i) => re.test(i.str.trim()));
      const d = at(COL_DEBIT), c = at(COL_CREDIT), b = at(COL_BALANCE);
      if (d && c) { cols = [['-', d], ['+', c], ...(b ? [['', b]] : [])].map(([sign, i]) => ({ sign, r: i.x + i.w, c: i.x + i.w / 2 })); break; }
    }
    const columnOf = (i) => cols.map((k) => ({ k, d: Math.min(Math.abs(k.r - (i.x + i.w)), Math.abs(k.c - (i.x + i.w / 2))) })).sort((p, q) => p.d - q.d)[0].k.sign;
    const rows = [];
    for (const l of lines) {
      const text = l.items.map((i) => i.str.replace(/\s+/g, ' ').trim()).join(' ');
      const d = RAW_DATE.exec(text);
      if (!d) continue;
      const rest = text.slice(d[0].length).trim().split(' ');
      const at = rest.findIndex((w, i) => RAW_AMOUNT.test(w) || (i + 1 < rest.length && RAW_AMOUNT.test(w + ' ' + rest[i + 1]) && /^[$\u20ac\u00a3]$|^[A-Z]{3}$/.test(rest[i + 1])));
      if (at < 0) continue;
      let amount = RAW_AMOUNT.test(rest[at]) ? rest[at] : rest[at] + ' ' + rest[at + 1];
      const cells = cols ? l.items.filter((i) => RAW_AMOUNT.test(i.str.trim())) : [];
      if (cells.length) {
        const money = cells.map((i) => ({ str: i.str.trim(), sign: columnOf(i) })).find((m) => m.sign);   // the first one that is not the balance
        if (!money) continue;
        amount = money.sign === '-' ? (money.str.startsWith('-') ? money.str : '-' + money.str.replace(/^\+\s?/, '')) : '+' + money.str.replace(/^[-+]\s?/, '');
      }
      rows.push([d[0], rest.slice(0, at).join(' '), amount].map(csvCell).join(','));
    }
    if (!rows.length) throw new Error('Could not find transactions in that PDF. If it is a scan (a picture), export a CSV from your e-banking instead.');
    return 'Date,Description,Amount\n' + rows.join('\n');
  }
  /** Files (File objects) -> one CSV text per file, exactly as chosen (a PDF as the rows above). Throws with a readable message. */
  async function readRaw(files) {
    const out = [];
    for (const [i, f] of files.entries()) {
      try { out.push(isPdf(f) ? await pdfCsv(f) : decodeText(await f.arrayBuffer())); } catch (e) { throw nameless(e, f, i); }
    }
    return out;
  }

  /** The error without the file's name (it may end up in a stored field); the index says which file it was. */
  const nameless = (e, f, i) => {
    const err = e instanceof Error ? e : new Error(String(e));
    let m = String(err.message);
    m = m.replace(/^File \d+: /, '');
    if (f.name) m = m.split(f.name + ': ').join('');
    if (f.name && f.name.includes('.')) m = m.split(f.name).join('that file');
    err.message = m; err.file = i;
    return err;
  };

  /** Checks a picked file before reading: returns an error text or null. */
  function check(file) {
    if (!isPdf(file) && !isCsv(file)) return 'That is not a CSV or PDF file.';
    if (file.size > MAX_FILE) return 'That file is too large (5 MB at most).';
    return null;
  }
  /** Files (File objects) -> the anonymizer's result, with how long it took. Throws with a readable message. opts.spending: the user's answer to "which sign means money out?". */
  async function read(files, opts = {}) {
    const t0 = performance.now();
    const inputs = [];
    for (const [i, f] of files.entries()) {
      try { inputs.push(isPdf(f) ? { name: f.name, lines: await pdfLines(f) } : { name: f.name, text: SZAnon.decode(new Uint8Array(await f.arrayBuffer())) }); } catch (e) { throw nameless(e, f, i); }
    }
    let r;
    try { r = SZAnon.anonymise(inputs, opts); } catch (e) { throw nameless(e, files[e.file] || {}, e.file); }
    r.ms = Math.round(performance.now() - t0);
    r.kinds = [...new Set(files.map((f) => (isPdf(f) ? 'pdf' : 'csv')))].join('+');
    return r;
  }
  /** What to say when nothing was found. Most banks issue one statement a month, so say how to add more months. */
  function emptyMessage(r, files) {
    const days = r.period ? (Date.parse(r.period.to) - Date.parse(r.period.from)) / 864e5 : 0;
    const these = files > 1 ? 'these statements' : 'this statement';
    return days <= 45
      ? 'No subscriptions found: ' + these + ' cover' + (files > 1 ? '' : 's') + ' about one month, and none of the payments comes from a subscription service we know. Add your other monthly statements as well (you can choose several files at once).'
      : 'No subscriptions found in ' + these + ': no payment repeats at a steady rhythm or comes from a subscription service we know.';
  }
  /** The sample statement, read the same way. */
  async function readText(name, text) { const r = SZAnon.anonymise([{ name, text }]); r.kinds = 'csv'; r.ms = 0; return r; }

  const money = (n, cur) => (cur || 'CHF') + ' ' + n.toFixed(2);
  const every = { week: 'weekly', month: 'monthly', '2 months': 'every 2 months', quarter: 'quarterly', 'half-year': 'twice a year', year: 'yearly', once: 'seen once, a known subscription service' };
  const month = (iso) => new Date(iso + 'T00:00:00').toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });

  const feedback = (mount) => { const host = h('div', { class: 'pv-feedback mm-host', id: 'pv-feedback', 'data-moment': 'privacy' }); mount(host); return host; };

  /**
   * The review. opts.variant: 'review' (default: summary + the list with tick boxes + exact rows) or 'summary' (summary only).
   * opts.onChange(excludedIds) when a box changes; opts.onExpand() when the exact rows are opened.
   * opts.feedback(host): HOOK for the privacy feedback moment (docs/MOMENTS.md). Called once with an empty element at the end of the review (both variants),
   * where the hot feedback strip is drawn, as part of this screen.
   */
  function panel(r, opts = {}) {
    const variant = opts.variant || 'review';
    const excluded = new Set(opts.excluded || []);
    const kept = () => r.series.filter((s) => !excluded.has(s.id));
    const sentRows = () => kept().reduce((n, s) => n + s.count, 0);
    const shareLine = h('p', { class: 'pv-share' });
    const pre = h('pre', { class: 'pv-rows' });
    const refresh = () => {
      shareLine.replaceChildren(h('b', {}, String(sentRows())), ' of ' + r.rowsRead + ' rows will be shared: ', h('b', {}, String(kept().length)), kept().length === 1 ? ' regular or subscription payment' : ' regular or subscription payments', ' (date, name, amount).');
      pre.textContent = SZAnon.toCsv(r, [...excluded]);
      if (opts.onChange) opts.onChange([...excluded]);
    };
    const removed = SZAnon.describeRemoved(r);
    const period = r.period ? month(r.period.from) + (month(r.period.from) !== month(r.period.to) ? ' to ' + month(r.period.to) : '') : '';
    const head = h('div', { class: 'pv-head' },
      lockIcon(),
      h('div', {}, h('b', {}, 'Read on this device, nothing sent yet'),
        h('small', {}, r.transactions + ' transactions' + (period ? ' · ' + period : '') + (r.files > 1 ? ' · ' + r.files + ' files' : '') + (r.kinds ? ' · ' + r.kinds.toUpperCase() : ''))));
    const list = variant === 'review' && r.series.length ? moreCue(h('ul', { class: 'pv-list' }, r.series.map((s) => {
      const box = h('input', { type: 'checkbox', id: 'pv-' + s.id, onchange: () => { if (box.checked) excluded.delete(s.id); else excluded.add(s.id); li.classList.toggle('off', !box.checked); refresh(); } });
      box.checked = !excluded.has(s.id);
      const li = h('li', { class: excluded.has(s.id) ? 'off' : '' }, h('label', { for: 'pv-' + s.id }, box,
        h('span', { class: 'pv-name' }, s.label, h('small', {}, s.count + '× ' + money(s.amount, s.currency) + ' · ' + (every[s.cycle] || s.cycle) + ' · last ' + new Date(s.last + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })))));
      return li;
    }))) : false;
    const rows = variant === 'review' ? h('details', { class: 'pv-exact', ontoggle: (e) => { if (e.target.open && opts.onExpand) opts.onExpand(); } }, h('summary', {}, 'Show exactly what will be sent'), pre) : false;
    const node = h('div', { class: 'pv', 'data-variant': variant }, head,
      h('div', { class: 'pv-cols' },
        h('div', { class: 'pv-box pv-gone' }, h('b', {}, 'Removed on this device'), h('ul', {}, removed.map((x) => h('li', {}, x)))),
        h('div', { class: 'pv-box pv-keep' }, h('b', {}, 'Shared with Subzero'), shareLine,
          variant === 'review' ? h('p', { class: 'pv-hint' }, 'Untick anything you do not want to share.') : h('p', { class: 'pv-hint' }, 'Only the date, a cleaned-up name and the amount of these payments. Your statement itself is not uploaded or kept.'))),
      list, rows, opts.feedback ? feedback(opts.feedback) : false);
    refresh();
    return node;
  }

  // The heading of the review screen, the same in both variants. What is sent is the cleaned list of recurring payments (date, name, amount) that the
  // review variant lists and tick boxes and the summary variant counts: never the statement itself.
  const heading = 'Only the cleaned list of recurring payments shown or summarised here is sent';

  // ================================================================ the redactor (redactor.js + redact-io.js)
  // The whole statement is kept; only the holder's personal identifiers are replaced by tags. That redacted text is what would
  // leave the device (to the AI). The older anonymizer still runs on the device as the subscription finder when the AI is off.
  const isImage = (f) => /\.(png|jpe?g|webp|bmp|gif|tiff?)$/i.test(f.name) || /^image\//.test(f.type);
  /** Checks a picked file before reading (redactor): CSV/TXT, PDF (also scans) or a photo, up to 15 MB. */
  function checkAny(file) {
    if (!isPdf(file) && !isCsv(file) && !isImage(file)) return file.name + ' is not a statement file (CSV, PDF or a photo).';
    if (file.size > 15_000_000) return file.name + ' is too large (15 MB at most).';
    return null;
  }
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const KIND = { CSV: 'csv', text: 'text', 'PDF (text)': 'pdf', 'PDF (OCR)': 'scan', 'image (OCR)': 'image' };
  /**
   * Files -> one redacted statement. names: the holder's name(s) as typed (always redacted).
   * Returns { text, counts, found, kinds, ocr, holderAuto, nameInText, local, rowsRead, files, ms }. Throws with a readable message.
   */
  async function readStatements(files, names, onProgress) {
    const t0 = performance.now(), say = onProgress || (() => {});
    const parts = [], counts = {}, found = [], kinds = new Set(), local = [];
    let holderAuto = false, nameInText = false, ocr = false;
    for (let i = 0; i < files.length; i++) {
      const f = files[i], pre = files.length > 1 ? 'Statement ' + (i + 1) + ' of ' + files.length + ': ' : '';
      const r = await SZRedactIO.read(f, { names, onProgress: (m) => say(pre + m) });
      if (!r.result.text.trim() || r.source.replace(/[-\s|]|page \d+/g, '').length < 20) throw new Error(f.name + ': no text could be read from this file.');
      parts.push(files.length > 1 ? '=== statement ' + (i + 1) + ' of ' + files.length + ' ===\n' + r.result.text : r.result.text);
      for (const [k, n] of Object.entries(r.result.counts)) counts[k] = (counts[k] || 0) + n;
      for (const x of r.result.found) if (!found.some((y) => y.type === x.type && y.value === x.value)) found.push(x);
      kinds.add(KIND[r.kind] || 'other'); if (/OCR/.test(r.kind)) ocr = true;
      // found by the rules alone (label, address block), not only because it was typed in
      if (SZRedact.redact(r.items ? { items: r.items, yDown: r.yDown } : { text: r.text, kind: r.kind === 'CSV' ? 'csv' : undefined }).holderFound) holderAuto = true;
      for (const n of names) {
        const w = n.trim().split(/\s+/), last = w[w.length - 1];
        if (new RegExp(esc(n.trim()).replace(/\s+/g, '\\s+'), 'i').test(r.source) || (last.length >= 4 && new RegExp('\\b' + esc(last) + '\\b', 'i').test(r.source))) nameInText = true;
      }
      // for the subscription finder on this device: CSV/text as it is, PDF and OCR words as lines (OCR y grows downwards)
      local.push(r.items ? { name: 's' + i, lines: SZAnon.groupPdfItems(r.yDown ? r.items.map((it) => ({ ...it, y: -it.y })) : r.items) } : { name: 's' + i, text: r.text });
    }
    let localResult = null, localError = '';
    try { localResult = SZAnon.anonymise(local); } catch (e) { localError = String(e.message || e); }
    const text = parts.join('\n\n');
    return { text, counts, found, kinds: [...kinds].join('+'), ocr, holderAuto, nameInText, local: localResult, localError, files: files.length,
      rowsRead: localResult ? localResult.rowsRead : text.split('\n').filter((l) => /\d/.test(l) && l.trim()).length, ms: Math.round(performance.now() - t0) };
  }
  /** The sample statement, the same way (it carries no holder data). */
  function readSample(name, text) {
    const r = SZRedact.redact({ text, kind: 'csv' });
    const local = SZAnon.anonymise([{ name, text }]);
    return { text: r.text, counts: r.counts, found: r.found, kinds: 'csv', ocr: false, holderAuto: r.holderFound, nameInText: false, local, localError: '', files: 1, rowsRead: local.rowsRead, ms: 0 };
  }
  /** "name 2, iban 1": counts only (never the values), for the sheet. */
  const countsLine = (counts) => Object.entries(counts).map(([k, n]) => k + ' ' + n).join(', ');

  const TAGS = /\[(?:NAME|ADDRESS|IBAN|ACCOUNT NO|CUSTOMER NO|CARD NO|PHONE|EMAIL|TAX ID|DATE OF BIRTH)\]/g;
  /** Text with the tags highlighted, as DOM (never innerHTML of statement text). */
  function highlighted(el, text) {
    el.replaceChildren(); let at = 0, m; TAGS.lastIndex = 0;
    while ((m = TAGS.exec(text))) { el.append(text.slice(at, m.index)); el.append(h('mark', {}, m[0])); at = m.index + m[0].length; }
    el.append(text.slice(at));
    return el;
  }
  const WHAT = { name: ['Name', 'names'], address: ['Address line', 'address lines'], iban: ['IBAN', 'IBANs'], account: ['Account number', 'account numbers'], customer: ['Customer number', 'customer numbers'], card: ['Card number', 'card numbers'], phone: ['Phone number', 'phone numbers'], email: ['E-mail address', 'e-mail addresses'], tax: ['Tax or AHV number', 'tax or AHV numbers'], dob: ['Date of birth', 'dates of birth'] };
  // The product's wording (opts.product, app.js): what happens next there (the server, the AI model) and nothing it does not do.
  const PRODUCT_COPY = {
    none: 'Nothing of yours was found to remove.',
    warn: 'Your name, as you typed it, does not appear in this statement. If the bank prints it differently (initials, another spelling), stop here and read it again with your name typed that way.',
    share: (rows) => ['Everything else in the statement, as read on this device: ', h('b', {}, String(rows)), ' rows with dates, descriptions, amounts and any balances.'],
    hint: 'Names of shops, and of people you paid or who paid you, stay in. Our server removes personal details once more, then an AI model from Anthropic names your subscriptions. Subzero does not store the statement.',
  };
  /**
   * The review of a redacted statement. opts.variant: 'review' (summary + "show exactly what will be sent") or 'summary' (summary only).
   * opts.sample: the sample statement. opts.typed: the names typed in. opts.onExpand(): the exact text was opened.
   * Optional, for the product (app.js); /pilot passes none of them and gets the screen as before:
   * opts.product: the product's look and wording (the SVG lock, data-variant on .pv, PRODUCT_COPY).
   * opts.feedback(host): HOOK for the privacy feedback moment, as in panel(): an empty element at the end of the screen, in both variants.
   */
  function redactedPanel(st, opts = {}) {
    const variant = opts.variant || 'review', product = !!opts.product;
    const removed = Object.keys(WHAT).filter((k) => st.counts[k]).map((k) => {
      const vals = st.found.filter((f) => f.type === k).map((f) => f.value);
      return h('li', {}, h('b', {}, WHAT[k][0] + (st.counts[k] > 1 ? ' (' + st.counts[k] + ' places)' : '')), vals.length ? h('small', { class: 'pv-vals' }, vals.slice(0, 4).join(' · ') + (vals.length > 4 ? ' …' : '')) : false);
    });
    const head = h('div', { class: 'pv-head' },
      product ? lockIcon() : h('div', { class: 'pv-lock', 'aria-hidden': 'true' }, '🔒'),
      h('div', {}, h('b', {}, 'Read on this device, nothing sent yet'),
        h('small', {}, st.rowsRead + ' rows' + (st.files > 1 ? ' · ' + st.files + ' files' : '') + ' · ' + st.kinds.toUpperCase() + (st.ocr ? ' · read with text recognition' : ''))));
    const warn = !opts.sample && opts.typed && opts.typed.length && !st.nameInText
      ? h('p', { class: 'hintbox' }, product ? PRODUCT_COPY.warn : 'Your name, as you typed it, does not appear in this statement. If the bank prints it differently (initials, another spelling), go back and type it that way, or check the text below before you continue.')
      : false;
    const pre = h('pre', { class: 'pv-rows pv-text' });
    const exact = variant === 'review' ? h('details', { class: 'pv-exact', ontoggle: (e) => { if (e.target.open) { if (!pre.firstChild) highlighted(pre, st.text); if (opts.onExpand) opts.onExpand(); } } }, h('summary', {}, 'Show exactly what will be sent'), pre) : false;
    return h('div', { class: 'pv', 'data-variant': product ? variant : false }, head, warn,
      h('div', { class: 'pv-cols' },
        h('div', { class: 'pv-box pv-gone' }, h('b', {}, 'Removed on this device'),
          removed.length ? h('ul', {}, removed) : h('p', { class: 'pv-hint' }, opts.sample ? 'The sample has no personal details (it is made up).' : product ? PRODUCT_COPY.none : 'No personal details were found besides what is listed.'),
          removed.length ? h('p', { class: 'pv-hint' }, 'Each one is replaced by a tag such as [NAME] or [IBAN].') : false),
        h('div', { class: 'pv-box pv-keep' }, h('b', {}, 'Shared with Subzero'),
          product ? h('p', { class: 'pv-share' }, PRODUCT_COPY.share(st.rowsRead)) : h('p', { class: 'pv-share' }, 'The rest of the statement as it is: ', h('b', {}, String(st.rowsRead)), ' rows with dates, descriptions, amounts and balances.'),
          h('p', { class: 'pv-hint' }, product ? PRODUCT_COPY.hint : 'Names of shops, and of people you paid or who paid you, stay in. Your statement file itself is not uploaded or kept.'))),
      exact, opts.feedback ? feedback(opts.feedback) : false);
  }

  window.SZPrivacy = { check, read, readRaw, readText, panel, isPdf, heading, emptyMessage, checkAny, readStatements, readSample, redactedPanel, countsLine, highlighted };
})();
