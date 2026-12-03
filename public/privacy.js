// The privacy step around the anonymizer: reads the chosen files on this device and shows what will leave it.
// window.SZPrivacy.read(files) -> anonymizer result; SZPrivacy.panel(result, opts) -> DOM node with the review.
// Nothing here talks to a server. PDFs are read with pdf.js from /vendor (loaded only when a PDF is chosen).
(() => {
  const h = (tag, props = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) { if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v !== false && v != null) e.setAttribute(k, v); }
    for (const c of kids.flat()) { if (c === false || c == null || c === true) continue; e.append(c instanceof Node ? c : document.createTextNode(String(c))); }
    return e;
  };
  const MAX_FILE = 5_000_000;
  const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
  const isCsv = (f) => /\.(csv|txt|tsv)$/i.test(f.name) || /^(text\/(csv|plain|tab-separated-values)|application\/vnd\.ms-excel)$/.test(f.type);

  let pdfjs = null;
  async function pdfLines(file) {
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
    if (!items.length) throw new Error(file.name + ' has no text (it may be a scan). Export a CSV or a text PDF from your e-banking instead.');
    return SZAnon.groupPdfItems(items);
  }

  /** Checks a picked file before reading: returns an error text or null. */
  function check(file) {
    if (!isPdf(file) && !isCsv(file)) return file.name + ' is not a CSV or PDF file.';
    if (file.size > MAX_FILE) return file.name + ' is too large (5 MB at most).';
    return null;
  }
  /** Files (File objects) -> the anonymizer's result, with how long it took. Throws with a readable message. */
  async function read(files) {
    const t0 = performance.now();
    const inputs = [];
    for (const f of files) inputs.push(isPdf(f) ? { name: f.name, lines: await pdfLines(f) } : { name: f.name, text: SZAnon.decode(new Uint8Array(await f.arrayBuffer())) });
    const r = SZAnon.anonymise(inputs);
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

  /**
   * The review. opts.variant: 'review' (default: summary + the list with tick boxes + exact rows) or 'summary' (summary only).
   * opts.onChange(excludedIds) when a box changes; opts.onExpand() when the exact rows are opened.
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
      h('div', { class: 'pv-lock', 'aria-hidden': 'true' }, '🔒'),
      h('div', {}, h('b', {}, 'Read on this device, nothing sent yet'),
        h('small', {}, r.transactions + ' transactions' + (period ? ' · ' + period : '') + (r.files > 1 ? ' · ' + r.files + ' files' : '') + (r.kinds ? ' · ' + r.kinds.toUpperCase() : ''))));
    const list = variant === 'review' && r.series.length ? h('ul', { class: 'pv-list' }, r.series.map((s) => {
      const box = h('input', { type: 'checkbox', id: 'pv-' + s.id, onchange: () => { if (box.checked) excluded.delete(s.id); else excluded.add(s.id); li.classList.toggle('off', !box.checked); refresh(); } });
      box.checked = !excluded.has(s.id);
      const li = h('li', { class: excluded.has(s.id) ? 'off' : '' }, h('label', { for: 'pv-' + s.id }, box,
        h('span', { class: 'pv-name' }, s.label, h('small', {}, s.count + '× ' + money(s.amount, s.currency) + ' · ' + (every[s.cycle] || s.cycle) + ' · last ' + new Date(s.last + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })))));
      return li;
    })) : false;
    const rows = variant === 'review' ? h('details', { class: 'pv-exact', ontoggle: (e) => { if (e.target.open && opts.onExpand) opts.onExpand(); } }, h('summary', {}, 'Show exactly what will be sent'), pre) : false;
    const node = h('div', { class: 'pv' }, head,
      h('div', { class: 'pv-cols' },
        h('div', { class: 'pv-box pv-gone' }, h('b', {}, 'Removed on this device'), h('ul', {}, removed.map((x) => h('li', {}, x)))),
        h('div', { class: 'pv-box pv-keep' }, h('b', {}, 'Shared with Subzero'), shareLine,
          variant === 'review' ? h('p', { class: 'pv-hint' }, 'Untick anything you do not want to share.') : h('p', { class: 'pv-hint' }, 'Only the date, a cleaned-up name and the amount of these payments. Your statement itself is not uploaded or kept.'))),
      list, rows);
    refresh();
    return node;
  }

  window.SZPrivacy = { check, read, readText, panel, isPdf, emptyMessage };
})();
