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
  let subs = [], currency = 'CHF', seconds = null, stage = 'boot', auditErr = '', picked = [], pages = [], ads = [], adIx = 0, authMode = 'up', authErr = '', locked = false, agentOn = false;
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
  function logout() { track('logout'); SZAuth.signOut(); me = null; habitsHidden = false; subs = []; picked = []; stage = 'auth'; authMode = 'in'; updateAcct(); render(); foot(); }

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
    if (q) { history.replaceState(null, '', location.pathname); if (q === 'success') afterCheckout(); else if (q === 'cancel') { track('checkout_cancelled'); openSurvey(false); } }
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

  // After a paid (test) checkout, or when someone leaves the checkout without paying: two price questions (what would be a bargain, what would be too expensive), all optional.
  function openSurvey(paid = true) {
    const price = (id, label) => h('input', { type: 'text', id, inputmode: 'decimal', placeholder: 'CHF', autocomplete: 'off', maxlength: '7', 'aria-label': label });
    const bargain = price('s-bargain', 'Price per month that would be a bargain, in CHF'), dear = price('s-dear', 'Price per month that would be too expensive, in CHF');
    const q = (text, input) => h('div', { class: 'qrow' }, h('label', { for: input.id }, text), input);
    const val = (n) => { const r = modal.querySelector('input[name=' + n + ']:checked'); return r ? r.value : 'skipped'; };
    const reasons = [['ads', 'The ads annoyed me'], ['use', 'I use Subzero a lot'], ['support', 'To support the project'], ['curious', 'To see the checkout']];
    const note = h('input', { type: 'text', id: 's-comment', maxlength: '280', placeholder: 'Optional: what would make Subzero worth more to you?', autocomplete: 'off', 'aria-label': 'Comment' });
    const err = h('div', { class: 'err' });
    const num = (v) => { const t = v.trim().replace(',', '.'); if (!t) return { empty: true }; const n = Number(t); return Number.isFinite(n) && n >= 0 && n <= 1000 ? { n: Math.round(n * 100) / 100 } : { bad: true }; };
    const send = async () => {
      const b = num(bargain.value), d = num(dear.value);
      if (b.bad || d.bad) { err.textContent = 'Enter a price in CHF, for example 3.50.'; return; }
      if (b.n != null && d.n != null && b.n > d.n) { err.textContent = 'The bargain price should be lower than the too-expensive price.'; return; }
      const props = { paid, comment: note.value.trim().slice(0, 280) };
      if (b.n != null) props.bargain_chf = b.n;
      if (d.n != null) props.too_expensive_chf = d.n;
      if (paid) props.reason = val('reason');
      await api('/api/event', 'POST', { type: 'survey', props }); close();
    };
    modal.classList.remove('wide');
    show(h('h2', {}, paid ? 'Thank you, ads are off' : 'No problem'),
      h('p', {}, paid ? 'This was a test payment, so nothing was charged. Two quick optional questions about the price (CHF per month):' : 'Nothing was charged. Two quick optional questions help us find a fair price (CHF per month):'),
      q('At what monthly price would Subzero without ads be a bargain?', bargain),
      q('At what monthly price would it be too expensive?', dear),
      paid ? h('fieldset', { class: 'fs' }, h('legend', {}, 'What made you pay?'), h('div', { class: 'opts grid' }, ...reasons.map(([v, l]) => h('label', { class: 'radio' }, h('input', { type: 'radio', name: 'reason', value: v }), h('span', {}, l))))) : false,
      h('div', { style: 'margin-top:12px' }, note), err,
      h('div', { class: 'btns' }, h('button', { onclick: send }, 'Send'),
        h('button', { class: 'ghost', onclick: async () => { await api('/api/event', 'POST', { type: 'survey', props: { skipped: true, paid } }); close(); } }, 'Skip')));
    modal.classList.add('wide');
  }

  // Short research questions about people's subscriptions, all optional, asked once per account on this device (course project).
  //  1. BEFORE the results: "how many do you think you pay for?". The gap to what Subzero then finds is our evidence of value.
  //  2. AFTER the results (a card under the list): which ones they rarely use or are unsure about (we add up the cost), the last surprise charge, the last cancellation.
  const textInput = (id, label, ph) => h('input', { type: 'text', id, inputmode: 'decimal', placeholder: ph, autocomplete: 'off', maxlength: '7', 'aria-label': label });
  const whole = (v) => { const t = v.trim(); if (!t) return { empty: true }; const n = Number(t); return Number.isInteger(n) && n >= 0 && n <= 200 ? { n } : { bad: true }; };
  const chfVal = (v) => { const t = v.trim().replace(',', '.'); if (!t) return { empty: true }; const n = Number(t); return Number.isFinite(n) && n >= 0 && n <= 1000 ? { n: Math.round(n * 100) / 100 } : { bad: true }; };
  const flag = (name) => 'sz-' + name + '-' + (me ? me.email : '');
  const flagged = (name) => { try { return localStorage.getItem(flag(name)) === '1'; } catch { return false; } };
  const setFlag = (name) => { try { localStorage.setItem(flag(name), '1'); } catch { /* blocked storage: it may be asked again */ } };

  let guessPending = false;   // a guess was given: compare it with what the statement shows
  /** Before the results. `next` reads the statement; it runs after the answer, the skip, or at once when this was asked before. */
  function askGuess(next) {
    if (flagged('guess')) return next();
    const count = textInput('g-count', 'Number of subscriptions you think you pay for', 'How many'), total = textInput('g-total', 'Monthly total in CHF you think you pay', 'CHF / month');
    const err = h('div', { class: 'err' });
    const go = async (props) => { setFlag('guess'); await api('/api/event', 'POST', { type: 'guess', props }); close(); next(); };
    const send = () => {
      const n = whole(count.value), t = chfVal(total.value);
      if (n.bad) { err.textContent = 'Enter a whole number, for example 5.'; return; }
      if (t.bad) { err.textContent = 'Enter an amount in CHF, for example 60.'; return; }
      const props = {};
      if (n.n != null) props.guess_count = n.n;
      if (t.n != null) props.guess_chf = t.n;
      guessPending = n.n != null || t.n != null;
      go(guessPending ? props : { skipped: true });
    };
    show(h('h2', {}, 'One guess before your results'),
      h('p', {}, 'No right answer, a quick guess is perfect. We show you what we found right after.'),
      h('div', { class: 'qrow' }, h('label', { for: 'g-count' }, 'How many subscriptions do you think you pay for?'), count),
      h('div', { class: 'qrow' }, h('label', { for: 'g-total' }, 'About how much per month in total? (optional)'), total),
      err,
      h('div', { class: 'btns' }, h('button', { onclick: send }, 'Show my results'), h('button', { class: 'ghost', onclick: () => go({ skipped: true }) }, 'Skip')));
  }

  let habitsHidden = false;
  function renderHabits() {
    const host = $('habits');
    if (!host) return;
    const on = stage === 'list' && me && !habitsHidden && !flagged('habits');
    host.hidden = !on;
    host.replaceChildren(...(on ? [h('div', {}, h('b', {}, '3 quick questions about your subscriptions'), h('p', {}, 'Optional, about one minute. It helps our course project. Nothing from your statement is sent.')),
      h('div', { class: 'btns' }, h('button', { onclick: openHabits }, 'Answer'), h('button', { class: 'ghost', onclick: () => { habitsHidden = true; renderHabits(); } }, 'Not now'))] : []));
  }
  function openHabits() {
    const active = subs.filter((s) => !s.cancelled);
    const amount = textInput('h-amount', 'Amount of the last surprise charge in CHF', 'CHF');
    const radios = (name, opts) => h('div', { class: 'opts grid' }, ...opts.map(([v, l]) => h('label', { class: 'radio' }, h('input', { type: 'radio', name, value: v }), h('span', {}, l))));
    const val = (n) => { const r = modal.querySelector('input[name=' + n + ']:checked'); return r ? r.value : null; };
    const err = h('div', { class: 'err' });
    const ticks = () => active.filter((_, i) => modal.querySelector('#h-sub-' + i + ':checked'));
    const cost = () => Math.round(ticks().reduce((t, s) => t + monthly(s), 0) * 100) / 100;
    const sum = h('p', { class: 'note', id: 'h-sum' }, 'Nothing ticked yet.');
    const upd = () => { const t = ticks(); sum.textContent = t.length ? t.length + ' ticked, ' + money(cost()) + ' per month.' : 'Nothing ticked yet.'; };
    const finish = async (props) => { await api('/api/event', 'POST', { type: 'habits', props }); setFlag('habits'); close(); renderHabits(); };
    const send = () => {
      const a = chfVal(amount.value);
      if (a.bad) { err.textContent = 'Enter an amount in CHF, for example 19.90.'; return; }
      const props = { unused_count: ticks().length, unused_chf: cost() }, when = val('surprise'), took = val('cancel');
      if (when) props.surprise = when;
      if (a.n != null && when !== 'never') props.surprise_chf = a.n;
      if (took) props.cancel_time = took;
      finish(props);
    };
    show(h('h2', {}, 'About your subscriptions'), h('p', {}, 'Three short questions, all optional. Your best guess is fine.'),
      h('fieldset', { class: 'fs' }, h('legend', {}, '1. Which of these do you rarely use, or are unsure you still need?'),
        h('div', { class: 'chk', onchange: upd }, ...active.map((s, i) => h('label', { class: 'radio' }, h('input', { type: 'checkbox', id: 'h-sub-' + i }), h('span', {}, s.name), h('small', {}, money(monthly(s)) + ' / month')))),
        sum),
      h('fieldset', { class: 'fs' }, h('legend', {}, '2. When was your last surprise charge (one you did not expect), and how much was it?'),
        radios('surprise', [['never', 'I never had one'], ['month', 'In the last month'], ['quarter', '1 to 3 months ago'], ['year', '3 to 12 months ago'], ['older', 'More than a year ago']]),
        h('div', { class: 'qrow' }, h('label', { for: 'h-amount' }, 'Amount (CHF)'), amount)),
      h('fieldset', { class: 'fs' }, h('legend', {}, '3. How long did your last cancellation take?'),
        radios('cancel', [['never', 'I never cancelled one'], ['lt5m', 'Under 5 minutes'], ['lt30m', '5 to 30 minutes'], ['lt2h', '30 minutes to 2 hours'], ['gt2h', 'More than 2 hours'], ['days', 'Several days (a reply, a letter)']])),
      err,
      h('div', { class: 'btns' }, h('button', { onclick: send }, 'Send'), h('button', { class: 'ghost', onclick: () => finish({ skipped: true }) }, 'Skip')));
    modal.classList.add('wide');
  }

  // ---- uploading ----
  // Several statements can be added (other months, accounts or banks), CSV or PDF. They are read ON THIS DEVICE by the
  // anonymizer (anonymizer.js, privacy.js); only the regular payments the user leaves ticked are sent.
  const MAX_FILES = 5, MAX_TOTAL = 15_000_000;
  async function pick(list) {
    auditErr = '';
    for (const f of Array.from(list || [])) {
      const bad = SZPrivacy.check(f);
      if (bad) { auditErr = bad; continue; }
      if (picked.some((p) => p.name === f.name && p.size === f.size)) continue;   // the same file twice
      if (picked.length >= MAX_FILES) { auditErr = 'You can add up to ' + MAX_FILES + ' files.'; break; }
      if (picked.reduce((n, p) => n + p.size, 0) + f.size > MAX_TOTAL) { auditErr = 'Those files are too large together.'; break; }
      picked.push({ name: f.name, size: f.size, file: f });
    }
    render();
  }
  /** Reads the statements here, shows what will leave the device, and sends only that. */
  async function reviewPrivacy(sample) {
    auditErr = '';
    show(h('h2', {}, 'Reading on this device…'), h('p', {}, 'Nothing is sent yet.'));
    let r;
    try { r = sample ? await SZPrivacy.readText('sample.csv', sample) : await SZPrivacy.read(picked.map((p) => p.file)); }
    catch (e) { close(); auditErr = e.message || 'Could not read that file.'; return render(); }
    if (!r.series.length) { close(); auditErr = 'No payments that repeat at a steady rhythm were found in ' + (picked.length > 1 ? 'these files' : 'this file') + '. Try a longer period (3 months or more), or enter your subscriptions by hand.'; return render(); }
    let excluded = [], opened = false;
    const send = h('button', { onclick: () => {
      track('privacy_review', { rows_read: r.rowsRead, rows_sent: r.series.filter((s) => !excluded.includes(s.id)).reduce((n, s) => n + s.count, 0), series: r.series.length, unticked: excluded.length, opened_rows: opened, kind: r.kinds || 'csv', sample: !!sample });
      const csv = SZAnon.toCsv(r, excluded);
      close(); picked = []; askGuess(() => readStatement([csv]));
    } }, 'Find my subscriptions');
    show(h('h2', {}, 'This is all that leaves your device'),
      SZPrivacy.panel(r, { variant: 'review', onChange: (x) => { excluded = x; send.disabled = excluded.length === r.series.length; }, onExpand: () => { opened = true; } }),
      h('div', { class: 'btns' }, send, h('button', { class: 'ghost', onclick: () => { track('privacy_review', { stopped: true, sample: !!sample }); close(); } }, 'Stop, send nothing')));
    modal.classList.add('wide');
  }

  function render() {
    renderMain();
    if (window.SZInsights) SZInsights.render($('insights'), stage === 'list' ? subs : [], { money, currency });
    renderHabits();
  }
  function renderMain() {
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
      const input = h('input', { type: 'file', accept: '.csv,.pdf,.txt,text/csv,application/pdf', multiple: '', hidden: true, id: 'f-file', onchange: (e) => { pick(e.target.files); e.target.value = ''; } });
      const zone = h('div', { class: 'drop' + (picked.length ? ' has' : ''), tabindex: '0', role: 'button', 'aria-label': 'Choose one or more bank statements, CSV or PDF',
        onclick: () => input.click(),
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } },
        ondragover: (e) => { e.preventDefault(); zone.classList.add('over'); },
        ondragleave: () => zone.classList.remove('over'),
        ondrop: (e) => { e.preventDefault(); zone.classList.remove('over'); pick(e.dataTransfer.files); } },
        picked.length
          ? [h('b', {}, picked.length === 1 ? '1 statement added' : picked.length + ' statements added'), h('small', {}, 'click or drop to add more · up to ' + MAX_FILES + ' files')]
          : [h('b', {}, 'Drop your bank statement here'), h('small', {}, 'CSV or PDF · or click to choose · 3 months or more works best')]);
      const fileList = picked.length ? h('ul', { class: 'files' }, picked.map((f) => h('li', {}, h('span', { class: 'fname' }, f.name), h('small', {}, (f.size / 1024).toFixed(1) + ' KB'), h('a', { href: '#', class: 'rm', 'aria-label': 'Remove ' + f.name, onclick: (e) => { e.preventDefault(); picked = picked.filter((x) => x !== f); auditErr = ''; render(); } }, 'Remove')))) : false;
      panel.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, 'Add your subscriptions'),
        h('p', {}, 'Subzero reads your statement on this device and removes your name, IBAN, balance and every payment that does not repeat. You see exactly what is left before anything is sent.'),
        zone, input, fileList,
        auditErr ? h('div', { class: 'err' }, auditErr) : false,
        h('div', { class: 'btns' },
          h('button', { disabled: !picked.length, onclick: () => reviewPrivacy() }, 'Read my statement'),
          h('button', { class: 'ghost', onclick: openAnonymise }, 'How is my data protected?'),
          h('button', { class: 'ghost', onclick: startManual }, 'Enter manually')),
        h('p', { class: 'alt' }, 'No statement at hand? ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); fetch('/sample.csv').then((r) => r.text()).then((t) => reviewPrivacy(t)); } }, 'Use a sample statement'),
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
    if (guessPending) { guessPending = false; track('guess_result', { found_count: fresh.length, found_chf: Math.round(fresh.reduce((t, x) => t + monthly(x), 0) * 100) / 100 }); }
  }

  // ---- cancelling. Free and ad-free accounts get the same two ways: the agent does it (and asks before the last click), or a checklist. ----
  function confirmCancel(s) {
    track('cancel_confirm_opened', { service: s.name });
    const later = async () => { await playAd('checklist'); openChecklist(s); };
    show(h('h2', {}, 'Cancel ' + s.name + '?'),
      h('p', {}, 'Do you really want to cancel your ' + s.name + ' subscription (' + money(s.amount) + ' per ' + s.cycle + ')?'),
      h('p', { class: 'note' }, agentOn ? 'Subzero can do it for you: its agent opens the account page and goes through the steps, then stops and asks you before the final click. Or you can do it yourself with a short checklist.' : 'Subzero does not cancel it for you. Next you get the cancel page and a short checklist.'),
      h('div', { class: 'btns' },
        agentOn ? [h('button', { onclick: () => runAgent(s) }, 'Yes, cancel it for me'), h('button', { class: 'ghost', onclick: later }, "I'll do it myself")] : h('button', { onclick: later }, 'Yes, show me how'),
        h('button', { class: 'ghost', onclick: close }, 'No, keep it')));
  }
  const nap = (ms) => new Promise((r) => setTimeout(r, ms));
  async function runAgent(s) {
    track('agent_started', { service: s.name });
    const started = api('/api/agent', 'POST', { action: 'start', service: s.name, url: s.cancelUrl || null, how: s.how || null });
    await playAd('agent');                                   // an account without ad-free sees an ad while the agent gets going
    const r = await started;
    if (r.status === 401) { SZAuth.signOut(); me = null; stage = 'auth'; authMode = 'in'; authErr = 'Your session ended. Please log in again.'; close(); updateAcct(); return render(); }
    if (!r.ok || !r.data.id) return agentStopped(s, 'The agent is not available right now.', r.data.error);
    pollAgent(s, r.data.id);
  }
  async function pollAgent(s, id) {
    const stopped = () => show(h('h2', {}, 'Stopped'), h('p', {}, 'Nothing was cancelled. ' + s.name + ' is still active.'), h('div', { class: 'btns' }, h('button', { onclick: close }, 'OK')));
    for (let i = 0; i < 240; i++) {                          // up to about 4 minutes
      const g = await api('/api/agent?id=' + encodeURIComponent(id));
      if (!g.ok) return agentStopped(s, 'The agent stopped working.', g.data.error);
      const d = g.data, steps = h('ul', { class: 'steps' }, (d.steps || []).map((t) => h('li', {}, t)));
      if (d.status === 'running') {
        locked = true;
        show(h('h2', {}, 'Cancelling ' + s.name + '…'), steps, h('p', { class: 'note' }, 'The agent is working. Nothing is cancelled until you say so.'),
          h('div', { class: 'btns' }, h('button', { class: 'ghost', onclick: async () => { await api('/api/agent', 'POST', { action: 'stop', id }); track('agent_declined', { service: s.name }); locked = false; close(); } }, 'Stop')));
        await nap(1000); continue;
      }
      locked = false;
      if (d.status === 'awaiting_approval') {
        return show(h('h2', {}, 'One click before cancelling'), steps, h('p', {}, 'The agent stopped on the last page. It will only press the final button if you agree.'),
          h('p', { class: 'ask' }, 'Cancel your ' + s.name + ' subscription now?'),
          h('div', { class: 'btns' },
            h('button', { onclick: async () => { locked = true; show(h('h2', {}, 'Cancelling…'), h('p', {}, 'One moment.')); await api('/api/agent', 'POST', { action: 'decision', id, approve: true }); track('agent_confirmed', { service: s.name }); pollAgent(s, id); } }, 'Yes, cancel it'),
            h('button', { class: 'ghost', onclick: async () => { await api('/api/agent', 'POST', { action: 'decision', id, approve: false }); track('agent_declined', { service: s.name }); stopped(); } }, 'No, stop')));
      }
      if (d.status === 'done') {
        s.cancelled = true; track('marked_cancelled', { service: s.name, via: 'agent' }); saveSubs(); render();
        return show(h('h2', {}, s.name + ' is cancelled'), steps, h('p', {}, d.message || 'The agent pressed the last button and saw the confirmation.'), h('p', { class: 'note' }, 'Keep the confirmation email, and check your next statement: there should be no new charge.'), h('div', { class: 'btns' }, h('button', { onclick: close }, 'Done')));
      }
      if (d.status === 'declined') return stopped();
      return agentStopped(s, d.status === 'needs_human' ? s.name + ' needs a step from you.' : 'The agent could not finish.', d.message, d.hint || s.hint);
    }
    return agentStopped(s, 'The agent took too long.');
  }
  function agentStopped(s, title, detail, hint) {
    locked = false;
    show(h('h2', {}, title), detail ? h('p', {}, detail) : false, hint ? h('p', { class: 'hintbox' }, hint) : false, h('p', { class: 'note' }, 'You can still do it yourself with the checklist.'),
      h('div', { class: 'btns' }, h('button', { onclick: () => openChecklist(s) }, 'Show me how'), h('button', { class: 'ghost', onclick: close }, 'Close')));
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

  // What happens to a statement, in plain words (replaces the old "prepare the file by hand" instructions: the anonymizer does it now).
  function openAnonymise() {
    const step = (title, text) => h('li', {}, h('b', {}, title), text ? h('span', {}, ' ' + text) : false);
    show(h('h2', {}, 'How your statement is protected'),
      h('ol', { class: 'how' },
        step('Read on your device.', 'The file is opened by this page in your browser. It is not uploaded.'),
        step('Personal data removed on your device.', 'Your name, address, IBAN, account and card numbers, balance, salary, transfers to people, cash withdrawals and every purchase that does not repeat are removed. Names, e-mails, phone and reference numbers are cut out of what remains.'),
        step('You check what is left.', 'You see the list of regular payments and can untick any of them, or stop.'),
        step('Only that list is sent.', 'Date, cleaned-up name and amount of each regular payment go to our server and an AI model, which names the subscriptions. The statement itself is never sent or stored.')),
      h('p', { class: 'note' }, 'The removal is automatic and careful, but no tool knows what is personal to you. That is why you see the list before anything is sent.'),
      h('div', { class: 'btns' }, h('button', { onclick: close }, 'Got it')));
    modal.classList.add('wide');
  }

  // ---- start ----
  (async () => {
    render();
    fetch('/cancel-pages.json').then((r) => r.json()).then((p) => { pages = p; }).catch(() => {});
    fetch('/ads.json').then((r) => r.json()).then((a) => { ads = a; }).catch(() => {});
    const cfg = await fetch('/api/config').then((r) => r.json()).catch(() => ({}));
    agentOn = cfg.agent === true;
    if (!cfg.firebaseApiKey) { stage = 'auth'; authErr = 'The site is not set up yet. Please try again later.'; return render(); }
    SZAuth.init(cfg.firebaseApiKey);
    if (await SZAuth.restore()) return startSession(false);
    stage = 'auth'; authMode = 'up'; render();
  })();
})();
