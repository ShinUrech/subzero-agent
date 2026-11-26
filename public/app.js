(() => {
  const $ = (id) => document.getElementById(id);
  const h = (tag, props = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) { if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v !== false && v != null) e.setAttribute(k, v); }
    for (const c of kids.flat()) { if (c === false || c == null || c === true) continue; e.append(c instanceof Node ? c : document.createTextNode(String(c))); }
    return e;
  };

  // ---- state ----
  let me = null;                       // { email, arm, priceChf, adFree } once logged in
  let subs = [], currency = 'CHF', seconds = null, stage = 'boot', auditErr = '', picked = [], pages = [], ads = [], adIx = 0, authMode = 'up', authErr = '', locked = false;
  const BRAND = { disney: '#113ccf', spotify: '#1db954', netflix: '#e50914', adobe: '#fa0f00', icloud: '#3b82f6', github: '#24292f', apple: '#3b82f6' };
  const colorOf = (n) => { const k = Object.keys(BRAND).find((b) => n.toLowerCase().includes(b)); if (k) return BRAND[k]; let x = 0; for (const c of n) x = (x * 31 + c.charCodeAt(0)) % 360; return 'hsl(' + x + ' 45% 38%)'; };
  const initials = (n) => n.replace(/[^A-Za-z0-9+ ]/g, '').split(' ').filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
  const money = (n) => currency + ' ' + n.toFixed(2);
  const monthly = (s) => (s.cycle === 'year' ? s.amount / 12 : s.amount);
  const day = (iso) => { const d = iso && new Date(iso); return d && !isNaN(d) ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : null; };
  const isHttps = (u) => /^https:\/\/\S+$/.test(u);
  const lookup = (name) => { const p = pages.find((x) => { try { return new RegExp(x.match, 'i').test(name); } catch { return false; } }); return p ? { cancelUrl: p.url || null, how: p.how, hint: p.hint || null } : { cancelUrl: null, how: null, hint: null }; };

  // ---- talking to our API (always with the login token) ----
  const api = async (path, method = 'GET', body) => {
    const t = await SZAuth.token();
    if (!t) return { ok: false, status: 401, data: {} };
    try {
      const r = await fetch(path, { method, keepalive: true, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + t }, body: body == null ? undefined : JSON.stringify(body) });
      return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) };
    } catch { return { ok: false, status: 0, data: {} }; }
  };
  const track = (type, props) => { api('/api/event', 'POST', { type, props: props || {} }); };
  let saveTimer = 0;
  const saveSubs = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => api('/api/subs', 'PUT', { subs: subs.map((s) => ({ name: s.name, amount: s.amount, cycle: s.cycle, lastCharge: s.lastCharge || null, manual: !!s.manual, cancelled: !!s.cancelled, how: s.how || null, hint: s.hint || null, cancelUrl: s.cancelUrl || null })) }), 500);
  };

  // ---- dialog ----
  const veil = $('veil'), modal = $('modal');
  const show = (...kids) => { modal.classList.remove('wide'); modal.replaceChildren(...kids.filter((k) => k !== false && k != null)); veil.hidden = false; };
  const close = () => { veil.hidden = true; locked = false; };
  veil.addEventListener('click', (e) => { if (e.target === veil && !locked) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !locked) close(); });

  function updateAcct() {
    const a = $('acct');
    if (!me) { a.replaceChildren(); return; }
    a.replaceChildren(...[me.adFree ? h('span', { class: 'badge' }, 'Ad-free') : null, h('span', { class: 'who' }, me.email), h('a', { href: '#', onclick: (e) => { e.preventDefault(); logout(); } }, 'Log out')].filter(Boolean));
  }
  function logout() { track('logout'); SZAuth.signOut(); me = null; subs = []; picked = []; stage = 'auth'; authMode = 'in'; updateAcct(); render(); foot(); }

  // ---- account ----
  async function startSession(contactOk) {
    const r = await api('/api/session', 'POST', { contactOk: !!contactOk });
    if (!r.ok) { authErr = r.status === 503 ? 'The site is not set up yet. Please try again later.' : 'Could not open your account. Try again.'; SZAuth.signOut(); stage = 'auth'; return render(); }
    me = r.data; updateAcct();
    const s = await api('/api/subs');
    subs = s.ok && Array.isArray(s.data.subs) ? s.data.subs.map((x) => ({ ...x, id: 'r' + Math.random() })) : [];
    stage = subs.length ? 'list' : 'empty';
    render(); foot();
    const q = new URLSearchParams(location.search).get('checkout');
    if (q) { history.replaceState(null, '', location.pathname); if (q === 'success') afterCheckout(); }
  }
  async function afterCheckout() {
    show(h('h2', {}, 'Thank you'), h('p', {}, 'Checking your payment…'));
    for (let i = 0; i < 8 && !me.adFree; i++) { await new Promise((r) => setTimeout(r, 1500)); const r = await api('/api/session', 'POST', {}); if (r.ok) me = r.data; }
    updateAcct();
    if (me.adFree) return openSurvey();
    show(h('h2', {}, 'Almost there'), h('p', {}, 'The payment is still being confirmed. Reload this page in a minute.'), h('div', { class: 'btns' }, h('button', { onclick: close }, 'Continue')));
  }

  function renderAuth(panel) {
    $('total').textContent = authMode === 'up' ? 'Create a free account to start.' : 'Welcome back.';
    const email = h('input', { type: 'email', id: 'a-email', placeholder: 'Email', autocomplete: 'email', 'aria-label': 'Email' });
    const pw = h('input', { type: 'password', id: 'a-pw', placeholder: 'Password (8 characters or more)', autocomplete: authMode === 'up' ? 'new-password' : 'current-password', 'aria-label': 'Password' });
    const consent = h('input', { type: 'checkbox', id: 'a-consent' }), contact = h('input', { type: 'checkbox', id: 'a-contact' });
    const err = h('div', { class: 'err' }, authErr);
    const submit = async () => {
      authErr = ''; err.textContent = '';
      const e = email.value.trim(), p = pw.value;
      if (!e || !p) { err.textContent = 'Enter your email and password.'; return; }
      if (authMode === 'up' && p.length < 8) { err.textContent = 'Choose a password of at least 8 characters.'; return; }
      if (authMode === 'up' && !consent.checked) { err.textContent = 'Please tick the box to continue.'; return; }
      try { if (authMode === 'up') await SZAuth.signUp(e, p); else await SZAuth.signIn(e, p); } catch (x) { err.textContent = x.message; return; }
      startSession(contact.checked);
    };
    panel.replaceChildren(h('form', { class: 'empty authform', onsubmit: (ev) => { ev.preventDefault(); submit(); } },
      h('h2', {}, authMode === 'up' ? 'Create your account' : 'Log in'),
      h('p', {}, authMode === 'up' ? 'Subzero is free with ads. It is a student experiment: the ads are simulated and payments run in test mode, so nothing is ever charged.' : 'Log in to see your subscriptions.'),
      email, pw,
      authMode === 'up' ? h('label', { class: 'check', for: 'a-consent' }, consent, h('span', {}, 'I understand this is a student experiment: ads are simulated and no real payment is taken. My subscription names and prices are stored, never my bank statement.')) : false,
      authMode === 'up' ? h('label', { class: 'check', for: 'a-contact' }, contact, h('span', {}, 'Optional: you may email me about Subzero later.')) : false,
      err,
      h('div', { class: 'btns' }, h('button', { type: 'submit' }, authMode === 'up' ? 'Create account' : 'Log in')),
      h('p', { class: 'alt' }, authMode === 'up' ? 'Already have an account? ' : 'New here? ', h('a', { href: '#', onclick: (ev) => { ev.preventDefault(); authMode = authMode === 'up' ? 'in' : 'up'; authErr = ''; render(); } }, authMode === 'up' ? 'Log in' : 'Create an account'),
        authMode === 'in' ? [' · ', h('a', { href: '#', onclick: async (ev) => { ev.preventDefault(); const e = email.value.trim(); if (!e) { err.textContent = 'Enter your email first.'; return; } try { await SZAuth.reset(e); err.textContent = ''; err.style.color = 'var(--ok)'; err.textContent = 'If that account exists, a reset email is on its way.'; } catch (x) { err.textContent = x.message; } } }, 'Forgot password?')] : false)));
  }

  // ---- ads: simulated, YouTube clips from /ads.json. Every ad carries the offer. ----
  const AD_SECONDS = 15;
  function playAd(reason) {
    if (!me || me.adFree) return Promise.resolve();
    return new Promise((resolve) => {
      const ad = ads.length ? ads[adIx++ % ads.length] : null;
      let elapsed = 0, timer = 0;
      const render1 = () => {
        elapsed = 0; clearInterval(timer); locked = true;
        const left = h('div', { class: 'adleft' }, String(AD_SECONDS));
        const bar = h('i', {});
        const row = h('div', { class: 'btns', hidden: true },
          h('button', { onclick: () => { close(); resolve(); } }, 'Continue'),
          h('button', { class: 'ghost', onclick: () => openOffer('ad_end', () => { close(); resolve(); }) }, 'Remove ads, CHF ' + me.priceChf.toFixed(2) + ' / month'));
        show(h('h2', {}, 'One moment'), h('p', {}, 'Subzero is free. Watch a short ad, then continue.'),
          h('div', { class: 'ad' }, h('small', {}, 'Ad · simulated for a class experiment'),
            ad ? h('iframe', { class: 'adframe', title: 'Ad', allow: 'autoplay; encrypted-media', referrerpolicy: 'strict-origin-when-cross-origin', src: 'https://www.youtube-nocookie.com/embed/' + encodeURIComponent(ad.id) + '?autoplay=1&controls=0&rel=0&modestbranding=1&playsinline=1&start=' + (ad.start || 0) + '&end=' + ((ad.start || 0) + AD_SECONDS) }) : false,
            left, h('div', { class: 'prog' }, bar)),
          h('a', { href: '#', class: 'offer', onclick: (e) => { e.preventDefault(); clearInterval(timer); openOffer('ad_video', render1); } }, 'Remove ads for CHF ' + me.priceChf.toFixed(2) + ' a month'),
          row);
        requestAnimationFrame(() => { bar.style.transitionDuration = AD_SECONDS + 's'; bar.style.width = '100%'; });
        timer = setInterval(() => {
          elapsed += 1; left.textContent = String(Math.max(AD_SECONDS - elapsed, 0));
          if (elapsed < AD_SECONDS) return;
          clearInterval(timer); locked = false; row.hidden = false; left.textContent = 'Done';
          track('ad_finished', { reason, ad: ad ? ad.id : 'none', completed: true });
        }, 1000);
      };
      track('ad_started', { reason, ad: ad ? ad.id : 'none' });
      track('offer_shown', { where: 'ad' });
      render1();
    });
  }

  // ---- the offer: straight to Stripe Checkout (TEST mode), as in the real product. Questions come after the payment. ----
  async function openOffer(from, back) {
    track('offer_clicked', { where: from });
    show(h('h2', {}, 'Opening checkout…'), h('p', {}, 'One moment.'));
    const r = await api('/api/checkout', 'POST', {});
    if (!r.ok || !r.data.url) {
      show(h('h2', {}, 'Checkout is not available'), h('p', {}, r.data.error || 'Could not open the checkout. Try again in a moment.'), h('div', { class: 'btns' }, h('button', { onclick: () => { if (back) back(); else close(); } }, 'OK')));
      return;
    }
    await api('/api/event', 'POST', { type: 'checkout_started', props: {} });
    location.href = r.data.url;
  }

  // After a paid (test) checkout: ads are off, then a few optional questions.
  function openSurvey() {
    const ask = (name, text, options) => h('fieldset', { class: 'fs' }, h('legend', {}, text),
      h('div', { class: 'opts' }, ...options.map(([v, l]) => h('label', { class: 'radio' }, h('input', { type: 'radio', name, value: v }), h('span', {}, l)))));
    const val = (n) => { const r = modal.querySelector('input[name=' + n + ']:checked'); return r ? r.value : 'skipped'; };
    const note = h('input', { type: 'text', id: 's-comment', maxlength: '280', placeholder: 'Optional: what would make Subzero worth more to you?', autocomplete: 'off', 'aria-label': 'Comment' });
    show(h('h2', {}, 'Thank you, ads are off'),
      h('p', {}, 'This was a test payment, so nothing was charged. Three quick optional questions:'),
      ask('price_feel', 'How did the price feel?', [['cheap', 'A bargain'], ['fair', 'Fair'], ['high', 'A bit high'], ['too_high', 'Too high']]),
      ask('reason', 'What made you pay?', [['ads', 'The ads annoyed me'], ['use', 'I use Subzero a lot'], ['support', 'To support the project'], ['curious', 'To see the checkout']]),
      h('div', { style: 'margin-top:12px' }, note),
      h('div', { class: 'btns' },
        h('button', { onclick: async () => { await api('/api/event', 'POST', { type: 'survey', props: { price_feel: val('price_feel'), reason: val('reason'), comment: note.value.trim().slice(0, 280) } }); close(); } }, 'Send'),
        h('button', { class: 'ghost', onclick: async () => { await api('/api/event', 'POST', { type: 'survey', props: { skipped: true } }); close(); } }, 'Skip')));
  }

  // ---- uploading ----
  // Several statements can be added (other months, accounts or banks): up to 5 files, 1 MB each, 3 MB together.
  const MAX_FILES = 5, MAX_FILE = 1_000_000, MAX_TOTAL = 3_000_000;
  async function pick(list) {
    auditErr = '';
    for (const f of Array.from(list || [])) {
      if (!/\.csv$/i.test(f.name) && !/^(text\/csv|application\/vnd\.ms-excel)$/.test(f.type)) { auditErr = f.name + ' is not a CSV file.'; continue; }
      if (f.size > MAX_FILE) { auditErr = f.name + ' is too large (1 MB max). Remove columns or older months and try again.'; continue; }
      if (picked.some((p) => p.name === f.name && p.size === f.size)) continue;   // the same file twice
      if (picked.length >= MAX_FILES) { auditErr = 'You can add up to ' + MAX_FILES + ' files.'; break; }
      if (picked.reduce((n, p) => n + p.size, 0) + f.size > MAX_TOTAL) { auditErr = 'Those files are too large together (3 MB at most).'; break; }
      picked.push({ name: f.name, size: f.size, text: await f.text() });
    }
    render();
  }

  function render() {
    const panel = $('list');
    if (stage === 'boot') { $('total').textContent = ''; panel.replaceChildren(h('div', { class: 'empty' }, h('p', {}, 'Loading…'))); return; }
    if (stage === 'auth') return renderAuth(panel);
    if (stage === 'reading') {
      $('total').textContent = 'Reading your statement…';
      panel.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, 'Looking for recurring charges'), h('p', {}, 'Subzero is going through your statement. This takes up to 30 seconds.'), h('div', { class: 'prog' }, h('i', { id: 'readbar' }))));
      requestAnimationFrame(() => { const b = $('readbar'); if (b) { b.style.transitionDuration = '40s'; b.style.width = '95%'; } });
      return;
    }
    if (stage === 'empty') {
      $('total').textContent = 'Find out what you pay for every month.';
      const input = h('input', { type: 'file', accept: '.csv,text/csv', multiple: '', hidden: true, id: 'f-file', onchange: (e) => pick(e.target.files) });
      const zone = h('div', { class: 'drop' + (picked.length ? ' has' : ''), tabindex: '0', role: 'button', 'aria-label': 'Upload one or more bank statements as CSV files',
        onclick: () => input.click(),
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } },
        ondragover: (e) => { e.preventDefault(); zone.classList.add('over'); },
        ondragleave: () => zone.classList.remove('over'),
        ondrop: (e) => { e.preventDefault(); zone.classList.remove('over'); pick(e.dataTransfer.files); } },
        picked.length
          ? [h('b', {}, picked.length === 1 ? '1 statement added' : picked.length + ' statements added'), h('small', {}, 'click or drop to add more · up to ' + MAX_FILES + ' files')]
          : [h('b', {}, 'Drop your CSV files here'), h('small', {}, 'or click to choose · one or several statements, 1 MB each')]);
      const fileList = picked.length ? h('ul', { class: 'files' }, picked.map((f) => h('li', {}, h('span', { class: 'fname' }, f.name), h('small', {}, (f.size / 1024).toFixed(1) + ' KB'), h('a', { href: '#', class: 'rm', 'aria-label': 'Remove ' + f.name, onclick: (e) => { e.preventDefault(); picked = picked.filter((x) => x !== f); auditErr = ''; render(); } }, 'Remove')))) : false;
      panel.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, 'Add your subscriptions'),
        h('p', {}, 'Upload one or more CSV statements from your bank and Subzero finds every recurring charge, or enter your subscriptions by hand. Only the date, description and amount of repeating spending are sent to an AI model, and the files are not kept.'),
        zone, input, fileList,
        auditErr ? h('div', { class: 'err' }, auditErr) : false,
        h('div', { class: 'btns' },
          h('button', { disabled: !picked.length, onclick: () => readStatement(picked.map((f) => f.text)) }, 'Find my subscriptions'),
          h('button', { class: 'ghost', onclick: openAnonymise }, 'Anonymise the data'),
          h('button', { class: 'ghost', onclick: startManual }, 'Enter manually')),
        h('p', { class: 'alt' }, 'No statement at hand? ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); fetch('/sample.csv').then((r) => r.text()).then((t) => readStatement([t])); } }, 'Use a sample statement'),
          subs.length ? [' · ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); stage = 'list'; render(); foot(); } }, 'Back to my list')] : false)));
      return;
    }
    const active = subs.filter((s) => !s.cancelled);
    $('total').replaceChildren(h('b', {}, money(active.reduce((n, s) => n + monthly(s), 0))), ' a month · ' + subs.length + (subs.length === 1 ? ' subscription' : ' subscriptions') + (seconds != null ? ' found' : ''));
    panel.replaceChildren(...subs.map((s) => h('div', { class: 'row' + (s.cancelled ? ' cancelled' : '') },
      h('div', { class: 'logo-c', style: 'background:' + colorOf(s.name) }, initials(s.name)),
      h('div', { class: 'name' }, s.name, h('small', {}, s.cancelled ? 'Cancelled' : s.manual ? ['Added by you · ', h('a', { href: '#', class: 'rm', onclick: (e) => { e.preventDefault(); subs = subs.filter((x) => x !== s); saveSubs(); render(); } }, 'Remove')] : (day(s.lastCharge) ? 'Last charged ' + day(s.lastCharge) : 'Recurring'))),
      h('div', { class: 'price' }, money(s.amount), h('small', {}, 'per ' + s.cycle)),
      h('div', { class: 'slot' }, s.cancelled ? h('span', { class: 'tag' }, 'Done') : h('button', { class: 'act', onclick: () => confirmCancel(s) }, 'Cancel'))),
    ), ...(subs.length ? [] : [h('p', { class: 'none' }, 'No subscriptions yet.')]),
    h('div', { class: 'addrow' }, h('button', { class: 'ghost add', onclick: openAdd }, '+ Add a subscription'), ' ', h('button', { class: 'ghost add', onclick: () => { auditErr = ''; stage = 'empty'; render(); foot(); } }, 'Upload statements')));
  }
  function foot() {
    $('foot').textContent = me ? (stage === 'list' && seconds != null ? 'Read in ' + seconds + ' s. ' : '') + 'Prototype: Subzero does not cancel anything for you. Ads are simulated and payments are in test mode.' : '';
  }

  async function readStatement(csvs) {
    auditErr = ''; stage = 'reading'; render();
    const adDone = playAd('statement');   // the ad plays while the statement is read
    const res = api('/api/audit', 'POST', { csvs });
    await adDone;
    const r = await res;
    if (r.status === 401) { SZAuth.signOut(); me = null; stage = 'auth'; authMode = 'in'; authErr = 'Your session ended. Please log in again.'; updateAcct(); return render(); }
    if (!r.ok) {
      stage = 'empty'; auditErr = r.data.error || 'Could not read the statement. Try again in a moment.';
      const bad = r.data.file && picked[r.data.file - 1];   // say which file by its name, not its position
      if (bad) auditErr = auditErr.replace(/^File \d+( is|:)/, (m, w) => bad.name + (w === ' is' ? ' is' : ':'));
      return render();
    }
    const d = r.data;
    if (!d.subs || !d.subs.length) { stage = 'empty'; auditErr = 'No recurring charges found in that file.'; return render(); }
    // Merge into what is already there: rows added by hand or found earlier stay, and a row marked cancelled stays cancelled.
    const fresh = d.subs.map((s) => ({ ...s, id: 'r' + Math.random() }));
    const key = (s) => s.name.trim().toLowerCase(), names = new Set(fresh.map(key));
    subs = [...fresh.map((s) => { const old = subs.find((o) => key(o) === key(s)); return old && old.cancelled ? { ...s, cancelled: true } : s; }), ...subs.filter((o) => !names.has(key(o)))];
    currency = d.currency || 'CHF'; seconds = d.stats ? d.stats.seconds : null; stage = 'list'; picked = [];
    saveSubs(); render(); foot();
  }

  // ---- cancelling: Subzero does not click for you here. It asks, then shows where to cancel and what to watch for. ----
  function confirmCancel(s) {
    track('cancel_confirm_opened', { service: s.name });
    show(h('h2', {}, 'Cancel ' + s.name + '?'),
      h('p', {}, 'Do you really want to cancel your ' + s.name + ' subscription (' + money(s.amount) + ' per ' + s.cycle + ')?'),
      h('p', { class: 'note' }, 'Subzero does not cancel it for you. Next you get the cancel page and a short checklist.'),
      h('div', { class: 'btns' },
        h('button', { onclick: async () => { await playAd('checklist'); openChecklist(s); } }, 'Yes, show me how'),
        h('button', { class: 'ghost', onclick: close }, 'No, keep it')));
  }
  function openChecklist(s) {
    track('checklist_opened', { service: s.name, how: s.how || 'unknown' });
    const link = s.cancelUrl && isHttps(s.cancelUrl) ? s.cancelUrl : null;
    const offline = s.how === 'phone' || s.how === 'in-person' || s.how === 'varies';
    const search = 'https://www.google.com/search?q=' + encodeURIComponent('how to cancel ' + s.name + ' subscription');
    const li = (t) => h('li', {}, t);
    const steps = offline
      ? [li('Find your contract or the terms and check the notice period.'), li(s.how === 'phone' ? 'Call and ask to cancel. Say you have decided and do not want offers.' : 'Do it as described above, in person or in writing.'), li('Ask for written confirmation, or keep a copy of what you sent.'), li('Check your next statement: there should be no new charge.')]
      : [li('Log in to your ' + s.name + ' account.'), li('Open the billing, plan or membership page and choose cancel.'), li('Say no to discounts, pauses and plan changes if you have decided.'), li('Take a screenshot of the confirmation and keep the email.'), li('Check your next statement: there should be no new charge.')];
    show(h('h2', {}, 'How to cancel ' + s.name),
      s.hint ? h('p', { class: 'hintbox' }, s.hint) : false,
      offline && !s.hint ? h('p', { class: 'hintbox' }, 'This one cannot be cancelled online.') : false,
      h('ol', { class: 'how' }, steps),
      h('div', { class: 'btns' },
        !offline && link ? h('a', { class: 'btnlink', href: link, target: '_blank', rel: 'noopener noreferrer' }, 'Open the account page') : h('a', { class: 'btnlink', href: search, target: '_blank', rel: 'noopener noreferrer' }, 'Search how to cancel'),
        h('button', { class: 'ghost', onclick: () => { s.cancelled = true; track('marked_cancelled', { service: s.name }); saveSubs(); close(); render(); } }, 'I cancelled it'),
        h('button', { class: 'ghost', onclick: close }, 'Not yet')));
  }

  // ---- manual entry ----
  function startManual() { auditErr = ''; stage = 'list'; render(); foot(); openAdd(); }
  function openAdd() {
    let cycle = 'month';
    const name = h('input', { type: 'text', id: 'm-name', maxlength: '60', placeholder: 'e.g. Netflix', autocomplete: 'off', 'aria-label': 'Subscription name' });
    const amount = h('input', { type: 'text', id: 'm-amount', inputmode: 'decimal', placeholder: '0.00', autocomplete: 'off', 'aria-label': 'Price' });   // text, not number: users type 16,90 or 16.90
    const url = h('input', { type: 'text', id: 'm-url', placeholder: 'https://… (optional)', autocomplete: 'off', 'aria-label': 'Cancel page link, optional' });
    const err = h('div', { class: 'err' });
    const opts = h('div', { class: 'opts' });
    const opt = (val, label) => { const b = h('button', { type: 'button', class: 'opt' + (cycle === val ? ' on' : ''), onclick: () => { cycle = val; for (const x of opts.children) x.classList.toggle('on', x === b); } }, label); return b; };
    opts.append(opt('month', 'Monthly'), opt('year', 'Yearly'));
    const save = () => {
      const n = name.value.trim(), a = Number(amount.value.replace(',', '.')), u = url.value.trim();
      if (!n) { err.textContent = 'Enter a name.'; return; }
      if (!Number.isFinite(a) || a <= 0) { err.textContent = 'Enter a price above 0.'; return; }
      if (u && !isHttps(u)) { err.textContent = 'The cancel page link must start with https://'; return; }
      const found = lookup(n);
      subs.push({ id: 'm' + Date.now(), name: n, amount: Math.round(a * 100) / 100, cycle, lastCharge: null, manual: true, ...found, cancelUrl: u || found.cancelUrl });
      track('subs_added_manual', { service: n });
      stage = 'list'; saveSubs(); close(); render();
    };
    show(h('h2', {}, 'Add a subscription'), h('p', {}, 'Add something you pay for every month or year.'),
      h('form', { class: 'mform', onsubmit: (e) => { e.preventDefault(); save(); } },
        h('label', { for: 'm-name' }, 'Name'), name,
        h('label', { for: 'm-amount' }, 'Price (' + currency + ')'), amount,
        opts,
        h('label', { for: 'm-url' }, 'Cancel page link'), url, err,
        h('div', { class: 'btns' }, h('button', { type: 'submit' }, 'Add'), h('button', { type: 'button', class: 'ghost', onclick: close }, 'Cancel'))));
    name.focus();
  }

  // Instructions for preparing a statement by hand, so the file has no personal data and Subzero can read it without trouble.
  function openAnonymise() {
    const step = (title, text) => h('li', {}, h('b', {}, title), text ? h('span', {}, ' ' + text) : false);
    show(h('h2', {}, 'Anonymise your statement'),
      h('p', {}, 'Do this in Excel, Numbers or Google Sheets before you upload. It takes about five minutes.'),
      h('ol', { class: 'how' },
        step('Export a CSV from your bank,', 'covering at least 3 months (12 if you want yearly subscriptions found).'),
        step('Open it in a spreadsheet and keep only three columns:', 'Date, Description and Amount. Delete everything else, such as IBAN, account number, balance, name, address and reference.'),
        step('Name those three columns in the first row', 'exactly Date, Description, Amount, and delete any lines above that row (account name, period, totals).'),
        step('Delete the rows you do not want to share:', 'salary and other incoming money, transfers to people, rent. Keep card payments and direct debits.'),
        step('Clean the Description column:', 'remove card numbers, IBANs, names and reference numbers. "NETFLIX.COM" is enough.'),
        step('Put spending in one Amount column,', 'as plain numbers like -13.90 (no currency text). If your bank has separate Debit and Credit columns, keep only Debit.'),
        step('Save as CSV (UTF-8),', 'comma or semicolon separated. In Excel: Save As, "CSV UTF-8".')),
      h('p', { class: 'note' }, 'This is what a finished file looks like:'),
      h('pre', {}, 'Date,Description,Amount\n2026-09-03,NETFLIX.COM,-18.90\n2026-10-03,NETFLIX.COM,-18.90\n2026-09-09,SPOTIFY,-12.95\n2026-10-09,SPOTIFY,-12.95'),
      h('p', { class: 'note' }, 'Subzero also removes IBANs, card digits and one-off payments automatically, but it cannot know what is personal to you, so check the file before you upload it.'),
      h('div', { class: 'btns' }, h('button', { onclick: close }, 'Got it')));
    modal.classList.add('wide');
  }


  // ---- start ----
  (async () => {
    render();
    fetch('/cancel-pages.json').then((r) => r.json()).then((p) => { pages = p; }).catch(() => {});
    fetch('/ads.json').then((r) => r.json()).then((a) => { ads = a; }).catch(() => {});
    const cfg = await fetch('/api/config').then((r) => r.json()).catch(() => ({}));
    if (!cfg.firebaseApiKey) { stage = 'auth'; authErr = 'The site is not set up yet. Please try again later.'; return render(); }
    SZAuth.init(cfg.firebaseApiKey);
    if (await SZAuth.restore()) return startSession(false);
    stage = 'auth'; authMode = 'up'; render();
  })();
})();
