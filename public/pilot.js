// The Subzero pilot test: three tasks on the real MVP flow, then the questionnaire. One link, no account, no code.
// Task 1: add a bank statement (own or sample). The participant types their name first; the statement is then REDACTED ON THIS
// DEVICE (redactor.js: name, address, IBAN, account/card numbers ... replaced by tags, everything else kept) and they see exactly
// what would leave it.
// Task 2: check the subscriptions Subzero found (ground truth for detection quality).
// Task 3: cancel one (simulated): Subzero does it and asks before the final click, or a checklist.
// Every step is saved to /api/study (Google Sheet). The statement is never saved; the redacted statement goes to the AI model only
// when AI naming is switched on (and the participant is told so). Without it, subscriptions are found by rules on the device.
// The typed name is never saved or sent: it only tells the redactor what to remove.
(() => {
  const { h, save, questions, question, sectionPage, progress } = SZStudy;
  const $ = (id) => document.getElementById(id);
  const root = $('stage');
  const s = SZStudy.session('pilot');
  let cfg = { ai: false, store: true }, Q = null, pages = [];
  let holderName = '';   // in memory only
  let result = null, excluded = [], subs = [], marks = {}, chosen = null, usedSample = false, detected = false, detecting = false;
  let detectedFor = '', missedAnswer = null, missedText = '', tick = 0;   // kept so that going back and forward again keeps what was done
  const tStart = {};
  const clock = (k) => { tStart[k] = Date.now(); };
  const secs = (k) => (tStart[k] ? Math.round((Date.now() - tStart[k]) / 1000) : null);

  // Steps, in order. Questionnaire sections come from study-questions.json.
  const BASE = ['intro', 'warmup', 't1', 't1q', 't2', 't3'];
  let STEPS = BASE.concat(['done']);
  // occupation, subs_count: asked in the warm-up already. l_priv_trust: the same as trust_device, asked right after task 1
  // (kept in /survey, where there is no task 1).
  const QSKIP = ['occupation', 'subs_count', 'l_priv_trust'];
  const at = (step) => STEPS.indexOf(step) + 1;
  // ---- moving between pages. Every page is one entry in the browser history, so the phone's or browser's Back button goes to the
  // previous page instead of leaving the test. "Back" on a page does the same, and never leaves the site.
  let hidx = 0;
  const show = (step) => {
    s.step = step; const rank = (x) => STEPS.indexOf(x); if (rank(step) > rank(s.data.last_step || 'intro')) s.data.last_step = step; SZStudy.persist(s);
    if (step === 't1' && result) privacyScreen(true); else render();   // back to task 1 with a statement already read: its privacy screen
    scrollTo({ top: 0, behavior: 'smooth' });
  };
  const go = (step) => { history.pushState({ sz: step, i: ++hidx }, ''); show(step); };
  const backed = () => { s.data.back_count = (s.data.back_count || 0) + 1; SZStudy.persist(s); };
  const back = () => {
    if (history.state && history.state.i > 0) return history.back();   // the popstate handler below shows the page
    backed();
    const prev = STEPS[Math.max(0, STEPS.indexOf(s.step || 'intro') - 1)];
    history.replaceState({ sz: prev, i: 0 }, ''); show(prev);
  };
  addEventListener('popstate', (e) => { const st = e.state; if (!st || !st.sz) return; if (st.i < hidx) backed(); hidx = st.i; clearInterval(tick); show(st.sz); });
  const backBtn = (fn) => h('button', { type: 'button', class: 'ghost', onclick: fn || back }, 'Back');
  const likert = () => Q.likert;
  const money = (n) => 'CHF ' + Number(n).toFixed(2);

  function render() {
    const step = s.step || 'intro';
    if (!result && ['t1q', 't2', 't3'].includes(step)) { s.step = 't1'; return render(); }   // reloaded mid-task: the statement is not kept, start task 1 again
    const view = step.startsWith('q:') ? qPage(step.slice(2)) : ({ intro, warmup, t1, t1q, t2, t3, done })[step]();
    root.replaceChildren(view);
    const first = root.querySelector('h2'); if (first) { first.setAttribute('tabindex', '-1'); first.focus({ preventScroll: true }); }
  }

  // ---------------------------------------------------------------- intro and consent
  function intro() {
    const ok = h('input', { type: 'checkbox', id: 'consent' });
    ok.checked = !!s.data.variant;   // ticked only when they came back after agreeing (the variant is set when they press Start)
    const err = h('div', { class: 'err' });
    return h('div', { class: 'stage' },
      h('h2', {}, 'Help us test Subzero'),
      h('p', { class: 'lead' }, 'Subzero finds the subscriptions in your bank statement and helps you cancel the ones you no longer want. We are a student team (EPFL CS-500) and want to see where it works and where it fails. About 10 minutes.'),
      h('ol', { class: 'plan' },
        h('li', {}, h('b', {}, 'Add a bank statement.'), ' Your own if you are comfortable (your name, address, IBAN and account numbers are removed on your device, and you see what would leave it), or our sample.'),
        h('li', {}, h('b', {}, 'Check the list'), ' of subscriptions Subzero finds.'),
        h('li', {}, h('b', {}, 'Cancel one.'), ' A simulation: nothing is really cancelled.'),
        h('li', {}, h('b', {}, 'Answer short questions'), ' (about 5 minutes, mostly clicks).')),
      h('div', { class: 'hintbox' }, h('b', {}, 'What we store: '), 'your answers, how long each step took, counts (rows read, rows that would be shared), and the names and prices of the subscriptions found. ',
        h('b', {}, 'Never your statement'), ', your name, IBAN or any transaction. ' + (cfg.ai ? 'To name the subscriptions, your statement with your name, address, IBAN, account and card numbers removed is sent to an AI model (Anthropic Claude) and not kept; you see it before it is sent. ' : '') + 'Your e-mail only if you give it at the end.'),
      h('label', { class: 'check consent', for: 'consent' }, ok, h('span', {}, 'I agree to take part. I can stop at any time, and I can ask for my answers to be deleted.')),
      err,
      h('div', { class: 'btns' }, h('button', { onclick: () => { if (!ok.checked) { err.textContent = 'Please tick the box to start.'; return; } save(s, { source: 'pilot', variant: s.data.variant || (Math.random() < 0.5 ? 'review' : 'summary'), last_step: 'warmup' }); go('warmup'); } }, 'Start the test')),
      h('p', { class: 'alt' }, 'No time for the test? ', h('a', { href: '/survey' + location.search }, 'Only answer the questions'), ' · ', h('a', { href: '/', target: '_blank', rel: 'noopener' }, 'Use the Subzero app (needs an account)')));
  }

  // ---------------------------------------------------------------- warm-up: three questions before seeing anything
  function warmup() {
    const qs = Q.sections.flatMap((x) => x.questions);
    const comfort = { id: 'comfort_pre', type: 'scale', text: 'How comfortable would you be uploading your bank statement to a new app like this?', labels: ['Very uncomfortable', 'Uncomfortable', 'Neutral', 'Comfortable', 'Very comfortable'] };
    return h('div', { class: 'stage' }, progress(at('warmup'), STEPS.length),
      h('h2', {}, 'Before we start'),
      ...['occupation', 'subs_count'].map((id) => question(qs.find((q) => q.id === id), s.data, () => SZStudy.persist(s), likert())),
      question(comfort, s.data, () => SZStudy.persist(s), likert()),
      h('div', { class: 'btns' }, backBtn(), h('button', { onclick: () => { save(s); if (!tStart.t1) clock('t1'); go('t1'); } }, 'Next')));
  }

  // ---------------------------------------------------------------- task 1: add a statement
  const EXPORT_TIPS = [
    ['UBS', 'E-Banking → Accounts → choose the account → Transactions → Export (CSV).'],
    ['PostFinance', 'E-Finance → Accounts → Transactions → choose the period → Export (CSV) or download the statement PDF.'],
    ['Raiffeisen', 'E-Banking → Accounts → Transactions → Export (CSV) or the monthly statement PDF.'],
    ['ZKB and cantonal banks', 'E-Banking → Account → Transactions / Kontobewegungen → Export / Download (CSV or PDF).'],
    ['Revolut', 'App → account → Statement → Excel/CSV or PDF → choose a period → Generate.'],
    ['Neon, Yuh, Wise', 'App → account → Statements / Export → CSV or PDF.'],
  ];
  function t1() {
    if (!tStart.t1) clock('t1');
    const bank = { id: 't1_bank', type: 'single', text: 'Which bank is it from? (optional)', options: [['ubs', 'UBS'], ['postfinance', 'PostFinance'], ['raiffeisen', 'Raiffeisen'], ['cantonal', 'ZKB / cantonal'], ['revolut', 'Revolut'], ['neobank_ch', 'Neon / Yuh / Zak'], ['wise', 'Wise'], ['foreign', 'Bank abroad'], ['other', 'Other']] };
    const err = h('div', { class: 'err', role: 'alert' });
    // Step 1: the name. A name has no shape the rules can check, so the person says it, and it is removed wherever it appears.
    const nameIn = h('input', { type: 'text', id: 't1-name', class: 'qin', autocomplete: 'name', maxlength: '120', placeholder: 'e.g. Laura Meier', 'aria-describedby': 't1-name-hint' });
    nameIn.value = holderName;
    let waiting = null;   // files dropped before the name was typed
    const typed = () => nameIn.value.split(/[,;]/).map((x) => x.trim()).filter((x) => /\p{L}.*\p{L}.*\p{L}/u.test(x)).flatMap((part) => {
      const pair = part.split(/\s+(?:and|&|\+|und|et|e|y|en)\s+/i);   // "Joe and Jane Smith" -> Joe Smith, Jane Smith
      if (pair.length !== 2) return [part];
      const last = pair[1].trim().split(/\s+/);
      return [pair[0].trim().split(/\s+/).length === 1 && last.length >= 2 ? pair[0].trim() + ' ' + last[last.length - 1] : pair[0].trim(), pair[1].trim()];
    });
    nameIn.addEventListener('input', () => { holderName = nameIn.value; nameIn.removeAttribute('aria-invalid'); });
    nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (waiting) readOwn(waiting); } });
    nameIn.addEventListener('change', () => { if (waiting && typed().length) readOwn(waiting); });
    const input = h('input', { type: 'file', accept: '.csv,.pdf,.txt,.tsv,.xlsx,.xml,.png,.jpg,.jpeg,.webp,text/csv,application/pdf,application/xml,text/xml,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,image/*', multiple: '', hidden: true, onchange: (e) => { readOwn([...e.target.files]); e.target.value = ''; } });
    const zone = h('div', { class: 'drop', tabindex: '0', role: 'button', 'aria-label': 'Choose your bank statement: CSV, Excel, bank XML, PDF or a photo',
      onclick: () => input.click(), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } },
      ondragover: (e) => { e.preventDefault(); zone.classList.add('over'); }, ondragleave: () => zone.classList.remove('over'),
      ondrop: (e) => { e.preventDefault(); zone.classList.remove('over'); readOwn([...e.dataTransfer.files]); } },
      h('b', {}, 'Drop your statement here'), h('small', {}, 'CSV, Excel, bank XML (camt), PDF (also scanned) or a photo · 3 months or more · several files are fine'));
    async function readOwn(files) {
      if (!files.length) return;
      err.textContent = '';
      const bad = files.map(SZPrivacy.checkAny).find(Boolean);
      if (bad) { err.textContent = bad; return; }
      const names = typed();
      if (!names.length) {
        waiting = files;
        err.textContent = 'First type your name (as on the account), then press Enter: your statement is ready and will be read then.';
        nameIn.setAttribute('aria-invalid', 'true'); nameIn.focus();
        return;
      }
      waiting = null;
      zone.replaceChildren(h('b', {}, 'Reading on this device…'), h('small', { class: 'readstate' }, 'nothing is sent'));
      const state = zone.querySelector('.readstate');
      s.data.t1_attempts = (s.data.t1_attempts || 0) + 1;
      try {
        const st = await SZPrivacy.readStatements(files, names, (m) => { state.textContent = m.replace(/^OCR /, 'Text recognition: '); });
        // without the AI, the rules on the device must find the payments; with it, the AI reads the redacted statement
        if (!cfg.ai && !st.local) throw new Error(st.localError || 'Could not find the payments in this file.');
        if (!cfg.ai && !st.local.series.length) throw new Error(SZPrivacy.emptyMessage(st.local, files.length));
        result = st; usedSample = false;
        save(s, { t1_choice: 'own', t1_read_ok: true, t1_error: '', t1_sample_reason: '', t1_kind: st.kinds.slice(0, 10), t1_files: files.length, t1_ms: st.ms, t1_rows_read: st.rowsRead,
          t1_series: st.local ? st.local.series.length : null, t1_redacted: SZPrivacy.countsLine(st.counts), t1_holder_auto: st.holderAuto, t1_name_in_text: st.nameInText, t1_ocr: st.ocr });
        privacyScreen();
      } catch (e) {
        const msg = String(e.message || 'Could not read the file.').replace(/^[^:]{1,80}\.(csv|pdf|txt|png|jpe?g|webp): /i, '');
        save(s, { t1_read_ok: false, t1_error: msg.slice(0, 160), t1_kind: files.some(SZPrivacy.isPdf) ? 'pdf' : files.every((f) => /^image\//.test(f.type)) ? 'image' : 'csv' });
        err.textContent = msg + ' You can try another file, or use the sample.';
        zone.replaceChildren(h('b', {}, 'Try another file'), h('small', {}, 'CSV, Excel, bank XML, PDF or a photo'));
      }
    }
    // The other option, side by side: the sample. Its reason is the data point we want (why not their own statement).
    const reasons = [['privacy', 'I don\'t want to share my statement'], ['no_file', 'I don\'t have one at hand'], ['effort', 'Exporting it is too much effort'], ['format', 'My file did not work'], ['other', 'Other reason']];
    let reason = null;
    const hint = h('small', { class: 'pickhint' }, 'Pick a reason to continue.');
    const reasonChips = h('div', { class: 'chips stack', role: 'radiogroup', 'aria-label': 'Why the sample?' }, reasons.map(([v, l]) => h('button', { type: 'button', role: 'radio', class: 'chip', onclick: (e) => {
      reason = v; reasonChips.querySelectorAll('.chip').forEach((c) => { c.classList.toggle('on', c === e.currentTarget); c.setAttribute('aria-checked', c === e.currentTarget ? 'true' : 'false'); }); go2.disabled = false; hint.hidden = true;
    } }, l)));
    const go2 = h('button', { disabled: true, onclick: async () => {
      await loadSample();
      save(s, { t1_choice: s.data.t1_privacy === 'stopped' ? 'own' : 'sample', t1_sample_reason: reason || (s.data.t1_read_ok === false ? 'format' : 'other'), t1_rows_read: s.data.t1_choice === 'own' ? s.data.t1_rows_read : result.rowsRead });
      privacyScreen();
    } }, 'Use the sample');
    const own = h('section', { class: 'choice own', 'aria-labelledby': 'c-own' },
      h('h3', { id: 'c-own' }, 'Your own statement'),
      h('p', { class: 'sub' }, 'Read on this device; you see what would leave it before anything is sent.'),
      h('label', { class: 'qt sm', for: 't1-name' }, '1. Your name, as on the account'), nameIn,
      h('small', { class: 'note', id: 't1-name-hint' }, 'So it is removed everywhere it appears. It is not saved or sent. Joint account: both names, separated by a comma.'),
      h('div', { class: 'qt sm', style: 'margin-top:12px' }, '2. Your statement'),
      zone, input, err,
      h('details', { class: 'tips' }, h('summary', {}, 'How do I export my statement?'),
        h('ul', {}, EXPORT_TIPS.map(([b, t]) => h('li', {}, h('b', {}, b + ': '), t))),
        h('p', { class: 'note' }, 'Menus differ between banks and change often. Look for "Export", "Download" or "Statement". A PDF statement works too.')),
      question(bank, s.data, () => SZStudy.persist(s), likert()));
    const sample = h('section', { class: 'choice sample', 'aria-labelledby': 'c-sample' },
      h('h3', { id: 'c-sample' }, 'Our sample statement'),
      h('p', { class: 'sub' }, 'Made-up payments from a Swiss account. Nothing of yours is used.'),
      h('div', { class: 'qt sm' }, 'Why the sample? (helps us)'),
      reasonChips,
      h('div', { class: 'btns' }, go2), hint);
    return h('div', { class: 'stage' }, progress(at('t1'), STEPS.length),
      h('p', { class: 'kicker' }, 'Task 1 of 3'),
      h('h2', {}, 'Add a bank statement'),
      h('p', { class: 'lead' }, 'Export a statement from your e-banking (CSV, Excel, bank XML or PDF; a scan or a photo works too; 3 to 12 months is best, several monthly statements at once are fine). Subzero reads it here, on your device, removes your name, address, IBAN, account and card numbers, and shows you what would leave it. Nothing is sent before you agree. Or try Subzero with our sample.'),
      h('div', { class: 'choose' }, own, h('div', { class: 'or', 'aria-hidden': 'true' }, h('span', {}, 'or')), sample),
      h('div', { class: 'btns' }, backBtn()));
  }

  async function loadSample() {
    const text = await fetch('/sample.csv').then((r) => r.text());
    result = SZPrivacy.readSample('sample.csv', text); usedSample = true;
  }
  // The privacy screen: the redacted statement. Variant A ("review"): what was removed + "show exactly what will be sent" (the whole
  // redacted text, tags highlighted). Variant B ("summary"): what was removed only. Nothing to untick: the whole statement goes,
  // without the personal data.
  function privacyScreen() {
    excluded = [];
    let opened = false;
    const toUpload = backBtn(() => { backed(); root.replaceChildren(t1()); scrollTo({ top: 0, behavior: 'smooth' }); });   // same page, the upload part
    const variant = s.data.variant || 'review';
    const leak = SZPrivacy.leakCheck(result);   // the final check (public/redactor.js leakCheck): while something personal is still in the text, Continue is off
    const cont = h('button', { disabled: leak.ok ? false : 'disabled', 'aria-disabled': leak.ok ? false : 'true', onclick: () => {
      if (!leak.ok) return;
      const patch = { t1_seconds: secs('t1') };
      if (!usedSample) Object.assign(patch, { t1_privacy: 'continued', t1_rows_sent: result.rowsRead, t1_opened_rows: opened });
      save(s, patch); go('t1q');
    } }, usedSample ? 'Continue' : 'Continue with this statement');
    const stop = usedSample ? false : h('button', { class: 'ghost', onclick: () => {
      save(s, { t1_privacy: 'stopped', t1_opened_rows: opened, t1_seconds: secs('t1') });
      root.replaceChildren(h('div', { class: 'stage' }, h('h2', {}, 'Nothing was sent'), h('p', { class: 'lead' }, 'Thank you, that is useful to know. You can still try the rest of Subzero with our sample statement.'),
        h('div', { class: 'btns' }, backBtn(() => { backed(); privacyScreen(); }), h('button', { onclick: async () => { await loadSample(); s.data.t1_sample_reason = 'privacy'; privacyScreen(); } }, 'Continue with the sample'))));
    } }, 'Stop, I don\'t want to share this');
    root.replaceChildren(h('div', { class: 'stage' }, progress(at('t1'), STEPS.length),
      h('p', { class: 'kicker' }, 'Task 1 of 3' + (usedSample ? ' · sample statement' : '')),
      h('h2', {}, 'This is all that would leave your device'),
      SZPrivacy.redactedPanel(result, { variant, sample: usedSample, leak, typed: usedSample ? [] : [holderName], onExpand: () => { opened = true; } }),
      h('div', { class: 'btns' }, toUpload, cont, stop)));
  }

  function t1q() {
    // Same column for both groups (t1_choice tells them apart); people who used the sample answer it for their own statement, hypothetically.
    const qa = { id: 'trust_device', type: 'likert', text: usedSample ? 'If I used my own statement, I trust Subzero would keep my name, IBAN and other private details on my device.' : 'Subzero kept my name, IBAN and other private details on my device.' };
    const qb = { id: 'comfort_post', type: 'scale', text: 'How comfortable would you now be using your real statement with Subzero?', labels: ['Very uncomfortable', 'Uncomfortable', 'Neutral', 'Comfortable', 'Very comfortable'] };
    return h('div', { class: 'stage' }, progress(at('t1q'), STEPS.length),
      h('p', { class: 'kicker' }, 'Task 1 of 3 · two questions'),
      h('h2', {}, 'How did that feel?'),
      question(qa, s.data, () => SZStudy.persist(s), likert()), question(qb, s.data, () => SZStudy.persist(s), likert()),
      h('div', { class: 'btns' }, backBtn(), h('button', { onclick: () => {
        save(s);
        // Name the subscriptions again only if the statement or the ticked payments changed; otherwise keep the marks already made.
        const key = (usedSample ? 'sample:' : 'own:') + result.rowsRead + ':' + result.text.length;
        if (key !== detectedFor) { subs = []; marks = {}; detected = false; missedAnswer = null; missedText = ''; detectedFor = key; clock('t2'); }
        go('t2');
      } }, 'Next: task 2')));
  }

  // ---------------------------------------------------------------- task 2: check the list
  async function detect() {
    if (cfg.ai) {
      try {   // the redacted statement, exactly as shown on the privacy screen
        const r = await fetch('/api/study', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'detect', id: s.id, statement: result.text }) });
        const d = await r.json();
        if (r.ok && Array.isArray(d.subs)) return { engine: 'ai', subs: d.subs };
      } catch { /* fall back to the rules below */ }
    }
    // the rules on this device (nothing is sent)
    return { engine: 'local', subs: result.local ? SZAnon.findSubscriptions(result.local, pages, []) : [] };
  }
  function t2() {
    const wrap = h('div', { class: 'stage' }, progress(at('t2'), STEPS.length), h('p', { class: 'kicker' }, 'Task 2 of 3'), h('h2', {}, 'Check what Subzero found'),
      h('p', { class: 'lead' }, 'Naming your subscriptions…'), h('div', { class: 'prog' }, h('i', { style: 'width:60%;transition-duration:3s' })), h('div', { class: 'btns' }, backBtn()));
    if (!detected) {
      if (!detecting) {
        detecting = true;
        detect().then((d) => { subs = d.subs.map((x, i) => ({ ...x, k: 'k' + i })); s.data.t2_engine = d.engine; detected = true; detecting = false; if (s.step === 't2') root.replaceChildren(t2list()); });
      }
      return wrap;
    }
    return t2list();
  }
  function t2list() {
    // With the sample, nobody "pays" anything: they judge whether each entry looks like a subscription. Only own statements count for accuracy.
    const label = usedSample
      ? { yes: '✓ Looks like a subscription', no: '✗ Not a subscription', price: '~ Price or rhythm looks wrong' }
      : { yes: '✓ Yes, I pay this', no: '✗ Not a subscription', price: '~ Price or rhythm wrong' };
    const rows = h('ul', { class: 'found' });
    const missedBox = h('div', { class: 'missed', hidden: true });
    const missedIn = h('input', { type: 'text', class: 'qin', maxlength: '200', placeholder: 'e.g. Spotify, Zattoo', 'aria-label': 'Names of the subscriptions Subzero missed' });
    missedBox.append(h('div', { class: 'qt sm' }, 'Which ones? (names, separated by commas)'), missedIn);
    missedIn.value = missedText; missedIn.addEventListener('input', () => { missedText = missedIn.value; });
    let missed = missedAnswer;
    missedBox.hidden = missed !== 'yes';
    const err = h('div', { class: 'err', role: 'alert' });
    const draw = () => rows.replaceChildren(...subs.map((x) => h('li', { class: 'frow' },
      h('div', { class: 'fname' }, h('b', {}, x.name), h('small', {}, money(x.amount) + ' per ' + x.cycle + (x.lastCharge ? ' · last ' + new Date(x.lastCharge + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : ''))),
      h('div', { class: 'verdict', role: 'radiogroup', 'aria-label': 'Is ' + x.name + ' right?' }, Object.entries(label).map(([k, l]) => h('button', { type: 'button', role: 'radio', 'aria-checked': marks[x.k] === k ? 'true' : 'false', class: 'chip sm v-' + k + (marks[x.k] === k ? ' on' : ''), onclick: () => { marks[x.k] = k; draw(); } }, l))))));
    draw();
    const seq = { id: 't2_seq', type: 'seq', text: 'Overall, how easy or difficult was it to get this list?' };
    return h('div', { class: 'stage' }, progress(at('t2'), STEPS.length),
      h('p', { class: 'kicker' }, 'Task 2 of 3' + (usedSample ? ' · sample statement' : '')),
      h('h2', {}, 'Check what Subzero found'),
      h('p', { class: 'lead' }, usedSample ? 'This is what Subzero found in the sample statement (not yours, so there is no right answer about what you pay). Does each entry look like a subscription to you?' : 'Is each one a subscription you pay for, at that price?'),
      subs.length ? rows : h('p', { class: 'hintbox' }, 'Subzero did not find any subscription in this statement.'),
      h('div', { class: 'q' }, h('div', { class: 'qt' }, usedSample ? 'Is anything missing that looks like a subscription?' : 'Did Subzero miss a subscription that is in this statement?'),
        h('div', { class: 'chips' }, [['no', 'No'], ['yes', 'Yes']].map(([v, l]) => h('button', { type: 'button', class: 'chip' + (missed === v ? ' on' : ''), onclick: (e) => { missed = missedAnswer = v; e.currentTarget.parentNode.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c === e.currentTarget)); missedBox.hidden = v !== 'yes'; } }, l))),
        missedBox),
      question(seq, s.data, () => SZStudy.persist(s), likert()),
      err,
      h('div', { class: 'btns' }, backBtn(), h('button', { onclick: () => {
        if (subs.some((x) => !marks[x.k])) { err.textContent = 'Please mark each entry (✓, ✗ or ~).'; return; }
        if (!missed) { err.textContent = 'Please say whether Subzero missed one.'; return; }
        const names = missed === 'yes' ? missedIn.value.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean) : [];
        const count = (k) => subs.filter((x) => marks[x.k] === k).length;
        save(s, { t2_found: subs.length, t2_correct: count('yes'), t2_not_sub: count('no'), t2_wrong_price: count('price'), t2_missed: missed === 'yes' ? Math.max(1, names.length) : 0, t2_missed_names: names.join(', '), t2_seconds: secs('t2'),
          subs_found: subs.map((x) => x.name + ' ' + Number(x.amount).toFixed(2) + '/' + (x.cycle === 'year' ? 'y' : 'm') + ' ' + ({ yes: '✓', no: '✗', price: '~' })[marks[x.k]]).join('; ') + (usedSample ? ' [sample]' : '') });
        if (!tStart.t3) clock('t3');
        go('t3');
      } }, 'Next: task 3')));
  }

  // ---------------------------------------------------------------- task 3: cancel one (simulated)
  function t3() {
    const list = subs.filter((x) => marks[x.k] !== 'no');
    const pool = (list.length ? list : [{ name: 'Netflix', amount: 18.9, cycle: 'month', cancelUrl: 'https://www.netflix.com/cancelplan', how: 'online', k: 'demo' }]);
    if (chosen && !pool.some((x) => x.k === chosen.k)) chosen = null;   // marked "not a subscription" after going back
    if (!chosen) {
      return h('div', { class: 'stage' }, progress(at('t3'), STEPS.length),
        h('p', { class: 'kicker' }, 'Task 3 of 3'), h('h2', {}, 'Cancel one subscription'),
        h('p', { class: 'lead' }, 'Pick one you would like to get rid of (or just pretend). ', h('b', {}, 'This is a simulation: nothing will really be cancelled.')),
        h('div', { class: 'pick' }, pool.map((x) => h('button', { type: 'button', class: 'pickrow', onclick: () => { chosen = x; save(s, { t3_service: x.name }); render(); } }, h('b', {}, x.name), h('small', {}, money(x.amount) + ' per ' + x.cycle)))),
        h('div', { class: 'btns' }, backBtn()));
    }
    // Which option is on the left is random per participant (and stored), so a preference for the first card can be seen.
    if (s.data.t3_agent_first == null) save(s, { t3_agent_first: Math.random() < 0.5 });
    const cards = [
      h('button', { type: 'button', class: 'card2', onclick: () => agent() }, h('span', { class: 'ico', 'aria-hidden': 'true' }, '⚡'), h('b', {}, 'Cancel it for me'), h('small', {}, 'Subzero opens the cancel page, goes through the steps and asks you before the final click.')),
      h('button', { type: 'button', class: 'card2', onclick: () => checklist() }, h('span', { class: 'ico', 'aria-hidden': 'true' }, '📝'), h('b', {}, 'Show me how'), h('small', {}, 'You get the link to the cancel page and a short checklist, and do it yourself.'))];
    if (!s.data.t3_agent_first) cards.reverse();
    return h('div', { class: 'stage' }, progress(at('t3'), STEPS.length),
      h('p', { class: 'kicker' }, 'Task 3 of 3 · ' + chosen.name), h('h2', {}, 'How do you want to cancel ' + chosen.name + '?'),
      h('div', { class: 'cards2' }, cards),
      h('p', { class: 'note' }, 'Simulation: nothing will really be cancelled.'),
      h('div', { class: 'btns' }, backBtn(toChoice(true))));
  }
  /** Back inside task 3: to the two options (pick = false) or to the list of subscriptions (pick = true). */
  function toChoice(pick) { return () => { backed(); clearInterval(tick); if (pick) chosen = null; render(); scrollTo({ top: 0, behavior: 'smooth' }); }; }
  function agent() {
    save(s, { t3_method: 'agent' });
    const STEPS_A = ['Opened the ' + chosen.name + ' account page', 'Found the membership settings', 'Started the cancellation', 'Said no to the "stay with us" offer', 'Reached the last page and stopped before the final button'];
    const ul = h('ul', { class: 'steps' });
    const btns = h('div', { class: 'btns' }, backBtn(toChoice(false)));
    const box = h('div', { class: 'stage' }, progress(at('t3'), STEPS.length), h('p', { class: 'kicker' }, 'Task 3 of 3 · simulation'), h('h2', {}, 'Cancelling ' + chosen.name + '…'), ul, h('p', { class: 'note' }, 'Simulation. In the product, Subzero does this in a browser on our server; nothing is cancelled until you say so.'), btns);
    root.replaceChildren(box);
    let i = 0;
    clearInterval(tick);
    tick = setInterval(() => {
      ul.append(h('li', {}, STEPS_A[i++]));
      if (i < STEPS_A.length) return;
      clearInterval(tick);
      btns.before(h('p', { class: 'ask' }, h('b', {}, 'Cancel your ' + chosen.name + ' subscription now?')));
      btns.append(
        h('button', { onclick: () => finish3('yes', h('p', { class: 'lead' }, chosen.name + ' is cancelled (simulated). In the real product Subzero presses the final button and checks the confirmation page.')) }, 'Yes, cancel it'),
        h('button', { class: 'ghost', onclick: () => finish3('no', h('p', { class: 'lead' }, 'Stopped. Nothing was cancelled.')) }, 'No, stop'));
    }, 900);
  }
  function checklist() {
    save(s, { t3_method: 'checklist' });
    const url = chosen.cancelUrl && /^https:\/\//.test(chosen.cancelUrl) ? chosen.cancelUrl : 'https://www.google.com/search?q=' + encodeURIComponent('how to cancel ' + chosen.name + ' subscription');
    root.replaceChildren(h('div', { class: 'stage' }, progress(at('t3'), STEPS.length), h('p', { class: 'kicker' }, 'Task 3 of 3 · checklist'), h('h2', {}, 'How to cancel ' + chosen.name),
      chosen.hint ? h('p', { class: 'hintbox' }, chosen.hint) : false,
      h('ol', { class: 'how' }, h('li', {}, 'Log in to your ' + chosen.name + ' account.'), h('li', {}, 'Open the billing, plan or membership page and choose cancel.'), h('li', {}, 'Say no to discounts, pauses and plan changes if you have decided.'), h('li', {}, 'Keep the confirmation e-mail or take a screenshot.'), h('li', {}, 'Check your next statement: there should be no new charge.')),
      h('p', {}, h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, chosen.cancelUrl ? 'Open the ' + chosen.name + ' cancel page' : 'Search how to cancel ' + chosen.name), ' (opens a new tab; you do not need to cancel for real).'),
      h('div', { class: 'btns' }, backBtn(toChoice(false)), h('button', { onclick: () => finish3('', h('p', { class: 'lead' }, 'Done.')) }, 'I know what to do'))));
  }
  function finish3(approved, msg) {
    const seq = { id: 't3_seq', type: 'seq', text: 'Overall, how easy or difficult was cancelling with Subzero?' };
    save(s, { t3_approved: approved, t3_completed: true, t3_seconds: secs('t3') });
    root.replaceChildren(h('div', { class: 'stage' }, progress(at('t3'), STEPS.length), h('p', { class: 'kicker' }, 'Task 3 of 3'), h('h2', {}, 'Done'), msg,
      question(seq, s.data, () => SZStudy.persist(s), likert()),
      h('div', { class: 'btns' }, backBtn(toChoice(false)), h('button', { onclick: () => { save(s); go(STEPS[at('t3')]); } }, 'Next: a few questions'))));
  }

  // ---------------------------------------------------------------- questionnaire and the end
  function qPage(id) {
    const sec = Q.sections.find((x) => x.id === id);
    const i = STEPS.indexOf('q:' + id);
    return sectionPage(sec, s.data, likert(), { skip: QSKIP, step: i + 1, steps: STEPS.length,
      onBack: back,
      onNext: () => { const next = STEPS[i + 1]; save(s, next === 'done' ? { finished: true, minutes_total: Math.round((Date.now() - s.t0) / 6000) / 10 } : {}); go(next); } });
  }
  function done() {
    return h('div', { class: 'stage center' },
      h('h2', {}, 'Thank you!'),
      h('p', { class: 'lead' }, 'Your answers are saved. They help us decide what to fix next in Subzero.'),
      h('p', {}, h('span', { id: 'savestate', class: 'savestate' })),
      h('div', { class: 'btns' }, backBtn(), h('a', { class: 'btnlink', href: '/', target: '_blank', rel: 'noopener' }, 'Try the Subzero app (needs an account)'), h('button', { class: 'ghost', onclick: () => { SZStudy.reset(s); location.href = '/pilot'; } }, 'Start again')),
      h('p', { class: 'note' }, 'Questions, or want your answers deleted? Reply to the person who sent you the link, or write through the contact page (/contact), and quote this code: ' + s.id.slice(0, 8)));
  }

  // ---------------------------------------------------------------- start
  (async () => {
    root.replaceChildren(h('div', { class: 'stage' }, h('p', {}, 'Loading…')));
    [Q, cfg, pages] = await Promise.all([questions(), fetch('/api/study').then((r) => r.json()).catch(() => ({ ai: false })), fetch('/cancel-pages.json').then((r) => r.json()).catch(() => [])]);
    STEPS = BASE.concat(Q.sections.map((x) => 'q:' + x.id), ['done']);
    if (s.data.finished) s.step = 'done';
    hidx = history.state && history.state.sz ? history.state.i : 0;
    history.replaceState({ sz: s.step || 'intro', i: hidx }, '');
    render();
  })();
})();
