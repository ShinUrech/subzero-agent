// Moment "contact" (Dec 2026: the test has no accounts, so there is no login e-mail). Asked at the very end of the questions: after a cancellation
// (app.js afterCancel, after the final feedback), after the final feedback opened from the dashboard, or from the dashboard card "Stay in touch" for
// people who never cancel (the card goes once this moment is answered or skipped). One optional e-mail address and the box "You may e-mail me about
// Subzero later". The address goes to the account (POST /api/contact { kind: 'email', email, contactOk }), never into the event log; the event
// m_contact says only { given: true, contact_ok } or { skipped: true }. The sheet copy puts the address in `email` and the box in mvp_contact_ok.
(() => {
  const { h } = SZMoments;
  const EMAIL = /^[^\s@<>()]{1,64}@[^\s@<>()]{1,180}\.[^\s@<>()]{2,}$/;
  SZMoments.register('contact', { event: 'm_contact', run: () => new Promise((resolve) => {
    let ended = false, close = () => {};
    const input = h('input', { type: 'email', id: 'mc-email', autocomplete: 'email', maxlength: '254', autocapitalize: 'none', spellcheck: 'false', 'aria-describedby': 'mc-err' });
    const box = h('input', { type: 'checkbox', id: 'mc-ok' });
    const err = h('div', { class: 'mm-err', id: 'mc-err', role: 'alert' });
    const sendBtn = h('button', { type: 'submit' }, 'Send');
    const skipBtn = h('button', { type: 'button', class: 'ghost', onclick: () => end(true) }, 'Skip');
    const bad = (msg) => { err.textContent = msg; input.setAttribute('aria-invalid', 'true'); input.focus(); };
    input.addEventListener('input', () => { input.removeAttribute('aria-invalid'); err.textContent = ''; });
    const end = async (skip) => {
      if (ended) return;
      const email = input.value.trim();
      if (!skip) {
        if (!email) return bad('Type your e-mail address, or press Skip.');
        if (email.length > 254 || !EMAIL.test(email)) return bad('Enter a valid e-mail address.');
        sendBtn.disabled = skipBtn.disabled = true; err.textContent = '';
        const r = await SZMoments.api('/api/contact', 'POST', { kind: 'email', email, contactOk: box.checked });
        if (!r.ok) { sendBtn.disabled = skipBtn.disabled = false; err.textContent = (r.data && r.data.error) || 'Could not save it. Try again.'; return; }
      }
      ended = true;
      const props = skip ? { skipped: true } : { given: true, contact_ok: box.checked };
      await SZMoments.send('m_contact', props);
      close();
      resolve({ status: skip ? 'skipped' : 'answered', props });
    };
    const form = h('form', { class: 'mm', role: 'group', 'aria-labelledby': 'mc-title', novalidate: '', onsubmit: (e) => { e.preventDefault(); end(false); } },
      h('h2', { id: 'mc-title', tabindex: '-1' }, 'Stay in touch'),
      h('p', { class: 'mm-intro' }, 'Thank you for testing Subzero. If you like, leave your e-mail address: it is kept with your answers.'),
      h('div', { class: 'field' }, h('label', { for: 'mc-email' }, 'Your e-mail address'), input),
      h('div', { class: 'field' }, h('label', { class: 'check', for: 'mc-ok' }, box, h('span', {}, 'You may e-mail me about Subzero later.'))),
      h('p', { class: 'note' }, 'Optional.'),
      SZMoments.foot(err, h('div', { class: 'btns' }, sendBtn, skipBtn)));
    close = SZMoments.dialog(form, { onEsc: () => end(true) });
  }) });
})();
