// /testing: the real site without typing an e-mail or a password. A made-up test account (tester-<random>@example.com, a random password) is created
// with Firebase the normal way (auth.js), kept in this browser, and used again on the next start. The site is opened with ?ref=testing, so the account's
// first visit (and so its row in the study sheet) says ref = testing, and the Summary leaves it out. Reset forgets everything Subzero keeps in this
// browser (keys starting "sz-": the login, the moments already asked, this test account); the next start makes up a new account.
(() => {
  const KEY = 'sz-testing';                 // { email, password } of this browser's test account
  const $ = (id) => document.getElementById(id);
  const say = (t) => { $('t-status').textContent = t; };
  const busy = (on) => { $('t-start').disabled = on; $('t-reset').disabled = on; };
  const ABC = 'abcdefghijkmnpqrstuvwxyz23456789';
  const rnd = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => ABC[b % ABC.length]).join('');
  const load = () => { try { const c = JSON.parse(localStorage.getItem(KEY) || 'null'); return c && c.email && c.password ? c : null; } catch { return null; } };
  const save = (c) => { try { localStorage.setItem(KEY, JSON.stringify(c)); } catch { /* storage blocked: a new account next time */ } };
  function wipe() {
    try {
      for (const k of Object.keys(localStorage)) if (k.startsWith('sz-')) localStorage.removeItem(k);
      for (const k of Object.keys(sessionStorage)) if (k.startsWith('sz-')) sessionStorage.removeItem(k);
    } catch { /* nothing kept */ }
  }
  function who() {
    const c = load();
    $('t-who').textContent = c ? 'Test account in this browser: ' + c.email : 'No test account in this browser yet: one is made up when you start.';
  }

  async function start() {
    busy(true); say('Starting…');
    try {
      const cfg = await fetch('/api/config').then((r) => r.json()).catch(() => ({}));
      if (!cfg.firebaseApiKey) { say('Accounts are not set up on this site (no Firebase key). On your computer, use /preview instead: the whole product, simulated in the browser.'); busy(false); return; }
      SZAuth.init(cfg.firebaseApiKey);
      let c = load();
      if (c) { try { await SZAuth.signIn(c.email, c.password); } catch { c = null; } }   // gone (wiped on the server): make a new one
      if (!c) {
        c = { email: 'tester-' + rnd(10) + '@example.com', password: rnd(24) };
        say('Creating a test account…');
        await SZAuth.signUp(c.email, c.password);
        save(c);
      }
      try { sessionStorage.setItem('sz-ref', 'testing'); } catch { /* the link below carries it too */ }
      location.href = '/?ref=testing';
    } catch (e) { say('Could not start: ' + (e && e.message ? e.message : e)); busy(false); }
  }
  function reset() {
    SZAuth.signOut(); wipe(); who();
    say('Reset. The next start makes up a new test account.');
  }

  $('t-start').addEventListener('click', start);
  $('t-reset').addEventListener('click', reset);
  who();
})();
