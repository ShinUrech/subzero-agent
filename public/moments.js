// The feedback moments (docs/MOMENTS.md): a small kit that asks optional, skippable questions at the right moment and remembers the answer per account.
//   app.js:            SZMoments.init({ api, track, show, close, lock, wide, me })   once;   SZMoments.session(response)   after every /api/session;
//                      SZMoments.run('guess', ctx) / SZMoments.mount('privacy', host, ctx)   at the hooks;   SZMoments.rendered(ctx)   after every render.
//   public/moments/X.js: SZMoments.register('x', { event: 'm_x', title, questions: [ids from study-questions.json], ... })   (or a custom run(ctx, host)).
// run() and mount() always settle, with { status, props? }: 'answered' | 'skipped' | 'done' (asked before) | 'unavailable' (nothing registered, no questions,
// questions failed to load, an error) | 'dismissed' (inline only: the host left the page without an answer).
// REMEMBERING: the server derives the finished moments from the account's own events and returns them as `done` in the session response, so it survives
// devices. A local mirror in localStorage ("sz-<moment>-<email>", or the id of a guest) covers a send that failed. Nothing is stored for a moment that is only dismissed.
(() => {
  const h = (tag, props = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) { if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v !== false && v != null) e.setAttribute(k, v); }
    for (const c of kids.flat()) { if (c === false || c == null || c === true) continue; e.append(c instanceof Node ? c : document.createTextNode(String(c))); }
    return e;
  };
  // Which event types mean "answered or skipped". Same table as src/experiment/moments.ts (tests/moments-contract.test.ts keeps them equal).
  const DONE_EVENT = { signup: ['m_signup'], guess: ['guess'], privacy: ['m_privacy'], results: ['m_results'], habits: ['habits'], cancel: ['m_cancel'], sample: ['m_sample'], price: ['m_price', 'survey'], final: ['m_final'] };
  const NONE = /^(none|nothing)$/;
  // A chip must not break at the hyphen of "Employed part-time": a non-breaking hyphen (U+2011) between letters. Display only; the option id (the stored value) is untouched.
  const noBreak = (t) => String(t).replace(/(?<=\p{L})-(?=\p{L})/gu, '\u2011');
  // Free text is stored with the account's answers (and shown on the admin page), so every text box says what not to write.
  const FREE_TEXT_HINT = 'Please do not write names, e-mail addresses, phone or account numbers. Your answer is stored with your account.';
  let env = { api: async () => ({ ok: false, status: 0, data: {} }), track() {}, show() {}, close() {}, lock() {}, wide() {}, me: () => null };
  const flushers = new WeakMap();   // inline host -> send what is filled in now (see flush)
  let done = new Set(), sess = {}, registry = {}, listeners = [], chain = Promise.resolve(), modalToken = null, seq = 0, qsPromise = null;

  // ---- remembering ----
  const mirror = (id) => { const m = env.me() || {}; return 'sz-' + id + '-' + (m.email || m.id || ''); };   // a guest (/testing) has no e-mail: its id
  const local = (id) => { try { return localStorage.getItem(mirror(id)) === '1'; } catch { return false; } };
  const isDone = (id) => done.has(id) || local(id);
  const markDone = (id) => { done.add(id); try { localStorage.setItem(mirror(id), '1'); } catch { /* blocked storage: remembered for this page only */ } };

  // ---- the questions, fetched once ----
  function questions() {
    if (!qsPromise) {
      const load = fetch('/study-questions.json').then((r) => r.json()).then((j) => ({ likert: j.likert, byId: Object.fromEntries(j.sections.flatMap((s) => s.questions).concat((j.product && j.product.questions) || []).map((q) => [q.id, q])) }));   // product: questions only the moments ask
      const stalled = new Promise((r) => setTimeout(() => r(null), 10_000));       // a stalled request must not hold a moment forever
      qsPromise = Promise.race([load, stalled]).catch(() => null).then((v) => { if (!v) qsPromise = null; return v; });
    }
    return qsPromise;
  }
  const send = async (type, props) => { try { return (await env.api('/api/event', 'POST', { type, props: props || {} })).ok; } catch { return false; } };

  // ---- one question -> a native form control (radios, checkboxes, a number or text box); answers[q.id] is read and written ----
  function field(q, answers, likert, onBad) {
    const set = (v) => { if (v === undefined || v === '' || (Array.isArray(v) && !v.length)) delete answers[q.id]; else answers[q.id] = v; };
    const name = 'mm-' + q.id, tid = 'mm-q-' + q.id;
    const legend = h('legend', { id: tid }, q.text);
    if (q.type === 'single' || q.type === 'multi') {
      const multi = q.type === 'multi', boxes = [];
      const opts = q.options.map(([v, l]) => {
        const i = h('input', { type: multi ? 'checkbox' : 'radio', name, value: v });
        i.addEventListener('click', () => {
          if (multi) {
            let c = (answers[q.id] || []).filter((x) => x !== v);
            if (i.checked) { c = NONE.test(v) ? [v] : c.filter((x) => !NONE.test(x)).concat(v); if (q.max && c.length > q.max) c = c.slice(c.length - q.max); }
            set(c); boxes.forEach((b) => { b.checked = c.includes(b.value); });
          } else if (answers[q.id] === v) { i.checked = false; set(undefined); } else set(v);   // a second click on the chosen one clears it
        });
        boxes.push(i);
        return h('label', { class: 'mm-opt' }, i, h('span', {}, noBreak(l)));   // display text only: the stored value is v
      });
      return h('fieldset', { class: 'mm-q', 'data-q': q.id }, legend, h('div', { class: 'mm-opts' + (opts.length > 6 ? ' mm-grid' : '') }, opts));   // more than 6 choices: a 2-column grid (moments.css)
    }
    // likert and scale: 1..5 with a word per point (scale brings its own words); seq: the Single Ease Question, 1..7, words at the ends only; nps: 0..10
    if (q.type === 'likert' || q.type === 'scale' || q.type === 'seq' || q.type === 'nps') {
      const nps = q.type === 'nps', seq = q.type === 'seq', bare = nps || seq, from = nps ? 0 : 1, to = nps ? 10 : seq ? 7 : 5, words = seq ? [] : q.labels || likert || [];
      const pts = Array.from({ length: to - from + 1 }, (_, k) => {
        const v = from + k, i = h('input', { type: 'radio', name, value: String(v), 'aria-label': v + (!bare && words[k] ? ', ' + words[k] : seq ? (v === 1 ? ', very difficult' : v === 7 ? ', very easy' : '') : '') });
        i.addEventListener('click', () => { if (answers[q.id] === v) { i.checked = false; set(undefined); } else set(v); });
        return h('label', { class: 'mm-pt' }, i, h('span', {}, h('b', {}, String(v)), !bare && words[k] ? h('small', {}, words[k]) : false));
      });
      const ends = nps ? ['Not at all likely', 'Extremely likely'] : seq ? ['Very difficult', 'Very easy'] : [words[0], words[words.length - 1]];
      return h('fieldset', { class: 'mm-q', 'data-q': q.id }, legend, h('div', { class: 'mm-scale' + (nps ? ' nps' : seq ? ' seq' : '') }, pts), ends[0] ? h('div', { class: 'mm-ends' }, h('span', {}, ends[0]), h('span', {}, ends[1])) : false);
    }
    if (q.type === 'number') {
      const eid = 'mm-e-' + q.id, err = h('small', { class: 'mm-qerr', role: 'alert', id: eid }), lo = q.min ?? 0, hi = q.max ?? 1e6;
      const inp = h('input', { type: 'text', inputmode: 'decimal', maxlength: '7', autocomplete: 'off', 'aria-labelledby': tid, 'aria-describedby': eid, class: 'mm-num' });
      const flag = (bad, msg) => { err.textContent = msg; if (bad) inp.setAttribute('aria-invalid', 'true'); else inp.removeAttribute('aria-invalid'); onBad(q.id, bad); };   // aria-invalid + a red border (moments.css) + the message tied by aria-describedby
      inp.addEventListener('input', () => {
        const t = inp.value.trim().replace(',', '.'), n = Number(t);
        if (!t) { flag(false, ''); return set(undefined); }
        if (!/^\d*\.?\d+$/.test(t) || !Number.isFinite(n) || n < lo || n > hi) { flag(true, 'Enter a number from ' + lo + ' to ' + hi + '.'); return set(undefined); }
        flag(false, ''); set(Math.round(n * 100) / 100);
      });
      return h('div', { class: 'mm-q', 'data-q': q.id }, h('label', { id: tid, for: 'mm-n-' + q.id, class: 'mm-label' }, q.text), h('div', { class: 'mm-numrow' }, Object.assign(inp, { id: 'mm-n-' + q.id }), q.unit ? h('span', {}, q.unit) : false), err);
    }
    if (q.type === 'text') {
      const inp = h('textarea', { rows: '2', maxlength: String(q.max || 200), autocomplete: 'off', id: 'mm-t-' + q.id, class: 'mm-text', 'aria-describedby': 'mm-h-' + q.id });
      inp.addEventListener('input', () => set(inp.value.trim()));
      return h('div', { class: 'mm-q', 'data-q': q.id }, h('label', { for: 'mm-t-' + q.id, class: 'mm-label' }, q.text), inp, h('p', { class: 'mm-hint', id: 'mm-h-' + q.id }, FREE_TEXT_HINT));
    }
    // check
    const c = h('input', { type: 'checkbox', id: 'mm-c-' + q.id });
    c.addEventListener('change', () => set(c.checked ? true : undefined));
    return h('div', { class: 'mm-q', 'data-q': q.id }, h('label', { class: 'mm-check', for: 'mm-c-' + q.id }, c, h('span', {}, q.text)));
  }
  /** The bottom bar of a form: the error message and the buttons together. It sticks to the foot of the dialog (moments.css), so a message such as "Please answer at least one question"
   *  is always on screen next to the button that was pressed, never under the bar at the end of the scrolling content. */
  const foot = (err, btns) => h('div', { class: 'mm-foot' }, err, btns);
  /** Answers -> event props: numbers as they are, one choice as its option id, several as ids joined by ", ", a ticked box as true. */
  const propsOf = (answers) => Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : v]));

  /** Moves focus to the first field of `node` whose id is in `bad` (a Set of question ids): a screen reader hears its message, a keyboard user lands on it. */
  const focusBad = (node, bad) => { const el = bad.size && node.querySelector('[data-q="' + [...bad][0] + '"] input'); if (el) { const pane = el.closest('.mm-step'); if (pane) pane.dispatchEvent(new CustomEvent('mm-show')); el.focus(); } };

  /** The controls of `root` a keyboard can reach now: not disabled, not in a hidden step (inert / visibility), laid out. */
  const focusable = (root) => [...root.querySelectorAll('input,textarea,button,a[href]')].filter((e) => !e.disabled && !e.closest('[inert]') && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden');

  /** STEPS: a pure presentation grouping of questions that already exist. `groups` is an array of arrays of nodes (3-4 questions each); only one group shows at a time,
   *  all stay in the DOM (answers live in the caller's `answers` object and in the inputs, so Back and Next lose nothing, and the one answer per question rules are unchanged).
   *  The primary button (`sendBtn`, a submit button) says "Next" until the last step, then `sendLabel`; the caller's submit handler calls next() while !last().
   *  Returns { head, body, many, last(), next(), show(k) }: put head (Back, "1 of N", thin progress; false for a single step) and body into the form. */
  function steps(groups, sendBtn, sendLabel) {
    const n = groups.length, many = n > 1;
    const panes = groups.map((g, k) => h('div', { class: 'mm-step' + (k ? '' : ' on'), role: many ? 'group' : false, 'aria-label': many ? 'Step ' + (k + 1) + ' of ' + n : false, tabindex: many ? '-1' : false }, g));
    const body = h('div', { class: 'mm-steps' }, panes);
    if (!many) return { head: false, body, many, last: () => true, next() {}, show() {} };
    let at = 0;
    const no = h('span', { class: 'mm-stepno', role: 'status' }), fill = h('i'), back = h('button', { type: 'button', class: 'mm-back', onclick: () => go(at - 1) }, 'Back');
    const head = h('div', { class: 'mm-stephead' }, h('div', { class: 'mm-steprow' }, back, no), h('div', { class: 'mm-bar', 'aria-hidden': 'true' }, fill));
    const go = (k, focus = true) => {
      const was = at; at = Math.max(0, Math.min(n - 1, k));
      panes.forEach((p, i) => { p.toggleAttribute('inert', i !== at); p.classList.toggle('on', i === at); });
      no.textContent = (at + 1) + ' of ' + n; fill.style.transform = 'scaleX(' + (at + 1) / n + ')';
      back.hidden = at === 0; sendBtn.textContent = at === n - 1 ? sendLabel : 'Next';
      if (at === was) return;
      const p = panes[at]; p.classList.remove('mm-fwd', 'mm-rev'); void p.offsetWidth; p.classList.add(at > was ? 'mm-fwd' : 'mm-rev');
      const m = body.closest('.modal'); if (m) m.scrollTop = 0;
      if (focus) p.focus({ preventScroll: true });   // the step is a labelled group ("Step 2 of 3"): a screen reader reads it, Tab goes to its first control
    };
    panes.forEach((p, k) => { p.addEventListener('mm-show', () => go(k)); p.addEventListener('animationend', () => p.classList.remove('mm-fwd', 'mm-rev')); });
    go(0, false);
    return { head, body, many, last: () => at === n - 1, next: () => go(at + 1), show: (k) => go(k) };
  }

  /** Shows `node` in the app's dialog, locked (a click outside does not close it). Escape calls opts.onEsc if given. Returns close(); wide = the wide dialog. */
  function dialog(node, opts = {}) {
    const token = {}, onKey = (e) => { if (e.key === 'Escape' && opts.onEsc) { e.preventDefault(); opts.onEsc(); } };
    modalToken = token; env.lock(true); env.show(node); env.wide(!!opts.wide);
    document.addEventListener('keydown', onKey);
    const first = focusable(node)[0]; if (first) first.focus();
    return () => { document.removeEventListener('keydown', onKey); if (modalToken === token) { modalToken = null; env.lock(false); env.close(); } };
  }

  // ---- the generic skippable form: a modal (host omitted) or an inline strip (host given) for the ids in def.questions ----
  async function ask(id, def, ctx, host) {
    const qs = await questions();
    const list = qs && (def.questions || []).map((x) => qs.byId[x]).filter(Boolean);
    if (!list || !list.length) return { status: 'unavailable' };
    return new Promise((resolve) => {
      const answers = {}, bad = new Set(), n = ++seq, tid = 'mm-title-' + n, inline = !!host, recordSkip = def.recordSkip !== false, forced = !!ctx.forced;
      const err = h('div', { class: 'mm-err', role: 'alert' });
      // ctx.forced (a mandatory screen): no Skip, Escape does nothing, and a Log out button instead, so leaving is always possible.
      const sendBtn = h('button', { type: 'submit' }, def.send || 'Send');
      let st = null;   // the steps (def.steps: arrays of question ids), when this moment has them
      const skipBtn = forced ? h('button', { type: 'button', class: 'ghost', onclick: () => { ended = true; sendBtn.disabled = true; closeDialog(); if (ctx.logout) ctx.logout(); resolve({ status: 'dismissed' }); } }, 'Log out')
        : h('button', { type: 'button', class: 'ghost', onclick: () => end('skipped') }, def.skip || 'Skip');
      const extra = () => (def.extra ? def.extra(ctx) || {} : {});
      let ended = false, closeDialog = () => {};
      const end = async (status) => {
        if (ended) return;
        ended = true; sendBtn.disabled = skipBtn.disabled = true;
        let props = status === 'answered' ? propsOf(answers) : {};
        if (status === 'answered' && !Object.keys(props).length) status = 'skipped';       // Send with nothing filled in is a skip
        if (status === 'skipped') props = { skipped: true };
        props = { ...props, ...extra() };
        if (status === 'answered' || recordSkip) {
          if (def.event) await send(def.event, props);
          if (def.remember !== false) markDone(id);
        }
        if (inline) {   // the thanks takes focus (the button that had it is gone), so a screen reader reads it and a keyboard user keeps their place
          flushers.delete(host);
          const thanks = h('p', { class: 'mm-thanks', role: 'status', tabindex: '-1' }, def.thanks || 'Thank you.');
          host.replaceChildren(thanks); thanks.focus();
        }
        else closeDialog();
        resolve({ status, props });
      };
      const fields = list.map((q) => field(q, answers, qs.likert, (k, on) => { if (on) bad.add(k); else bad.delete(k); }));
      if (def.steps && !inline) {
        const at = Object.fromEntries(list.map((q, i) => [q.id, fields[i]])), seen = new Set();
        const groups = def.steps.map((ids) => ids.map((x) => { seen.add(x); return at[x]; }).filter(Boolean)).filter((g) => g.length);
        const rest = list.filter((q) => !seen.has(q.id)).map((q) => at[q.id]); if (rest.length) (groups[groups.length - 1] || groups[groups.push([]) - 1]).push(...rest);
        st = steps(groups, sendBtn, def.send || 'Send');
      }
      const node = h('form', { class: 'mm' + (inline ? ' mm-strip' : '') + (st && st.many ? ' mm-stepped' : ''), role: 'group', 'aria-labelledby': tid, novalidate: '', onsubmit: (e) => {
        e.preventDefault();
        if (bad.size) { err.textContent = 'Fix the answer with the error message, or clear it.'; focusBad(node, bad); return; }
        if (st && !st.last()) { err.textContent = ''; st.next(); return; }
        end('answered');
      } },
        h(inline ? 'h3' : 'h2', { id: tid, tabindex: '-1' }, def.title || ''), def.intro ? h('p', { class: 'mm-intro' }, def.intro) : false,
        st ? [st.head, st.body] : fields,
        h('p', { class: 'note' }, def.note || 'Every question is optional.'),
        // def.buttons === false (inline only): no Send / Skip of its own; the screen's own button sends what was ticked (flush), like any other form
        inline && def.buttons === false ? err : foot(err, h('div', { class: 'btns' }, sendBtn, skipBtn)));
      if (inline) { flushers.set(host, () => { if (!ended && Object.keys(answers).length && !bad.size) end('answered'); }); host.replaceChildren(node); return; }
      closeDialog = dialog(node, { wide: def.wide !== false && list.length > 3, onEsc: forced ? null : () => end('skipped') });
    });
  }

  // ---- running a moment: queued (one dialog at a time), never throws, never hangs on its own ----
  const ready = (def) => !!def && (typeof def.run === 'function' || (def.questions && def.questions.length > 0));
  async function exec(id, ctx, host) {
    const def = registry[id];
    try {
      if (!ready(def)) return { status: 'unavailable' };
      if (!ctx.force && isDone(id)) return { status: 'done' };
      const c = { ...ctx, id, me: env.me(), variant: sess.variant || 'review', session: sess };
      const out = typeof def.run === 'function' ? await def.run(c, host) : await ask(id, def, c, host);
      if (!out || !out.status) return { status: 'unavailable' };
      if ((out.status === 'answered' || (out.status === 'skipped' && def.recordSkip !== false)) && def.remember !== false) markDone(id);
      return out;
    } catch (e) {
      if (modalToken) { modalToken = null; env.lock(false); env.close(); }
      return { status: 'unavailable', error: String(e && e.message || e) };
    }
  }
  /** Asks a moment in a dialog. ctx is free-form (given to the moment); ctx.force asks again even if done. Resolves when answered, skipped, done or unavailable. */
  function run(id, ctx = {}) { const job = chain.then(() => exec(id, ctx, null)); chain = job; return job; }
  /** Asks a moment inline in `host` (an element). Resolves like run(), or 'dismissed' when the host is removed or hidden before an answer. */
  function mount(id, host, ctx = {}) {
    let seen = false, obs = null;
    const alive = () => host.isConnected && !host.closest('[hidden]');
    const gone = new Promise((resolve) => {
      obs = new MutationObserver(() => { if (alive()) seen = true; else if (seen) resolve({ status: 'dismissed' }); });
      obs.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
    });
    return Promise.race([exec(id, ctx, host), gone]).finally(() => obs.disconnect());
  }

  window.SZMoments = {
    DONE_EVENT, h, questions, field, propsOf, send, ask, dialog, focusBad, focusable, steps, foot, isDone, markDone,
    /** An inline strip (mount) that has answers filled in but not sent: send them now. Call it before leaving the screen the strip sits on. Nothing filled in = nothing recorded. */
    flush(host) { const f = flushers.get(host); if (f) f(); },
    /** The app's api(path, method, body) -> { ok, status, data }. */
    api: (...a) => env.api(...a),
    /** Called once by app.js with the app's own helpers: api(path, method, body), track(type, props), show(...nodes), close(), lock(bool), wide(bool), me() -> { email, ... } | null. */
    init(e) { env = { ...env, ...e }; },
    /** Called with every /api/session answer: { variant, done, finalAt, finalRequired, finalForceFrom, ... }. */
    session(data) { sess = data || {}; done = new Set(Array.isArray(sess.done) ? sess.done : []); if (typeof sess.finalAt === 'number') done.add('final'); },
    reset() { sess = {}; done = new Set(); },
    register(id, def) { registry[id] = def; },
    ready: (id) => ready(registry[id]),
    run, mount,
    variant: () => sess.variant || 'review',
    /** The final feedback is mandatory now and not answered yet. */
    finalRequired: () => !!sess.finalRequired && !isDone('final'),
    /** Moments that draw into the page itself (a card, an entry link) subscribe here; app.js calls rendered(ctx) after every render with { stage, subs, me, currency, money, monthly }. */
    onRender(fn) { listeners.push(fn); },
    rendered(ctx) { for (const fn of listeners) { try { fn(ctx); } catch { /* one broken card must not break the page */ } } },
  };
})();
