// PREVIEW MODE: the whole site runs in the browser with no server, no Firebase, no Stripe and no model.
//  - Accounts: sign up / log in work for real (stored in this browser). A test account always exists.
//  - Statements: the uploaded CSV is really read here (columns found, recurring charges detected). A fake bank statement can be downloaded.
//    With "remove my personal details on my device first" ticked, the statement redacted on the device (any kind: CSV, PDF, scan, photo) is read here by simple rules instead of the model.
//  - Ads, cancel pop-up, checklist, offer, fake checkout, questions and the team results page all work.
// Nothing leaves this browser. State: localStorage "sz-preview-v2" (memory only if the browser blocks it).
(() => {
  const KEY = 'sz-preview-v2';
  const ARMS = { p290: 2.9, p390: 3.9, p590: 5.9 };
  const TEST = { email: 'test@subzero.demo', pw: 'Subzero-test1' };
  let mem = null;
  const db = () => { try { const s = JSON.parse(localStorage.getItem(KEY) || 'null'); if (s && s.accounts) return s; } catch { /* blocked or broken: memory */ } return mem || { accounts: {}, current: null }; };
  const put = (d) => { mem = d; try { localStorage.setItem(KEY, JSON.stringify(d)); } catch { /* memory only */ } };
  const make = (email, pw, contactOk) => ({ email, pw, arm: Object.keys(ARMS)[Math.floor(Math.random() * 3)], variant: Math.random() < 0.5 ? 'review' : 'summary', adFree: false, contactOk: !!contactOk, subs: [], events: [] });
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
    // "Test the Subzero MVP" (Dec 2026: no accounts): the preview opens its one demo account, as "Fill it in" + "Log in" did
    async guest() { const d = open(); d.current = TEST.email; put(d); },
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
    async verifyEmail() { throw new Error('Preview: no e-mail is sent from here.'); },   // the real one asks Firebase to send its confirmation link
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

  const DATE_HEAD = /^(date|datum|booking date|started date|completed date)/i, TEXT_HEAD = /(descr|libell|detail|beschreib|merchant|reference|text)/i, AMOUNT_HEAD = /(amount|montant|betrag|debit)/i;
  /** The dated payments of a CSV with a date / description / amount header row, or null when there is no such header. */
  const csvSpend = (text) => {
    const rows = csvRows(text);
    const at = rows.findIndex((r) => r.some((c) => DATE_HEAD.test(c.trim())) && r.some((c) => TEXT_HEAD.test(c)) && r.some((c) => AMOUNT_HEAD.test(c)));
    if (at < 0) return null;
    const head = rows[at].map((c) => c.trim().toLowerCase());
    const ix = (re) => head.findIndex((c) => re.test(c));
    const di = ix(DATE_HEAD), ti = ix(TEXT_HEAD), ai = ix(AMOUNT_HEAD), spend = [];
    if (new Set([di, ti, ai]).size < 3) return null;   // one cell holding all three ("Date | Description | Amount" of a PDF) is not a CSV header
    for (const r of rows.slice(at + 1)) { const d = toDate(r[di] || ''), a = toNum(r[ai] || ''); if (d && Number.isFinite(a) && r[ti]) spend.push({ d, a, t: r[ti] }); }
    return spend;
  };
  /** Recurring charges in the dated payments (same amount about every month or year). */
  async function findSubs(spend, files, what) {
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
    if (!subs.length) return { status: 422, body: { error: 'No recurring charges found in that ' + what + '.' } };
    subs.sort((a, b) => (b.cycle === 'year' ? b.amount / 12 : b.amount) - (a.cycle === 'year' ? a.amount / 12 : a.amount));
    return { status: 200, body: { currency: 'CHF', subs, stats: { seconds: 2, files } } };
  }

  /** The default path: the files as they are (POST /api/audit { csvs }). */
  async function audit(csvs) {
    const spend = [];
    for (let f = 0; f < csvs.length; f++) {
      const xs = csvSpend(csvs[f]);
      if (!xs) return { status: 400, body: { error: (csvs.length > 1 ? 'File ' + (f + 1) + ': ' : '') + 'Could not find the date, description and amount columns in the file.', ...(csvs.length > 1 ? { file: f + 1 } : {}) } };
      spend.push(...xs);
    }
    return findSubs(spend, csvs.length, 'file');
  }

  // The opt-in path: ONE statement already redacted on this device (POST /api/audit { statement }, like src/hosted/audit-handler.ts). CSV and TXT
  // keep the bank's layout; PDF and OCR text are lines with cells joined by " | " and "--- page N ---" markers; several files are "=== statement i of n ===" blocks.
  // The real server sends the text to a model; here simple rules read it: a CSV header if there is one, otherwise every line with a date and an amount.
  const DATES = /\b(\d{4}-\d{2}-\d{2}|\d{1,2}[./-]\d{1,2}[./-]\d{4})\b/g, MONEY = /[-+]?\s?\d{1,3}(?:['’ ]?\d{3})*[.,]\d{2}\b/g;
  const lineSpend = (text) => {
    const spend = [];
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.replace(/\[[A-Z ]+\]/g, ' ').replace(/−/g, '-'), dates = line.match(DATES), d = dates && toDate(dates[0]);
      if (!d) continue;
      const rest = line.replace(DATES, ' '), amounts = rest.match(MONEY);   // the first amount is the payment; a later one is usually the balance
      if (!amounts) continue;
      const a = toNum(amounts[0]), t = rest.replace(MONEY, ' ').replace(/\|/g, ' ').replace(/\s+/g, ' ').trim();
      if (Number.isFinite(a) && /[a-zà-ÿ]{3}/i.test(t)) spend.push({ d, a, t });
    }
    return spend;
  };
  async function auditStatement(b) {
    if (b.csv !== undefined || b.csvs !== undefined || b.spending !== undefined || typeof b.statement !== 'string') return { status: 400, body: { error: 'Bad request.' } };
    if (b.statement.length > 150000) return { status: 413, body: { error: 'That statement is too long (150,000 characters at most). Use a shorter period or fewer files.' } };
    if (b.statement.trim().length < 20) return { status: 400, body: { error: 'There is too little text in that statement to read.' } };
    const blocks = b.statement.split(/^=== statement \d+ of \d+ ===$/m).map((x) => x.replace(/^--- page \d+ ---$/gm, '')).filter((x) => x.trim());
    const seen = new Map();   // files that overlap (the same month twice) count each payment once
    for (const block of blocks) { const xs = csvSpend(block); for (const x of xs && xs.length ? xs : lineSpend(block)) seen.set(iso(x.d) + '|' + x.a + '|' + x.t, x); }
    const spend = [...seen.values()];
    return findSubs(spend, Math.min(5, Math.max(1, blocks.length)), 'statement');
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
  // made-up numbers for the moments part of the team page (same shape as momentsSummary in src/experiment/handlers.ts)
  const previewMoments = () => {
    const one = (counts) => ({ n: Object.values(counts).reduce((a, b) => a + b, 0), counts }), ms = (n, median, mean) => ({ n, median, mean });
    const variant = (answered, skipped, u, t, s) => ({ answered, skipped, understand: ms(answered, Math.round(u), u), trust: ms(answered, Math.round(t), t), see: ms(answered, Math.round(s), s) });
    const block = (answered, plan, bargain, too) => ({ answered, planChoice: one(plan), bargain: ms(answered - 2, bargain, bargain + 0.2), tooMuch: ms(answered - 3, too, too + 0.3) });
    return {
      signup: { answered: 104, skipped: 9, occupation: one({ student: 58, phd: 17, employed_ft: 19, employed_pt: 4, other: 6 }), age: one({ u18: 1, '18_24': 63, '25_34': 33, '35_44': 5, '45_54': 2 }), country: one({ ch: 81, eu: 17, other: 6 }), banks: { n: 103, counts: { ubs: 31, postfinance: 24, revolut: 29, cantonal: 22, neobank_ch: 14, other: 8 } }, tracking: { n: 101, counts: { none: 52, bank_app: 29, sheet: 11, app: 6, calendar: 3 } } },
      privacy: { answered: 71, skipped: 6, anon: { readers: 118, raw: { reads: 131, people: 96 }, clean: { reads: 52, people: 40 }, optIn: wilson(40, 118) }, byVariant: { review: variant(37, 3, 3.9, 3.4, 4.4), summary: variant(34, 3, 3.6, 3.7, 3.1) } },
      results: { answered: 58, skipped: 7, found: 372, marked: 341, right: 281, wrong: 24, priceWrong: 36, missed: 29, precision: wilson(281, 341), namePrecision: wilson(317, 341), recall: wilson(317, 346), keepList: ms(55, 4, 4.0), missedNames: ['Gym membership', 'Coop Supercard fee'], problems: [{ service: 'Uber One', right: 1, wrong: 4, wrong_price: 0 }, { service: 'Adobe', right: 6, wrong: 0, wrong_price: 5 }], small: false,
        byMode: { raw: { answered: 35, marked: 214, precision: wilson(176, 214), recall: wilson(198, 216) }, clean: { answered: 23, marked: 127, precision: wilson(105, 127), recall: wilson(119, 130) } } },
      cancel: { answered: 33, skipped: 4, pref: one({ confirm: 15, guide: 9, auto: 5, self: 4 }), worry: { n: 31, counts: { wrong: 17, stuck: 12, offer: 9, password: 7, nothing: 3 } }, important: ms(33, 5, 4.5), trust: ms(30, 3, 3.3), via: one({ checklist: 20, agent: 13 }), outcome: one({ cancelled: 19, not_cancelled: 14 }) },
      price: { skipped: 8, ...block(64, { free_ads: 31, premium_290: 21, one_time: 7, none: 5 }, 2.5, 5), adsOk: one({ 0: 6, 1: 19, 2: 17, '3p': 9, never_ads: 12 }), adFormat: { n: 60, counts: { video: 38, banner: 31, offers: 22, none: 7 } }, features: { n: 62, counts: { agent: 44, no_ads: 39, reminders: 25, price_alerts: 19, multi_bank: 12 } }, decision: one({ ad_continue: 33, paid: 19, checkout_cancelled: 12 }),
        byArm: [['p290', 21, { free_ads: 9, premium_290: 9, one_time: 2, none: 1 }, 2.5, 5], ['p390', 22, { free_ads: 11, premium_290: 7, one_time: 3, none: 1 }, 2.5, 5.5], ['p590', 21, { free_ads: 11, premium_290: 5, one_time: 2, none: 3 }, 2, 5]].map(([arm, a, plan, b, t]) => ({ arm, priceChf: ARMS[arm], ...block(a, plan, b, t) })) },
      final: { answered: 47, early: 29, forced: 18, nps: { promoters: 15, passives: 17, detractors: 15, score: 0, n: 47, median: 7, mean: 6.9 }, pmf: { n: 46, counts: { somewhat: 22, very: 14, not: 10 }, veryDisappointed: wilson(14, 46) }, easy: ms(47, 4, 4.1), understand: ms(47, 4, 4.0), needs: ms(46, 3, 3.3), again: ms(47, 4, 3.8), dataPref: one({ statement: 22, bank_link: 12, manual: 6, none: 4, email: 2 }), followUp: 21, launch: 25, oneThing: ['Cancel for me, in one click.'], worry: ['Where my statement goes.'] },
    };
  };

  // made-up team lists (same shape as GET /api/results?lists=1): who may be e-mailed, deletion requests, /contact messages
  const lists = () => ({
    contact: { list: [{ email: 'ada@example.org', at: Date.now() - 864e5, confirmed: true }, { email: 'ben@example.org', at: Date.now() - 2 * 864e5, confirmed: true }, { email: 'chloe@example.org', at: Date.now() - 3 * 864e5, confirmed: true }],
      unconfirmed: [{ email: 'finn@example.org', at: Date.now() - 5 * 864e5, confirmed: false }, { email: 'gia@example.org', at: Date.now() - 6 * 864e5, confirmed: false }] },
    deletionRequests: [{ uid: 'preview-u7', email: 'dan@example.org', at: Date.now() - 4 * 36e5 }],
    contactMessages: [{ at: Date.now() - 2 * 36e5, uid: null, accountEmail: null, replyTo: 'eve@example.org', message: 'Made-up message: does Subzero work with PostFinance PDFs?' },
      { at: Date.now() - 5 * 36e5, uid: 'preview-u7', accountEmail: 'dan@example.org', replyTo: null, message: 'Made-up message: please delete my answers too.' }]
  });

  const results = () => ({
    accounts: 120, contactable: 3, balanced: true,
    // made-up counts only, like GET /api/results (the lists with addresses are in `lists()`, answered for /api/results?lists=1)
    contact: { optedIn: 6, unverified: 2, deletionRequested: 1, unconfirmed: 2 },
    guess: { guesses: 52, compared: 48, guessCount: { n: 48, median: 4, mean: 4.3 }, foundCount: { n: 48, median: 6, mean: 6.4 }, gapCount: { n: 48, median: 2, mean: 2.1 }, foundMore: wilson(36, 48), guessChf: { n: 40, median: 45, mean: 52.1 }, foundChf: { n: 40, median: 74, mean: 81.5 }, gapChf: { n: 40, median: 24.5, mean: 29.4 } },
    habits: { answers: 46, unused: { n: 46, median: 1, mean: 1.6, any: 31 }, unusedChf: { n: 46, median: 14.9, mean: 21.3 }, surpriseWhen: { never: 12, month: 6, quarter: 11, year: 10, older: 5 }, surpriseAmount: { n: 28, median: 19.9, mean: 31.2 }, cancelTime: { never: 5, lt5m: 12, lt30m: 14, lt2h: 6, gt2h: 3, days: 4 } },
    moments: previewMoments(),   // made-up summaries of the feedback moments, same shape as `moments` from GET /api/results
    arms: [['p290', 41, 38, 14, 9, 7], ['p390', 40, 36, 10, 6, 4], ['p590', 39, 35, 6, 3, 2]].map(([arm, accounts, saw, clicked, checkout, paid]) => ({
      arm, priceChf: ARMS[arm], accounts, sawOffer: saw, clickedOffer: wilson(clicked, saw), reachedCheckout: wilson(checkout, saw), paidTest: wilson(paid, saw), planEnded: arm === 'p290' ? 1 : 0,
      usage: { readStatement: accounts - 6, avgSubsFound: 6.4, addedManually: 11, openedChecklist: 23, agentStarted: 31, agentConfirmed: 19, markedCancelled: 15, adsStarted: accounts * 3, adsFinished: accounts * 2 },
      survey: { answers: 12, declined: 7, bargain: { n: 12, median: arm === 'p290' ? 2.5 : arm === 'p390' ? 2.5 : 2 }, tooExpensive: { n: 11, median: arm === 'p290' ? 6 : arm === 'p390' ? 5.5 : 5 }, decision: { ad_continue: 5, paid: 5, checkout_cancelled: 2 } },
    })),
  });

  // ---- the cancel agent, simulated (the real one drives a cloud browser). Same protocol as /api/agent (src/hosted/agent-types.ts): ----
  // the "live view" is /preview-agent, a fake account page on this site. Nothing real is opened, clicked or cancelled.
  // A service cancelled by phone or in person gets no run (422, as on the server); one whose way to cancel varies, or with no known link, fails at the first step.
  const runs = new Map();
  const LIVE = new Set(['login', 'running', 'awaiting_approval']);
  const PENDING = { name: 'Cancel membership', why: 'This is the button that ends the subscription.', page: '/account' };
  const runView = (r) => ({ id: r.id, status: r.status, steps: [...r.steps], liveUrl: LIVE.has(r.status) ? r.liveUrl : null, pending: r.status === 'awaiting_approval' ? r.pending : null, message: r.message });
  const agent = async (a, method, path, body) => {
    if (method === 'POST' && body && body.action === 'start') {
      if (typeof body.service !== 'string' || !body.service.trim()) return json({ error: 'Bad request.' }, 400);
      const name = body.service.trim().slice(0, 60), sub = (a.subs || []).find((s) => s.name === body.service), svc = await service(name);
      const how = svc ? svc.how : sub ? sub.how : null;
      // like the server (handleAgent): no run at all for a service cancelled by phone or in person (the page does not offer the agent for it)
      if (how === 'phone' || how === 'in-person') return json({ error: name + ' is cancelled ' + (how === 'phone' ? 'by phone' : 'in person') + ', so the agent cannot do it. Use the checklist.', code: 'agent_offline' }, 422);
      const offline = how === 'varies';
      const id = 'run' + (runs.size + 1) + '-' + Date.now();
      runs.set(id, { id, name, offline, noLink: !body.url, status: 'login', steps: ['Opened ' + name + ' (simulated)'], liveUrl: location.origin + '/preview-agent?service=' + encodeURIComponent(name), pending: null, message: null, approved: false, n: 0 });
      return json(runView(runs.get(id)));
    }
    const id = method === 'GET' ? new URLSearchParams(path.split('?')[1] || '').get('id') : body && body.id;
    const r = runs.get(id);
    if (!r) return json({ error: 'Not found.' }, 404);
    if (method === 'GET') return json(runView(r));
    const act = body.action, live = LIVE.has(r.status);
    if (act === 'stop') { if (live) r.status = 'stopped'; return json(runView(r)); }
    if (act === 'go') { if (r.status === 'login') r.status = 'running'; return json(runView(r)); }
    if (act === 'decision') {
      if (typeof body.approve !== 'boolean') return json({ error: 'Bad request.' }, 400);
      if (r.status !== 'awaiting_approval') return json(runView(r));
      r.pending = null;
      if (body.approve) { r.approved = true; r.status = 'running'; } else r.status = 'declined';   // "no": nothing more is clicked
      return json(runView(r));
    }
    if (act !== 'step') return json({ error: 'Unknown action.' }, 400);
    if (r.status !== 'running') return json(runView(r));
    await wait(1000);                                   // one step takes a moment, so the tester can follow
    if (r.status !== 'running') return json(runView(r));   // stopped meanwhile
    if (r.offline || r.noLink) {
      r.status = 'failed';
      r.message = r.offline ? 'Subzero has no online cancel page for ' + r.name + ', so the agent stopped. Nothing was clicked.' : 'This preview has no cancel page for ' + r.name + ', so the agent stopped. Nothing was clicked.';
    } else if (r.approved) {
      const end = new Date(Date.now() + 30 * 864e5).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
      r.steps.push('Clicked "' + PENDING.name + '" (simulated)', 'Done (simulated): a real page would say the subscription ends on ' + end);
      r.status = 'finished'; r.message = 'Preview: this was a simulation. No real account was opened and nothing was cancelled at ' + r.name + '.';
    } else if (r.n++ === 0) r.steps.push('Clicked "Account" (simulated)');
    else { r.status = 'awaiting_approval'; r.pending = PENDING; }
    return json(runView(r));
  };

  // ---- what the feedback moments need from the session (same fields as POST /api/session on the server, docs/MOMENTS.md) ----
  // done = moments this account has an event for (kept in doneIds when the event arrives, table: SZMoments.DONE_EVENT; events are only the last 200) plus the ids in localStorage "sz-preview-done" (a JSON array: a QA / test hook to
  // pre-mark moments as done). ?final=forced in the page address makes the final feedback mandatory until answered. A made-up account has no finalAt until it answers.
  const preDone = () => { try { const x = JSON.parse(localStorage.getItem('sz-preview-done') || '[]'); return Array.isArray(x) ? x : []; } catch { return []; } };
  // ?final=forced is remembered for this tab (sessionStorage), because the fake checkout leaves /preview and comes back to /preview?checkout=success without it. ?final=off or "Reset preview" clears it.
  const FORCED_KEY = 'sz-preview-final';
  const forcedFinal = () => {
    let q = null; try { q = new URLSearchParams(location.search).get('final'); } catch { /* no query */ }
    try {
      if (q === 'forced') sessionStorage.setItem(FORCED_KEY, '1'); else if (q === 'off') sessionStorage.removeItem(FORCED_KEY);
      return sessionStorage.getItem(FORCED_KEY) === '1';
    } catch { return q === 'forced'; }   // storage blocked: the address alone decides
  };
  const momentFields = (a) => {
    const done = [...(a.doneIds || [])];
    if (a.finalAt && !done.includes('final')) done.push('final');
    for (const id of preDone()) if (!done.includes(id)) done.push(id);
    if (!a.variant) { a.variant = Math.random() < 0.5 ? 'review' : 'summary'; saveCur(a); }
    const forced = forcedFinal();
    return { variant: a.variant, done, finalAt: a.finalAt || null, finalRequired: forced && !done.includes('final'), finalForceFrom: forced ? Date.now() - 1000 : null };
  };

  // ---- the API, answered here ----
  window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (!url.startsWith('/api/')) return origFetch(input, init);
    const path = url.split('?')[0], method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null, a = cur();
    if (path === '/api/config') return json({ firebaseApiKey: 'preview', agent: true, agentBy: 'preview' });   // agentBy: the page says the agent is simulated
    if (path === '/api/results') return json(url.includes('lists=1') ? lists() : results());
    if (!a) return json({ error: 'Please log in.' }, 401);
    if (path === '/api/session') { if (body && body.contactOk === true) a.contactOk = true; saveCur(a); return json({ id: a.email, email: a.email, arm: a.arm, priceChf: ARMS[a.arm], adFree: a.adFree, ...momentFields(a), emailVerified: !!a.emailVerified, contactOk: !!a.contactOk, deletionRequestedAt: a.deletionRequestedAt || null }); }
    // "Delete my data" (one request per account, kept here) and the /contact form's shape; nothing is sent or deleted
    if (path === '/api/contact') {
      if (body && body.kind === 'email') { const e = String(body.email || '').trim(); if (!/^\S+@\S+\.\S{2,}$/.test(e)) return json({ error: 'Enter a valid e-mail address.' }, 400); a.contactEmail = e; a.contactOk = body.contactOk === true; saveCur(a); return json({ ok: true }); }
      if (body && body.kind === 'deletion') { const already = !!a.deletionRequestedAt; if (!already) { a.deletionRequestedAt = Date.now(); saveCur(a); } return json({ ok: true, requestedAt: a.deletionRequestedAt, already }); }
      return body && body.kind === 'message' && typeof body.message === 'string' && body.message.trim() ? json({ ok: true }) : json({ error: 'Write a message first.' }, 400);
    }
    if (path === '/api/subs') { if (method === 'PUT') { a.subs = (body && body.subs) || []; saveCur(a); return json({ ok: true }); } return json({ subs: a.subs }); }
    if (path === '/api/event') {
      a.events = [...a.events, { type: body && body.type, props: body && body.props }].slice(-200);
      const table = (window.SZMoments && window.SZMoments.DONE_EVENT) || {}, skipped = !!(body && body.props && body.props.skipped);
      a.doneIds = a.doneIds || [];
      for (const id of Object.keys(table)) if (body && table[id].includes(body.type) && !(id === 'final' && skipped) && !a.doneIds.includes(id)) a.doneIds.push(id);
      if (body && body.type === 'm_final' && !skipped) a.finalAt = Date.now();
      saveCur(a); return json({ ok: true });
    }
    if (path === '/api/audit') { const r = body && body.statement !== undefined ? await auditStatement(body) : await audit((body && body.csvs) || []); return json(r.body, r.status); }
    if (path === '/api/agent') return agent(a, method, url, body);
    if (path === '/api/checkout') { a.events = [...a.events, { type: 'checkout_started', props: {} }].slice(-200); saveCur(a); return json({ url: '/preview-checkout' }); }   // like the server, which records it when the checkout page exists
    return json({ error: 'Not part of the preview.' }, 404);
  };

  // ---- extras around the real page ----
  addEventListener('DOMContentLoaded', () => {
    const f = document.getElementById('f');            // results page: show the numbers at once, no code to type
    if (f) { const c = document.getElementById('code'); if (c) c.value = 'preview'; f.requestSubmit(); return; }
    if (!document.getElementById('list')) return;     // only on the app page
    // All styling lives in /preview.css (loaded here, so the product page never fetches it): the CSP allows no inline styles.
    const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = '/preview.css'; document.head.append(css);
    const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
    const link = (href, label, cls) => { const x = el('a', cls, label); x.href = href; return x; };

    // The bar: one 44px round, icon-only button at the right edge; one tap opens the tools above it. Collapsed at every width until tapped, so nothing is covered at first paint;
    // the visitor's own choice is kept for this tab. It sits below the dialog scrim (z-index in preview.css), so it never covers a dialog.
    const BAR_KEY = 'sz-preview-bar';
    const saved = () => { try { return sessionStorage.getItem(BAR_KEY); } catch { return null; } };
    const bar = el('div', 'pv-bar'); bar.id = 'pv-bar'; bar.hidden = true;   // shown once the stylesheet is there, so it never flashes unstyled
    const toggle = el('button', 'pv-toggle'); toggle.type = 'button'; toggle.setAttribute('aria-controls', 'pv-panel'); toggle.setAttribute('aria-label', 'Preview tools');
    const svg = (d) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('focusable', 'false'); for (const [cls, path] of d) { const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('class', cls); p.setAttribute('d', path); s.append(p); } return s; };
    toggle.append(svg([['pv-ic-tools', 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5'], ['pv-ic-close', 'M6 6l12 12M18 6L6 18']]));
    const panel = el('div', 'pv-panel'); panel.id = 'pv-panel'; panel.setAttribute('role', 'group'); panel.setAttribute('aria-label', 'Preview tools');
    const setOpen = (on, keep) => { bar.dataset.open = on ? 'true' : 'false'; toggle.setAttribute('aria-expanded', on ? 'true' : 'false'); if (keep) try { sessionStorage.setItem(BAR_KEY, on ? '1' : '0'); } catch { /* not kept */ } };
    setOpen(saved() === '1');
    toggle.addEventListener('click', () => setOpen(bar.dataset.open !== 'true', true));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && bar.dataset.open === 'true' && bar.contains(document.activeElement)) { setOpen(false, true); toggle.focus(); } });
    document.addEventListener('pointerdown', (e) => { if (bar.dataset.open === 'true' && !bar.contains(e.target)) setOpen(false, true); });

    const note = el('p', 'pv-note', 'Runs in your browser, nothing is sent anywhere.');
    const field = el('label', 'pv-field'); const lab = el('span', '', 'Price group');
    const sel = el('select'); sel.setAttribute('aria-label', 'Price group');
    for (const [k, p] of Object.entries(ARMS)) { const o = document.createElement('option'); o.value = k; o.textContent = 'CHF ' + p.toFixed(2) + ' / month'; sel.append(o); }
    field.append(lab, sel);
    const syncSel = () => { const a = cur(); sel.disabled = !a; if (a) sel.value = a.arm; };
    syncSel();
    sel.addEventListener('change', () => { const a = cur(); if (a) { a.arm = sel.value; saveCur(a); } location.reload(); });
    const reset = el('button', 'pv-reset', 'Reset preview'); reset.type = 'button';
    reset.addEventListener('click', () => { mem = null; try { localStorage.removeItem(KEY); sessionStorage.removeItem(FORCED_KEY); } catch { /* nothing to clear */ } location.href = '/preview'; });
    const dl = link('#', 'Download a fake bank statement', 'pv-link'); dl.addEventListener('click', (e) => { e.preventDefault(); downloadFake(); });
    panel.append(note, field, dl, link('/preview-results', 'Team results page', 'pv-link'), reset);
    bar.append(toggle, panel);
    const show = () => { bar.hidden = false; };
    css.addEventListener('load', show); css.addEventListener('error', show);
    document.body.append(bar); document.body.classList.add('pv-has-bar');

    // login screen: show the test account, with a button that fills it in
    const hint = () => {
      const email = document.getElementById('a-email'), pw = document.getElementById('a-pw');
      if (!email || !pw || document.getElementById('test-acct')) return;
      const box = el('div', 'pv-test'); box.id = 'test-acct';
      const t = document.createElement('div'); t.textContent = 'Test account: ' + TEST.email + ' · ' + TEST.pw;
      const fill = el('button', 'pv-fill'); fill.type = 'button'; fill.textContent = 'Fill it in';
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
      if (alt && !document.getElementById('dl-fake')) { const a = link('#', 'Download a fake bank statement', 'pv-dl'); a.id = 'dl-fake'; a.addEventListener('click', (e) => { e.preventDefault(); downloadFake(); }); alt.append(' · ', a); }
      const ad = document.querySelector('#modal .ad');
      if (ad && !document.getElementById('skip-ad')) {
        const b = el('button', 'pv-skip-ad');
        b.id = 'skip-ad'; b.type = 'button'; b.textContent = 'Skip ad (preview only)';
        b.addEventListener('click', () => { const row = document.querySelector('#modal .btns'); const go = row && row.querySelector('button'); if (go) go.click(); });
        ad.append(b);
      }
    };
    new MutationObserver(() => { hint(); extras(); syncSel(); }).observe(document.body, { childList: true, subtree: true });
    hint(); extras();
  });
})();
