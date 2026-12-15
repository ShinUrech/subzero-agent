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
  let subs = [], currency = 'CHF', seconds = null, stage = 'boot', auditErr = '', picked = [], pages = [], ads = [], adIx = 0, authMode = 'up', authErr = '', locked = false, agentOn = false, agentBy = null, emailReminders = false, declinedOffer = false, gating = false, guessPending = false;   // guessPending: a guess was given, compare it with what the statement shows
  const initials = (n) => n.replace(/[^A-Za-z0-9+ ]/g, '').split(' ').filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
  // Every row keeps the currency of the statement it came from (saved with it). `currency` is the one of the latest read (or of the first saved row):
  // new rows typed by hand get it, and the charts count only rows in it. Amounts in different currencies are never added together.
  const curOf = (c) => (typeof c === 'string' && /^[A-Za-z]{3}$/.test(c.trim()) ? c.trim().toUpperCase() : 'CHF');   // rows saved before currencies were: CHF, as they were shown
  const money = (n, cur) => (cur || currency) + ' ' + n.toFixed(2);
  const monthly = (s) => (s.cycle === 'year' ? s.amount / 12 : s.amount);
  /** A monthly total per currency: "CHF 30.00" or "CHF 30.00 + EUR 12.00". */
  /** The rows that count: example-statement rows only while there is nothing but them (once a row of the user's own is there they are left out of totals and charts). */
  const counted = (list) => (list.some((s) => !s.sample) ? list.filter((s) => !s.sample) : list);
  const sumOf = (list) => { const t = new Map(); for (const s of counted(list)) { const c = curOf(s.currency); t.set(c, (t.get(c) || 0) + monthly(s)); } return t.size ? [...t].map(([c, n]) => money(n, c)).join(' + ') : money(0); };
  const day = (iso) => { const d = iso && new Date(iso); return d && !isNaN(d) ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : null; };
  const isHttps = (u) => /^https:\/\/\S+$/.test(u);
  // public/cancel-pages.json: per service how it is cancelled (online, phone, in-person, varies), its cancel page (url), an official help page (helpUrl), a hint and its own steps.
  // Its patterns match whole words, so "Pineapple" is not Apple and "Rhaetian Railway" is not Railway.
  const pageOf = (name) => pages.find((x) => { try { return new RegExp(x.match, 'i').test(name); } catch { return false; } }) || null;
  const lookup = (name) => { const p = pageOf(name); return p ? { cancelUrl: p.url || null, how: p.how, hint: p.hint || null } : { cancelUrl: null, how: null, hint: null }; };
  // What the cancel screens use: the service's entry as it is now (a saved row can be older than the list), else what the row kept.
  const cancelInfo = (s) => {
    const p = pageOf(s.name);
    return { known: !!p || !!s.how, how: p ? p.how : s.how || null, hint: p ? p.hint || null : s.hint || null, url: s.cancelUrl || (p && p.url) || null, helpUrl: (p && p.helpUrl) || null, steps: (p && p.steps) || null };
  };
  const NOT_ONLINE = new Set(['phone', 'in-person']);   // no cancel page on the web: the agent cannot do these
  const isoDay = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  // "Cancelled" is what the tester marked. A row stays counted as paid while a statement shows a charge dated after that day (stillCharged).
  const paying = (s) => !s.cancelled || !!s.stillCharged;

  // ---- talking to our API (always with the login token) ----
  // opts.headers: extra request headers. opts.keepalive: false for big bodies (browsers refuse a keepalive request over 64 KB, and a statement sent as it is can be larger).
  const api = async (path, method = 'GET', body, opts = {}) => {
    const t = await SZAuth.token();
    if (!t) return { ok: false, status: 401, data: {} };
    try {
      const r = await fetch(path, { method, keepalive: opts.keepalive !== false, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + t, ...(opts.headers || {}) }, body: body == null ? undefined : JSON.stringify(body) });
      return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) };
    } catch { return { ok: false, status: 0, data: {} }; }
  };
  const track = (type, props) => { api('/api/event', 'POST', { type, props: props || {} }); };
  // Where this person came from (?ref=… in the link, e.g. ?ref=dp for design partners; the pilot's rule: a-z 0-9 - _, 20 characters, else "direct"), read when
  // the page opens and kept for this tab, and the kind of screen (mobile up to 700px wide). Sent once per account in this browser as the event "visit".
  const REF = (() => {
    const q = (new URLSearchParams(location.search).get('ref') || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 20);
    try { if (q) sessionStorage.setItem('sz-ref', q); return q || sessionStorage.getItem('sz-ref') || 'direct'; } catch { return q || 'direct'; }
  })();
  function sendVisit() {
    const key = 'sz-visit-' + acctKey();
    try { if (localStorage.getItem(key)) return; localStorage.setItem(key, '1'); } catch { /* storage blocked: once per page */ }
    track('visit', { ref: REF, device: matchMedia('(max-width: 700px)').matches ? 'mobile' : 'desktop' });
  }
  let saveTimer = 0;
  const saveSubs = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => api('/api/subs', 'PUT', { subs: subs.map((s) => ({ name: s.name, amount: s.amount, cycle: s.cycle, currency: curOf(s.currency), lastCharge: s.lastCharge || null, manual: !!s.manual, cancelled: !!s.cancelled, cancelledAt: s.cancelled ? s.cancelledAt || null : null, stillCharged: !!(s.cancelled && s.stillCharged), sample: !!s.sample, how: s.how || null, hint: s.hint || null, cancelUrl: s.cancelUrl || null })) }), 500);
  };

  // ---- dialog ----
  // SZSheet (sheet.js) owns the dialog: the page behind it is inert, Escape / a click outside / a drag down close it (unless locked), focus goes back to where it was.
  // #modal is a dialog (role and aria-modal in index.html) named by its first heading; moments toggle .wide on it.
  const modal = $('modal');
  let dismissed = null;   // called when the dialog is closed any other way than by its own buttons (Escape, a click outside, a drag down)
  const lock = (b) => { locked = b; SZSheet.setDismissable(!b); };   // locked: Escape, a click outside and a drag do nothing
  const onClose = () => { const was = dismissed; dismissed = null; locked = false; if (was) was(); };
  const show = (...kids) => {
    modal.classList.remove('wide', 'agent-wide');
    SZSheet.open(kids.filter((k) => k !== false && k != null), { dismissable: !locked, onClose });
  };
  const close = () => SZSheet.close();
  // The feedback moments (moments.js, docs/MOMENTS.md) use the same dialog, API calls and account.
  SZMoments.init({ api, track, show: (...k) => show(...k), close, lock, wide: (b) => modal.classList.toggle('wide', b), me: () => me });
  // Renewals list and renewal e-mails (reminders.js): the same for every price group and plan. emailReminders: the server can send e-mail (GET /api/config).
  if (window.SZRemind) SZRemind.init({ api, track, me: () => me, on: () => emailReminders, change: () => render(), openAcct: () => openAcct() });
  const ctxOf = () => ({ stage, subs: counted(subs), me, currency, money, monthly, sumOf });

  // The account area is one avatar chip (the initial of the e-mail). It opens a sheet with the e-mail, the Ad-free badge, whether the e-mail address is confirmed
  // (with a button that sends Firebase's confirmation link again), "Final feedback" (while it is open to this account), "Delete my data" (a request to the team)
  // and "Log out". A guest (/testing: an anonymous session, no e-mail address; session `guest`) sees a short note instead of the e-mail and the confirmation.
  // The debrief "About this test" is not offered any more (the team's decision, Dec 2026; see public/moments/final.js).
  // The chip is kept (only its letter changes) so that a sheet opened from it can give the keyboard back to it.
  function updateAcct() {
    const a = $('acct');
    if (!me) { a.replaceChildren(); return; }
    let chip = a.querySelector('.acct-chip');
    if (!chip) { chip = h('button', { type: 'button', class: 'acct-chip', 'aria-label': 'Account', 'aria-haspopup': 'dialog', onclick: openAcct }); a.replaceChildren(chip); }
    chip.textContent = me.guest ? 'T' : (me.email || '?').trim().charAt(0).toUpperCase() || '?';
  }
  /** This visitor's key for the notes this browser keeps per visitor: the e-mail of an account, the session's id for a guest (no e-mail address). */
  const acctKey = () => (me && (me.email || me.id)) || '';
  function openAcct() {
    if (!me) return;
    const chip = $('acct').querySelector('.acct-chip');
    if (chip) chip.focus({ preventScroll: true });   // the sheet gives the focus back to the element that was active when it opened
    const final = SZMoments.ready('final') && !SZMoments.isDone('final');
    const sent = h('p', { class: 'acct-note', id: 'acct-sent', role: 'status' });
    const resend = async (ev) => {
      const b = ev.currentTarget; b.disabled = true;
      try { await SZAuth.verifyEmail(); sent.textContent = 'Sent to ' + me.email + '. Open the link in that e-mail.'; } catch (x) { b.disabled = false; sent.textContent = x.message; }
    };
    show(h('h2', {}, 'Account'),
      h('div', { class: 'acct-id' }, h('p', { class: 'acct-mail' }, me.guest ? 'Test session (no account)' : me.email), me.adFree ? h('span', { class: 'badge' }, 'Ad-free') : false),
      h('div', { class: 'btns' },
        final ? h('button', { type: 'button', onclick: openFinal }, 'Final feedback') : false,
        me.deletionRequestedAt ? false : h('button', { type: 'button', class: 'ghost', onclick: openDelete }, 'Delete my data'),
        h('button', { type: 'button', class: 'ghost', onclick: () => { close(); logout(); } }, 'Log out')),
      me.guest ? h('p', { class: 'acct-note', id: 'acct-guest' }, 'You are testing without an account, so Subzero has no e-mail address for you. Logging out ends this test session for good.') : false,
      !me.guest && me.emailVerified === false ? h('div', { class: 'acct-verify' },
        h('p', { class: 'acct-note' }, 'Your e-mail address is not confirmed yet.' + (me.contactOk ? ' Only confirmed addresses are on the team\'s main list of people who agreed to be e-mailed. The team sees unconfirmed ones apart and may ask you to confirm first.' : '')),
        h('div', { class: 'btns' }, h('button', { type: 'button', class: 'ghost', onclick: resend }, 'Send a confirmation link')), sent) : false,
      me.deletionRequestedAt ? h('p', { class: 'acct-note', id: 'acct-deletion' }, 'You asked for deletion on ' + new Date(me.deletionRequestedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) + '. ' + deletionDone()) : false,
      window.SZRemind ? SZRemind.acctItems() : false,   // renewal e-mails: the toggle and the lead time, or why there is none (a guest has no e-mail address; the server has no keys)
      window.SZPwa ? SZPwa.acctItems() : false,   // "Install Subzero" (Android/Chromium) and the link to /install; nothing inside the installed app (pwa.js)
      h('p', { class: 'acct-note' }, h('a', { href: '/privacy', target: '_blank', rel: 'noopener' }, 'Privacy: what is stored and where it goes')));
  }
  // "Delete my data" records a request (POST /api/contact { kind: 'deletion' }, one per account); the team deletes by hand. Nothing is deleted automatically.
  // /preview only simulates the request (public/preview.js keeps it in this browser): it must not say the team has it.
  const PREVIEW_CONSENT = 'I understand this is a preview of a student experiment: ads are simulated and no real payment is taken. Nothing I enter here is sent anywhere; it all stays in this browser. I can clear this site\'s data in the browser to remove it.';
  const deletionDone = () => (agentBy === 'preview' ? 'Preview: nothing was sent. In the real product the team would have your request.' : 'The team has your request and will delete your account and data by hand.');
  function openDelete() {
    const err = h('p', { class: 'err', role: 'alert' });
    const send = async (ev) => {
      const b = ev.currentTarget; b.disabled = true; err.textContent = '';
      const r = await api('/api/contact', 'POST', { kind: 'deletion' });
      if (!r.ok) { b.disabled = false; err.textContent = r.status === 401 ? 'Your session ended. Log in again, then try once more.' : 'Could not send the request. Try again in a moment.'; return; }
      me.deletionRequestedAt = r.data.requestedAt || Date.now();
      show(h('h2', {}, 'Request received'), h('p', {}, deletionDone()), h('div', { class: 'btns' }, h('button', { type: 'button', onclick: close }, 'OK')));
    };
    show(h('h2', {}, 'Delete my data'),
      h('p', {}, (agentBy === 'preview' ? 'Preview: nothing is sent, this only pretends. In the real product this sends a request to the Subzero team. ' : 'This sends a request to the Subzero team. ') + 'The team then deletes your account and your data by hand, so it does not happen at once. Until then you can keep using Subzero.'),
      err,
      h('div', { class: 'btns' }, h('button', { type: 'button', onclick: send }, 'Send the request'), h('button', { type: 'button', class: 'ghost', onclick: openAcct }, 'Back')));
  }
  /** The notes this browser keeps with the e-mail address in them (sz-offer-pending, sz-<moment>-<e-mail>, sz-visit-<e-mail>) go with the login. */
  function forgetNotes(email) {
    try {
      localStorage.removeItem('sz-offer-pending'); sessionStorage.removeItem('sz-price-pending');
      if (email) for (const k of Object.keys(localStorage)) if (k.startsWith('sz-') && k.endsWith('-' + email)) localStorage.removeItem(k);
    } catch { /* blocked storage: nothing was kept */ }
  }
  /** Every way out (log out, or a session that ended): nothing of this person stays in the tab, not the chosen files, the typed name or the ticked box. */
  function signOut() { forgetNotes(acctKey()); SZAuth.signOut(); me = null; pendingPrice = null; subs = []; currency = 'CHF'; picked = []; holderName = ''; anon = true; }
  // The price questions (moment "price") come after the cancellation has been tried (Dec 2026), so they are about the whole product. What happened at the
  // remove-ads offer (went on with ads, left the checkout, paid) is kept here until then; the latest one wins. Without a cancellation they come before the
  // final feedback. The tab keeps it through a reload (sessionStorage, with the account's e-mail, gone at log-out); without one it is 'paid' for an ad-free
  // account, else 'ad_continue'.
  let pendingPrice = null;
  const PRICE_KEY = 'sz-price-pending';
  const setPrice = (p) => { pendingPrice = p; try { sessionStorage.setItem(PRICE_KEY, JSON.stringify({ email: acctKey(), p })); } catch { /* blocked storage: this page still has it */ } };
  const heldPrice = () => { if (pendingPrice) return pendingPrice; try { const v = JSON.parse(sessionStorage.getItem(PRICE_KEY) || 'null'); return v && me && v.email === acctKey() ? v.p : null; } catch { return null; } };
  const askPrice = () => { const p = heldPrice() || { decision: me && me.adFree ? 'paid' : 'ad_continue', paid: !!(me && me.adFree) }; pendingPrice = null; try { sessionStorage.removeItem(PRICE_KEY); } catch {} return SZMoments.run('price', p); };
  // The final feedback after the price questions: offered once by itself at the end of the first cancellation (per account and browser); it stays on the
  // dashboard card and in the account area until it is answered.
  const offerFinal = () => {
    const key = 'sz-final-offered-' + acctKey();
    try { if (localStorage.getItem(key)) return Promise.resolve(); localStorage.setItem(key, '1'); } catch { /* storage blocked: offer it anyway */ }
    return SZMoments.run('final', { early: true, logout }).then(() => { updateAcct(); finalCard(); });
  };
  function logout() { track('logout'); signOut(); SZMoments.reset(); guessPending = false; declinedOffer = false; stage = 'auth'; authMode = 'in'; updateAcct(); render(); foot(); }
  // Final feedback (moment "final"): open it early at any time from the account area; mandatory (checkGate) once the server says finalRequired.
  const openFinal = () => askPrice().then(() => SZMoments.run('final', { early: true, logout })).then((r) => { if (r.status === 'unavailable' || r.status === 'done') close(); updateAcct(); finalCard(); });   // nothing to show: do not leave the account sheet open
  let gate = null;   // the promise of the mandatory final feedback while it is open
  function checkGate() {
    if (gating || !me || !SZMoments.finalRequired() || !SZMoments.ready('final')) return;
    gating = true;
    gate = SZMoments.run('final', { forced: true, logout }).then((r) => { gating = false; gate = null; if (r.status === 'answered') { me.finalRequired = false; updateAcct(); } });
  }

  // ---- account ----
  // emailInSheet: sent by the sign-up form, whose consent says the study sheet's copy has the e-mail address; the server keeps it only for a new account.
  async function startSession(contactOk, emailInSheet) {
    const r = await api('/api/session', 'POST', { contactOk: !!contactOk, emailInSheet: !!emailInSheet });
    if (!r.ok) { authErr = r.status === 503 ? 'The site is not set up yet. Please try again later.' : 'Could not open your account. Try again.'; signOut(); stage = 'auth'; return render(); }
    me = r.data; SZMoments.session(me); updateAcct();
    sendVisit();
    const signup = SZMoments.run('signup');   // moment "signup": right after the account exists, before anything else
    const s = await api('/api/subs');
    subs = s.ok && Array.isArray(s.data.subs) ? s.data.subs.map((x) => ({ ...x, currency: curOf(x.currency), id: 'r' + Math.random() })) : [];
    currency = subs.length ? subs[0].currency : 'CHF';
    stage = subs.length ? 'list' : 'empty';
    render(); foot();
    await signup;
    const q = new URLSearchParams(location.search).get('checkout');
    if (q) { offerPending(false); history.replaceState(null, '', location.pathname); if (q === 'success') afterCheckout(); else if (q === 'cancel') leftCheckout(); }
    else if (offerPending(false) && !me.adFree) leftCheckout('back');   // already ad-free (the payment went through): the mark is only cleared   // went to Stripe, came back without its links (browser Back, or the tab closed and opened later)
  }
  /** Left the checkout without paying: through Stripe's back link (?checkout=cancel), or (via 'back') any other way. Kept as the decision for the price questions (asked after the cancellation). */
  function leftCheckout(via) { if (window.SZPwa) SZPwa.checkoutMark(false); track('checkout_cancelled', via ? { via } : undefined); setPrice({ decision: 'checkout_cancelled', paid: false }); return Promise.resolve(); }   // the price questions: after the cancellation (Dec 2026)
  // Set just before going to Stripe; cleared by any way back. Kept per account e-mail, for a day (Stripe's checkout page expires after 24 hours).
  const OFFER_KEY = 'sz-offer-pending', OFFER_MAX_MS = 864e5;
  /** offerPending(true) marks this account as gone to Stripe; offerPending(false) clears the mark and says whether it was there (this account, under a day old). */
  function offerPending(set) {
    try {
      if (set) { localStorage.setItem(OFFER_KEY, JSON.stringify({ at: Date.now(), email: acctKey() })); return true; }
      const v = JSON.parse(localStorage.getItem(OFFER_KEY) || 'null');
      localStorage.removeItem(OFFER_KEY);
      return !!(v && me && v.email === acctKey() && Date.now() - v.at < OFFER_MAX_MS);
    } catch { return false; }
  }
  let offerBack = null;   // where openOffer goes back to (the ad again, or on) if this page comes back from the back/forward cache
  // Back from Stripe with the browser's Back button, the page restored as it was (still "Opening checkout…"): the price questions, then back to where it was.
  addEventListener('pageshow', async (e) => {
    if (window.SZPwa && SZPwa.standalone() && SZPwa.checkoutOpen()) return;   // the installed app's own sheet (checkoutFromApp) handles the way back
    if (!e.persisted || !me || !offerPending(false)) return;
    const back = offerBack; offerBack = null;
    if (!me.adFree) await leftCheckout('back');   // already ad-free: only the mark is cleared (offerPending above)
    if (back) back(); else close();
  });
  async function afterCheckout() {
    // The mandatory final feedback owns the screen: nothing here may replace it with a dialog that can be closed. Wait until it is answered (or the user logs out).
    if (gate) await gate;
    if (!me) return;
    show(h('h2', {}, 'Thank you'), h('p', {}, 'Checking your payment…'));
    for (let i = 0; i < 8 && !me.adFree; i++) { await new Promise((r) => setTimeout(r, 1500)); const r = await api('/api/session', 'POST', {}); if (r.ok) { me = r.data; SZMoments.session(me); } }
    updateAcct();
    if (me.adFree) {   // the price questions come later, after the cancellation test (pendingPrice, Dec 2026)
      setPrice({ decision: 'paid', paid: true });
      show(h('h2', {}, 'Thank you, ads are off'), h('p', {}, 'This was a test payment, nothing was charged.'), h('div', { class: 'btns' }, h('button', { onclick: close }, 'Continue')));
      return;
    }
    // Back from a completed checkout, but Stripe has not confirmed it yet: kept as the decision for the price questions (asked after the cancellation), and this note.
    setPrice({ decision: 'paid_pending', paid: false });
    show(h('h2', {}, 'Almost there'), h('p', {}, 'The payment is still being confirmed. Reload this page in a minute.'), h('div', { class: 'btns' }, h('button', { onclick: close }, 'Continue')));
  }

  // The login screen (design "Day"): copy and an example list on the left, the form on the right; the page is white everywhere now; html.is-auth (see render) only hides the dashboard chrome on this screen; styled in auth.css.
  // Field problems sit under their field (aria-invalid + a "!" badge, no red); problems that belong to no field (wrong password, expired session, reset sent) go in the one role=alert line, .err.
  const AUTH_FOOT = 'Subzero is a student experiment. Ads are simulated and payments run in test mode, so nothing is charged.';
  function renderAuth(panel) {
    const up = authMode === 'up';
    $('total').textContent = '';
    const mkField = (id, label, input, errId) => h('div', { class: 'field' }, h('label', { for: id }, label), input, h('p', { class: 'field__error', id: errId, hidden: true }));
    const email = h('input', { type: 'email', id: 'a-email', name: 'email', autocomplete: 'email', autocapitalize: 'none', spellcheck: 'false', 'aria-describedby': 'e-email' });
    const pw = h('input', { type: 'password', id: 'a-pw', name: 'password', autocomplete: up ? 'new-password' : 'current-password', placeholder: up ? '8 characters or more' : false, 'aria-describedby': 'e-pw' });
    const consent = h('input', { type: 'checkbox', id: 'a-consent', 'aria-describedby': 'e-consent' }), contact = h('input', { type: 'checkbox', id: 'a-contact' });
    const err = h('div', { class: 'err', id: 'a-err', role: 'alert' }, authErr);
    const fields = [[email, 'e-email'], [pw, 'e-pw'], [consent, 'e-consent']];
    const fieldError = (input, msg) => {
      const f = fields.find((x) => x[0] === input), box = f && $(f[1]);
      if (!box) return;
      box.textContent = msg || ''; box.hidden = !msg;
      if (msg) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
    };
    const say = (msg, ok) => { err.textContent = msg || ''; err.classList.toggle('is-ok', !!ok); };
    const clearAll = () => { authErr = ''; say(''); fields.forEach((f) => fieldError(f[0], '')); };
    fields.forEach((f) => f[0].addEventListener(f[0] === consent ? 'change' : 'input', () => { if (f[0].getAttribute('aria-invalid')) fieldError(f[0], ''); }));
    const submit = async (btn) => {
      clearAll();
      const e = email.value.trim(), p = pw.value;
      let first = null;
      const fail = (input, msg) => { fieldError(input, msg); first = first || input; };
      if (!e) fail(email, 'Enter your email.');
      if (!p) fail(pw, 'Enter your password.'); else if (up && p.length < 8) fail(pw, 'Choose a password of at least 8 characters.');
      if (up && !consent.checked) fail(consent, 'Please tick the box to continue.');
      if (first) { first.focus(); return; }
      btn.disabled = true;
      try { if (up) await SZAuth.signUp(e, p); else await SZAuth.signIn(e, p); } catch (x) { btn.disabled = false; say(x.message); return; }
      startSession(contact.checked, up);
    };
    const submitBtn = h('button', { type: 'submit', class: 'auth-btn' }, up ? 'Create account' : 'Log in');
    const form = h('form', { class: 'authform', id: 'auth', novalidate: '', 'aria-labelledby': 'auth-h', onsubmit: (ev) => { ev.preventDefault(); submit(submitBtn); } },
      h('h2', { id: 'auth-h' }, up ? 'Create your account' : 'Log in'),
      h('p', { class: 'auth-intro' }, up ? 'Subzero is free with ads. It is a student experiment: the ads are simulated and payments run in test mode, so nothing is ever charged.' : 'Log in to see your subscriptions.'),
      mkField('a-email', 'Email', email, 'e-email'),
      mkField('a-pw', 'Password', pw, 'e-pw'),
      up ? h('div', { class: 'field' }, h('label', { class: 'check', for: 'a-consent' }, consent, h('span', {}, agentBy === 'preview' ? PREVIEW_CONSENT : 'I understand this is a student experiment: ads are simulated and no real payment is taken. A bank statement I upload is not stored: by default my personal details are removed on my device first (this can miss some), then an AI model reads it to find my subscriptions. The team keeps my e-mail address with my answers and what I do in the app, for the course project; I can ask for deletion in the account menu.')), h('p', { class: 'field__error', id: 'e-consent', hidden: true })) : false,
      up ? h('p', { class: 'auth-more' }, h('a', { href: '/privacy', target: '_blank', rel: 'noopener' }, 'Privacy: what is stored and where it goes')) : false,
      up ? h('div', { class: 'field' }, h('label', { class: 'check', for: 'a-contact' }, contact, h('span', {}, 'Optional: you may email me about Subzero later.'))) : false,
      err,
      h('div', { class: 'auth-actions' }, submitBtn),
      h('p', { class: 'alt' }, up ? 'Already have an account? ' : 'New here? ', h('a', { href: '#', onclick: (ev) => { ev.preventDefault(); authMode = up ? 'in' : 'up'; authErr = ''; render(); } }, up ? 'Log in' : 'Create an account'),
        up ? false : [h('span', { class: 'sep', 'aria-hidden': 'true' }, ' · '), h('a', { href: '#', onclick: async (ev) => {
          ev.preventDefault(); clearAll();
          const e = email.value.trim();
          if (!e) { fieldError(email, 'Enter your email first.'); email.focus(); return; }
          try { await SZAuth.reset(e); say('If that account exists, a reset email is on its way.', true); } catch (x) { say(x.message); }
        } }, 'Forgot password?')]));
    // only true things about the product; the list is an example with made-up entries and no amounts
    const exRow = (name, every) => h('li', { class: 'ex-row' }, h('span', { class: 'ex-ic' }, initials(name)), h('span', { class: 'ex-name' }, name, h('small', {}, every)), h('span', { class: 'ex-act' }, 'Cancel'));
    foot();
    panel.replaceChildren(h('div', { class: 'auth' },
      h('div', { class: 'auth-copy' },
        h('p', { class: 'auth-chip' }, up ? 'Create a free account to start.' : 'Welcome back.'),
        h('h1', {}, 'Find the subscriptions you forgot about and how to cancel them'),
        h('p', { class: 'auth-lead' }, 'Subzero reads your bank statement, lists the payments that repeat every month or year, and shows you the way to cancel the ones you no longer use.')),
      h('div', { class: 'auth-panel' }, form),
      h('figure', { class: 'auth-ex' },
        h('figcaption', {}, h('b', {}, 'Example'), ' made-up entries, not your data'),
        h('ul', { class: 'ex-list', 'aria-hidden': 'true' }, exRow('Video streaming', 'every month'), exRow('Music app', 'every month'), exRow('Gym membership', 'every month'), exRow('Cloud storage', 'every year')))));
  }

  // ---- ads: simulated, YouTube clips from /ads.json. Every ad carries the offer. ----
  const AD_SECONDS = 15;
  function playAd(reason) {
    if (!me || me.adFree) return Promise.resolve();
    return new Promise((resolve) => {
      const ad = ads.length ? ads[adIx++ % ads.length] : null;
      let elapsed = 0, timer = 0;
      const render1 = () => {
        elapsed = 0; clearInterval(timer); lock(true);
        const left = h('div', { class: 'adleft' }, String(AD_SECONDS));
        const bar = h('i', {});
        const row = h('div', { class: 'btns', hidden: true },
          h('button', { onclick: () => { declinedOffer = true; close(); resolve(); } }, 'Continue'),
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
          clearInterval(timer); lock(false); row.hidden = false; left.textContent = 'Done';
          track('ad_finished', { reason, ad: ad ? ad.id : 'none', completed: true });
        }, 1000);
      };
      track('ad_started', { reason, ad: ad ? ad.id : 'none' });
      track('offer_shown', { where: 'ad' });
      render1();
    });
  }

  // ---- the offer: straight to Stripe Checkout (TEST mode), as in the real product. The price questions come once the offer is decided. ----
  // The server records checkout_started when Stripe gives a checkout page. When the checkout cannot open, OK keeps the decision checkout_unavailable for the price
  // questions (moment "price", asked after the cancellation) and goes back to where it was (the ad again, or on). They are asked once per account: SZMoments skips a moment already done.
  async function openOffer(from, back) {
    track('offer_clicked', { where: from });
    show(h('h2', {}, 'Opening checkout…'), h('p', {}, 'One moment.'));
    const r = await api('/api/checkout', 'POST', {});
    if (!r.ok || !r.data.url) {
      let went = false;
      const ok = async () => {
        dismissed = null;
        if (went) return;
        went = true;
        setPrice({ decision: 'checkout_unavailable', paid: false });   // the price questions: after the cancellation (Dec 2026)
        if (back) back(); else close();
      };
      show(h('h2', {}, 'Checkout is not available'), h('p', {}, r.data.error || 'Could not open the checkout. Try again in a moment.'), h('div', { class: 'btns' }, h('button', { onclick: ok }, 'OK')));
      dismissed = ok;   // closed with Escape or a click outside: the same as OK (back)
      return;
    }
    offerPending(true); offerBack = back || null;
    if (window.SZPwa && SZPwa.standalone()) { SZPwa.checkoutMark(true); checkoutFromApp(back); }
    location.href = r.data.url;
  }
  // Inside the installed app (pwa.js) Stripe's page is outside the app: iPhone/iPad show it in a Safari window on top of the app, Android in the app
  // window with a browser bar (https://developer.apple.com/videos/play/wwdc2023/10120/ ; https://developer.mozilla.org/docs/Web/Progressive_web_apps/Manifest/Reference/scope).
  // Stripe's return to /?checkout=... normally brings the app back; if the user closes that window first, this sheet is what they find, with a
  // way to check the payment (the same session call as afterCheckout): once paid, the page loads /?checkout=success, exactly as Stripe's own return does.
  // Close is "left the checkout" (Done/✕ on that window is the usual way out, and then Stripe's cancel_url never loads): unless a payment has arrived
  // (then /?checkout=success, as above), it does what the website does on /?checkout=cancel: track checkout_cancelled and keep the decision
  // checkout_cancelled for the price moment (asked after the cancellation, Dec 2026); then back to the ad (or closed). If Stripe's return already ran (SZPwa.checkoutOpen()
  // false: pwa.js clears it on /?checkout=...), Close only goes back. "Check my payment" without a payment counts nothing: the payment may still be
  // on its way (the note says so), and Close stays the way out. Same words for every price group.
  function checkoutFromApp(back, note) {
    const goBack = () => { if (back) back(); else close(); };
    const paid = async () => { const r = await api('/api/session', 'POST', {}); if (r.ok && r.data.adFree) { location.replace('/?checkout=success'); return true; } return false; };
    const check = async () => { dismissed = null; if (!(await paid())) checkoutFromApp(back, 'No payment has arrived yet. If you have just paid, wait a moment and check again.'); };
    const leave = async () => {
      dismissed = null;
      if (!SZPwa.checkoutOpen()) return goBack();
      if (await paid()) return;
      SZPwa.checkoutMark(false); offerPending(false);
      track('checkout_cancelled');
      setPrice({ decision: 'checkout_cancelled', paid: false });   // the price questions: after the cancellation (Dec 2026)
      goBack();
    };
    show(h('h2', {}, 'Finish in the payment window'),
      h('p', {}, 'The payment page opens in a browser window on top of Subzero. When you pay or cancel there, it should bring you back here.'),
      h('p', {}, 'If you closed it before that, you are back in Subzero: check your payment below, or close this.'),
      note ? h('p', { class: 'note', role: 'status' }, note) : false,
      h('div', { class: 'btns' }, h('button', { type: 'button', onclick: check }, 'Check my payment'), h('button', { type: 'button', class: 'ghost', onclick: leave }, 'Close')));
    dismissed = leave;   // Escape, a tap outside or a drag down: the same as Close
  }

  // The price questions (moment "price", public/moments/price.js) come after the offer is decided: back from a paid checkout (confirmed or not yet),
  // back from a cancelled one (Stripe's link, or the browser's Back button / a later visit: see offerPending), after a checkout that could not open, or after an ad was continued without the offer. The guess (moment "guess") comes before a statement is chosen, the habits card and the checks of the
  // found subscriptions (moment "results") after the results, see readStatement.
  /** Before a statement is chosen. `next` runs after the answer, the skip, or at once when this was asked before. */
  const askGuess = (next) => SZMoments.run('guess').then((r) => { if (r.status === 'answered') guessPending = true; next(); });
  // Moment "sample": why the sample statement instead of their own (once per account; the moment always settles, so the sample is always read after it).
  const askSample = (next) => SZMoments.run('sample').then(() => next());

  // ---- uploading ----
  // Several statements can be added (other months, accounts or banks). With the box UNticked a CSV is sent as it is; a PDF, an Excel (.xlsx) or camt XML
  // file, a scan or a photo is first turned into rows of text on this device (scans and photos with text recognition), see SZPrivacy.readRaw; the server
  // cuts them down (src/audit.ts). With "Remove my personal details on my device first" ticked (anon; ticked by default since Dec 2026, so everyone
  // sees the privacy screen of their group and its questions unless they untick it) are
  // they read ON THIS DEVICE by the redactor, as in /pilot (redactor.js, redact-io.js, SZPrivacy.readStatements): CSV/TXT, text PDF, and scans or photos
  // through text recognition (loaded only then). The holder's name (optional since Dec 2026: typed here, never sent or kept; without it the redactor looks
  // for the holder itself, which can miss) and identifiers are replaced by tags, the user sees what was
  // removed, and only that redacted statement is sent (body { statement }); the server redacts it once more and the AI model reads it whole.
  // anon_mode ('raw' | 'clean') is recorded with the read (x-anon-mode header -> statement_read) and with the events of the clean path.
  const MAX_FILES = 5, MAX_TOTAL = 15_000_000, MAX_RAW = 1_000_000;   // MAX_RAW: what the server takes per file (src/hosted/audit-handler.ts)
  /** Files sent byte for byte (CSV/TXT); every other kind is turned into rows on this device first, and its rows are what is measured. */
  const sentAsIs = (f) => !SZPrivacy.isPdf(f) && !SZPrivacy.isImage(f) && !SZFormats.isXlsx(f) && !SZFormats.isXml(f);
  const MAX_STATEMENT = 150_000;   // characters of one redacted statement the server takes (src/hosted/redacted.ts)
  let anon = true, anonMode = 'raw';   // anon: the checkbox (ticked at every visit, Dec 2026); anonMode: how the latest read was done
  let holderName = '';   // the name typed for the redactor: in memory only (never sent, tracked or stored), cleared once a read used it and on every sign-out (signOut)
  /** The statement readers (SZPrivacy, SZFormats, SZAnon, SZRedact, SZRedactIO) are loaded on first use, see lazy.js; false when they could not be loaded (auditErr says so). */
  const readers = () => SZLazy.load().then(() => true, (e) => { auditErr = e.message; return false; });
  async function pick(list) {
    auditErr = '';
    const chosen = Array.from(list || []);   // before the await: the input's own FileList is emptied as soon as the caller clears the field
    if (!(await readers())) return render();
    for (const f of chosen) {
      const bad = anon ? SZPrivacy.checkAny(f) : SZPrivacy.check(f);   // the same files on both paths; checkAny names the file itself
      if (bad) { auditErr = anon ? bad : f.name + ': ' + bad; continue; }
      if (picked.some((p) => p.name === f.name && p.size === f.size)) continue;   // the same file twice
      if (picked.length >= MAX_FILES) { auditErr = 'You can add up to ' + MAX_FILES + ' files.'; break; }
      if (picked.reduce((n, p) => n + p.size, 0) + f.size > MAX_TOTAL) { auditErr = 'Those files are too large together.'; break; }
      picked.push({ name: f.name, size: f.size, file: f });
    }
    render();
  }
  /** The default: the file is sent as it is (a PDF as rows of text). Nothing on this device removes anything; the server cuts it down. */
  async function sendAsIs(sample) {
    auditErr = '';
    let csvs;
    if (sample) csvs = [sample];
    else {
      if (!(await readers())) return render();
      const odd = picked.find((p) => SZPrivacy.check(p.file));
      if (odd) { auditErr = odd.name + ': ' + SZPrivacy.check(odd.file); return render(); }
      const big = picked.find((p) => p.size > MAX_RAW && sentAsIs(p.file));
      if (big) { auditErr = big.name + ' is too large to send as it is (1 MB at most). Tick "Remove my personal details on my device first" or use a shorter period.'; return render(); }
      const state = h('p', { class: 'note', role: 'status' });
      show(h('h2', {}, 'Reading the file…'), h('p', {}, 'It is sent to our server next.'), state);
      try { csvs = await SZPrivacy.readRaw(picked.map((p) => p.file), (m) => { state.textContent = m; }); }
      catch (e) { close(); auditErr = fileErr(e); return render(); }
      close();
      const long = csvs.findIndex((c) => c.length > MAX_RAW);
      if (long >= 0) { auditErr = picked[long].name + ' gives too many rows to send (1 MB at most). Use a shorter period.'; return render(); }
    }
    readStatement(csvs, 'raw', undefined, !!sample);   // `picked` stays until the read worked, so an error can name the file
  }
  // ---- "which sign means money going out?" ----
  // On the default path, a file that does not say which amounts are payments is never guessed: the server refuses and the page asks. The answer is used for
  // this read only, nothing is remembered; nothing was sent to the model before it. (The redacted statement of the opt-in path goes to the model whole.)
  /** An error from reading a file, with its name when several files were chosen (privacy.js errors carry the index, not the name). */
  const fileErr = (e) => { const f = picked[e.file]; return (f && picked.length > 1 ? f.name + ': ' : '') + (e.message || 'Could not read that file.'); };
  /** One row to show as an example, only from the three columns we build for a PDF (date, description, amount): nothing else of a file is shown. */
  const exampleRow = (csv) => {
    const m = /^Date,Description,Amount\r?\n(\d[^,\n]{5,11}),("(?:[^"]|"")*"|[^,\n]*),([^,\n]+)/.exec(csv || '');
    return m ? m[1] + ' · ' + m[2].replace(/^"|"$/g, '').replace(/""/g, '"').slice(0, 30) + ' · ' + m[3] : null;
  };
  /** Resolves 'negative' | 'positive', or null when cancelled (Cancel, Escape or a click outside). */
  function askDirection(name, example) {
    return new Promise((resolve) => {
      const answer = (v) => () => { dismissed = null; close(); resolve(v); };
      dismissed = () => resolve(null);
      show(h('h2', {}, 'Which sign means money going out?'),
        h('p', {}, 'We could not tell from ' + (name || 'this file') + ' which amounts are payments you made. Nothing has been sent yet.'),
        example ? h('p', { class: 'note' }, 'A row of the file, for example: ' + example) : false,
        h('div', { class: 'btns' }, h('button', { onclick: answer('negative') }, 'Payments out are shown as minus (-)'), h('button', { onclick: answer('positive') }, 'Payments out are shown as plus (+)'), h('button', { class: 'ghost', onclick: answer(null) }, 'Cancel')));
    });
  }
  const readNow = (sample) => (anon ? readRedacted(sample) : sendAsIs(sample));

  // ---- the opt-in: the redactor, on this device ----
  /** The holder's name(s) as typed, as /pilot reads them (pilot.js): several separated by a comma; "Joe and Jane Smith" -> Joe Smith, Jane Smith. */
  const typedNames = () => holderName.split(/[,;]/).map((x) => x.trim()).filter((x) => /\p{L}.*\p{L}.*\p{L}/u.test(x)).flatMap((part) => {
    const pair = part.split(/\s+(?:and|&|\+|und|et|e|y|en)\s+/i);
    if (pair.length !== 2) return [part];
    const last = pair[1].trim().split(/\s+/);
    return [pair[0].trim().split(/\s+/).length === 1 && last.length >= 2 ? pair[0].trim() + ' ' + last[last.length - 1] : pair[0].trim(), pair[1].trim()];
  });
  /** Opt-in: reads the statements here, replaces the holder's details by tags, shows what was removed, and sends only that redacted statement. */
  async function readRedacted(sample) {
    auditErr = '';
    if (!(await readers())) return render();
    const names = sample ? [] : typedNames();   // the sample is made up: no name needed; for an own file it is optional (Dec 2026), the redactor also looks for the holder itself
    const state = h('p', { class: 'note', role: 'status' });
    show(h('h2', {}, 'Reading on this device…'), h('p', {}, 'Nothing is sent yet.'), state);
    let st;
    try { st = sample ? SZPrivacy.readSample('sample.csv', sample) : await SZPrivacy.readStatements(picked.map((p) => p.file), names, (m) => { state.textContent = m.replace(/\bOCR\b/, 'Text recognition'); }); }
    catch (e) { close(); auditErr = (e && e.message) || 'Could not read that file.'; return render(); }
    finally { if (!sample) { holderName = ''; const f = $('f-name'); if (f) f.value = ''; } }   // used: the name is not kept, not even in the field
    if (st.text.length > MAX_STATEMENT) { close(); auditErr = 'That statement is too long to send (150,000 characters at most). Use a shorter period or fewer files.'; return render(); }
    let opened = false, strip = null;
    // asked: true on this screen's privacy_review when it showed the privacy questions (asked once, until answered), so the sheet knows which screen
    // the answers are about (src/experiment/sheet-row.ts, Dec 2026). The strip stays empty when the moment was answered before.
    const asked0 = () => !!(strip && strip.childElementCount);
    // The final check, over the exact text that would be sent: if an IBAN, phone number, e-mail address, card, AHV number ... is still in it, Send is off (the server runs
    // the same check). The event carries the kinds and how many lines, never a value.
    const leak = SZPrivacy.leakCheck(st);
    if (!leak.ok) track('redact_blocked', { where: 'device', kinds: leak.kinds.join(', '), hits_count: leak.hits.length, sample: !!sample });
    const send = h('button', { disabled: leak.ok ? false : 'disabled', 'aria-disabled': leak.ok ? false : 'true', onclick: () => {
      if (!leak.ok) return;
      const asked = asked0();                    // this screen showed the privacy questions (before flush: the strip may change once sent)
      if (strip) SZMoments.flush(strip);        // feedback typed in the strip but not sent is sent now, not lost
      // counts only (redacted: "name 2, iban 1"), never a removed value or the typed name
      track('privacy_review', { anon_mode: 'clean', variant: SZMoments.variant(), rows_read: st.rowsRead, rows_sent: st.rowsRead, kind: st.kinds || 'csv', sample: !!sample, opened_rows: opened, redacted: SZPrivacy.countsLine(st.counts), ocr: !!st.ocr, name_in_text: !!st.nameInText, holder_auto: !!st.holderAuto, ...(asked ? { asked: true } : {}) });   // holder_auto: the redactor found the holder's name by itself (label or address), not only from the typed name
      close(); readStatement(st.text, 'clean', undefined, !!sample);   // `picked` stays until the read worked (readStatement clears it), so a failed read can be retried
    } }, 'Find my subscriptions');
    show(h('h2', {}, 'Check what leaves your device'),
      SZPrivacy.redactedPanel(st, { product: true, variant: me && me.variant === 'summary' ? 'summary' : 'review', sample: !!sample, typed: names, leak, onExpand: () => { opened = true; }, feedback: (host) => { strip = host; SZMoments.mount('privacy', host, { variant: SZMoments.variant(), sample: !!sample }); } }),
      h('div', { class: 'btns pv-btns' }, send, h('button', { class: 'ghost', onclick: () => { const asked = asked0(); if (strip) SZMoments.flush(strip); track('privacy_review', { anon_mode: 'clean', stopped: true, sample: !!sample, variant: SZMoments.variant(), ...(asked ? { asked: true } : {}) }); close(); } }, 'Stop, send nothing')));
    modal.classList.add('wide');
  }

  /** The choice before reading: sent as it is (default), or personal details removed on this device first (beta). */
  const anonNote = () => anon
    ? 'Ticked: your statement is read in your browser (scans and photos too). Your name and address, and IBANs, account, card and phone numbers and e-mail addresses, are replaced by tags (your name most reliably if you type it below). You see what was removed and can stop before anything is sent. The rest of the statement then goes to our server over HTTPS, is checked once more (a pattern check: if an IBAN, phone number, e-mail address, card or AHV number is still in the text, nothing is read) and then read by an AI model from Anthropic. Subzero does not store it. Names of shops and of people you paid stay in, and the check cannot spot a name or an address. This is a beta and can miss things.'
    : 'Not ticked: the file you choose is sent to our server over HTTPS: a CSV as it is; a PDF, an Excel or camt XML file, a scan or a photo as rows of text read in your browser first. So it can include your name, IBAN and balance. The server does not store it and passes only the date, a cleaned-up description and the amount of payments that repeat to an AI model from Anthropic.';
  // The same files on both paths (SZPrivacy.check / checkAny).
  const ACCEPT = '.csv,.txt,.tsv,.pdf,.xlsx,.xml,.png,.jpg,.jpeg,.webp,text/csv,application/pdf,application/xml,text/xml,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,image/*';
  const dropLabel = () => 'Choose one or more bank statements: CSV, Excel, camt XML, PDF or a photo';
  const dropHint = () => 'CSV, Excel (.xlsx), camt.052/053/054 XML, PDF (also scanned) or a photo · or click to choose · 3 months or more works best';
  function anonChoice() {
    const note = h('p', { class: 'note anon-note', id: 'f-anon-note' }, anonNote());
    const nameIn = h('input', { type: 'text', id: 'f-name', autocomplete: 'name', maxlength: '120', spellcheck: 'false', placeholder: 'e.g. Laura Meier', 'aria-describedby': 'f-name-hint', oninput: (e) => { holderName = e.target.value; e.target.removeAttribute('aria-invalid'); } });
    nameIn.value = holderName;
    const nameField = h('div', { class: 'field anon-name', hidden: !anon },
      h('label', { for: 'f-name' }, 'Your name, as on the account (optional)'), nameIn,
      h('p', { class: 'note', id: 'f-name-hint' }, 'Helps remove it wherever it appears in the statement. It stays on this device: it is not sent or saved. Joint account: both names, separated by a comma. Not needed for the sample statement.'));
    const box = h('input', { type: 'checkbox', id: 'f-anon', checked: anon, onchange: (e) => {
      anon = e.target.checked; note.textContent = anonNote(); nameField.hidden = !anon;
      if (!anon) { holderName = ''; nameIn.value = ''; nameIn.removeAttribute('aria-invalid'); }
      const input = $('f-file'), zone = $('f-drop');
      if (input) input.accept = ACCEPT;
      if (zone) { zone.setAttribute('aria-label', dropLabel()); if (!picked.length) { const hint = zone.querySelector('small'); if (hint) hint.textContent = dropHint(); } }
    } });
    return h('div', { class: 'anon-choice' }, h('label', { class: 'check', for: 'f-anon' }, box, h('span', {}, h('b', {}, 'Remove my personal details on my device first'), ' (beta, may miss some)')), note, nameField);
  }

  // html.is-auth marks the login screen (it hides the dashboard title, total, account chip and pill). Set before the content is replaced, in the same task, so the dashboard chrome never flashes in front of the login.
  // While the stored login is being checked (boot) a browser with no saved login is going to the login screen: start with it (key "sz-rt" is auth.js's).
  const savedLogin = () => { try { return !!localStorage.getItem('sz-rt'); } catch { return false; } };
  function render() {
    document.documentElement.classList.toggle('is-auth', stage === 'auth' || (stage === 'boot' && !savedLogin()));
    renderMain();
    if (window.SZInsights) {   // the charts add amounts up: only the rows in `currency`, and a note when others are left out
      const base = counted(subs), inCur = base.filter((s) => curOf(s.currency) === currency), other = base.filter((s) => !s.cancelled && curOf(s.currency) !== currency).length;
      SZInsights.render($('insights'), stage === 'list' ? inCur : [], { money, currency, note: other ? 'Only ' + currency + ' subscriptions are counted here: ' + other + (other === 1 ? ' subscription' : ' subscriptions') + ' in another currency ' + (other === 1 ? 'is' : 'are') + ' not.' : null });
    }
    SZMoments.rendered(ctxOf());
    finalCard();
    checkGate();
  }
  // The final feedback, in plain sight on the dashboard (Dec 2026: the account area alone was easy to miss, and a tab closed without logging out never saw it):
  // a card under the list while it is not answered. Same as the account area's entry: the price questions first if they were never asked.
  function finalCard() {
    const host = $('final-card');
    if (!host) return;
    const on = stage === 'list' && !!me && SZMoments.ready('final') && !SZMoments.isDone('final');
    host.hidden = !on;
    if (on && host.childElementCount) return;   // drawn already: keep its button, so a dialog opened from it can give the focus back to it
    host.replaceChildren(...(on ? [h('div', {}, h('b', {}, 'Tell us what you think of Subzero'), h('p', {}, 'The final feedback: about 2 minutes, every question optional. It helps our course project the most.')),
      h('div', { class: 'btns' }, h('button', { onclick: openFinal }, 'Give feedback'))] : []));
  }
  function renderMain() {
    const panel = $('list');
    if (stage === 'boot') { $('total').textContent = ''; panel.replaceChildren(savedLogin() ? h('div', { class: 'empty' }, h('p', {}, 'Loading…')) : []); return; }
    if (stage === 'auth') return renderAuth(panel);
    if (stage === 'reading') {
      $('total').textContent = 'Reading your statement…';
      panel.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, 'Looking for recurring charges'), h('p', {}, 'Subzero is going through your statement. This takes up to 30 seconds.'), h('div', { class: 'prog' }, h('i', { id: 'readbar' }))));
      requestAnimationFrame(() => { const b = $('readbar'); if (b) { b.style.transitionDuration = '40s'; b.style.width = '95%'; } });
      return;
    }
    if (stage === 'empty') {
      $('total').textContent = 'Find out what you pay for every month.';
      const input = h('input', { type: 'file', accept: ACCEPT, multiple: '', hidden: true, id: 'f-file', onchange: (e) => { pick(e.target.files); e.target.value = ''; } });
      const zone = h('div', { class: 'drop' + (picked.length ? ' has' : ''), id: 'f-drop', tabindex: '0', role: 'button', 'aria-label': dropLabel(),
        onclick: () => { readers(); askGuess(() => input.click()); },   // the readers load while the file dialog is open
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); readers(); askGuess(() => input.click()); } },
        ondragover: (e) => { e.preventDefault(); zone.classList.add('over'); },
        ondragleave: () => zone.classList.remove('over'),
        ondrop: (e) => { e.preventDefault(); zone.classList.remove('over'); const dropped = Array.from(e.dataTransfer.files); askGuess(() => pick(dropped)); } },
        picked.length
          ? [h('b', {}, picked.length === 1 ? '1 statement added' : picked.length + ' statements added'), h('small', {}, 'click or drop to add more · up to ' + MAX_FILES + ' files')]
          : [h('b', {}, 'Drop your bank statement here'), h('small', {}, dropHint())]);
      const fileList = picked.length ? h('ul', { class: 'files' }, picked.map((f) => h('li', {}, h('span', { class: 'fname' }, f.name), h('small', {}, (f.size / 1024).toFixed(1) + ' KB'), h('a', { href: '#', class: 'rm', 'aria-label': 'Remove ' + f.name, onclick: (e) => { e.preventDefault(); picked = picked.filter((x) => x !== f); auditErr = ''; render(); } }, 'Remove')))) : false;
      panel.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, 'Add your subscriptions'),
        h('p', {}, 'Subzero finds the subscriptions in your bank statement. It goes to our server over HTTPS and is not stored there, and an AI model from Anthropic names the subscriptions. The box below decides what leaves your device: the file as it is, or the statement with your personal details removed on your device first.'),
        zone, input, fileList,
        anonChoice(),
        auditErr ? h('div', { class: 'err' }, auditErr) : false,
        h('div', { class: 'btns' },
          h('button', { disabled: !picked.length, onclick: () => askGuess(() => readNow()) }, 'Read my statement'),
          h('button', { class: 'ghost', onclick: openAnonymise }, 'What happens to my statement?'),
          h('button', { class: 'ghost', onclick: startManual }, 'Enter manually')),
        h('p', { class: 'alt' }, 'No statement at hand? ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); askGuess(() => askSample(() => fetch('/sample.csv').then((r) => r.text()).then((t) => readNow(t)))); } }, 'Use a sample statement'),
          subs.length ? [' · ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); stage = 'list'; render(); foot(); } }, 'Back to my list')] : false)));
      return;
    }
    const active = subs.filter(paying);
    $('total').replaceChildren(h('b', {}, sumOf(active)), ' a month · ' + counted(subs).length + (counted(subs).length === 1 ? ' subscription' : ' subscriptions') + (seconds != null ? ' found' : ''));
    const remove = (s) => h('a', { href: '#', class: 'rm', 'aria-label': 'Remove ' + s.name, onclick: (e) => { e.preventDefault(); subs = subs.filter((x) => x !== s); saveSubs(); render(); } }, 'Remove');
    const undo = (s) => h('a', { href: '#', class: 'rm', onclick: (e) => { e.preventDefault(); unmarkCancelled(s); } }, 'Not cancelled after all');
    const ex = (s) => (s.sample ? 'Example statement · ' : '');
    panel.replaceChildren(
      ...(subs.some((s) => s.sample) ? [h('p', { class: 'note sample-note' }, 'Rows marked "Example statement" come from the sample statement, not from your bank. They are removed when you read your own statement' + (counted(subs).length < subs.length ? ' and are not counted in the total.' : '.'))] : []),
      ...subs.map((s) => h('div', { class: 'row' + (s.cancelled && !s.stillCharged ? ' cancelled' : s.stillCharged ? ' charged' : '') + (s.sample ? ' sample' : '') },
      h('div', { class: 'logo-c' }, initials(s.name)),
      h('div', { class: 'name' }, s.name, h('small', {}, s.stillCharged ? [ex(s), h('b', { class: 'warn' }, 'Still being charged'), ' · charged ' + (day(s.lastCharge) || 'again') + ', after you marked it cancelled · ', undo(s)]
        : s.cancelled ? [ex(s) + 'Cancelled' + (day(s.cancelledAt) ? ' (marked ' + day(s.cancelledAt) + ')' : '') + ' · ', undo(s)] : s.sample ? ['Example statement · ', remove(s)] : s.manual ? ['Added by you · ', remove(s)] : (day(s.lastCharge) ? 'Last charged ' + day(s.lastCharge) : 'Recurring'))),
      h('div', { class: 'price' }, money(s.amount, s.currency), h('small', {}, 'per ' + s.cycle)),
      h('div', { class: 'slot' }, s.cancelled && !s.stillCharged ? h('span', { class: 'tag' }, 'Done') : h('button', { class: 'act', onclick: () => confirmCancel(s) }, 'Cancel subscription'))),
    ), ...(subs.length ? [] : [h('p', { class: 'none' }, 'No subscriptions yet.')]),
    ...(window.SZRemind ? [SZRemind.panel(counted(subs))].filter(Boolean) : []),   // "Renewals": when each subscription renews, and a calendar file
    h('div', { class: 'addrow' }, h('button', { class: 'ghost add', onclick: openAdd }, '+ Add a subscription'), ' ', h('button', { class: 'ghost add', onclick: () => { auditErr = ''; stage = 'empty'; render(); foot(); } }, 'Upload statements')));
  }
  function foot() {
    $('foot').textContent = me ? (stage === 'list' && seconds != null ? 'Your statement was read in ' + seconds + ' seconds. ' : '') + (agentOn ? 'Prototype: the agent asks you before every click that is not plain navigation and before every choice.' : 'Prototype: Subzero does not cancel anything for you.') + ' Ads are simulated and payments are in test mode.' : stage === 'auth' ? AUTH_FOOT : '';
  }

  // input: the CSV texts as they are (default path), or ONE redacted statement as a string (the opt-in path, body { statement }).
  // sample: it is the built-in sample statement ("Use a sample statement"): sent as x-sample 1 (the server marks the statement_read event), and its rows
  // are marked sample (saved with the mark, labelled "Example statement" in the list, dropped when the user's own statement is read).
  async function readStatement(input, mode, spending, sample = false) {   // spending: the answer to "which sign means money going out?", on the resend only (default path)
    const csvs = typeof input === 'string' ? null : input;
    anonMode = mode;
    auditErr = ''; stage = 'reading'; render();
    if (!spending) declinedOffer = false;   // only the ad of THIS read counts as "carried on without the offer"
    const adDone = spending ? Promise.resolve() : playAd('statement');   // the ad plays while the statement is read (not again on the resend)
    const res = api('/api/audit', 'POST', csvs ? { csvs, ...(spending ? { spending } : {}) } : { statement: input }, { headers: { 'x-anon-mode': mode, 'x-sample': sample ? '1' : '0', 'x-statement': sample ? 'sample' : 'own' }, keepalive: false });
    await adDone;
    const r = await res;
    if (r.status === 401) { signOut(); stage = 'auth'; authMode = 'in'; authErr = 'Your session ended. Please log in again.'; updateAcct(); return render(); }
    if (csvs && r.status === 422 && r.data.code === 'ambiguous-direction') {
      stage = 'empty';
      const i = (r.data.file || 1) - 1;
      const s = await askDirection(csvs.length > 1 && picked[i] ? picked[i].name : null, exampleRow(csvs[i]));
      return s ? readStatement(csvs, mode, s, sample) : render();   // cancelled: back to the upload screen, nothing was sent
    }
    if (!r.ok) {
      stage = 'empty'; auditErr = r.status === 422 && r.data.error === 'residual_pii' ? SZPrivacy.blockedMessage(r.data) : r.data.error || 'Could not read the statement. Try again in a moment.';   // 422 residual_pii: the server's final check (counted there as redact_blocked)
      const bad = csvs && r.data.file && picked[r.data.file - 1];   // say which file by its name, not its position
      if (bad) auditErr = auditErr.replace(/^File \d+( is|:)/, (m, w) => bad.name + (w === ' is' ? ' is' : ':'));
      return render();
    }
    const d = r.data;
    if (!d.subs || !d.subs.length) { stage = 'empty'; auditErr = 'No recurring charges found in that file.'; return render(); }
    // Merge into what is already there: rows added by hand or found earlier stay, and a row marked cancelled stays cancelled. Each row keeps its own currency.
    // The sample's rows are merged only with earlier sample rows and kept apart from the user's own; reading an own statement drops every sample row.
    // A cancelled row with a charge in this statement dated after the day it was marked is flagged "Still being charged" (and stays flagged until undone or cancelled again).
    const cur = curOf(d.currency);
    const fresh = d.subs.map((s) => ({ ...s, currency: cur, sample, id: 'r' + Math.random() }));
    const key = (s) => s.name.trim().toLowerCase(), names = new Set(fresh.map(key));
    const same = subs.filter((o) => !!o.sample === sample);
    const merged = [...fresh.map((s) => {
      const old = same.find((o) => key(o) === key(s));
      if (!old || !old.cancelled) return s;
      const charged = !!old.stillCharged || !!(old.cancelledAt && s.lastCharge && s.lastCharge > old.cancelledAt);
      if (charged && !old.stillCharged) track('still_charged', { service: s.name });
      return { ...s, cancelled: true, cancelledAt: old.cancelledAt || null, stillCharged: charged };
    }), ...same.filter((o) => !names.has(key(o)))];
    subs = sample ? [...merged, ...subs.filter((o) => !o.sample)] : merged;
    currency = cur; seconds = d.stats ? d.stats.seconds : null; stage = 'list'; picked = [];
    saveSubs(); render(); foot();
    // found_chf only when the statement is in CHF; sample: true when the guess is compared with the sample statement, not their own
    if (guessPending) { guessPending = false; track('guess_result', { found_count: fresh.length, ...(cur === 'CHF' ? { found_chf: Math.round(fresh.reduce((t, x) => t + monthly(x), 0) * 100) / 100 } : {}), ...(sample ? { sample: true } : {}) }); }
    // Moment "results": right after the AI results appear. Then, if the offer in the ad was passed by, moment "price" (after the decision, never before).
    await SZMoments.run('results', { ...ctxOf(), anonMode, sample, found: fresh, host: $('m-results'), refresh: () => { render(); foot(); } });
    if (declinedOffer) { declinedOffer = false; if (!heldPrice()) setPrice({ decision: 'ad_continue', paid: false }); }   // asked after the cancellation test (Dec 2026)
  }

  // Moment "cancel": after the cancel step ends (checklist or agent), whether or not the subscription got cancelled.
  // Then, once: "About your subscriptions" (the habits card, opened as a dialog so it is not missed), the price questions, the final feedback. Each is asked
  // once per account (an answered or skipped one says 'done' at once), so later cancellations only ask the cancel questions.
  const afterCancel = async (s, via, outcome) => {
    await SZMoments.run('cancel', { service: s.name, via, outcome });
    await SZMoments.run('habits');
    await askPrice();
    await offerFinal();
  };

  // ---- cancelling. Free and ad-free accounts get the same two ways: the agent does it (and asks before every click that is not plain navigation), or a checklist. ----
  function confirmCancel(s) {
    track('cancel_confirm_opened', { service: s.name });
    const later = async () => { await playAd('checklist'); openChecklist(s); };
    const info = cancelInfo(s);
    const agentHere = agentOn && !NOT_ONLINE.has(info.how);   // phone or in person: only the checklist, the agent cannot do it
    const maybeNot = info.how === 'varies' ? 'It may not be possible to cancel ' + s.name + ' online: ' + (info.hint || 'the way to cancel depends on your contract.') + ' ' : '';
    show(h('h2', {}, 'Cancel ' + s.name + '?'),
      h('p', {}, 'Do you really want to cancel your ' + s.name + ' subscription (' + money(s.amount, s.currency) + ' per ' + s.cycle + ')?'),
      agentOn && !agentHere ? h('p', { class: 'hintbox' }, s.name + ' is cancelled ' + (info.how === 'phone' ? 'by phone' : 'in person') + ', not on a web page, so the agent cannot do it. ' + (info.hint ? info.hint + ' ' : '')) : false,
      h('p', { class: 'note' }, !agentHere ? (agentOn ? 'Next you get a short checklist.' : 'Subzero does not cancel it for you. Next you get the cancel page and a short checklist.')
        : maybeNot + (agentBy === 'preview' ? 'Preview: the agent is simulated. A made-up account page opens here instead of ' + s.name + ', with nothing to log in to, and nothing real is clicked or cancelled. Or do it yourself with a short checklist.'
        : 'Subzero can do it for you. A browser opens here and you log in to ' + s.name + ' yourself: Subzero never asks for your password and does not keep it. Then its AI agent goes through the cancel pages and asks you before every click that is not plain navigation, including the final one, and before it chooses any option, such as a reason in a cancel survey. It cannot type anything. ' + browserNote() + ' Or do it yourself with a short checklist.')),
      h('div', { class: 'btns' },
        agentHere ? [h('button', { onclick: () => runAgent(s) }, 'Yes, cancel it for me'), h('button', { class: 'ghost', onclick: later }, "I'll do it myself")] : h('button', { onclick: later }, 'Yes, show me how'),
        h('button', { class: 'ghost', onclick: close }, 'No, keep it')));
  }
  // The tester's own mark (nothing checks it): the day is kept, so a later statement with a charge after it can show "Still being charged".
  function markCancelled(s, via) {
    s.cancelled = true; s.cancelledAt = isoDay(new Date()); s.stillCharged = false;
    track('marked_cancelled', via === 'agent' ? { service: s.name, via } : { service: s.name });
    saveSubs(); render(); foot();
  }
  function unmarkCancelled(s) {
    s.cancelled = false; s.cancelledAt = null; s.stillCharged = false;
    track('unmarked_cancelled', { service: s.name });
    saveSubs(); render(); foot();
  }
  // Who runs the browser and when it closes: Browserbase ends a session after 20 minutes; Kernel deletes an idle browser about 5 minutes after the page stops showing it.
  // What is seen and kept (src/agent/actions.ts listing): each look sends the names of the page's buttons, links, radio buttons, checkboxes and dropdown options, plus its
  // headings, alert / status / dialog messages and short paragraphs (never form field values) to Anthropic; agentRuns.steps keeps page paths, button names and chosen options.
  const agentData = ' The agent is an AI model from Anthropic: on each page it sees the names of the buttons, links and options and the headings and short messages, which can include your name, e-mail address, plan or the last digits of a card. It never sees your password or anything you type. Subzero keeps a short list of the pages it opened, the buttons it clicked and the options it chose.';
  const browserNote = () => (agentBy === 'Kernel' ? 'The browser is run for Subzero by Kernel. Kernel makes no video of it, and it is closed when the agent is done, or about 5 minutes after you close this page.'
    : agentBy === 'Browserbase' ? 'The browser is run for Subzero by Browserbase. Browserbase makes no video of it, and it is closed when the agent is done, or after 20 minutes at the latest.'
    : 'No video is made of the browser.') + agentData;
  const nap = (ms) => new Promise((r) => setTimeout(r, ms));
  const sessionEnded = () => { signOut(); stage = 'auth'; authMode = 'in'; authErr = 'Your session ended. Please log in again.'; close(); updateAcct(); render(); };
  // The agent runs in a cloud browser (Kernel or Browserbase; simulated in /preview) that the server drives one step at a time; the page shows that browser (live view) and asks the tester.
  async function runAgent(s) {
    track('agent_started', { service: s.name });
    const started = api('/api/agent', 'POST', { action: 'start', service: s.name, url: s.cancelUrl || null });
    await playAd('agent');                                   // an account without ad-free sees an ad while the browser opens
    lock(true); show(h('h2', {}, 'Opening a browser…'), h('p', {}, 'One moment.'));
    const r = await started;
    if (r.status === 401) return sessionEnded();
    if (!r.ok || !r.data.id) return agentStopped(s, r.status === 429 ? 'No agent runs left today' : r.status === 503 ? 'The agent is not available right now.' : 'The agent could not start.', r.data.error);
    pollAgent(s, r.data);
  }
  // One run, from the login screen to its end. The live part is painted in place: re-adding the iframe to the page would reload it and could lose the tester's login.
  function pollAgent(s, v) {
    const id = v.id;
    let on = true, approved = false;                         // on: this page still drives the run (false after Stop or an end); approved: a click was allowed, so something may have changed
    // The server ends a run after RUN_MAX_MS (18 min) only when it is called, and the login and approval screens call nothing: a tab left open
    // there would keep the browser (and its bill) up. So the page stops the run itself a little before that (the run was created just before this).
    const deadline = setTimeout(() => {
      if (!on) return;
      on = false;
      api('/api/agent', 'POST', { action: 'stop', id });   // releases the browser
      agentStopped(s, 'This took too long, so the agent stopped.', approved ? 'You allowed at least one click or choice, so check the ' + s.name + ' account page to see whether it is still active.' : null);
    }, 17 * 60_000);
    const off = () => { on = false; clearTimeout(deadline); };
    const ownSite = (u) => { try { return new URL(u, location.href).origin === location.origin; } catch { return false; } };   // /preview shows a page of this site
    if (!v.liveUrl || !(isHttps(v.liveUrl) || ownSite(v.liveUrl))) { clearTimeout(deadline); api('/api/agent', 'POST', { action: 'stop', id }); return agentStopped(s, 'The agent could not open a browser.'); }
    const frame = h('iframe', { class: 'agent-live', src: v.liveUrl, title: s.name + ' in a browser run for Subzero', sandbox: 'allow-same-origin allow-scripts', allow: 'clipboard-read; clipboard-write' });
    const title = h('h2', {}), body = h('div', {}), btns = h('div', { class: 'btns' }), steps = h('ul', { class: 'steps' });
    const paint = (t, kids, buttons) => {
      title.textContent = t; body.replaceChildren(...kids.filter(Boolean)); btns.replaceChildren(...buttons);
      steps.replaceChildren(...(v.steps || []).map((x) => h('li', {}, x)));
      if (!modal.contains(document.activeElement) && btns.firstChild) btns.firstChild.focus({ preventScroll: true });   // the pressed button is gone: keep the keyboard in the dialog
    };
    const call = async (req) => {                            // a failed call is tried again 3 times, 2 s apart
      for (let i = 0; ; i++) {
        const r = await api('/api/agent', 'POST', { ...req, id });
        if (r.ok || r.status === 401 || r.status === 404 || i === 3) return r;
        await nap(2000);
      }
    };
    const stopped = () => show(h('h2', {}, 'Stopped'),
      h('p', {}, approved ? 'The agent stopped. You allowed at least one click or choice, so check the ' + s.name + ' account page to see whether it is still active.' : 'The agent stopped, and you did not allow any click or choice. Check the ' + s.name + ' account page if you want to be sure it is still active.'),
      h('div', { class: 'btns' }, h('button', { onclick: () => { close(); afterCancel(s, 'agent', 'not_cancelled'); } }, 'OK')));
    const stop = async (e) => {
      if (!on) return;
      off(); e.target.disabled = true;
      track('agent_declined', { service: s.name });
      await api('/api/agent', 'POST', { action: 'stop', id });   // the agent only moves when this page asks for a step, so it does nothing more either way
      lock(false); stopped();
    };
    const stopBtn = () => h('button', { class: 'ghost', onclick: stop }, 'Stop');
    const working = () => paint('The agent is working on ' + s.name, [h('p', { class: 'note' }, 'You can watch it in the window below. It asks you before every click that is not plain navigation and before every choice.')], [stopBtn()]);
    const decide = async (approve) => {
      if (!on) return;
      if (approve) approved = true;
      track(approve ? 'agent_confirmed' : 'agent_declined', { service: s.name });
      working();
      drive(await call({ action: 'decision', approve }));   // "no": the server ends the run as declined at once and closes the browser
    };
    async function drive(r, fromStep) {
      while (on) {
        if (r.status === 401) { off(); return sessionEnded(); }
        if (!r.ok || !r.data.status) { off(); api('/api/agent', 'POST', { action: 'stop', id }); return agentStopped(s, 'The agent stopped working.', r.data.error); }   // close the browser if the server can still be reached
        const same = (r.data.steps || []).length === (v.steps || []).length;
        v = r.data;
        if (v.status === 'login') return paint('Log in to ' + s.name, [h('p', {}, agentBy === 'preview' ? 'Nothing to log in to in the preview: the window below shows a made-up account page. Press "Start the agent".' : 'Log in in the window below, as you normally do. When you see your account, press "Start the agent". If the window stays empty, press Stop and try again.')],
          [h('button', { onclick: async (e) => { e.target.disabled = true; working(); drive(await call({ action: 'go' })); } }, 'Start the agent'), stopBtn()]);
        if (v.status === 'awaiting_approval') {
          const p = v.pending || { name: '?', why: '' }, choice = p.kind === 'choose';   // a choice: option p.option in the dropdown p.name, or the radio button / checkbox p.name
          return paint(choice ? 'The agent wants to choose "' + (p.option || p.name) + '"' + (p.option ? ' in "' + p.name + '"' : '') : 'The agent wants to click "' + p.name + '"',
            [p.why ? h('p', {}, p.why) : null, h('p', { class: 'ask' }, choice ? 'Allow this choice?' : 'Allow this click?')],
            [h('button', { onclick: () => decide(true) }, choice ? 'Yes, choose it' : 'Yes, click it'), h('button', { class: 'ghost', onclick: () => decide(false) }, 'No, stop')]);
        }
        if (v.status === 'running') {
          working();
          if (fromStep && same) await nap(1500);              // a step that did nothing (another one still holds the run): do not hammer the server
          if (!on) return;
          r = await call({ action: 'step' }); fromStep = true;
          continue;
        }
        off(); lock(false);                                    // an end state: the server has closed the browser
        if (v.status === 'finished') return show(h('h2', {}, 'The agent is done'), h('ul', { class: 'steps' }, (v.steps || []).map((x) => h('li', {}, x))), v.message ? h('p', {}, v.message) : false,
          h('p', { class: 'ask' }, agentBy === 'preview'
            ? 'In the real product you would now check your e-mail or the ' + s.name + ' account page for the confirmation. Mark ' + s.name + ' as cancelled in this preview?'
            : 'Is your ' + s.name + ' subscription cancelled now? Check your e-mail or the ' + s.name + ' account page for the confirmation.'),
          h('div', { class: 'btns' },
            h('button', { onclick: () => { markCancelled(s, 'agent'); close(); afterCancel(s, 'agent', 'cancelled'); } }, 'Yes, it is cancelled'),
            h('button', { class: 'ghost', onclick: () => agentStopped(s, 'Not cancelled yet') }, 'No')));
        if (v.status === 'declined' || v.status === 'stopped') return stopped();
        return agentStopped(s, 'The agent could not finish.', v.message);
      }
    }
    lock(true);
    paint('Log in to ' + s.name, [], []);
    show(title, body, btns, frame, steps); modal.classList.add('agent-wide');
    drive({ ok: true, status: 200, data: v });
  }
  function agentStopped(s, title, detail, hint) {
    lock(false);
    show(h('h2', {}, title), detail ? h('p', {}, detail) : false, hint ? h('p', { class: 'hintbox' }, hint) : false, h('p', { class: 'note' }, 'You can still do it yourself with the checklist.'),
      h('div', { class: 'btns' }, h('button', { onclick: () => openChecklist(s) }, 'Show me how'), h('button', { class: 'ghost', onclick: () => { close(); afterCancel(s, 'agent', 'not_cancelled'); } }, 'Close')));
  }
  // The steps come from the service's entry in cancel-pages.json: its own steps when it has them, else steps built from how it is cancelled, its pages and its hint.
  function checklistSteps(s, info) {
    const tail = ['Keep the confirmation (a screenshot, the e-mail or a note of the call).', 'Check your next statement: there should be no new charge.'];
    if (info.steps) return [...info.steps, ...(info.hint ? [info.hint] : []), ...tail];
    const hint = info.hint ? [info.hint] : [];
    if (info.how === 'phone') return [info.helpUrl ? 'Open the ' + s.name + ' help page with the button below: it says how to reach them.' : 'Find the ' + s.name + ' customer service number on your contract, a bill or their website.', ...hint, 'Call and say you want to cancel. Say you have decided and do not want offers.', 'Ask for written confirmation.', tail[1]];
    if (info.how === 'in-person') return ['Find your contract and check the notice period.', ...hint, 'Ask for written confirmation, or keep a copy of what you sent.', tail[1]];
    if (info.how === 'varies') return ['Find your contract or the terms and check how and when you can cancel.', ...hint, 'Ask for written confirmation, or keep a copy of what you sent.', tail[1]];
    if (info.how === 'online') return [info.url ? 'Open the ' + s.name + ' account page with the button below and log in.' : 'Log in to your ' + s.name + ' account on their website.', ...hint, 'Open the billing, plan or membership page and choose cancel.', 'Say no to discounts, pauses and plan changes if you have decided.', ...tail];
    return ['Subzero has no instructions for ' + s.name + ': search how to cancel it with the button below.', 'Log in to your account, or look for the notice period in your contract.', ...tail];
  }
  function openChecklist(s) {
    const info = cancelInfo(s);
    track('checklist_opened', { service: s.name, how: info.how || 'unknown' });
    const link = info.how !== 'phone' && info.how !== 'in-person' && info.url && isHttps(info.url) ? info.url : null;
    const help = info.helpUrl && isHttps(info.helpUrl) ? info.helpUrl : null;
    const search = 'https://www.google.com/search?q=' + encodeURIComponent('how to cancel ' + s.name + ' subscription');
    const ext = (href, label) => h('a', { class: 'btnlink', href, target: '_blank', rel: 'noopener noreferrer' }, label);
    show(h('h2', {}, 'How to cancel ' + s.name),
      NOT_ONLINE.has(info.how) ? h('p', { class: 'hintbox' }, s.name + ' is cancelled ' + (info.how === 'phone' ? 'by phone' : 'in person') + ', not on a web page.') : false,
      h('ol', { class: 'how' }, checklistSteps(s, info).map((t) => h('li', {}, t))),
      h('div', { class: 'btns' },
        link ? ext(link, 'Open the account page') : help ? ext(help, 'Open the ' + s.name + ' help page') : ext(search, 'Search how to cancel'),
        h('button', { class: 'ghost', onclick: () => { close(); markCancelled(s, 'checklist'); afterCancel(s, 'checklist', 'cancelled'); } }, 'I cancelled it'),
        h('button', { class: 'ghost', onclick: () => { close(); afterCancel(s, 'checklist', 'not_cancelled'); } }, 'Not yet')));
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
      subs.push({ id: 'm' + Date.now(), name: n, amount: Math.round(a * 100) / 100, cycle, currency, lastCharge: null, manual: true, ...found, cancelUrl: u || found.cancelUrl });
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

  // What happens to a statement, in plain words: first what always happens, then what the box changes.
  function openAnonymise() {
    const step = (title, text) => h('li', {}, h('b', {}, title), text ? h('span', {}, ' ' + text) : false);
    show(h('h2', {}, 'What happens to your statement'),
      h('ol', { class: 'how' },
        step('You choose a file.', 'A CSV is used as it is. A PDF, an Excel (.xlsx) or camt XML file is opened in your browser only to turn it into rows of text; a scanned PDF or a photo is read with text recognition in your browser first.'),
        step('It is sent to our server.', 'Over HTTPS, as it is. If your name, address, IBAN or balance are in the file, they are in what is sent: nothing is removed on your device unless you tick the box.'),
        step('The server cuts it down.', 'Before anything goes to an AI model, only the date, a cleaned-up description (IBANs, card, phone and reference numbers and e-mail addresses cut out) and the amount remain, and only for payments that repeat. Money coming in, transfers and standing orders it recognises and one-off payments are dropped. This is automatic and can miss things, for example a name inside a description.'),
        step('The AI model names the subscriptions.', 'An AI model from Anthropic gets only that reduced list. It is not stored by Subzero. We keep subscription names, prices and cycles, and we do not store your statement or its rows.')),
      h('p', {}, h('b', {}, 'If you tick "Remove my personal details on my device first" (beta):')),
      h('ol', { class: 'how' },
        step('You type your name.', 'So it can be removed wherever it appears. It stays on this device: it is not sent or saved.'),
        step('Read on your device.', 'The file is opened in your browser: a CSV or text file as it is, a PDF as text, an Excel or camt XML file as rows of text, a scan or a photo with text recognition. Nothing is sent yet.'),
        step('Your personal details are replaced.', 'Your name and address, and IBANs, account, card, customer and phone numbers, e-mail addresses, tax or AHV numbers and your date of birth are replaced by tags such as [NAME].'),
        step('You check it.', 'You see what was removed, and you can stop before anything is sent.'),
        step('The rest of the statement is sent.', 'Over HTTPS to our server, which removes personal details once more and passes the statement to an AI model from Anthropic to name the subscriptions. Dates, descriptions, amounts, balances and the names of shops and of people you paid stay in. Subzero does not store the statement.')),
      h('p', { class: 'note' }, 'The removal on your device is automatic and still in beta: no tool knows what is personal to you, so it can miss things. That is why you see what was removed before anything is sent.'),
      h('div', { class: 'btns' }, h('button', { onclick: close }, 'Got it')));
    modal.classList.add('wide');
  }

  // ---- start ----
  (async () => {
    render();
    fetch('/cancel-pages.json').then((r) => r.json()).then((p) => { pages = p; }).catch(() => {});
    fetch('/ads.json').then((r) => r.json()).then((a) => { ads = a; }).catch(() => {});
    const cfg = await fetch('/api/config').then((r) => r.json()).catch(() => ({}));
    emailReminders = cfg.emailReminders === true; agentOn = cfg.agent === true; agentBy = cfg.agentBy || null;   // agentBy: 'Kernel', 'Browserbase' or 'preview' (the simulation in /preview)
    if (!cfg.firebaseApiKey) { stage = 'auth'; authErr = 'The site is not set up yet. Please try again later.'; return render(); }
    SZAuth.init(cfg.firebaseApiKey);
    if (await SZAuth.restore()) return startSession(false);
    stage = 'auth'; authMode = 'up'; render();
  })();
})();
