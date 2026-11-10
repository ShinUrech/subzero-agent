(() => {
  const $ = (id) => document.getElementById(id);
  const show = (id) => { for (const s of document.querySelectorAll('section')) s.hidden = s.id !== id; };
  const post = async (url, body) => {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
    return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) };
  };
  let cfg, sid, poll;

  fetch('/api/config').then((r) => r.json()).then((c) => {
    cfg = c;
    for (const s of c.services) { const o = document.createElement('option'); o.value = s.id; o.textContent = s.label; $('svc').append(o); }
    $('go-demo').hidden = !c.demo;
  });
  $('svc').addEventListener('change', () => { $('plan-wrap').hidden = $('svc').value !== 'github'; });

  $('go-intro').addEventListener('click', () => {
    $('e-intro').textContent = '';
    if (!$('owner').value.trim() || !$('pass').value) { $('e-intro').textContent = 'Please fill in your name and the tester passcode.'; return; }
    if (!$('consent').checked) { $('e-intro').textContent = 'Please tick the box to continue.'; return; }
    show('s-creds');
  });

  // Demo: same flow, but the server uses the owner's saved session instead of a typed password.
  $('go-demo').addEventListener('click', async () => {
    $('e-intro').textContent = '';
    if (!$('owner').value.trim() || !$('pass').value) { $('e-intro').textContent = 'Please fill in your name and the tester passcode.'; return; }
    if (!$('consent').checked) { $('e-intro').textContent = 'Please tick the box to continue.'; return; }
    const r = await post('/api/runs', { service: $('svc').value, plan: $('plan').value, owner: $('owner').value, passcode: $('pass').value, consent: true, demo: true });
    if (!r.ok) { $('e-intro').textContent = r.data.error || 'Could not start.'; return; }
    sid = r.data.sid; runAd(r.data.adSeconds);
  });

  $('go-creds').addEventListener('click', async () => {
    $('e-creds').textContent = '';
    if (!$('user').value || !$('pw').value) { $('e-creds').textContent = 'Please enter both.'; return; }
    $('go-creds').disabled = true;
    const r = await post('/api/runs', {
      service: $('svc').value, plan: $('plan').value, owner: $('owner').value, passcode: $('pass').value,
      consent: $('consent').checked, username: $('user').value, password: $('pw').value,
    });
    $('pw').value = ''; $('user').value = ''; // the browser no longer needs them
    $('go-creds').disabled = false;
    if (!r.ok) { $('e-creds').textContent = r.data.error || 'Could not start.'; if (r.status === 403) show('s-intro'); return; }
    sid = r.data.sid;
    runAd(r.data.adSeconds);
  });

  function runAd(seconds) {
    show('s-ad');
    let left = seconds; $('ad-left').textContent = left + ' s'; $('ad-bar').style.width = '0';
    requestAnimationFrame(() => { $('ad-bar').style.width = '100%'; $('ad-bar').style.transitionDuration = seconds + 's'; });
    const t = setInterval(async () => {
      left -= 1; $('ad-left').textContent = Math.max(left, 0) + ' s';
      if (left > 0) return;
      clearInterval(t);
      const r = await post(`/api/runs/${sid}/start`);
      if (!r.ok) { $('e-ad').textContent = r.data.error || 'Could not start.'; return; }
      show('s-run'); poll = setInterval(refresh, 1500); refresh();
    }, 1000);
  }

  async function refresh() {
    const r = await fetch(`/api/runs/${sid}`);
    if (!r.ok) return;
    const s = await r.json();
    $('run-msg').textContent = s.message;
    const ul = $('steps'); ul.textContent = '';
    for (const st of s.steps || []) { const li = document.createElement('li'); li.textContent = st.name; if (!st.ok) li.className = 'bad'; ul.append(li); }
    $('code-box').hidden = s.status !== 'needs_code';
    $('approve-box').hidden = s.status !== 'awaiting_approval';
    if (s.status === 'awaiting_approval') $('summary').textContent = s.summary || '(no text found on the page)';
    const final = ['done', 'stopped', 'failed'].includes(s.status);
    $('run-title').textContent = { done: 'Cancelled', stopped: 'Stopped', failed: 'Could not finish' }[s.status] || 'Working…';
    $('run-title').className = s.status === 'done' ? 'done' : s.status === 'failed' ? 'failed' : '';
    $('stop').hidden = final;
    if (final) clearInterval(poll);
  }

  $('go-code').addEventListener('click', async () => {
    const r = await post(`/api/runs/${sid}/code`, { code: $('code').value });
    if (r.ok) $('code').value = ''; else $('e-run').textContent = r.data.error || '';
  });
  $('yes').addEventListener('click', () => post(`/api/runs/${sid}/decision`, { approve: true }));
  $('no').addEventListener('click', () => post(`/api/runs/${sid}/decision`, { approve: false }));
  $('stop').addEventListener('click', () => post(`/api/runs/${sid}/stop`));
})();
