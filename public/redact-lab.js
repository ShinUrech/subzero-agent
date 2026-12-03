// The redaction test page: drop a statement, see what the AI would get. Everything runs here.
(() => {
  const $ = (id) => document.getElementById(id);
  const status = (t) => { $('status').textContent = t; };
  let last = null;
  const KIND = { name: 'Name', address: 'Address', iban: 'IBAN', account: 'Account no.', customer: 'Customer no.', card: 'Card no.', phone: 'Phone', email: 'E-mail', tax: 'Tax id', dob: 'Date of birth' };

  /** Text with [TAGS] highlighted, built as DOM (never innerHTML of statement text). */
  function highlighted(el, text) {
    el.replaceChildren();
    const re = /\[(?:NAME|ADDRESS|IBAN|ACCOUNT NO|CUSTOMER NO|CARD NO|PHONE|EMAIL|TAX ID|DATE OF BIRTH)\]/g;
    let at = 0, m;
    while ((m = re.exec(text))) { el.append(text.slice(at, m.index)); const k = document.createElement('mark'); k.textContent = m[0]; el.append(k); at = m.index + m[0].length; }
    el.append(text.slice(at));
  }
  function show(r, name) {
    last = { r, name };
    const res = r.result;
    $('cols').hidden = false;
    highlighted($('out'), res.text);
    $('src').textContent = r.source;
    const c = Object.entries(res.counts).map(([k, n]) => (KIND[k] || k) + ' ' + n).join(' · ');
    $('counts').textContent = c ? 'Replaced: ' + c : 'Nothing was replaced.';
    $('found').replaceChildren(...res.found.map((f) => { const tr = document.createElement('tr'); const a = document.createElement('td'); a.textContent = KIND[f.type] || f.type; const b = document.createElement('td'); b.textContent = f.value; tr.append(a, b); return tr; }));
    $('warn').replaceChildren();
    // the typed name is always redacted; say so when it never occurs in the text (printed differently, or misread by OCR)
    if (r.typed && r.typed.length && !res.counts.name) { const w = document.createElement('div'); w.className = 'warnbox'; w.textContent = 'Your name does not appear in this text as you typed it. If the statement prints it differently (initials, another spelling, or OCR misread it), type it the way it is printed, or look through the text on the left before this would be sent anywhere.'; $('warn').append(w); }
    status(name + ' · ' + r.kind + ' · ' + r.ms + ' ms · ' + res.text.split('\n').length + ' lines');
  }
  /** "Laura Meier, Marc Meier" or "Joe and Jane Smith" -> each person ("Joe Smith", "Jane Smith"). */
  function typedNames() {
    const out = [];
    for (const part of $('names').value.split(/[,;]/).map((x) => x.trim()).filter(Boolean)) {
      const pair = part.split(/\s+(?:and|&|\+|und|et|e|y|en)\s+/i);
      if (pair.length === 2) {
        const last = pair[1].trim().split(/\s+/);
        out.push(pair[0].trim().split(/\s+/).length === 1 && last.length >= 2 ? pair[0].trim() + ' ' + last[last.length - 1] : pair[0].trim(), pair[1].trim());
      } else out.push(part);
    }
    return out.filter((n) => /\p{L}.*\p{L}.*\p{L}/u.test(n));
  }
  let pending = null, lastFile = null, ranWith = null;
  async function run(file) {
    const names = typedNames();
    if (!names.length) {   // the name comes first: without it a name the statement prints with no clue (label, address) would be sent
      pending = file;
      status('First type your name (step 1), then press Enter: ' + file.name + ' is ready and will be redacted then.');
      $('names').setAttribute('aria-invalid', 'true'); $('names').focus();
      return;
    }
    pending = null; lastFile = file; ranWith = $('names').value; $('names').removeAttribute('aria-invalid');
    try {
      status('Reading ' + file.name + ' …');
      const r = await SZRedactIO.read(file, { forceOcr: $('ocr').checked, names, onProgress: (m) => status(file.name + ': ' + m) });
      r.typed = names;
      show(r, file.name);
    } catch (e) { status('Could not read ' + file.name + ': ' + (e && e.message ? e.message : e)); }
  }
  // Enter (or leaving the field) runs the waiting file, or the last one again with the new name
  const rerun = () => {
    if (!typedNames().length) return;
    if (pending) run(pending);
    else if (lastFile && $('names').value !== ranWith) run(lastFile);   // not twice for one name (Enter, then leaving the field)
  };
  $('names').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); rerun(); } });
  $('names').addEventListener('change', rerun);

  const drop = $('drop'), input = $('file');
  drop.addEventListener('click', () => input.click());
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) run(e.dataTransfer.files[0]); });
  input.addEventListener('change', () => { if (input.files[0]) run(input.files[0]); input.value = ''; });
  $('dl').addEventListener('click', () => {
    if (!last) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([last.r.result.text], { type: 'text/plain' }));
    a.download = last.name.replace(/\.[^.]+$/, '') + '-redacted.txt';
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  // Self-test: a made-up statement page drawn as a picture (like a scan), full of personal data, then OCR + redaction.
  $('selftest').addEventListener('click', async () => {
    const c = document.createElement('canvas'); c.width = 1240; c.height = 1500;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#111';
    const t = (s, x, y, size = 26, bold = false) => { g.font = (bold ? 'bold ' : '') + size + 'px Arial'; g.fillText(s, x, y); };
    t('Alpenbank AG', 80, 90, 40, true); t('Kontoauszug', 860, 90, 34, true);
    t('Herr Lukas Brunner', 80, 200); t('Seestrasse 12', 80, 238); t('8002 Zürich', 80, 276);
    t('Kontonummer: 0235 00456789.01', 700, 200); t('IBAN: CH93 0076 2011 6238 5295 7', 700, 238); t('Kundennummer: 4471 2290', 700, 276);
    t('Geburtsdatum: 14.03.1994', 700, 314); t('Telefon: +41 79 555 12 34', 700, 352); t('AHV: 756.1234.5678.97', 700, 390);
    t('Periode: 01.10.2026 - 31.10.2026', 80, 460, 26, true);
    t('Datum', 80, 540, 24, true); t('Text', 260, 540, 24, true); t('Belastung', 860, 540, 24, true); t('Saldo', 1060, 540, 24, true);
    const rows = [['02.10.2026', 'Fitness Park Zürich', '59.00', '4941.00'], ['06.10.2026', 'NETFLIX.COM Karte 4521 XXXX XXXX 1234', '15.90', '4925.10'], ['09.10.2026', 'SPOTIFY P3A91C2', '12.95', '4912.15'],
      ['12.10.2026', 'TWINT an Anna Keller', '20.00', '4892.15'], ['14.10.2026', 'Coop-1234 Zürich', '37.20', '4854.95'], ['25.10.2026', 'Lohn ACME AG an Lukas Brunner', '-5400.00', '10254.95']];
    rows.forEach((r, i) => { const y = 590 + i * 48; t(r[0], 80, y, 24); t(r[1], 260, y, 24); t(r[2], 880, y, 24); t(r[3], 1060, y, 24); });
    status('Self-test: OCR of a made-up scanned page …');
    try {
      const t0 = performance.now();
      const items = await SZRedactIO.ocrImage(c, 1, (m) => status('Self-test: ' + m));
      const result = SZRedact.redact({ items, yDown: true });
      show({ kind: 'made-up scan (OCR)', source: SZRedact.textFromItems(items, { yDown: true }), result, ms: Math.round(performance.now() - t0) }, 'Self-test page');
      const leaks = ['Lukas', 'Brunner', 'Seestrasse', '8002', '0235', 'CH93', '4471', '1994', '555', '756.1234'].filter((s) => result.text.includes(s));
      const w = document.createElement('div'); w.className = 'warnbox'; w.style.background = leaks.length ? '#fdecec' : '#eaf7ef'; w.style.color = leaks.length ? '#8a1c1c' : '#14532d';
      w.textContent = leaks.length ? 'Self-test: still in the text: ' + leaks.join(', ') : 'Self-test passed: none of the made-up personal data is left in the text.';
      $('warn').append(w);
    } catch (e) { status('Self-test failed: ' + (e && e.message ? e.message : e)); }
  });
})();
