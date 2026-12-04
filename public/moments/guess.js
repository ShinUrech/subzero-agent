// Moment "guess": BEFORE the statement is chosen, "how many subscriptions do you think you pay for, and how much per month?". The gap to what Subzero then
// finds is our evidence of value. Moved here from app.js; the question text is unchanged, the moment now comes before the file chooser (hook in app.js).
// Resolves { status: 'answered', props: { guess_count?, guess_chf? } } or { status: 'skipped' }. app.js compares an answered guess with the result (event guess_result).
// Both fields are optional; Continue with both empty is a skip. Bad input is explained and nothing is sent. A slow or failing network never holds the flow back.
(() => {
  const { h } = SZMoments;
  const SEND_WAIT_MS = 3000;   // the answer is sent before the dialog closes, but the user never waits longer than this
  const input = (id, label, ph, describedby) => h('input', { type: 'text', id, inputmode: 'decimal', placeholder: ph, autocomplete: 'off', maxlength: '9', 'aria-label': label, 'aria-describedby': describedby });
  // A whole number 0..200 ("3", not "3.5", "1e1" or "-1").
  const whole = (v) => {
    const t = v.trim();
    if (!t) return { empty: true };
    if (!/^\d{1,3}$/.test(t)) return { bad: 'Enter a whole number, for example 5.' };
    const n = Number(t);
    return n <= 200 ? { n } : { bad: 'Enter a whole number between 0 and 200.' };
  };
  // An amount 0..1000 CHF, comma or point, up to 2 decimals; spaces and apostrophes as thousands separators are allowed ("1'000").
  const chf = (v) => {
    const t = v.trim().replace(/[\s'’]/g, '').replace(',', '.');
    if (!t) return { empty: true };
    if (!/^\d{1,4}(\.\d{1,2})?$/.test(t)) return { bad: 'Enter an amount in CHF, for example 60.' };
    const n = Number(t);
    return n <= 1000 ? { n } : { bad: 'Enter an amount between 0 and 1000 CHF.' };
  };

  SZMoments.register('guess', {
    event: 'guess',
    run: () => new Promise((resolve) => {
      const err = h('div', { class: 'err', id: 'g-err', role: 'alert' });
      const count = input('g-count', 'Number of subscriptions you think you pay for', 'How many', 'g-err'), total = input('g-total', 'Monthly total in CHF you think you pay', 'CHF / month', 'g-err');
      const next = h('button', { type: 'button', onclick: () => send() }, 'Continue'), skip = h('button', { type: 'button', class: 'ghost', onclick: () => go('skipped', { skipped: true }) }, 'Skip');
      let close = () => {}, ended = false;
      const go = async (status, props) => {
        if (ended) return;
        ended = true; next.disabled = skip.disabled = true;
        // Sent before the dialog closes (so the guess always comes before the result), but never waited for longer than SEND_WAIT_MS; a failed send is still remembered here.
        await Promise.race([SZMoments.send('guess', props), new Promise((r) => setTimeout(r, SEND_WAIT_MS))]);
        close(); resolve({ status, props });
      };
      const send = () => {
        if (ended) return;
        const n = whole(count.value), t = chf(total.value);
        count.removeAttribute('aria-invalid'); total.removeAttribute('aria-invalid');
        const bad = n.bad ? [count, n.bad] : t.bad ? [total, t.bad] : null;
        if (bad) { bad[0].setAttribute('aria-invalid', 'true'); err.textContent = bad[1]; bad[0].focus(); return; }
        const props = {};
        if (n.n != null) props.guess_count = n.n;
        if (t.n != null) props.guess_chf = t.n;
        return Object.keys(props).length ? go('answered', props) : go('skipped', { skipped: true });
      };
      for (const el of [count, total]) {
        el.addEventListener('input', () => { err.textContent = ''; el.removeAttribute('aria-invalid'); });
        el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } });
      }
      close = SZMoments.dialog(h('div', { class: 'mm-guess' },
        h('h2', {}, 'One guess before your results'),
        h('p', {}, 'No right answer, a quick guess is perfect. We show you what we found right after.'),
        h('div', { class: 'qrow' }, h('label', { for: 'g-count' }, 'How many subscriptions do you think you pay for?'), count),
        h('div', { class: 'qrow' }, h('label', { for: 'g-total' }, 'About how much per month in total? (optional)'), total),
        err,
        h('div', { class: 'btns' }, next, skip)),
      { onEsc: () => go('skipped', { skipped: true }) });
    }),
  });
})();
