// PREVIEW MODE: the whole site runs in the browser with no server, no Firebase, no Stripe and no model.
//  - Accounts: sign up / log in work for real (stored in this browser). A test account always exists.
//  - Statements: the uploaded CSV is really read here (columns found, recurring charges detected). A fake bank statement can be downloaded.
//  - Ads, cancel pop-up, checklist, offer, fake checkout, questions and the team results page all work.
// Nothing leaves this browser. State: localStorage "sz-preview-v2" (memory only if the browser blocks it).
(() => {
  const KEY = 'sz-preview-v2';
  const ARMS = { p290: 2.9, p390: 3.9, p590: 5.9 };
  const TEST = { email: 'test@subzero.demo', pw: 'Subzero-test1' };
  let mem = null;
  const db = () => { try { const s = JSON.parse(localStorage.getItem(KEY) || 'null'); if (s && s.accounts) return s; } catch { /* blocked or broken: memory */ } return mem || { accounts: {}, current: null }; };
  const put = (d) => { mem = d; try { localStorage.setItem(KEY, JSON.stringify(d)); } catch { /* memory only */ } };
  const make = (email, pw, contactOk) => ({ email, pw, arm: Object.keys(ARMS)[Math.floor(Math.random() * 3)], adFree: false, contactOk: !!contactOk, subs: [], events: [] });
  const open = () => { const d = db(); if (!d.accounts[TEST.email]) d.accounts[TEST.email] = make(TEST.email, TEST.pw, true); return d; };
  const cur = () => { const d = open(); return d.current ? d.accounts[d.current] || null : null; };
  const saveCur = (a) => { const d = open(); d.accounts[a.email] = a; put(d); };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const iso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const origFetch = window.fetch.bind(window);

  // ---- login (replaces public/auth.js) ----
  const bad = (m) => { throw new Error(m); };
  const emailOk = (e) => { if (!/^\S+@\S+\.\S+$/.test(e)) bad('Enter a valid email address.'); };
  window.SZAuth = {
    init() {},
    async signUp(email, pw) {
      emailOk(email); if (String(pw).length < 8) bad('Choose a longer password (at least 8 characters).');
      const d = open(), k = email.toLowerCase(); if (d.accounts[k]) bad('An account with this email already exists. Log in instead.');
      d.accounts[k] = make(k, pw); d.current = k; put(d);
    },
    async signIn(email, pw) {
      emailOk(email); const d = open(), a = d.accounts[email.toLowerCase()];
      if (!a || a.pw !== pw) bad('Wrong email or password.');
      d.current = a.email; put(d);
    },
    async reset() {},
    async restore() { return !!cur(); },
    async token() { return cur() ? 'preview' : ''; },
    signOut() { const d = open(); d.current = null; put(d); },
    signedIn() { return !!cur(); },
  };

  // ---- reading a statement for real, in the browser ----
  let pages = null;
  const service = async (name) => {
    if (!pages) pages = await origFetch('/cancel-pages.json').then((r) => r.json()).catch(() => []);
    const p = pages.find((x) => { try { return new RegExp(x.match, 'i').test(name); } catch { return false; } });
    return p ? { name: p.name, cancelUrl: p.url || null, how: p.how || null, hint: p.hint || null } : null;
  };
  const csvRows = (text) => {
    const first = text.split(/\r?\n/).find((l) => l.trim()) || '';
    const count = (c) => first.split(c).length;
    const sep = count(';') > count(',') ? ';' : count('\t') > count(',') ? '\t' : ',';
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
      else if (c === '"') q = true;
      else if (c === sep) { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some((x) => x.trim())) rows.push(row); row = []; }
      else cell += c;
    }
    row.push(cell); if (row.some((x) => x.trim())) rows.push(row);
    return rows;
  };
  const toNum = (x) => { let t = String(x).replace(/[^\d,.\-+]/g, ''); if (/,\d{1,2}$/.test(t) && !/\.\d{1,2}$/.test(t)) t = t.replace(/\./g, '').replace(',', '.'); else t = t.replace(/,/g, ''); const n = parseFloat(t); return Number.isFinite(n) ? n : NaN; };
  const toDate = (x) => {
    const t = String(x).trim(); let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t); if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
    m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/.exec(t); return m ? new Date(+m[3], +m[2] - 1, +m[1]) : null;
  };
  const NOT_SUBS = /\b(rent|miete|loyer|insurance|assurance|versicherung|salary|salaire|lohn|tax|steuer|impôt|mortgage|hypoth)/i;
  const clean = (d) => d.toLowerCase().replace(/\d+/g, ' ').replace(/\b(card|payment|paiement|zahlung|to|from|sepa|twint|debit|direct|ref|visa|mastercard|purchase)\b/g, ' ').replace(/[^a-zà-ÿ+ ]/g, ' ').replace(/\s+/g, ' ').trim().split(' ').slice(0, 3).join(' ');
  const titled = (k) => k.replace(/\b\w/g, (c) => c.toUpperCase());

  async function audit(csvs) {
    const spend = [];
    for (let f = 0; f < csvs.length; f++) {
      const rows = csvRows(csvs[f]);
      const at = rows.findIndex((r) => r.some((c) => /^(date|datum|booking date|started date|completed date)/i.test(c.trim())) && r.some((c) => /(descr|libell|detail|beschreib|merchant|reference|text)/i.test(c)) && r.some((c) => /(amount|montant|betrag|debit)/i.test(c)));
      if (at < 0) return { status: 400, body: { error: (csvs.length > 1 ? 'File ' + (f + 1) + ': ' : '') + 'Could not find the date, description and amount columns in the file.', ...(csvs.length > 1 ? { file: f + 1 } : {}) } };
      const head = rows[at].map((c) => c.trim().toLowerCase());
      const ix = (re) => head.findIndex((c) => re.test(c));
      const di = ix(/^(date|datum|booking date|started date|completed date)/), ti = ix(/(descr|libell|detail|beschreib|merchant|reference|text)/), ai = ix(/(amount|montant|betrag|debit)/);
      for (const r of rows.slice(at + 1)) { const d = toDate(r[di] || ''), a = toNum(r[ai] || ''); if (d && Number.isFinite(a) && r[ti]) spend.push({ d, a, t: r[ti] }); }
    }
    await wait(1200);
    const neg = spend.some((x) => x.a < 0), out = spend.filter((x) => (neg ? x.a < 0 : x.a > 0) && !NOT_SUBS.test(x.t));
    const groups = new Map();
    for (const x of out) { const k = clean(x.t); if (k.length < 3) continue; (groups.get(k) || groups.set(k, []).get(k)).push(x); }
    const subs = [];
    for (const [k, xs] of groups) {
      xs.sort((a, b) => a.d - b.d); if (xs.length < 2) continue;
      const amts = xs.map((x) => Math.abs(x.a)).sort((a, b) => a - b), med = amts[Math.floor(amts.length / 2)];
      if (!amts.every((a) => Math.abs(a - med) <= med * 0.15)) continue;       // amounts must be about the same
      const gaps = xs.slice(1).map((x, i) => (x.d - xs[i].d) / 864e5).sort((a, b) => a - b), g = gaps[Math.floor(gaps.length / 2)];
      const cycle = g >= 25 && g <= 35 ? 'month' : g >= 350 && g <= 380 ? 'year' : null;
      if (!cycle) continue;
      const last = xs[xs.length - 1], svc = await service(xs[0].t);
      subs.push({ name: svc ? svc.name : titled(k), amount: Math.abs(last.a), cycle, lastCharge: iso(last.d), manual: false, cancelled: false, service: null, cancelUrl: svc ? svc.cancelUrl : null, how: svc ? svc.how : null, hint: svc ? svc.hint : null });
    }
    if (!subs.length) return { status: 422, body: { error: 'No recurring charges found in that file.' } };
    subs.sort((a, b) => (b.cycle === 'year' ? b.amount / 12 : b.amount) - (a.cycle === 'year' ? a.amount / 12 : a.amount));
    return { status: 200, body: { currency: 'CHF', subs, stats: { seconds: 2, files: csvs.length } } };
  }

  // ---- a fake bank statement, dated up to today ----
  function fakeStatement() {
    const today = new Date(), start = new Date(today.getFullYear(), today.getMonth() - 5, 1), lines = ['Date,Description,Amount'];
    const fixed = [['CARD PAYMENT NETFLIX.COM 4521', -15.9, 6], ['SPOTIFY P3A91C2', -12.9, 11], ['DISNEY PLUS 8841', -13.9, 3], ['ADOBE *CREATIVE CLOUD', -69.99, 18], ['APPLE.COM/BILL ICLOUD', -2.9, 9], ['FITNESS PARK ZURICH', -59, 2], ['NZZ DIGITAL ABO', -29, 14], ['AMAZON PRIME DE', -8.9, 21],
      ['SALARY ACME AG', 5400, 25], ['RENT LIVING ZURICH', -1450, 1], ['HELSANA INSURANCE', -318.4, 5]];
    const shops = ['COOP BERN', 'MIGROS ZURICH', 'SBB MOBILE', 'RESTAURANT KRONE', 'DENNER', 'KIOSK HB', 'H&M ZURICH', 'APOTHEKE AM PLATZ'];
    const rows = []; let seed = 7; const rnd = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
    for (let m = new Date(start); m <= today; m = new Date(m.getFullYear(), m.getMonth() + 1, 1)) {
      for (const [t, a, day] of fixed) { const d = new Date(m.getFullYear(), m.getMonth(), day); if (d <= today && d >= start) rows.push([d, t, a]); }
      for (let i = 0; i < 14; i++) { const d = new Date(m.getFullYear(), m.getMonth(), 1 + Math.floor(rnd() * 28)); if (d <= today) rows.push([d, shops[Math.floor(rnd() * shops.length)], -Math.round((8 + rnd() * 90) * 100) / 100]); }
    }
    rows.sort((a, b) => a[0] - b[0]);
    for (const [d, t, a] of rows) lines.push(iso(d) + ',' + t + ',' + a.toFixed(2));
    return lines.join('\n') + '\n';
  }
  const downloadFake = () => { const u = URL.createObjectURL(new Blob([fakeStatement()], { type: 'text/csv' })); const a = document.createElement('a'); a.href = u; a.download = 'fake-bank-statement.csv'; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 1000); };

  // ---- results for the team page (made up) ----
  const wilson = (k, n) => { if (!n) return { p: 0, lo: 0, hi: 0, k, n }; const z = 1.96, p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return { p, k, n, lo: (c - m) / d, hi: (c + m) / d }; };
  const results = () => ({
    accounts: 120, contactable: 74, balanced: true,
    guess: { guesses: 52, compared: 48, guessCount: { n: 48, median: 4, mean: 4.3 }, foundCount: { n: 48, median: 6, mean: 6.4 }, gapCount: { n: 48, median: 2, mean: 2.1 }, foundMore: wilson(36, 48), guessChf: { n: 40, median: 45, mean: 52.1 }, foundChf: { n: 40, median: 74, mean: 81.5 }, gapChf: { n: 40, median: 24.5, mean: 29.4 } },
    habits: { answers: 46, unused: { n: 46, median: 1, mean: 1.6, any: 31 }, unusedChf: { n: 46, median: 14.9, mean: 21.3 }, surpriseWhen: { never: 12, month: 6, quarter: 11, year: 10, older: 5 }, surpriseAmount: { n: 28, median: 19.9, mean: 31.2 }, cancelTime: { never: 5, lt5m: 12, lt30m: 14, lt2h: 6, gt2h: 3, days: 4 } },
    arms: [['p290', 41, 38, 14, 9, 7], ['p390', 40, 36, 10, 6, 4], ['p590', 39, 35, 6, 3, 2]].map(([arm, accounts, saw, clicked, checkout, paid]) => ({
      arm, priceChf: ARMS[arm], accounts, sawOffer: saw, clickedOffer: wilson(clicked, saw), reachedCheckout: wilson(checkout, saw), paidTest: wilson(paid, saw),
      usage: { readStatement: accounts - 6, avgSubsFound: 6.4, addedManually: 11, openedChecklist: 23, agentStarted: 31, agentConfirmed: 19, markedCancelled: 15, adsStarted: accounts * 3, adsFinished: accounts * 2 },
      survey: { answers: 12, declined: 7, bargain: { n: 12, median: arm === 'p290' ? 2.5 : arm === 'p390' ? 2.5 : 2 }, tooExpensive: { n: 11, median: arm === 'p290' ? 6 : arm === 'p390' ? 5.5 : 5 }, reason: { ads: 3, curious: 3, support: 1 }, comments: arm === 'p290' ? ['Would pay more if it cancelled for me.'] : [] },
    })),
  });

  // ---- the cancel agent, simulated (the real one needs a browser worker). Services without an online cancel page need a human step. ----
  const runs = new Map();
  const STEPS = ['Opened the account page', 'Found the membership section', 'Started the cancellation', 'Skipped the retention offer', 'Reached the last page, stopped before the final button'];
  const agent = (a, method, path, body) => {
    const id = path.includes('?id=') ? decodeURIComponent(path.split('?id=')[1]) : body && body.id;
    if (method === 'POST' && body && body.action === 'start') {
      const nid = 'run' + (runs.size + 1) + Date.now();
      const human = !body.url || (body.how && body.how !== 'online');
      runs.set(nid, { t0: Date.now(), human, name: body.service, approved: null, stopped: false });
      return json({ id: nid });
    }
    const run = runs.get(id);
    if (!run) return json({ error: 'Unknown run.' }, 404);
    if (method === 'POST' && body.action === 'stop') { run.stopped = true; return json({ ok: true }); }
    if (method === 'POST' && body.action === 'decision') { run.approved = body.approve === true; run.t1 = Date.now(); return json({ ok: true }); }
    const e = Date.now() - run.t0, n = Math.min(STEPS.length, Math.floor(e / 1000));
    if (run.stopped) return json({ status: 'declined', steps: STEPS.slice(0, n) });
    if (run.human) return e < 2000 ? json({ status: 'running', steps: ['Opened the account page'].slice(0, n) }) : json({ status: 'needs_human', steps: ['Opened the account page'], message: 'This service cannot be cancelled online, so the agent cannot do it.' });
    if (run.approved === false) return json({ status: 'declined', steps: STEPS.slice(0, n) });
    if (run.approved === true) return Date.now() - run.t1 < 1500 ? json({ status: 'running', steps: STEPS }) : json({ status: 'done', steps: [...STEPS, 'Pressed the final button', 'Saw the confirmation page'], message: 'Simulated: in the real product the agent presses the last button and checks the confirmation page.' });
    return n >= STEPS.length ? json({ status: 'awaiting_approval', steps: STEPS }) : json({ status: 'running', steps: STEPS.slice(0, n) });
  };

  // ---- the API, answered here ----
  window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (!url.startsWith('/api/')) return origFetch(input, init);
    const path = url.split('?')[0], method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null, a = cur();
    if (path === '/api/config') return json({ firebaseApiKey: 'preview', agent: true });
    if (path === '/api/results') return json(results());
    if (!a) return json({ error: 'Please log in.' }, 401);
    if (path === '/api/session') { if (body && body.contactOk === true) a.contactOk = true; saveCur(a); return json({ email: a.email, arm: a.arm, priceChf: ARMS[a.arm], adFree: a.adFree }); }
    if (path === '/api/subs') { if (method === 'PUT') { a.subs = (body && body.subs) || []; saveCur(a); return json({ ok: true }); } return json({ subs: a.subs }); }
    if (path === '/api/event') { a.events = [...a.events, { type: body && body.type, props: body && body.props }].slice(-200); saveCur(a); return json({ ok: true }); }
    if (path === '/api/audit') { const r = await audit((body && body.csvs) || []); return json(r.body, r.status); }
    if (path === '/api/agent') return agent(a, method, url, body);
    if (path === '/api/checkout') return json({ url: '/preview-checkout' });
    return json({ error: 'Not part of the preview.' }, 404);
  };

  // ---- extras around the real page ----
  addEventListener('DOMContentLoaded', () => {
    const f = document.getElementById('f');            // results page: show the numbers at once, no code to type
    if (f) { const c = document.getElementById('code'); if (c) c.value = 'preview'; f.requestSubmit(); return; }
    if (!document.getElementById('list')) return;     // only on the app page
    const style = (e, css) => { e.setAttribute('style', css); return e; };
    const btn = (label, onclick) => { const b = style(document.createElement('button'), 'font:inherit;padding:3px 10px;border-radius:6px;border:0;cursor:pointer'); b.textContent = label; b.addEventListener('click', onclick); return b; };
    const link = (href, label) => { const x = style(document.createElement('a'), 'color:#a5e4ff'); x.href = href; x.textContent = label; return x; };

    const bar = style(document.createElement('div'), 'position:fixed;left:0;right:0;bottom:0;z-index:50;background:#0c2547;color:#cfe3f5;font:13px/1.4 Inter,system-ui,sans-serif;padding:8px 14px;display:flex;gap:12px;flex-wrap:wrap;align-items:center;justify-content:center;border-top:1px solid rgba(165,228,255,.25)');
    const txt = document.createElement('span'); txt.textContent = 'PREVIEW: runs in your browser, nothing is sent anywhere. Price group:';
    const sel = style(document.createElement('select'), 'font:inherit;padding:3px 6px;border-radius:6px'); sel.setAttribute('aria-label', 'Price group');
    for (const [k, p] of Object.entries(ARMS)) { const o = document.createElement('option'); o.value = k; o.textContent = 'CHF ' + p.toFixed(2) + ' / month'; sel.append(o); }
    const syncSel = () => { const a = cur(); sel.disabled = !a; if (a) sel.value = a.arm; };
    syncSel();
    sel.addEventListener('change', () => { const a = cur(); if (a) { a.arm = sel.value; saveCur(a); } location.reload(); });
    const reset = btn('Reset preview', () => { mem = null; try { localStorage.removeItem(KEY); } catch { /* nothing to clear */ } location.href = '/preview'; });
    const dl = link('#', 'Download a fake bank statement'); dl.addEventListener('click', (e) => { e.preventDefault(); downloadFake(); });
    bar.append(txt, sel, dl, link('/preview-results', 'Team results page'), reset); document.body.append(bar);
    document.body.style.paddingBottom = '56px';

    // login screen: show the test account, with a button that fills it in
    const hint = () => {
      const email = document.getElementById('a-email'), pw = document.getElementById('a-pw');
      if (!email || !pw || document.getElementById('test-acct')) return;
      const box = style(document.createElement('div'), 'max-width:380px;margin:16px auto 0;padding:10px 14px;border-radius:12px;background:#f1f7fc;color:#071a33;font-size:14px;text-align:left');
      box.id = 'test-acct';
      const t = document.createElement('div'); t.textContent = 'Test account: ' + TEST.email + ' · ' + TEST.pw;
      const fill = style(document.createElement('button'), 'margin-top:6px;font:inherit;padding:4px 12px;border-radius:999px;border:1px solid #b4c2d3;background:#fff;cursor:pointer'); fill.type = 'button'; fill.textContent = 'Fill it in';
      fill.addEventListener('click', () => {
        const sw = document.querySelector('#list .alt a');
        if (document.getElementById('a-consent') && sw) sw.click();                       // sign-up screen: switch to "Log in" first
        const e2 = document.getElementById('a-email'), p2 = document.getElementById('a-pw');
        if (e2 && p2) { e2.value = TEST.email; p2.value = TEST.pw; }
      });
      box.append(t, fill); (email.closest('.authform') || email.parentElement).append(box);
    };
    // upload screen: a fake statement to download; every ad can be skipped
    const extras = () => {
      const alt = document.querySelector('#list .drop') && document.querySelector('#list .alt');
      if (alt && !document.getElementById('dl-fake')) { const a = link('#', 'Download a fake bank statement'); a.id = 'dl-fake'; a.style.color = '#0a64a8'; a.addEventListener('click', (e) => { e.preventDefault(); downloadFake(); }); alt.append(' · ', a); }
      const ad = document.querySelector('#modal .ad');
      if (ad && !document.getElementById('skip-ad')) {
        const b = style(document.createElement('button'), 'display:block;margin:12px auto 0;font:inherit;padding:6px 14px;border-radius:999px;border:1px solid #b4c2d3;background:#fff;cursor:pointer');
        b.id = 'skip-ad'; b.type = 'button'; b.textContent = 'Skip ad (preview only)';
        b.addEventListener('click', () => { const row = document.querySelector('#modal .btns'); const go = row && row.querySelector('button'); if (go) go.click(); });
        ad.append(b);
      }
    };
    new MutationObserver(() => { hint(); extras(); syncSel(); }).observe(document.body, { childList: true, subtree: true });
    hint(); extras();
  });
})();
