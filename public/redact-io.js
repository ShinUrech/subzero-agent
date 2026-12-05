// Reading any statement file into text on this device, for the redactor (redactor.js). Nothing is uploaded.
//   CSV / TXT / TSV  -> the text as it is
//   PDF with text    -> the text of every page (pdf.js), line by line
//   PDF without text (a scan), or forceOcr -> each page drawn on a canvas, then OCR (Tesseract, running here)
//   PNG / JPG / WEBP -> OCR
//   Excel (.xlsx)    -> its first worksheet as CSV text (statement-formats.js), then like a CSV
//   camt XML         -> one CSV row per booking (statement-formats.js), then like a CSV; the account owner's name, address and account id
//                       (<Acct><Ownr>, found by SZRedact.isoOwner) are replaced wherever they appear in those rows
// window.SZRedactIO.read(file, { forceOcr, names, onProgress }) -> { kind, source, result: SZRedact.redact(...) , ms }
(() => {
  const OCR_LANGS = ['eng', 'deu', 'fra', 'ita'];
  const MAX_PAGES = 30;
  const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
  const isImage = (f) => /\.(png|jpe?g|webp|bmp|gif|tiff?)$/i.test(f.name) || /^image\//.test(f.type);

  let pdfjs = null;
  async function pdf() {
    if (!pdfjs) { pdfjs = await import('/vendor/pdfjs-6.5.438/pdf.min.mjs'); pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs-6.5.438/pdf.worker.min.mjs'; }
    return pdfjs;
  }
  let worker = null;
  let progress = null;   // the current page's progress callback (the worker's logger is set once, when it is created)
  async function ocrWorker(onProgress) {
    progress = onProgress || null;
    if (!worker) {
      if (!window.Tesseract) await new Promise((ok, bad) => { const s = document.createElement('script'); s.src = '/vendor/tesseract-7.0.0/tesseract.min.js'; s.onload = ok; s.onerror = () => bad(new Error('Could not load the OCR engine.')); document.head.append(s); });
      worker = await Tesseract.createWorker(OCR_LANGS, 1, {
        workerPath: '/vendor/tesseract-7.0.0/worker.min.js', corePath: '/vendor/tesseract-7.0.0/core', langPath: '/vendor/tesseract-7.0.0/lang',
        workerBlobURL: false, gzip: true, cacheMethod: 'none',
        logger: (m) => { if (progress && m.status) progress(m.status + (m.progress != null ? ' ' + Math.round(m.progress * 100) + '%' : '')); },
      });
    }
    return worker;
  }
  /**
   * Small pictures (screenshots, ~700 px wide) have letters a few pixels high, which OCR misreads ("M6K 1V2" -> "wei"). They are
   * scaled up first so a line of text is ~2400 px wide, as on a page scanned at 300 dpi.
   */
  async function enlarge(img) {
    if (typeof createImageBitmap !== 'function' || img instanceof HTMLCanvasElement) return img;
    const bmp = await createImageBitmap(img);
    const scale = Math.min(4, 2400 / bmp.width);
    if (scale <= 1.2) { bmp.close(); return img; }
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    const g = c.getContext('2d'); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high'; g.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    return c;
  }
  /** OCR of one image (canvas, blob or file) -> words with positions (y grows downwards). */
  async function ocrImage(img, page, onProgress) {
    img = await enlarge(img);
    const w = await ocrWorker(onProgress);
    const { data } = await w.recognize(img, {}, { blocks: true });
    const items = [];
    for (const b of data.blocks || []) for (const p of b.paragraphs) for (const l of p.lines) for (const wd of l.words) {
      if (wd.text && wd.text.trim()) items.push({ str: wd.text, x: wd.bbox.x0, y: wd.bbox.y0, w: wd.bbox.x1 - wd.bbox.x0, h: wd.bbox.y1 - wd.bbox.y0, page });
    }
    return items;
  }

  /** A PDF document's pages drawn on a canvas and read with OCR -> words with positions (y grows downwards). */
  async function ocrPages(doc, say) {
    const n = Math.min(doc.numPages, MAX_PAGES), items = [];
    for (let p = 1; p <= n; p++) {
      say('OCR page ' + p + ' of ' + n);
      const page = await doc.getPage(p);
      const vp = page.getViewport({ scale: 2 });
      const canvas = document.createElement('canvas'); canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
      items.push(...await ocrImage(canvas, p, (m) => say('OCR page ' + p + ' of ' + n + ': ' + m)));
    }
    return items;
  }
  /** OCR of a scanned PDF or a photo, nothing else (the default upload path turns these words into rows itself) -> { items, yDown: true }. */
  async function ocrFile(file, opts = {}) {
    const say = opts.onProgress || (() => {});
    if (isImage(file)) { say('reading the picture'); return { items: await ocrImage(file, 1, say), yDown: true }; }
    const lib = await pdf();
    const task = lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false, verbosity: 0, wasmUrl: '/vendor/pdfjs-6.5.438/wasm/', standardFontDataUrl: '/vendor/pdfjs-6.5.438/standard_fonts/' });
    try { return { items: await ocrPages(await task.promise, say), yDown: true }; } finally { task.destroy().catch(() => {}); }
  }

  async function read(file, opts = {}) {
    const t0 = performance.now(), say = opts.onProgress || (() => {});
    let kind, items = null, text = null, yDown = false, extra = [];
    if (isImage(file)) {
      kind = 'image (OCR)';
      say('reading the picture');
      items = await ocrImage(file, 1, say); yDown = true;
    } else if (isPdf(file)) {
      const lib = await pdf();
      // wasmUrl: scanners store pages as fax (CCITT) or JBIG2 images, which pdf.js decodes with these modules; without them the
      // page is drawn blank and OCR reads nothing. standardFontDataUrl: fonts for PDFs that do not embed them (forced OCR).
      const task = lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false, verbosity: 0, wasmUrl: '/vendor/pdfjs-6.5.438/wasm/', standardFontDataUrl: '/vendor/pdfjs-6.5.438/standard_fonts/' });
      try {
        const doc = await task.promise;
        const n = Math.min(doc.numPages, MAX_PAGES);
        const textItems = [];
        for (let p = 1; p <= n; p++) {
          const tc = await (await doc.getPage(p)).getTextContent();
          for (const it of tc.items) if (it.str) textItems.push({ str: it.str, x: it.transform[4], y: it.transform[5], w: it.width, h: it.height, page: p });
        }
        const chars = textItems.reduce((k, it) => k + it.str.trim().length, 0);
        if (!opts.forceOcr && chars >= 80 * n) { kind = 'PDF (text)'; items = textItems; }
        else {
          // a scan (or forced): draw each page and read it with OCR
          kind = 'PDF (OCR)'; yDown = true;
          items = await ocrPages(doc, say);
        }
      } finally { task.destroy().catch(() => {}); }
    } else if (SZFormats.isXlsx(file)) {
      kind = 'Excel'; say('reading the spreadsheet');
      text = await SZFormats.xlsxToCsv(await file.arrayBuffer());
    } else if (SZFormats.isXml(file)) {
      const xml = SZRedact.decode(new Uint8Array(await file.arrayBuffer()));
      kind = 'camt XML'; text = SZFormats.camtToCsv(xml);
      extra = SZRedact.isoOwner(xml).found;   // the owner is not in the rows, but a payment may name them
    } else {
      kind = /\.(csv|tsv)$/i.test(file.name) ? 'CSV' : 'text';
      text = SZRedact.decode(new Uint8Array(await file.arrayBuffer()));
    }
    say('redacting');
    const source = items ? SZRedact.textFromItems(items, { yDown }) : text;
    const names = opts.names || [];
    const asCsv = kind === 'CSV' || kind === 'Excel' || kind === 'camt XML';
    const result = items ? SZRedact.redact({ items, yDown, names }) : SZRedact.redact({ text, kind: asCsv ? 'csv' : undefined, names, extra });
    // items/text are returned too, for rules that run on this device only (never sent): the pilot's subscription finder without AI
    return { kind, source, result, items, yDown, text, ms: Math.round(performance.now() - t0) };
  }

  window.SZRedactIO = { read, ocrImage, ocrFile, isPdf, isImage };
})();
