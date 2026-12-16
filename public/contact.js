// /contact: a message to the team (POST /api/contact { kind: 'message', message, replyTo }). Stored in Firestore (contactMessages) and read by the team with npm run inbox.
// When this browser has a Subzero login (auth.js, the same saved login as the app), the message carries it, so the team sees which account wrote.
// The server limits messages per IP and per account each day. No e-mail address of the team is published.
(() => {
  const $ = (id) => document.getElementById(id);
  const form = $('ct'), msg = $('ct-msg'), reply = $('ct-reply'), err = $('ct-err'), btn = form.querySelector('button');
  let ready = (async () => {
    try { const c = await fetch('/api/config').then((r) => r.json()); if (c.firebaseApiKey) SZAuth.init(c.firebaseApiKey); } catch { /* no login: the message is sent without one */ }
  })();
  const say = (t, ok) => { err.textContent = t; err.classList.toggle('is-ok', !!ok); };
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); say('');
    const message = msg.value.trim(), replyTo = reply.value.trim();
    if (!message) { msg.setAttribute('aria-invalid', 'true'); say('Write a message first.'); msg.focus(); return; }
    msg.removeAttribute('aria-invalid');
    btn.disabled = true;
    await ready;
    let token = '';
    try { token = await SZAuth.token(); } catch { token = ''; }
    const r = await fetch('/api/contact', { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify({ kind: 'message', message, replyTo }) }).catch(() => null);
    const d = r ? await r.json().catch(() => ({})) : {};
    btn.disabled = false;
    if (!r || !r.ok) { say(d.error || 'Could not send the message. Try again in a moment.'); return; }
    msg.value = ''; reply.value = '';
    say('Sent. The team has your message.', true);
  });
})();
