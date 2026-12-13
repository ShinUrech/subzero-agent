/* Renewal reminders on the page (docs/HOSTED.md). Loaded before app.js; needs renewals.js (the one date rule).
   window.SZRemind:
   - init({ api, track, me, on, change, openAcct }): `on()` is whether the server can send e-mail (GET /api/config: emailReminders); `change()` redraws the list.
   - panel(subs): the "Renewals" list for the subscription list (everyone, guests too): "Renews in N days", soonest first, the ones inside the chosen lead time marked
     "Soon", and a calendar file (.ics) made on this device. false when there is nothing to show.
   - acctItems(): the block in the account sheet: the e-mail toggle and the lead time (1, 3 or 7 days). The same for every price group and plan.
   - lead(): the chosen lead time in days. Accounts keep it on the server (users/{uid}.reminders); a guest, or an account while e-mail is not switched on, in this browser. */
(() => {
  const el = (tag, props = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) { if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v === true) e.setAttribute(k, ''); else if (v !== false && v != null) e.setAttribute(k, v); }
    for (const c of kids.flat()) { if (c === false || c == null) continue; e.append(c instanceof Node ? c : document.createTextNode(String(c))); }
    return e;
  };
  const LEADS = [1, 3, 7], KEY = 'sz-remind-days';
  let ctx = { api: async () => ({ ok: false, data: {} }), track: () => {}, me: () => null, on: () => false, change: () => {}, openAcct: () => {} };
  const init = (c) => { ctx = { ...ctx, ...c }; };
  const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const when = (n) => (n === 0 ? 'Renews today' : n === 1 ? 'Renews tomorrow' : 'Renews in ' + n + ' days');
  const nice = (iso) => new Date(iso + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  const isAccount = () => { const m = ctx.me(); return !!(m && !m.guest); };
  const serverLead = () => isAccount() && ctx.on() && ctx.me().reminders;
  const lead = () => {
    const s = serverLead(); if (s && LEADS.includes(s.daysBefore)) return s.daysBefore;
    let v = 3; try { v = Number(localStorage.getItem(KEY)) || 3; } catch { /* storage blocked: 3 */ }
    return LEADS.includes(v) ? v : 3;
  };
  /** Saves the lead time: in this browser, and on the account when e-mail is on. Returns whether the account could be updated. */
  async function setLead(n) {
    try { localStorage.setItem(KEY, String(n)); } catch { /* storage blocked */ }
    if (!serverLead()) return true;
    const r = await ctx.api('/api/subs?reminders=prefs', 'PUT', { daysBefore: n });
    if (r.ok) ctx.me().reminders = r.data.reminders;
    return r.ok;
  }
  const leadSelect = (id, onDone) => {
    const sel = el('select', { id, onchange: async (e) => { sel.disabled = true; await setLead(Number(e.target.value)); sel.disabled = false; onDone(); } },
      LEADS.map((n) => el('option', { value: n, selected: n === lead() }, n + (n === 1 ? ' day' : ' days'))));
    return sel;
  };

  function download(name, text) {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/calendar;charset=utf-8' }));
    const a = el('a', { href: url, download: name, hidden: true }); document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  function panel(subs) {
    const R = window.SZRenewals;
    const live = subs.filter((s) => !s.cancelled);
    if (!R || !live.length) return false;
    const t = today(), list = R.upcoming(live, t), n = lead(), undated = live.length - list.length;
    const save = () => {
      const f = R.ics(live, t, n, Date.now());
      if (!f.count) return;
      download('subzero-renewals.ics', f.text);
      ctx.track('ics_download', { subs: list.length });
    };
    return el('section', { class: 'remind', 'aria-labelledby': 'remind-h' },
      el('h3', { id: 'remind-h' }, 'Renewals'),
      list.length ? el('ul', { class: 'remind-list' }, list.map((x) => el('li', { class: x.days <= n ? 'soon' : '' },
        el('span', { class: 'remind-name' }, x.sub.name, x.days <= n ? ' ' : false, x.days <= n ? el('b', { class: 'remind-tag' }, 'Soon') : false),
        el('span', { class: 'remind-when' }, when(x.days) + ' · ' + nice(x.date)),
        el('span', { class: 'remind-amt' }, (x.sub.currency || 'CHF') + ' ' + Number(x.sub.amount).toFixed(2)))))
        : el('p', { class: 'note' }, 'No renewal dates yet. Subzero works a renewal out from the date of a subscription\'s last charge, which comes from a bank statement.'),
      list.length ? el('p', { class: 'note' }, 'Worked out from each last charge and its cycle, so check your bank statement. ' + (undated ? undated + (undated === 1 ? ' subscription has' : ' subscriptions have') + ' no usable charge date and is not listed. ' : '')) : false,
      el('div', { class: 'remind-bar' },
        el('label', { class: 'remind-lead', for: 'remind-lead' }, 'Mark renewals within ', leadSelect('remind-lead', () => ctx.change())),
        list.length ? el('button', { type: 'button', class: 'ghost', onclick: save }, 'Download calendar file (.ics)') : false,
        el('button', { type: 'button', class: 'ghost', onclick: () => ctx.openAcct() }, 'E-mail reminders')));
  }

  /** The account sheet's block. Says honestly what is possible: no e-mail address for a guest, nothing sent until the site has its keys, a confirmed address first. */
  function acctItems() {
    const m = ctx.me(); if (!m) return false;
    const head = el('h3', {}, 'Renewal reminders');
    if (m.guest) return el('div', { class: 'remind-acct', id: 'remind-acct' }, head, el('p', { class: 'acct-note', id: 'remind-guest' }, 'You are testing without an account, so there is no e-mail address to send reminders to. The Renewals list and the calendar file on your subscription list still work.'));
    if (!ctx.on()) return el('div', { class: 'remind-acct', id: 'remind-acct' }, head, el('p', { class: 'acct-note', id: 'remind-off' }, 'E-mail reminders are not switched on yet; the in-app list and calendar file still work.'));
    const status = el('p', { class: 'acct-note', id: 'remind-status', role: 'status' });
    const verified = m.emailVerified !== false;
    const box = el('input', { type: 'checkbox', id: 'remind-on', checked: !!(m.reminders && m.reminders.enabled), disabled: !verified });
    const sel = leadSelect('remind-days', () => { status.textContent = 'Saved.'; ctx.change(); });
    box.addEventListener('change', async () => {
      const want = box.checked; box.disabled = true; status.textContent = '';
      const r = await ctx.api('/api/subs?reminders=prefs', 'PUT', { enabled: want, daysBefore: lead() });
      box.disabled = false;
      if (!r.ok) { box.checked = !want; status.textContent = r.data.code === 'unverified' ? 'Confirm your e-mail address first.' : r.status === 503 ? 'E-mail reminders are not switched on yet.' : 'Could not save. Try again in a moment.'; return; }
      m.reminders = r.data.reminders;
      ctx.track(want ? 'reminders_on' : 'reminders_off', { days_before: m.reminders.daysBefore });
      status.textContent = want ? 'On. You get one e-mail per renewal, ' + m.reminders.daysBefore + (m.reminders.daysBefore === 1 ? ' day' : ' days') + ' ahead at the latest.' : 'Off. No more renewal e-mails.';
      ctx.change();
    });
    return el('div', { class: 'remind-acct', id: 'remind-acct' }, head,
      el('label', { class: 'remind-check' }, box, ' E-mail me before a subscription renews'),
      el('label', { class: 'remind-lead', for: 'remind-days' }, 'How many days before ', sel),
      verified ? false : el('p', { class: 'acct-note', id: 'remind-unverified' }, 'Confirm your e-mail address first (see above). Reminders go only to a confirmed address.'),
      el('p', { class: 'acct-note' }, 'Free. Off until you turn it on. Sent to ' + m.email + ' through Resend; every e-mail has a link that turns it off.'),
      status);
  }

  window.SZRemind = { init, panel, acctItems, lead };
})();
