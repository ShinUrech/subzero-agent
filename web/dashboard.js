(() => {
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

  // The list comes from the just-fucking-cancel skill reading the owner's bank statement (POST /api/audit). Nothing is hard-coded.
  let subs = [], currency = 'CHF', stats = null, stage = 'empty', auditErr = '';
  const BRAND = { disney: '#113ccf', spotify: '#1db954', netflix: '#e50914', adobe: '#fa0f00', icloud: '#3b82f6', github: '#24292f', apple: '#3b82f6' };
  const colorOf = (n) => { const k = Object.keys(BRAND).find((b) => n.toLowerCase().includes(b)); if (k) return BRAND[k]; let x = 0; for (const c of n) x = (x * 31 + c.charCodeAt(0)) % 360; return 'hsl(' + x + ' 45% 38%)'; };
  const initials = (n) => n.replace(/[^A-Za-z0-9+ ]/g, '').split(' ').filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
  const money = (n) => currency + ' ' + n.toFixed(2);
  const monthly = (s) => (s.cycle === 'year' ? s.amount / 12 : s.amount);
  const day = (iso) => { const d = iso && new Date(iso); return d && !isNaN(d) ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : null; };

  function render() {
    const panel = $('list');
    if (stage === 'reading') {
      $('total').textContent = 'Reading your statement…';
      panel.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, 'Looking for recurring charges'), h('p', {}, 'The just-fucking-cancel skill is going through your statement. This takes about 30 seconds.'), h('div', { class: 'prog' }, h('i', { id: 'readbar' }))));
      requestAnimationFrame(() => { const b = $('readbar'); if (b) { b.style.transitionDuration = '40s'; b.style.width = '95%'; } });
      return;
    }
    if (stage === 'empty') {
      $('total').textContent = 'Find out what you pay for every month.';
      const file = h('input', { type: 'file', accept: '.csv,text/csv', hidden: true, id: 'f-file', onchange: (e) => { const f = e.target.files[0]; if (f) f.text().then(readStatement); } });
      panel.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, 'Add your bank statement'),
        h('p', {}, 'Export a CSV from your bank. Subzero reads it with the just-fucking-cancel skill and lists every recurring charge. Before anything is sent to Claude, account numbers, balances, one-off payments, transfers and incoming money are removed, and IBANs, card digits and reference numbers are cut from what is left. The file is not kept.'),
        auditErr ? h('div', { class: 'err' }, auditErr) : false,
        h('div', { class: 'btns' },
          h('button', { onclick: () => file.click() }, 'Choose CSV file'),
          h('button', { class: 'ghost', onclick: () => fetch('/sample.csv').then((r) => r.text()).then(readStatement) }, 'Use a sample statement')), file));
      return;
    }
    const active = subs.filter((s) => !s.cancelled);
    $('total').replaceChildren(h('b', {}, money(active.reduce((n, s) => n + monthly(s), 0))), ' a month · ' + subs.length + ' subscriptions found');
    panel.replaceChildren(...subs.map((s) => h('div', { class: 'row' + (s.cancelled ? ' cancelled' : '') },
      h('div', { class: 'logo-c', style: 'background:' + colorOf(s.name) }, initials(s.name)),
      h('div', { class: 'name' }, s.name, h('small', {}, s.cancelled ? 'Cancelled' : (day(s.lastCharge) ? 'Last charged ' + day(s.lastCharge) : 'Recurring'))),
      h('div', { class: 'price' }, money(s.amount), h('small', {}, 'per ' + s.cycle)),
      h('div', { class: 'slot' }, s.cancelled ? h('span', { class: 'tag' }, 'Done') : h('button', { class: 'act', onclick: () => cancelClick(s) }, 'Cancel')))));
  }
  function foot() {
    $('foot').textContent = stage === 'list' && stats ? 'Read by the just-fucking-cancel skill in ' + stats.seconds + ' s' + (stats.costUsd != null ? ' · about US$' + stats.costUsd.toFixed(2) : '') : '';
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
  function cancelClick(s) {
    if (s.service === 'disney' && cfg.demo) return openRun(s);
    show(h('h2', {}, 'Cancel ' + s.name), h('p', {}, "Subzero can't cancel this one for you yet."), s.note ? h('p', { class: 'note' }, s.note) : false,
      h('div', { class: 'btns' },
        s.cancelUrl ? h('a', { class: 'btnlink', href: s.cancelUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Open cancel page') : false,
        h('button', { class: 'ghost', onclick: () => { s.cancelled = true; close(); render(); } }, 'I cancelled it'),
        h('button', { class: 'ghost', onclick: close }, 'Close')));
  }

  // ---- dialog ----
  const veil = $('veil'), modal = $('modal');
  let sid, poll, running = false, cfg = { demo: false }, passcode = '';
  const show = (...kids) => { modal.replaceChildren(...kids); veil.hidden = false; };
  const close = () => { veil.hidden = true; clearInterval(poll); };
  veil.addEventListener('click', (e) => { if (e.target === veil && !running) close(); });
  fetch('/api/config').then((r) => r.json()).then((c) => { cfg = c; }).catch(() => {});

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
    show(h('h2', {}, 'One moment'), h('p', {}, 'Subzero is free. Watch a short ad, then we start.'),
      h('div', { class: 'ad' }, h('small', {}, 'Ad'), left, h('div', { class: 'prog' }, bar)), err);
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
    const statsEl = h('p', { class: 'note' });
    const closeBtn = h('div', { class: 'btns', hidden: true }, h('button', { class: 'ghost', onclick: close }, 'Close'));
    show(title, msg, steps, code, approve, statsEl, err, closeBtn);
    poll = setInterval(async () => {
      const r = await fetch('/api/runs/' + sid); if (!r.ok) return;
      const d = await r.json();
      msg.textContent = d.status === 'awaiting_approval' ? 'Stopped one click before cancelling.' : d.message;
      steps.replaceChildren(...(d.steps || []).filter((x) => !/^AI agent looked/.test(x.name)).map((x) =>
        h('li', { class: x.ok ? '' : 'bad' }, x.name.replace(/^AI agent clicked /, 'Clicked ').replace(/^AI agent finished.*/, 'Reached the last page'))));
      code.hidden = d.status !== 'needs_code';
      approve.hidden = d.status !== 'awaiting_approval';
      if (d.status === 'awaiting_approval') summary.textContent = d.summary || '(no text found)';
      const final = ['done', 'stopped', 'failed'].includes(d.status);
      if (!final) title.textContent = { awaiting_approval: 'Your decision', needs_code: 'Login code needed', cancelling: 'Cancelling…' }[d.status] || 'Working…';
      if (final) {
        clearInterval(poll); running = false; closeBtn.hidden = false;
        if (d.stats) statsEl.textContent = [d.stats.turns != null ? d.stats.turns + ' agent turns' : null, d.stats.tokens.toLocaleString('en-GB') + ' tokens', d.stats.costUsd != null ? 'about US$' + d.stats.costUsd.toFixed(2) : null, d.stats.seconds + ' s'].filter(Boolean).join(' · ');
        title.textContent = { done: 'Cancelled', stopped: 'Nothing cancelled', failed: 'Could not finish' }[d.status];
        title.className = d.status === 'done' ? 'good' : d.status === 'failed' ? 'badtxt' : '';
        if (d.status === 'done') { s.cancelled = true; render(); }
      }
    }, 1200);
  }

  render();
})();
