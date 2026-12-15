// The privacy step around the anonymizer: reads the chosen files on this device and shows what will leave it.
// window.SZPrivacy.read(files) -> anonymizer result; SZPrivacy.panel(result, opts) -> DOM node with the review.
// These two are the older anonymizer path (no longer used by app.js). When the user ticks "Remove my personal details on my device first" (the opt-in), app.js
// uses the redactor below instead: SZPrivacy.checkAny, readStatements / readSample and redactedPanel (with opts.product and opts.feedback), as /pilot does.
// window.SZPrivacy.readRaw(files, onProgress) -> CSV texts, the DEFAULT path: a CSV is sent as it is; a PDF, an Excel (.xlsx) or camt XML file, a scan or a
// photo is first turned into CSV rows on this device (statement-formats.js; scans and photos through text recognition, redact-io.js). It never touches
// window.SZAnon (the anonymizer).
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
  const MAX_FILE = 15_000_000;
  const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
  const isXlsx = (f) => SZFormats.isXlsx(f), isXml = (f) => SZFormats.isXml(f);
  // Windows labels a .csv "application/vnd.ms-excel": the name decides first (an .xls/.xlsx is a workbook, not a CSV).
  const isCsv = (f) => !isXlsx(f) && (/\.(csv|txt|tsv)$/i.test(f.name) || /^(text\/(csv|plain|tab-separated-values)|application\/vnd\.ms-excel)$/.test(f.type));
  const isImage = (f) => /\.(png|jpe?g|webp|bmp|gif|tiff?)$/i.test(f.name) || /^image\//.test(f.type);
  /** A statement file this page reads: CSV/TXT, PDF (text or scanned), Excel (.xlsx), camt XML, or a photo. */
  const known = (f) => isPdf(f) || isCsv(f) || isXlsx(f) || isXml(f) || isImage(f);

  let pdfjs = null;
  /** The text items of a PDF ({str, x, y, w, h, page}) and its page count, read with pdf.js in this browser. */
  async function pdfItems(file) {
    if (!pdfjs) {
      pdfjs = await import('/vendor/pdfjs-6.5.438/pdf.min.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs-6.5.438/pdf.worker.min.mjs';
    }
    // pdf.js 6: the loading task (not the document) is what gets destroyed to free memory and the worker's copy.
    const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false, disableFontFace: true, verbosity: 0 });
    const items = [];
    let pages = 0;
    try {
      const doc = await task.promise;
      pages = Math.min(doc.numPages, 40);
      for (let p = 1; p <= pages; p++) {
        const tc = await (await doc.getPage(p)).getTextContent();
        for (const it of tc.items) if (it.str) items.push({ str: it.str, x: it.transform[4], y: it.transform[5], w: it.width, h: it.height, page: p });
      }
    } finally { task.destroy().catch(() => {}); }
    return { items, pages };
  }
  async function pdfLines(file) {
    const { items } = await pdfItems(file);
    if (!items.length) throw new Error('That PDF has no text (it may be a scan). Export a CSV or a text PDF from your e-banking instead.');
    return SZAnon.groupPdfItems(items);
  }

  // ---- the default path: the file as it is. No anonymizer here, on purpose (a test checks that SZAnon is never called). ----
  /** Bytes -> text: UTF-8 first, then UTF-16 (BOM) or Windows-1252 (some Swiss banks). */
  function decodeText(buf) {
    const b = new Uint8Array(buf);
    if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2));
    if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2));
    try { return new TextDecoder('utf-8', { fatal: true }).decode(b).replace(/^\uFEFF/, ''); } catch { return new TextDecoder('windows-1252').decode(b); }
  }
  /**
   * A PDF, a scan or a photo as the smallest CSV that lets the server work: one row per transaction line (date, description, amount; a description that
   * wraps onto the next lines is joined to it), see SZFormats.itemsCsv. A PDF with (almost) no text is a scan: its pages are read with text recognition
   * (Tesseract, on this device, loaded only then), and so is a photo. Then the words are turned into rows the same way.
   */
  async function pdfCsv(file, say) {
    let read = isImage(file) ? null : await pdfItems(file), ocr = false;
    const chars = read ? read.items.reduce((k, it) => k + it.str.trim().length, 0) : 0;
    if (!read || chars < 20 * Math.max(1, read.pages)) {
      ocr = true;
      read = await SZRedactIO.ocrFile(file, { onProgress: (m) => say('Text recognition: ' + m.replace(/^OCR /, '')) });
      if (!read.items.length) throw new Error('No text could be read from that ' + (isImage(file) ? 'picture' : 'PDF') + ', even with text recognition. Export a CSV from your e-banking instead.');
    }
    const csv = SZFormats.itemsCsv(read.items, { yDown: !!read.yDown });
    if (!csv) throw new Error(ocr ? 'Could not find transactions in that ' + (isImage(file) ? 'picture' : 'scan') + ' (read with text recognition). A sharper picture, or a CSV export from your e-banking, works better.' : 'Could not find transactions in that PDF. Export a CSV from your e-banking instead.');
    return csv;
  }
  /**
   * Files (File objects) -> one CSV text per file: a CSV as it is, a PDF, scan or photo as the rows above, an Excel file's first worksheet, a camt XML
   * file's bookings (SZFormats). Throws with a readable message. onProgress(text): what is being done (text recognition takes a while).
   */
  async function readRaw(files, onProgress) {
    const out = [], say = onProgress || (() => {});
    for (const [i, f] of files.entries()) {
      try {
        if (isPdf(f) || isImage(f)) out.push(await pdfCsv(f, say));
        else if (isXlsx(f)) out.push(await SZFormats.xlsxToCsv(await f.arrayBuffer()));
        else if (isXml(f)) out.push(SZFormats.camtToCsv(decodeText(await f.arrayBuffer())));
        else out.push(decodeText(await f.arrayBuffer()));
      } catch (e) { throw nameless(e, f, i); }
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
    if (!known(file)) return 'That is not a statement file (CSV, Excel, camt XML, PDF or a photo).';
    if (file.size > MAX_FILE) return 'That file is too large (15 MB at most).';
    return null;
  }
  /** Files (File objects) -> the anonymizer's result, with how long it took. Throws with a readable message. opts.spending: the user's answer to "which sign means money out?". */
  async function read(files, opts = {}) {
    const t0 = performance.now();
    const inputs = [];
    for (const [i, f] of files.entries()) {
      try { inputs.push(isPdf(f) ? { name: f.name, lines: await pdfLines(f) } : { name: f.name, text: isXlsx(f) ? await SZFormats.xlsxToCsv(await f.arrayBuffer()) : isXml(f) ? SZFormats.camtToCsv(SZAnon.decode(new Uint8Array(await f.arrayBuffer()))) : SZAnon.decode(new Uint8Array(await f.arrayBuffer())) }); } catch (e) { throw nameless(e, f, i); }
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
  /** Checks a picked file before reading (redactor): the same files as check(), with the name in the message. */
  function checkAny(file) {
    if (!known(file)) return file.name + ' is not a statement file (CSV, Excel, camt XML, PDF or a photo).';
    if (file.size > MAX_FILE) return file.name + ' is too large (15 MB at most).';
    return null;
  }
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const KIND = { CSV: 'csv', text: 'text', Excel: 'xlsx', 'camt XML': 'camt', 'PDF (text)': 'pdf', 'PDF (OCR)': 'scan', 'image (OCR)': 'image' };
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
      if (SZRedact.redact(r.items ? { items: r.items, yDown: r.yDown } : { text: r.text, kind: /^(?:CSV|Excel|camt XML)$/.test(r.kind) ? 'csv' : undefined }).holderFound) holderAuto = true;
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
  function highlightInto(el, text) {
    let at = 0, m; TAGS.lastIndex = 0;
    while ((m = TAGS.exec(text))) { el.append(text.slice(at, m.index)); el.append(h('mark', {}, m[0])); at = m.index + m[0].length; }
    el.append(text.slice(at));
    return el;
  }
  const highlighted = (el, text) => { el.replaceChildren(); return highlightInto(el, text); };
  /** The text with line numbers, the lines the final check stopped on marked (class "bad"). */
  function numbered(el, text, bad) {
    el.replaceChildren();
    text.split('\n').forEach((ln, i) => {
      const row = h('span', { class: bad.has(i + 1) ? 'pv-ln bad' : 'pv-ln' }, h('i', { 'aria-hidden': 'true' }, String(i + 1).padStart(4) + '  '));
      highlightInto(row, ln); el.append(row, '\n');
    });
    return el;
  }
  // ---- the final check (SZRedact.leakCheck, public/redactor.js; the server runs the same one): what to say, in the person's words. Kinds and line numbers only, never a value. ----
  const LEAK_WHAT = { iban: 'an IBAN', phone: 'a phone number', email: 'an e-mail address', card: 'a card number', ahv: 'an AHV/AVS number', uid: 'a company ID number (UID)', reference: 'a payment reference number', holder: 'a name or detail that was meant to be removed' };
  const lineList = (lines) => { const u = [...new Set(lines)]; return (u.length === 1 ? 'line ' : 'lines ') + u.slice(0, 8).join(', ') + (u.length > 8 ? ' and ' + (u.length - 8) + ' more' : ''); };
  /** The final check of a read statement: { ok, kinds, hits: [{kind, line}] }. Over the exact text that would leave the device. */
  const leakCheck = (st) => SZRedact.leakCheck(st.text, { values: st.found });
  /** The message when the SERVER's final check stopped the statement (422 residual_pii { kinds, lines }). */
  const blockedMessage = (d) => {
    const kinds = (d && Array.isArray(d.kinds) ? d.kinds : []).map((k) => LEAK_WHAT[k]).filter(Boolean);
    const lines = d && Array.isArray(d.lines) ? d.lines.filter((n) => Number.isInteger(n)) : [];
    return 'Nothing was read: our server\'s last check found what looks like ' + (kinds.length ? kinds.join(', ') : 'a personal detail') + ' still in the statement' + (lines.length ? ' (' + lineList(lines) + ')' : '') + '. It is not kept. Remove that line from your file, or choose a period without it, and read it again.';
  };
  const WHAT = { name: ['Name', 'names'], address: ['Address line', 'address lines'], iban: ['IBAN', 'IBANs'], account: ['Account number', 'account numbers'], customer: ['Customer number', 'customer numbers'], card: ['Card number', 'card numbers'], phone: ['Phone number', 'phone numbers'], email: ['E-mail address', 'e-mail addresses'], tax: ['Tax or AHV number', 'tax or AHV numbers'], dob: ['Date of birth', 'dates of birth'] };
  // The product's wording (opts.product, app.js): what happens next there (the server, the AI model) and nothing it does not do.
  const PRODUCT_COPY = {
    none: 'Nothing of yours was found to remove.',
    warn: 'Your name, as you typed it, does not appear in this statement. If the bank prints it differently (initials, another spelling), stop here and read it again with your name typed that way.',
    share: (rows) => ['Everything else in the statement, as read on this device: ', h('b', {}, String(rows)), ' rows with dates, descriptions, amounts and any balances.'],
    hint: 'Names of shops, and of people you paid or who paid you, stay in. Our server removes personal details once more and runs a last pattern check (it stops everything if an IBAN, phone number, e-mail address, card or AHV number is still in the text), then an AI model from Anthropic names your subscriptions. Subzero does not store the statement.',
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
    // The final check stopped this text (opts.leak, from leakCheck): what it found, by kind and line, and the text itself with those lines marked, open in both variants.
    const leak = opts.leak && !opts.leak.ok ? opts.leak : null;
    const pre = h('pre', { class: 'pv-rows pv-text' });
    if (leak) numbered(pre, st.text, new Set(leak.hits.map((x) => x.line)));
    const exact = variant === 'review' || leak ? h('details', { class: 'pv-exact', open: leak ? 'open' : false, ontoggle: leak ? () => {} : (e) => { if (e.target.open) { if (!pre.firstChild) highlighted(pre, st.text); if (opts.onExpand) opts.onExpand(); } } }, h('summary', {}, 'Show exactly what will be sent'), pre) : false;
    const stop = leak ? h('div', { class: 'hintbox pv-leak', role: 'alert' },
      h('b', {}, 'Not sent: this text still holds something that looks like a personal detail'),
      h('ul', {}, leak.hits.slice(0, 12).map((x) => h('li', {}, 'Line ' + x.line + ': ' + LEAK_WHAT[x.kind]))),
      leak.hits.length > 12 ? h('p', {}, 'and ' + (leak.hits.length - 12) + ' more.') : false,
      h('p', {}, 'Nothing has left your device and you cannot continue with this text. Remove ' + (leak.hits.length === 1 ? 'that line' : 'those lines') + ' from your file (or choose a period without ' + (leak.hits.length === 1 ? 'it' : 'them') + ') and read it again, or press "Stop, send nothing". This check looks for patterns such as IBANs, phone numbers and card numbers; it cannot spot a name or an address.')) : false;
    return h('div', { class: 'pv', 'data-variant': product ? variant : false }, head, stop, warn,
      h('div', { class: 'pv-cols' },
        h('div', { class: 'pv-box pv-gone' }, h('b', {}, 'Removed on this device'),
          removed.length ? h('ul', {}, removed) : h('p', { class: 'pv-hint' }, opts.sample ? 'The sample has no personal details (it is made up).' : product ? PRODUCT_COPY.none : 'No personal details were found besides what is listed.'),
          removed.length ? h('p', { class: 'pv-hint' }, 'Each one is replaced by a tag such as [NAME] or [IBAN].') : false),
        h('div', { class: 'pv-box pv-keep' }, h('b', {}, 'Shared with Subzero'),
          product ? h('p', { class: 'pv-share' }, PRODUCT_COPY.share(st.rowsRead)) : h('p', { class: 'pv-share' }, 'The rest of the statement as it is: ', h('b', {}, String(st.rowsRead)), ' rows with dates, descriptions, amounts and balances.'),
          h('p', { class: 'pv-hint' }, product ? PRODUCT_COPY.hint : 'Names of shops, and of people you paid or who paid you, stay in. Your statement file itself is not uploaded or kept.'))),
      exact, opts.feedback ? feedback(opts.feedback) : false);
  }

  window.SZPrivacy = { check, read, readRaw, isImage, readText, panel, isPdf, heading, emptyMessage, checkAny, readStatements, readSample, redactedPanel, countsLine, highlighted, leakCheck, blockedMessage, LEAK_WHAT };
})();
