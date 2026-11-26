(() => {
  const $ = (id) => document.getElementById(id);
  const h = (tag, props = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) { if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v !== false && v != null) e.setAttribute(k, v); }
    for (const c of kids.flat()) { if (c === false || c == null || c === true) continue; e.append(c instanceof Node ? c : document.createTextNode(String(c))); }
    return e;
  };
  const store = { get: () => { try { return sessionStorage.getItem('sz-code') || ''; } catch { return ''; } }, set: (v) => { try { sessionStorage.setItem('sz-code', v); } catch { /* private mode */ } } };

  let subs = [], currency = 'CHF', seconds = null, stage = 'empty', auditErr = '', picked = null, needsCode = false, pages = [];
  const BRAND = { disney: '#113ccf', spotify: '#1db954', netflix: '#e50914', adobe: '#fa0f00', icloud: '#3b82f6', github: '#24292f', apple: '#3b82f6' };
  const colorOf = (n) => { const k = Object.keys(BRAND).find((b) => n.toLowerCase().includes(b)); if (k) return BRAND[k]; let x = 0; for (const c of n) x = (x * 31 + c.charCodeAt(0)) % 360; return 'hsl(' + x + ' 45% 38%)'; };
  const initials = (n) => n.replace(/[^A-Za-z0-9+ ]/g, '').split(' ').filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
  const money = (n) => currency + ' ' + n.toFixed(2);
  const monthly = (s) => (s.cycle === 'year' ? s.amount / 12 : s.amount);
  const day = (iso) => { const d = iso && new Date(iso); return d && !isNaN(d) ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : null; };
  const isHttps = (u) => /^https:\/\/\S+$/.test(u);
  // Where to cancel: the statement reader sends it with each row; rows typed in by hand are looked up here, in the same list.
  const lookup = (name) => { const p = pages.find((x) => { try { return new RegExp(x.match, 'i').test(name); } catch { return false; } }); return p ? { cancelUrl: p.url || null, how: p.how, hint: p.hint || null } : { cancelUrl: null, how: null, hint: null }; };

  const veil = $('veil'), modal = $('modal');
  const show = (...kids) => { modal.classList.remove('wide'); modal.replaceChildren(...kids.filter((k) => k !== false && k != null)); veil.hidden = false; };
  const close = () => { veil.hidden = true; };
  veil.addEventListener('click', (e) => { if (e.target === veil) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });

  function pick(f) {
    auditErr = '';
    if (!f) return;
    if (!/\.csv$/i.test(f.name) && !/^(text\/csv|application\/vnd\.ms-excel)$/.test(f.type)) { auditErr = 'That is not a CSV file.'; return render(); }
    if (f.size > 1_000_000) { auditErr = 'That file is too large (1 MB max). Remove columns or older months and try again.'; return render(); }
    f.text().then((text) => { picked = { name: f.name, size: f.size, text }; render(); });
  }

  function render() {
    const panel = $('list');
    if (stage === 'reading') {
      $('total').textContent = 'Reading your statement…';
      panel.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, 'Looking for recurring charges'), h('p', {}, 'Subzero is going through your statement. This takes up to 30 seconds.'), h('div', { class: 'prog' }, h('i', { id: 'readbar' }))));
      requestAnimationFrame(() => { const b = $('readbar'); if (b) { b.style.transitionDuration = '40s'; b.style.width = '95%'; } });
      return;
    }
    if (stage === 'empty') {
      $('total').textContent = 'Find out what you pay for every month.';
      const input = h('input', { type: 'file', accept: '.csv,text/csv', hidden: true, id: 'f-file', onchange: (e) => pick(e.target.files[0]) });
      const zone = h('div', { class: 'drop' + (picked ? ' has' : ''), tabindex: '0', role: 'button', 'aria-label': 'Upload your bank statement as a CSV file',
        onclick: () => input.click(),
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } },
        ondragover: (e) => { e.preventDefault(); zone.classList.add('over'); },
        ondragleave: () => zone.classList.remove('over'),
        ondrop: (e) => { e.preventDefault(); zone.classList.remove('over'); pick(e.dataTransfer.files[0]); } },
        picked
          ? [h('b', {}, picked.name), h('small', {}, (picked.size / 1024).toFixed(1) + ' KB · click to choose another file')]
          : [h('b', {}, 'Drop your CSV here'), h('small', {}, 'or click to choose a file · .csv, 1 MB max')]);
      const codeIn = needsCode ? h('input', { type: 'password', id: 'f-code', class: 'codein', placeholder: 'Access code', value: store.get(), autocomplete: 'off', 'aria-label': 'Access code', oninput: (e) => store.set(e.target.value) }) : false;
      panel.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, 'Add your subscriptions'),
        h('p', {}, 'Upload a CSV from your bank and Subzero finds every recurring charge, or enter your subscriptions by hand. Only the date, description and amount of repeating spending are sent to an AI model, and the file is not kept.'),
        zone, input, codeIn,
        auditErr ? h('div', { class: 'err' }, auditErr) : false,
        h('div', { class: 'btns' },
          h('button', { disabled: !picked, onclick: () => readStatement(picked.text) }, 'Find my subscriptions'),
          h('button', { class: 'ghost', onclick: openAnonymise }, 'Anonymise the data'),
          h('button', { class: 'ghost', onclick: startManual }, 'Enter manually')),
        h('p', { class: 'alt' }, 'No statement at hand? ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); fetch('/sample.csv').then((r) => r.text()).then(readStatement); } }, 'Use a sample statement'))));
      return;
    }
    const active = subs.filter((s) => !s.cancelled);
    $('total').replaceChildren(h('b', {}, money(active.reduce((n, s) => n + monthly(s), 0))), ' a month · ' + subs.length + (subs.length === 1 ? ' subscription' : ' subscriptions') + (seconds != null ? ' found' : ''));
    panel.replaceChildren(...subs.map((s) => h('div', { class: 'row' + (s.cancelled ? ' cancelled' : '') },
      h('div', { class: 'logo-c', style: 'background:' + colorOf(s.name) }, initials(s.name)),
      h('div', { class: 'name' }, s.name, h('small', {}, s.cancelled ? 'Cancelled' : s.manual ? ['Added by you · ', h('a', { href: '#', class: 'rm', onclick: (e) => { e.preventDefault(); subs = subs.filter((x) => x !== s); render(); } }, 'Remove')] : (day(s.lastCharge) ? 'Last charged ' + day(s.lastCharge) : 'Recurring'))),
      h('div', { class: 'price' }, money(s.amount), h('small', {}, 'per ' + s.cycle)),
      h('div', { class: 'slot' }, s.cancelled ? h('span', { class: 'tag' }, 'Done') : h('button', { class: 'act', onclick: () => confirmCancel(s) }, 'Cancel'))),
    ), ...(subs.length ? [] : [h('p', { class: 'none' }, 'No subscriptions yet.')]),
    h('div', { class: 'addrow' }, h('button', { class: 'ghost add', onclick: openAdd }, '+ Add a subscription')));
  }
  function foot() {
    $('foot').textContent = stage === 'list' ? (seconds != null ? 'Read in ' + seconds + ' s. ' : '') + 'Prototype: Subzero does not cancel anything for you.' : '';
  }

  async function readStatement(csv) {
    auditErr = ''; stage = 'reading'; render();
    let r;
    try {
      r = await fetch('/api/audit', { method: 'POST', headers: { 'content-type': 'application/json', ...(store.get() ? { 'x-access-code': store.get() } : {}) }, body: JSON.stringify({ csv }) });
    } catch { stage = 'empty'; auditErr = 'Could not reach the server. Check your connection.'; return render(); }
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      stage = 'empty'; auditErr = d.error || 'Could not read the statement.';
      if (r.status === 401) { needsCode = true; store.set(''); }
      return render();
    }
    if (!d.subs || !d.subs.length) { stage = 'empty'; auditErr = 'No recurring charges found in that file.'; return render(); }
    subs = d.subs; currency = d.currency || 'CHF'; seconds = d.stats ? d.stats.seconds : null; stage = 'list';
    render(); foot();
  }

  // ---- cancelling: Subzero does not click for you here. It asks, then shows where to cancel and what to watch for. ----
  function confirmCancel(s) {
    show(h('h2', {}, 'Cancel ' + s.name + '?'),
      h('p', {}, 'Do you really want to cancel your ' + s.name + ' subscription (' + money(s.amount) + ' per ' + s.cycle + ')?'),
      h('p', { class: 'note' }, 'Subzero does not cancel it for you. Next you get the cancel page and a short checklist.'),
      h('div', { class: 'btns' },
        h('button', { onclick: () => openChecklist(s) }, 'Yes, show me how'),
        h('button', { class: 'ghost', onclick: close }, 'No, keep it')));
  }
  function openChecklist(s) {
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
        h('button', { class: 'ghost', onclick: () => { s.cancelled = true; close(); render(); } }, 'I cancelled it'),
        h('button', { class: 'ghost', onclick: close }, 'Not yet')));
  }

  // ---- manual entry ----
  function startManual() { auditErr = ''; subs = []; seconds = null; stage = 'list'; render(); foot(); openAdd(); }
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
      stage = 'list'; close(); render();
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


  fetch('/cancel-pages.json').then((r) => r.json()).then((p) => { pages = p; }).catch(() => {});
  fetch('/api/audit').then((r) => r.json()).then((c) => { needsCode = !!c.needsCode; if (stage === 'empty') render(); }).catch(() => {});
  render();
})();
