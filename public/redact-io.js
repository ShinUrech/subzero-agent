// Reading any statement file into text on this device, for the redactor (redactor.js). Nothing is uploaded.
//   CSV / TXT / TSV  -> the text as it is
//   PDF with text    -> the text of every page (pdf.js), line by line
//   PDF without text (a scan), or forceOcr -> each page drawn on a canvas, then OCR (Tesseract, running here)
//   PNG / JPG / WEBP -> OCR
// window.SZRedactIO.read(file, { forceOcr, names, onProgress }) -> { kind, source, result: SZRedact.redact(...) , ms }
(() => {
  const OCR_LANGS = ['eng', 'deu', 'fra', 'ita'];
  const MAX_PAGES = 30;
  const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
  const isImage = (f) => /\.(png|jpe?g|webp|bmp|gif|tiff?)$/i.test(f.name) || /^image\//.test(f.type);

  let pdfjs = null;
  async function pdf() {
    if (!pdfjs) { pdfjs = await import('/vendor/pdfjs/pdf.min.mjs'); pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs'; }
    return pdfjs;
  }
  let worker = null;
  let progress = null;   // the current page's progress callback (the worker's logger is set once, when it is created)
  async function ocrWorker(onProgress) {
    progress = onProgress || null;
    if (!worker) {
      if (!window.Tesseract) await new Promise((ok, bad) => { const s = document.createElement('script'); s.src = '/vendor/tesseract/tesseract.min.js'; s.onload = ok; s.onerror = () => bad(new Error('Could not load the OCR engine.')); document.head.append(s); });
      worker = await Tesseract.createWorker(OCR_LANGS, 1, {
        workerPath: '/vendor/tesseract/worker.min.js', corePath: '/vendor/tesseract/core', langPath: '/vendor/tesseract/lang',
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

  async function read(file, opts = {}) {
    const t0 = performance.now(), say = opts.onProgress || (() => {});
    let kind, items = null, text = null, yDown = false;
    if (isImage(file)) {
      kind = 'image (OCR)';
      say('reading the picture');
      items = await ocrImage(file, 1, say); yDown = true;
    } else if (isPdf(file)) {
      const lib = await pdf();
      // wasmUrl: scanners store pages as fax (CCITT) or JBIG2 images, which pdf.js decodes with these modules; without them the
      // page is drawn blank and OCR reads nothing. standardFontDataUrl: fonts for PDFs that do not embed them (forced OCR).
      const task = lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false, verbosity: 0, wasmUrl: '/vendor/pdfjs/wasm/', standardFontDataUrl: '/vendor/pdfjs/standard_fonts/' });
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
          kind = 'PDF (OCR)'; items = []; yDown = true;
          for (let p = 1; p <= n; p++) {
            say('OCR page ' + p + ' of ' + n);
            const page = await doc.getPage(p);
            const vp = page.getViewport({ scale: 2 });
            const canvas = document.createElement('canvas'); canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
            await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
            items.push(...await ocrImage(canvas, p, (m) => say('OCR page ' + p + ' of ' + n + ': ' + m)));
          }
        }
      } finally { task.destroy().catch(() => {}); }
    } else {
      kind = /\.(csv|tsv)$/i.test(file.name) ? 'CSV' : 'text';
      text = SZRedact.decode(new Uint8Array(await file.arrayBuffer()));
    }
    say('redacting');
    const source = items ? SZRedact.textFromItems(items, { yDown }) : text;
    const names = opts.names || [];
    const result = items ? SZRedact.redact({ items, yDown, names }) : SZRedact.redact({ text, kind: kind === 'CSV' ? 'csv' : undefined, names });
    // items/text are returned too, for rules that run on this device only (never sent): the pilot's subscription finder without AI
    return { kind, source, result, items, yDown, text, ms: Math.round(performance.now() - t0) };
  }

  window.SZRedactIO = { read, ocrImage, isPdf, isImage };
})();
