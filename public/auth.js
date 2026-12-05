// Login for the experiment: Firebase Authentication through its public REST API. No SDK to load. Since Dec 2026 the test needs no account: guest()
// makes an anonymous Firebase user (the e-mail and password login below stays for the full web app, see the branch backup/with-accounts).
// The refresh token stays in this browser; the short-lived ID token is sent to our API as "Authorization: Bearer ...".
(() => {
  const RT = 'sz-rt';
  let apiKey = '', idToken = '', exp = 0;
  const ls = {
    get: () => { try { return localStorage.getItem(RT) || ''; } catch { return ''; } },
    set: (v) => { try { if (v) localStorage.setItem(RT, v); else localStorage.removeItem(RT); } catch { /* private mode: stay logged in for this tab only */ } },
  };
  const MSG = {
    EMAIL_EXISTS: 'An account with this email already exists. Log in instead.',
    INVALID_LOGIN_CREDENTIALS: 'Wrong email or password.', EMAIL_NOT_FOUND: 'Wrong email or password.', INVALID_PASSWORD: 'Wrong email or password.',
    WEAK_PASSWORD: 'Choose a longer password (at least 8 characters).', INVALID_EMAIL: 'Enter a valid email address.',
    TOO_MANY_ATTEMPTS_TRY_LATER: 'Too many attempts. Try again in a few minutes.', USER_DISABLED: 'This account is disabled.',
  };
  const call = async (path, body) => {
    const r = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:' + path + '?key=' + encodeURIComponent(apiKey), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    const code = String((j.error && j.error.message) || '').split(' ')[0];
    if (!r.ok) throw Object.assign(new Error(MSG[code] || 'Something went wrong. Try again.'), { code });
    return j;
  };
  const take = (j) => { idToken = j.idToken; exp = Date.now() + Number(j.expiresIn || 3600) * 1000; ls.set(j.refreshToken || ls.get()); };
  const rnd = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('');
  const auth = {
    init(key) { apiKey = key; },
    // A visitor without an account: an anonymous Firebase user (needs "Anonymous" sign-in enabled in the Firebase console). Where it is not enabled,
    // a made-up address and password stand in; the password is not kept (the refresh token keeps this browser logged in) and no e-mail is sent.
    async guest() {
      try { take(await call('signUp', { returnSecureToken: true })); }
      catch (e) {
        if (e.code !== 'OPERATION_NOT_ALLOWED' && e.code !== 'ADMIN_ONLY_OPERATION') throw e;
        take(await call('signUp', { email: 'guest-' + rnd(12) + '@example.com', password: rnd(24), returnSecureToken: true }));
      }
    },
    // After sign-up Firebase sends its "confirm your e-mail address" message. Nothing waits for it and nothing is blocked: a confirmed address only
    // decides who the team may e-mail (the "You may e-mail me" box). A failure here is not shown at sign-up; the account menu can send it again.
    async signUp(email, password) { take(await call('signUp', { email, password, returnSecureToken: true })); auth.verifyEmail().catch(() => {}); },
    async verifyEmail() { const t = await auth.token(); if (!t) throw new Error('Please log in again.'); await call('sendOobCode', { requestType: 'VERIFY_EMAIL', idToken: t }); },
    async signIn(email, password) { take(await call('signInWithPassword', { email, password, returnSecureToken: true })); },
    async reset(email) { await call('sendOobCode', { requestType: 'PASSWORD_RESET', email }); },
    async restore() {
      const rt = ls.get();
      if (!rt || !apiKey) return false;
      try {
        const r = await fetch('https://securetoken.googleapis.com/v1/token?key=' + encodeURIComponent(apiKey), { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(rt) });
        const j = await r.json();
        if (!r.ok) throw new Error('refresh failed');
        idToken = j.id_token; exp = Date.now() + Number(j.expires_in || 3600) * 1000; ls.set(j.refresh_token || rt);
        return true;
      } catch { ls.set(''); return false; }
    },
    async token() { if (idToken && Date.now() < exp - 60000) return idToken; return (await auth.restore()) ? idToken : ''; },
    signOut() { idToken = ''; exp = 0; ls.set(''); },
    signedIn() { return !!idToken; },
  };
  window.SZAuth = auth;
})();
