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

  // How Subzero can handle each kind of service, from our live tests.
  const ROUTES = {
    agent: { label: 'Subzero can cancel', cls: 'b-ok', how: 'Subzero logs in, walks the pages, and stops before the last click for your approval.' },
    login: { label: 'You log in, Subzero does the rest', cls: 'b-warn', how: 'This service blocks automated logins (CAPTCHA or an emailed code), so you log in yourself, then Subzero takes over.' },
    letter: { label: 'Letter or email', cls: 'b-grey', how: 'Cancelled by a written notice. Subzero would draft it and remind you of the notice period.' },
    none: { label: 'Not possible', cls: 'b-bad', how: 'Managed on your device, not on the web. Subzero can only remind you and show where to look.' },
  };
  // Example data, except rows with real:true (our own test accounts). `days` = days until renewal.
  const subs = [
    { id: 'disney', name: 'Disney+', plan: 'Standard', price: 13.9, cycle: 'month', days: 31, route: 'agent', real: true, live: true, color: '#113ccf', initials: 'D+' },
    { id: 'spotify', name: 'Spotify', plan: 'Premium', price: 12.95, cycle: 'month', days: 2, route: 'login', real: true, color: '#1db954', initials: 'S' },
    { id: 'netflix', name: 'Netflix', plan: 'Standard', price: 18.9, cycle: 'month', days: 9, route: 'login', real: true, color: '#e50914', initials: 'N' },
    { id: 'github', name: 'GitHub Pro', plan: 'Cancelled with Subzero', price: 3.6, cycle: 'month', days: 0, route: 'agent', real: true, cancelled: true, color: '#24292f', initials: 'G', endsLabel: 'Ends 11 Nov' },
    { id: 'adobe', name: 'Adobe Creative Cloud', plan: 'Annual plan', price: 262.8, cycle: 'year', days: 6, route: 'login', color: '#fa0f00', initials: 'Ad', warn: 'Early-cancellation fee may apply' },
    { id: 'duolingo', name: 'Duolingo Super', plan: 'Monthly', price: 7.9, cycle: 'month', days: 12, route: 'login', unused: 94, color: '#58cc02', initials: 'Du' },
    { id: 'gym', name: 'Fitnesspark', plan: 'Membership', price: 49, cycle: 'month', days: 19, route: 'letter', unused: 41, color: '#f58220', initials: 'F', warn: '2 months notice' },
    { id: 'icloud', name: 'iCloud+', plan: '200 GB', price: 3, cycle: 'month', days: 23, route: 'none', color: '#3b82f6', initials: 'iC' },
  ];
  const monthly = (s) => (s.cycle === 'year' ? s.price / 12 : s.price);
  const active = () => subs.filter((s) => !s.cancelled);

  function renderStats() {
    const a = active();
    const m = a.reduce((n, s) => n + monthly(s), 0);
    const save = a.filter((s) => s.unused).reduce((n, s) => n + monthly(s), 0);
    const next = [...a].sort((x, y) => x.days - y.days)[0];
    $('stats').replaceChildren(
      h('div', { class: 'stat' }, h('small', {}, 'Per month'), h('strong', {}, chf(m))),
      h('div', { class: 'stat' }, h('small', {}, 'Per year'), h('strong', {}, chf(m * 12))),
      h('div', { class: 'stat save' }, h('small', {}, 'You could bring to zero'), h('strong', {}, chf(save), h('i', {}, ' /mo'))),
      h('div', { class: 'stat' }, h('small', {}, 'Next renewal'), h('strong', {}, next ? next.name : '–', h('i', {}, next ? ` in ${next.days} days` : ''))),
    );
  }

  let filter = 'all';
  function renderList() {
    const rows = subs.filter((s) => filter === 'all' || (filter === 'unused' && s.unused) || (filter === 'soon' && !s.cancelled && s.days <= 10));
    $('list').replaceChildren(...rows.map((s) => {
      const r = ROUTES[s.route];
      const badges = h('div', { class: 'badges' },
        s.cancelled ? h('span', { class: 'badge b-ok' }, 'Cancelled') : h('span', { class: 'badge ' + r.cls }, r.label),
        s.real ? h('span', { class: 'badge b-live' }, '● real') : false,
        s.unused ? h('span', { class: 'badge b-warn' }, `Unused ${s.unused} days`) : false,
        s.warn && !s.cancelled ? h('span', { class: 'badge b-grey' }, s.warn) : false);
      return h('div', { class: 'row' + (s.cancelled ? ' cancelled' : ''), 'data-id': s.id },
        h('div', { class: 'logo-c', style: `background:${s.color}` }, s.initials),
        h('div', { class: 'name' }, s.name, h('small', {}, s.plan)),
        h('div', { class: 'price' }, chf(s.price), h('small', {}, `per ${s.cycle}`)),
        h('div', {}, badges, h('small', { style: 'color:#8a9bb2;font-size:13px' }, s.cancelled ? s.endsLabel : `Renews ${fmt(addDays(s.days))}`)),
        h('button', { class: 'act' + (s.live ? '' : ' ghost'), onclick: () => (s.live ? openRun(s) : openInfo(s)) }, s.live ? 'Cancel with Subzero' : 'Show me how'));
    }));
  }

  function renderSide() {
    $('renewals').replaceChildren(...[...active()].sort((a, b) => a.days - b.days).slice(0, 5)
      .map((s) => h('div', { class: 'ren' }, h('span', {}, s.name), h('span', {}, `${fmt(addDays(s.days))} · ${chf(s.price)}`))));
    const counts = { agent: 0, login: 0, letter: 0, none: 0 };
    active().forEach((s) => { counts[s.route]++; });
    $('routes').replaceChildren(...Object.entries(ROUTES).map(([k, r]) =>
      h('div', { class: 'ren' }, h('span', { class: 'badge ' + r.cls }, r.label), h('span', {}, `${counts[k]} of ${active().length}`))));
  }

  $('chips').addEventListener('click', (e) => {
    const f = e.target.dataset?.f; if (!f) return;
    filter = f; for (const c of $('chips').children) c.classList.toggle('on', c.dataset.f === f);
    renderList();
  });

  // ---- modals ----
  const veil = $('veil'), modal = $('modal');
  const show = (...kids) => { modal.replaceChildren(...kids); veil.hidden = false; };
  const close = () => { veil.hidden = true; clearInterval(poll); };
  veil.addEventListener('click', (e) => { if (e.target === veil && !running) close(); });

  function openInfo(s) {
    const r = ROUTES[s.route];
    show(h('h2', {}, s.name), h('p', {}, h('span', { class: 'badge ' + r.cls }, r.label)),
      h('p', {}, r.how),
      h('div', { class: 'box' }, 'In this demo only Disney+ is connected to the live agent. The other rows are examples of what Subzero would do.'),
      h('div', { class: 'btns' }, h('button', { class: 'ghost', onclick: close }, 'Close')));
  }

  let sid, poll, running = false, cfg = { demo: false }, passcode = '', owner = '';
  fetch('/api/config').then((r) => r.json()).then((c) => { cfg = c; }).catch(() => {});

  function openRun(s) {
    if (!cfg.demo) {
      return show(h('h2', {}, 'Demo not enabled'), h('p', {}, 'Start the server with DEMO_OWNER set to run the live agent.'),
        h('div', { class: 'btns' }, h('button', { class: 'ghost', onclick: close }, 'Close')));
    }
    const name = h('input', { type: 'text', id: 'f-name', value: owner, autocomplete: 'name' });
    const pass = h('input', { type: 'password', id: 'f-pass', value: passcode, autocomplete: 'off' });
    const ok = h('input', { type: 'checkbox' });
    const err = h('div', { class: 'err' });
    const mode = { v: cfg.ai ? 'ai' : 'scripted' };
    const radio = (val, text) => h('label', { class: 'check' }, h('input', { type: 'radio', name: 'f-mode', value: val, checked: mode.v === val ? 'checked' : false, onchange: () => { mode.v = val; } }), h('span', {}, text));
    show(h('h2', {}, `Cancel ${s.name}`),
      h('p', {}, 'Subzero will open the service, walk the cancellation pages, and stop one click before cancelling. You decide.'),
      cfg.ai ? h('div', { class: 'box' }, h('b', {}, 'Who drives the browser?'), radio('ai', 'AI agent (Claude decides every click)'), radio('scripted', 'Script (fixed steps, no AI)')) : false,
      h('label', { for: 'f-name' }, 'Your name'), name, h('label', { for: 'f-pass' }, 'Tester passcode'), pass,
      h('div', { class: 'box' }, 'I authorize Subzero, acting as my limited agent, to reach the cancellation page of my account. It will not press the final button unless I approve. The service’s terms may forbid automated access. I can stop at any time.'),
      h('label', { class: 'check' }, ok, h('span', {}, 'I own this account and I agree.')), err,
      h('div', { class: 'btns' },
        h('button', { onclick: async () => {
          err.textContent = '';
          if (!name.value.trim() || !pass.value) { err.textContent = 'Please fill in your name and the passcode.'; return; }
          if (!ok.checked) { err.textContent = 'Please tick the box to continue.'; return; }
          owner = name.value; passcode = pass.value;
          const r = await post('/api/runs', { service: s.id, owner, passcode, consent: true, demo: true, mode: mode.v });
          if (!r.ok) { err.textContent = r.data.error || 'Could not start.'; return; }
          sid = r.data.sid; ad(s, r.data.adSeconds);
        } }, 'Continue'),
        h('button', { class: 'ghost', onclick: close }, 'Cancel')));
  }

  const post = async (url, body) => {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
    return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) };
  };

  function ad(s, seconds) {
    running = true;
    const left = h('div', { style: 'font:700 28px "Space Grotesk",Inter,sans-serif' }, `${seconds} s`);
    const bar = h('i', {}); const err = h('div', { class: 'err' });
    show(h('h2', {}, 'One moment'), h('p', {}, 'Subzero is free: you watch a short ad, then we start.'),
      h('div', { class: 'ad' }, h('small', {}, 'Advertisement (placeholder)'), left, h('div', { class: 'prog' }, bar)), err);
    requestAnimationFrame(() => { bar.style.transitionDuration = seconds + 's'; bar.style.width = '100%'; });
    let t = seconds;
    const iv = setInterval(async () => {
      t -= 1; left.textContent = Math.max(t, 0) + ' s';
      if (t > 0) return;
      clearInterval(iv);
      const r = await post(`/api/runs/${sid}/start`);
      if (!r.ok) { err.textContent = r.data.error || 'Could not start.'; running = false; return; }
      track(s);
    }, 1000);
  }

  function track(s) {
    const title = h('h2', {}, 'Working…'); const msg = h('p', {}); const steps = h('ul', { class: 'steps' });
    const code = h('div', { hidden: true }); const approve = h('div', { hidden: true }); const err = h('div', { class: 'err' });
    const codeIn = h('input', { type: 'text', id: 'f-code', inputmode: 'numeric', autocomplete: 'one-time-code' });
    code.append(h('label', { for: 'f-code' }, 'Login code'), codeIn, h('div', { class: 'btns' }, h('button', { onclick: async () => { const r = await post(`/api/runs/${sid}/code`, { code: codeIn.value }); if (!r.ok) err.textContent = r.data.error || ''; } }, 'Send code')));
    const summary = h('pre', {});
    approve.append(h('p', {}, h('b', {}, 'Subzero has stopped one click before cancelling.'), ' This is what the service’s page says:'), summary,
      h('div', { class: 'btns' },
        h('button', { onclick: () => post(`/api/runs/${sid}/decision`, { approve: true }) }, 'Yes, cancel it'),
        h('button', { class: 'ghost', onclick: () => post(`/api/runs/${sid}/decision`, { approve: false }) }, 'No, stop')));
    const statsEl = h('p', { class: 'note' });
    const closeBtn = h('div', { class: 'btns', hidden: true }, h('button', { class: 'ghost', onclick: close }, 'Close'));
    show(title, msg, steps, code, approve, statsEl, err, closeBtn);
    poll = setInterval(async () => {
      const r = await fetch(`/api/runs/${sid}`); if (!r.ok) return;
      const d = await r.json();
      msg.textContent = d.message;
      steps.replaceChildren(...(d.steps || []).map((x) => h('li', { class: x.ok ? '' : 'bad' }, x.name)));
      code.hidden = d.status !== 'needs_code';
      approve.hidden = d.status !== 'awaiting_approval';
      if (d.status === 'awaiting_approval') summary.textContent = d.summary || '(no text found on the page)';
      if (!['done', 'stopped', 'failed'].includes(d.status)) title.textContent = { awaiting_approval: 'Your decision', needs_code: 'Login code needed', cancelling: 'Cancelling…' }[d.status] || 'Working…';
      if (['done', 'stopped', 'failed'].includes(d.status)) {
        clearInterval(poll); running = false; closeBtn.hidden = false;
        if (d.stats) statsEl.textContent = `AI agent: ${d.stats.turns} turns, ${d.stats.tokens.toLocaleString('en-GB')} tokens, about US$${d.stats.costUsd.toFixed(2)}, ${d.stats.seconds} s in total.`;
        title.textContent = { done: 'Cancelled', stopped: 'Stopped, nothing cancelled', failed: 'Could not finish' }[d.status];
        title.className = d.status === 'done' ? 'good' : d.status === 'failed' ? 'badtxt' : '';
        if (d.status === 'done') { s.cancelled = true; s.plan = 'Cancelled with Subzero'; s.endsLabel = 'Ends at the end of the billing period'; renderAll(); }
      }
    }, 1200);
  }

  const renderAll = () => { renderStats(); renderList(); renderSide(); };
  renderAll();
})();
