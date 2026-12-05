(() => {
  // YouTube refuses to play embeds on a bare IP-address origin; the same server answers on the hostname `localhost`.
  if (location.hostname === '127.0.0.1') { location.replace(location.href.replace('//127.0.0.1', '//localhost')); return; }
  const $ = (id) => document.getElementById(id);
  const h = (tag, props = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) { if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v !== false && v != null) e.setAttribute(k, v); }
    for (const c of kids.flat()) { if (c === false || c == null || c === true) continue; e.append(c instanceof Node ? c : document.createTextNode(String(c))); }
    return e;
  };
  const post = async (url, body) => {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
    return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) };
  };

  // The list comes from the subscription-audit skill reading the owner's bank statement (POST /api/audit). Nothing is hard-coded.
  let subs = [], currency = 'CHF', stats = null, stage = 'empty', auditErr = '';
  const BRAND = { disney: '#113ccf', spotify: '#1db954', netflix: '#e50914', adobe: '#fa0f00', icloud: '#3b82f6', github: '#24292f', apple: '#3b82f6' };
  const colorOf = (n) => { const k = Object.keys(BRAND).find((b) => n.toLowerCase().includes(b)); if (k) return BRAND[k]; let x = 0; for (const c of n) x = (x * 31 + c.charCodeAt(0)) % 360; return 'hsl(' + x + ' 45% 38%)'; };
  const initials = (n) => n.replace(/[^A-Za-z0-9+ ]/g, '').split(' ').filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
  const money = (n) => currency + ' ' + n.toFixed(2);
  const monthly = (s) => (s.cycle === 'year' ? s.amount / 12 : s.amount);
  const day = (iso) => { const d = iso && new Date(iso); return d && !isNaN(d) ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : null; };

  let picked = null;   // { name, size, text } once a valid file is chosen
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
      panel.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, 'Looking for recurring charges'), h('p', {}, 'Subzero is going through your statement. This takes about 30 seconds.'), h('div', { class: 'prog' }, h('i', { id: 'readbar' }))));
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
      panel.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, 'Add your subscriptions'),
        h('p', {}, 'Upload a CSV from your bank and Subzero finds every recurring charge, or enter your subscriptions by hand. The file is not kept.'),
        zone, input,
        auditErr ? h('div', { class: 'err' }, auditErr) : false,
        h('div', { class: 'btns' },
          h('button', { disabled: !picked, onclick: () => readStatement(picked.text) }, 'Find my subscriptions'),
          h('button', { class: 'ghost', onclick: openAnonymise }, 'Anonymise the data'),
          h('button', { class: 'ghost', onclick: startManual }, 'Enter manually')),
        h('p', { class: 'alt' }, 'No statement at hand? ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); fetch('/sample.csv').then((r) => r.text()).then(readStatement); } }, 'Use a sample statement'))));
      return;
    }
    const active = subs.filter((s) => !s.cancelled);
    $('total').replaceChildren(h('b', {}, money(active.reduce((n, s) => n + monthly(s), 0))), ' a month · ' + subs.length + (subs.length === 1 ? ' subscription' : ' subscriptions') + (stats ? ' found' : ''));
    panel.replaceChildren(...subs.map((s) => h('div', { class: 'row' + (s.cancelled ? ' cancelled' : '') },
      h('div', { class: 'logo-c', style: 'background:' + colorOf(s.name) }, initials(s.name)),
      h('div', { class: 'name' }, s.name, h('small', {}, s.cancelled ? 'Cancelled' : s.manual ? ['Added by you · ', h('a', { href: '#', class: 'rm', onclick: (e) => { e.preventDefault(); subs = subs.filter((x) => x !== s); render(); } }, 'Remove')] : (day(s.lastCharge) ? 'Last charged ' + day(s.lastCharge) : 'Recurring'))),
      h('div', { class: 'price' }, money(s.amount), h('small', {}, 'per ' + s.cycle)),
      h('div', { class: 'slot' }, s.cancelled ? h('span', { class: 'tag' }, 'Done') : h('button', { class: 'act', onclick: () => cancelClick(s) }, 'Cancel'))),
    ), ...(subs.length ? [] : [h('p', { class: 'none' }, 'No subscriptions yet.')]),
    h('div', { class: 'addrow' }, h('button', { class: 'ghost add', onclick: openAdd }, '+ Add a subscription')));
  }

  // ---- manual entry ----
  const SERVICE_NAMES = [[/disney/i, 'disney'], [/spotify/i, 'spotify'], [/netflix/i, 'netflix'], [/github/i, 'github']];   // same mapping as the server's statement reader
  function startManual() { auditErr = ''; subs = []; stats = null; stage = 'list'; render(); foot(); openAdd(); }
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
      if (u && !/^https:\/\/\S+$/.test(u)) { err.textContent = 'The cancel page link must start with https://'; return; }
      const found = SERVICE_NAMES.find(([re]) => re.test(n));
      subs.push({ id: 'm' + Date.now(), name: n, amount: Math.round(a * 100) / 100, cycle, lastCharge: null, cancelUrl: u || null, note: null, service: found ? found[1] : null, manual: true });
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
  function foot() {
    $('foot').textContent = stage === 'list' && stats ? 'Read by the audit skill in ' + stats.seconds + ' s' + (stats.costUsd != null ? ' · about US$' + stats.costUsd.toFixed(2) : '') : '';
  }

  async function readStatement(csv) {
    auditErr = ''; stage = 'reading'; render();
    const r = await post('/api/audit', { csv });
    if (!r.ok) { stage = 'empty'; auditErr = r.data.error || 'Could not start.'; render(); return; }
    const iv = setInterval(async () => {
      const d = await fetch('/api/audit/' + r.data.id).then((x) => x.json()).catch(() => null);
      if (!d || d.status === 'running') return;
      clearInterval(iv);
      if (d.status === 'failed' || !d.result || !d.result.subs.length) { stage = 'empty'; auditErr = d.error || 'No recurring charges found in that file.'; }
      else { subs = d.result.subs; currency = d.result.currency; stats = d.result.stats; stage = 'list'; }
      render(); foot();
    }, 1500);
  }

  // Services with a guarded Subzero flow and a saved login (Disney+ in this demo) go through the agent; for the others we hand over the
  // skill's cancel page, because Subzero has no guarded flow for them yet.
  // Services whose cancel page we found while mapping their flows. The skill's guide supplies links for statement rows.
  const DEFAULT_CANCEL = { netflix: 'https://www.netflix.com/cancelplan', spotify: 'https://www.spotify.com/account/overview/', github: 'https://github.com/settings/billing/licensing' };
  const isHttps = (u) => /^https:\/\/\S+$/.test(u);

  // Disney+ has a mapped flow and a saved login: the guarded agent flow. Any other service: the agent walks its cancel page in a
  // visible window (generic run) and the owner approves every risky click. Without that mode, we only hand over the link.
  function cancelClick(s) {
    if (s.service === 'disney' && cfg.demo) return openRun(s);
    const url = s.cancelUrl || DEFAULT_CANCEL[s.service] || null;
    if (cfg.generic && url) return openGeneric(s, url);
    if (cfg.generic) {   // no cancel page known yet: ask for it, then start
      const link = h('input', { type: 'text', id: 'g-url', placeholder: 'https://… the service\'s cancel or account page', autocomplete: 'off', 'aria-label': 'Cancel page link' });
      const err = h('div', { class: 'err' });
      return show(h('h2', {}, 'Cancel ' + s.name), h('p', {}, 'Where should the agent start? Paste the link of the service\'s account or cancel page.'), s.note ? h('p', { class: 'note' }, s.note) : false, link, err,
        h('div', { class: 'btns' },
          h('button', { onclick: () => { const u = link.value.trim(); if (!isHttps(u)) { err.textContent = 'The link must start with https://'; return; } s.cancelUrl = u; openGeneric(s, u); } }, 'Continue'),
          h('button', { class: 'ghost', onclick: close }, 'Back')));
    }
    show(h('h2', {}, 'Cancel ' + s.name), h('p', {}, "Subzero can't walk this cancellation for you in this setup."), s.note ? h('p', { class: 'note' }, s.note) : false,
      h('div', { class: 'btns' },
        url ? h('a', { class: 'btnlink', href: url, target: '_blank', rel: 'noopener noreferrer' }, 'Open cancel page') : false,
        h('button', { class: 'ghost', onclick: () => { s.cancelled = true; close(); render(); } }, 'I cancelled it'),
        h('button', { class: 'ghost', onclick: close }, 'Close')));
  }

  function openGeneric(s, url) {
    const ok = h('input', { type: 'checkbox', id: 'f-ok' });
    const err = h('div', { class: 'err' });
    let host = url; try { host = new URL(url).hostname; } catch { /* keep the raw text */ }
    show(h('h2', {}, 'Cancel ' + s.name),
      h('p', {}, 'Subzero opens ' + host + ' in a browser window and an AI agent clicks through the cancellation. You log in yourself if asked, and you approve every click that could change your subscription.'),
      h('label', { class: 'check', for: 'f-ok' }, ok, h('span', {}, 'I own this account and authorize Subzero to walk its cancellation pages.')), err,
      h('div', { class: 'btns' },
        h('button', { onclick: async () => {
          err.textContent = '';
          if (!ok.checked) { err.textContent = 'Please tick the box.'; return; }
          const r = await post('/api/generic', { name: s.name, url, note: s.note || '', consent: true });
          if (!r.ok) { err.textContent = r.data.error || 'Could not start.'; return; }
          sid = r.data.sid; ad(s, r.data.adSeconds);
        } }, 'Continue'),
        h('button', { class: 'ghost', onclick: close }, 'Back')));
  }

  // ---- dialog ----
  const veil = $('veil'), modal = $('modal');
  let sid, poll, running = false, cfg = { demo: false }, passcode = '';
  const show = (...kids) => { modal.classList.remove('wide'); modal.replaceChildren(...kids.filter((k) => k !== false && k != null)); veil.hidden = false; };   // replaceChildren would print `false` as text
  const close = () => { veil.hidden = true; clearInterval(poll); };
  veil.addEventListener('click', (e) => { if (e.target === veil && !running) close(); });
  fetch('/api/config').then((r) => r.json()).then((c) => { cfg = c; }).catch(() => {});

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

  function openRun(s) {
    if (!cfg.demo) return show(h('h2', {}, 'Demo not enabled'), h('p', {}, 'Start the server with DEMO_OWNER set.'), h('div', { class: 'btns' }, h('button', { class: 'ghost', onclick: close }, 'Close')));
    let mode = cfg.ai ? 'ai' : 'scripted';
    const opts = h('div', { class: 'opts' });
    const opt = (val, label) => {
      const b = h('button', { class: 'opt' + (mode === val ? ' on' : ''), onclick: () => { mode = val; for (const x of opts.children) x.classList.toggle('on', x === b); } }, label);
      return b;
    };
    const showToggle = cfg.ai && cfg.agent !== 'session';   // in session mode Claude is the only agent: nothing to choose
    if (showToggle) opts.append(opt('ai', 'AI agent'), opt('scripted', 'Script'));
    const pass = cfg.open ? false : h('input', { type: 'password', id: 'f-pass', placeholder: 'Tester passcode', value: passcode, autocomplete: 'off', 'aria-label': 'Tester passcode' });
    const ok = h('input', { type: 'checkbox', id: 'f-ok' });
    const err = h('div', { class: 'err' });
    show(h('h2', {}, 'Cancel ' + s.name),
      h('p', {}, 'Subzero stops one click before cancelling. You decide.'),
      showToggle ? opts : false, pass,
      h('label', { class: 'check', for: 'f-ok' }, ok, h('span', {}, 'I own this account and authorize Subzero to reach its cancellation page.')), err,
      h('div', { class: 'btns' },
        h('button', { onclick: async () => {
          err.textContent = '';
          if (pass && !pass.value) { err.textContent = 'Enter the tester passcode.'; return; }
          if (!ok.checked) { err.textContent = 'Please tick the box.'; return; }
          if (pass) passcode = pass.value;
          const r = await post('/api/runs', { service: s.service, owner: 'Demo', passcode, consent: true, demo: true, mode });
          if (!r.ok) { err.textContent = r.data.error || 'Could not start.'; return; }
          sid = r.data.sid; ad(s, r.data.adSeconds);
        } }, 'Continue'),
        h('button', { class: 'ghost', onclick: close }, 'Back')));
  }

  function ad(s, seconds) {
    running = true;
    const left = h('div', { style: 'font:700 30px "Space Grotesk",Inter,sans-serif' }, String(seconds));
    const bar = h('i', {}); const err = h('div', { class: 'err' });
    // The "ad" is a Rick Roll (YouTube embed, starts at the chorus). The iframe disappears when the countdown ends and the modal changes.
    const video = h('iframe', { class: 'adframe', title: 'Ad', allow: 'autoplay; encrypted-media', referrerpolicy: 'strict-origin-when-cross-origin',
      src: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&start=43&controls=0&rel=0&modestbranding=1&playsinline=1' });
    show(h('h2', {}, 'One moment'), h('p', {}, 'Subzero is free. Watch a short ad, then we start.'),
      h('div', { class: 'ad' }, h('small', {}, 'Ad'), video, left, h('div', { class: 'prog' }, bar)), err);
    requestAnimationFrame(() => { bar.style.transitionDuration = seconds + 's'; bar.style.width = '100%'; });
    let t = seconds;
    const iv = setInterval(async () => {
      t -= 1; left.textContent = String(Math.max(t, 0));
      if (t > 0) return;
      clearInterval(iv);
      const r = await post('/api/runs/' + sid + '/start');
      if (!r.ok) { err.textContent = r.data.error || 'Could not start.'; running = false; return; }
      track(s);
    }, 1000);
  }

  function track(s) {
    const title = h('h2', {}, 'Working…'); const msg = h('p', {}); const steps = h('ul', { class: 'steps' });
    const codeIn = h('input', { type: 'text', id: 'f-code', inputmode: 'numeric', placeholder: 'Login code', 'aria-label': 'Login code' });
    const err = h('div', { class: 'err' });
    const code = h('div', { hidden: true }, codeIn, h('div', { class: 'btns', style: 'margin-top:0' }, h('button', { onclick: async () => { const r = await post('/api/runs/' + sid + '/code', { code: codeIn.value }); if (!r.ok) err.textContent = r.data.error || ''; } }, 'Send code')));
    const summary = h('pre', {});
    const approve = h('div', { hidden: true },
      h('details', {}, h('summary', {}, 'What the service says'), summary),
      h('div', { class: 'btns' },
        h('button', { onclick: () => post('/api/runs/' + sid + '/decision', { approve: true }) }, 'Yes, cancel it'),
        h('button', { class: 'ghost', onclick: () => post('/api/runs/' + sid + '/decision', { approve: false }) }, 'No, stop')));
    const askText = h('p', { class: 'ask' });
    const askBox = h('div', { hidden: true },
      askText,
      h('div', { class: 'btns' },
        h('button', { onclick: () => post('/api/runs/' + sid + '/allow', { allow: true }) }, 'Allow this click'),
        h('button', { class: 'ghost', onclick: () => post('/api/runs/' + sid + '/allow', { allow: false }) }, 'Don\'t allow')));
    const stopBtn = h('div', { class: 'btns', hidden: true }, h('button', { class: 'ghost', onclick: () => post('/api/runs/' + sid + '/stop') }, 'Stop'));
    const statsEl = h('p', { class: 'note' });
    const markBtn = h('button', { hidden: true, onclick: () => { s.cancelled = true; close(); render(); } }, 'Mark as cancelled');
    const closeBtn = h('div', { class: 'btns', hidden: true }, markBtn, h('button', { class: 'ghost', onclick: close }, 'Close'));
    show(title, msg, steps, code, approve, askBox, stopBtn, statsEl, err, closeBtn);
    poll = setInterval(async () => {
      const r = await fetch('/api/runs/' + sid); if (!r.ok) return;
      const d = await r.json();
      msg.textContent = d.status === 'awaiting_approval' ? 'Stopped one click before cancelling.' : d.message;
      steps.replaceChildren(...(d.steps || []).filter((x) => !/^AI agent looked/.test(x.name)).map((x) =>
        h('li', { class: x.ok ? '' : 'bad' }, x.name.replace(/^AI agent clicked /, 'Clicked ').replace(/^AI agent waited.*/, 'Waiting for you to log in').replace(/^AI agent finished.*/, d.mode === 'generic' ? 'Agent finished' : 'Reached the last page'))));
      code.hidden = d.status !== 'needs_code';
      approve.hidden = d.status !== 'awaiting_approval';
      if (d.status === 'awaiting_approval') summary.textContent = d.summary || '(no text found)';
      askBox.hidden = d.status !== 'awaiting_click';
      if (d.ask) askText.replaceChildren(h('b', {}, d.ask.kind === 'choose' ? 'The agent wants to choose “' + (d.ask.option || d.ask.name) + '”' + (d.ask.option ? ' in “' + d.ask.name + '”.' : '.') : 'The agent wants to click “' + d.ask.name + '”.'), d.ask.why ? ' Reason: ' + d.ask.why + '. ' : ' ', h('span', { class: 'warn' }, 'This could change or end your subscription.'));
      const final = ['done', 'stopped', 'failed'].includes(d.status);
      stopBtn.hidden = final || d.mode !== 'generic';
      if (!final) title.textContent = { awaiting_approval: 'Your decision', awaiting_click: 'Allow this click?', needs_code: 'Login code needed', cancelling: 'Cancelling…' }[d.status] || 'Working…';
      if (final) {
        clearInterval(poll); running = false; closeBtn.hidden = false;
        if (d.stats) statsEl.textContent = [d.stats.turns != null ? d.stats.turns + ' agent turns' : null, d.stats.tokens.toLocaleString('en-GB') + ' tokens', d.stats.costUsd != null ? 'about US$' + d.stats.costUsd.toFixed(2) : null, d.stats.seconds + ' s'].filter(Boolean).join(' · ');
        title.textContent = { done: 'Cancelled', stopped: d.mode === 'generic' ? 'Agent finished' : 'Nothing cancelled', failed: 'Could not finish' }[d.status];
        markBtn.hidden = !(d.mode === 'generic' && d.status === 'stopped');   // only the owner can tell whether the service really cancelled
        title.className = d.status === 'done' ? 'good' : d.status === 'failed' ? 'badtxt' : '';
        if (d.status === 'done') { s.cancelled = true; render(); }
      }
    }, 1200);
  }

  render();
})();
