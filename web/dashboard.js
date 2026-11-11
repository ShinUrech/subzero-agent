(() => {
  const $ = (id) => document.getElementById(id);
  const h = (tag, props = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) { if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v !== false && v != null) e.setAttribute(k, v); }
    for (const c of kids.flat()) { if (c === false || c == null || c === true) continue; e.append(c instanceof Node ? c : document.createTextNode(String(c))); }
    return e;
  };
  const chf = (n) => 'CHF ' + n.toFixed(2);
  const addDays = (d) => { const x = new Date(); x.setDate(x.getDate() + d); return x; };
  const fmt = (d) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const post = async (url, body) => {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
    return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) };
  };

  // Example data, except Disney+ and GitHub (our own test accounts). `days` = days until renewal.
  const subs = [
    { id: 'disney', name: 'Disney+', plan: 'Standard', price: 13.9, cycle: 'month', days: 31, color: '#113ccf', initials: 'D+', live: true },
    { id: 'spotify', name: 'Spotify', plan: 'Premium', price: 12.95, cycle: 'month', days: 2, color: '#1db954', initials: 'S' },
    { id: 'netflix', name: 'Netflix', plan: 'Standard', price: 18.9, cycle: 'month', days: 9, color: '#e50914', initials: 'N' },
    { id: 'adobe', name: 'Adobe Creative Cloud', plan: 'Annual', price: 262.8, cycle: 'year', days: 6, color: '#fa0f00', initials: 'Ad' },
    { id: 'icloud', name: 'iCloud+', plan: '200 GB', price: 3, cycle: 'month', days: 23, color: '#3b82f6', initials: 'iC' },
    { id: 'github', name: 'GitHub Pro', plan: 'Cancelled with Subzero', price: 3.6, cycle: 'month', days: 0, color: '#24292f', initials: 'G', cancelled: true, endsLabel: 'Ends 11 Nov' },
  ];
  const monthly = (s) => (s.cycle === 'year' ? s.price / 12 : s.price);

  function render() {
    const active = subs.filter((s) => !s.cancelled);
    $('total').replaceChildren(h('b', {}, chf(active.reduce((n, s) => n + monthly(s), 0))), ' a month');
    $('list').replaceChildren(...subs.map((s) => h('div', { class: 'row' + (s.cancelled ? ' cancelled' : '') },
      h('div', { class: 'logo-c', style: 'background:' + s.color }, s.initials),
      h('div', { class: 'name' }, s.name, h('small', {}, s.cancelled ? s.plan : s.plan + ' · renews ' + fmt(addDays(s.days)))),
      h('div', { class: 'price' }, chf(s.price), h('small', {}, 'per ' + s.cycle)),
      h('div', { class: 'slot' }, s.live ? h('button', { class: 'act', onclick: () => openRun(s) }, 'Cancel') : s.cancelled ? h('span', { class: 'tag' }, s.endsLabel) : false))));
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
          const r = await post('/api/runs', { service: s.id, owner: 'Demo', passcode, consent: true, demo: true, mode });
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
        if (d.status === 'done') { s.cancelled = true; s.plan = 'Cancelled with Subzero'; s.endsLabel = 'Cancelled'; render(); }
      }
    }, 1200);
  }

  render();
})();
