// /testing: the real site as a tester sees it, marked as a test, without typing an e-mail or a password: Start opens an anonymous session
// (SZAuth.guest, an anonymous Firebase user with no e-mail address; an account is made on the home page), or keeps this browser's session, and opens the site with ?ref=testing, so the
// session's first visit (and so its row in the study sheet) says ref = testing and the Summary leaves it out. Reset forgets everything Subzero keeps
// in this browser (keys starting "sz-": the session, the questions already asked); the next start is a new tester, with a new row in the sheet.
(() => {
  const $ = (id) => document.getElementById(id);
  const say = (t) => { $('t-status').textContent = t; };
  const busy = (on) => { $('t-start').disabled = on; $('t-reset').disabled = on; };
  const has = () => { try { return !!localStorage.getItem('sz-rt'); } catch { return false; } };
  function wipe() {
    try {
      for (const k of Object.keys(localStorage)) if (k.startsWith('sz-')) localStorage.removeItem(k);
      for (const k of Object.keys(sessionStorage)) if (k.startsWith('sz-')) sessionStorage.removeItem(k);
    } catch { /* nothing kept */ }
  }
  function who() {
    $('t-who').textContent = has() ? 'A session is open in this browser (a test session, or your account): Start goes on with it.' : 'No test session in this browser yet: Start opens a new one.';
  }

  async function start() {
    if (!$('t-consent').checked && !has()) { say('Please tick the box to continue.'); $('t-consent').focus(); return; }
    busy(true); say('Starting…');
    try {
      const cfg = await fetch('/api/config').then((r) => r.json()).catch(() => ({}));
      if (!cfg.firebaseApiKey) { say('Sessions are not set up on this site (no Firebase key). On your computer, use /preview instead: the whole product, simulated in the browser.'); busy(false); return; }
      SZAuth.init(cfg.firebaseApiKey);
      if (!(await SZAuth.restore())) await SZAuth.guest();   // gone (wiped on the server, or never opened): a new one
      try { sessionStorage.setItem('sz-ref', 'testing'); } catch { /* the link below carries it too */ }
      location.href = '/?ref=testing';
    } catch (e) { say('Could not start: ' + (e && e.message ? e.message : e)); busy(false); }
  }
  function reset() {
    SZAuth.signOut(); wipe(); who();
    say('Reset. The next start is a new tester.');
  }

  $('t-start').addEventListener('click', start);
  $('t-reset').addEventListener('click', reset);
  who();
})();
