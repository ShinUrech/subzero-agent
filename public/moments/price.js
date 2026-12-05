// Moment "price": questions about plans, ads and price, asked only AFTER the upgrade / ad offer is decided (docs/MOMENTS.md, section 6).
// Hook in app.js: SZMoments.run('price', { decision, paid }) with decision 'paid' (back from a paid test checkout, confirmed by Stripe), 'paid_pending' (back
// from a completed checkout that Stripe has not confirmed yet), 'checkout_cancelled' (left the checkout), 'checkout_unavailable' (clicked the offer but the
// checkout could not open) or 'ad_continue' (saw the offer in an ad and went on without it). paid is true only for 'paid'. Asked once per account, whichever comes first.
// Order: plan_choice, ads_ok, ad_format, premium_features, and LAST price_bargain, price_too_much (so the question about price never anchors the others).
// plan_choice shows the account's own price (ctx.me.priceChf). Same wording in all three price groups: only that number differs.
// Event m_price: { plan_choice?, ads_ok?, ad_format?, premium_features?, price_bargain?, price_too_much?, decision, paid } or { skipped: true, decision, paid }.
(() => {
  const { h } = SZMoments;
  const ORDER = ['plan_choice', 'ads_ok', 'ad_format', 'premium_features', 'price_bargain', 'price_too_much'];
  const PRICE_AT = 4;                       // index in ORDER of the first of the two price questions
  const TITLES = { paid: 'Thank you, ads are off', paid_pending: 'Thank you', checkout_cancelled: 'No problem', checkout_unavailable: 'About the ad-free plan', ad_continue: 'About the free version' };
  const INTROS = {
    paid: 'This was a test payment, nothing was charged.',
    paid_pending: 'This was a test payment, nothing was charged. It is still being confirmed: reload the page in a minute to have the ads off.',
    checkout_cancelled: 'Nothing was charged.',
    checkout_unavailable: 'The checkout did not open, so nothing was charged. A few quick questions about plans and ads.',
    ad_continue: 'A few quick questions about plans and ads.',
  };
  const DECISIONS = Object.keys(TITLES);
  const own = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v.toFixed(2) : null);

  // The plan_choice option in study-questions.json says "a monthly subscription" (the stand-alone pilot and /survey ask for the price separately); here the
  // option names this account's group price (an older wording said "CHF 2.90": replaced too). The option id stays premium_290.
  function planFor(q, priceChf) {
    const p = own(priceChf);
    if (!q || !p) return q;
    const named = (l) => (/CHF\s*\d+(?:[.,]\d+)?/.test(l) ? l.replace(/CHF\s*\d+(?:[.,]\d+)?/, 'CHF ' + p) : l.replace(/a monthly subscription/i, 'CHF ' + p + ' a month'));
    return { ...q, options: q.options.map(([v, l]) => [v, v === 'premium_290' ? named(l) : l]) };
  }

  const run = async (ctx) => {
    const decision = DECISIONS.includes(ctx.decision) ? ctx.decision : (ctx.paid ? 'paid' : 'ad_continue');
    const paid = decision === 'paid';
    const qs = await SZMoments.questions();
    const list = qs && ORDER.map((id) => qs.byId[id]).filter(Boolean);
    if (!list || list.length < ORDER.length) return { status: 'unavailable' };
    const items = list.map((q) => (q.id === 'plan_choice' ? planFor(q, ctx.me && ctx.me.priceChf) : q));

    return new Promise((resolve) => {
      const answers = {}, bad = new Set();
      let ended = false, close = () => {};
      const err = h('div', { class: 'mm-err', role: 'alert' });
      const sendBtn = h('button', { type: 'submit' }, 'Send');
      const skipBtn = h('button', { type: 'button', class: 'ghost', onclick: () => end('skipped') }, 'Skip');
      const end = async (status) => {
        if (ended) return;
        ended = true; sendBtn.disabled = skipBtn.disabled = true;
        let props = status === 'answered' ? SZMoments.propsOf(answers) : {};
        if (status === 'answered' && !Object.keys(props).length) status = 'skipped';      // Send with nothing filled in is a skip
        if (status === 'skipped') props = { skipped: true };
        props = { ...props, decision, paid };
        await SZMoments.send('m_price', props);
        SZMoments.markDone('price');
        close();
        resolve({ status, props });
      };
      const field = (q) => SZMoments.field(q, answers, qs.likert, (k, on) => { if (on) bad.add(k); else bad.delete(k); });
      // Steps (presentation only, same order as ORDER): plan, ads and ad format | premium features, then last the two price questions.
      const mine = items.map(field), st = SZMoments.steps([mine.slice(0, 3), [mine[3], h('div', { class: 'mm-price-last' }, h('h3', {}, 'Last, about the price'), mine.slice(PRICE_AT))]], sendBtn, 'Send');
      const node = h('form', { class: 'mm mm-price' + (st.many ? ' mm-stepped' : ''), role: 'group', 'aria-labelledby': 'mm-price-title', novalidate: '', onsubmit: (e) => {
        e.preventDefault();
        if (bad.size) { err.textContent = 'Fix the answer with the error message, or clear it.'; SZMoments.focusBad(node, bad); return; }
        if (!st.last()) { err.textContent = ''; st.next(); return; }
        const a = answers.price_bargain, b = answers.price_too_much;
        if (a != null && b != null && a > b) { err.textContent = 'The bargain price should not be higher than the too-expensive price.'; return; }
        err.textContent = ''; end('answered');
      } },
        h('h2', { id: 'mm-price-title', tabindex: '-1' }, TITLES[decision]), h('p', { class: 'mm-intro' }, INTROS[decision]),
        st.head, st.body,
        h('p', { class: 'note' }, 'Every question is optional.'),
        SZMoments.foot(err, h('div', { class: 'btns' }, sendBtn, skipBtn)));
      close = SZMoments.dialog(node, { wide: true, onEsc: () => end('skipped') });
    });
  };

  SZMoments.register('price', { event: 'm_price', run });
})();
