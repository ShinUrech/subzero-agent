/* When does a subscription renew next? One small module for the page (insights.js, reminders.js) and the server (src/reminders.ts imports it, like
   public/redactor.js): the same rule for the chart, the "Renewals" list, the calendar file and the e-mail reminders.
   All dates are plain calendar days as "YYYY-MM-DD" strings, never time-zone dependent. The caller says what "today" is.
   A renewal date is only ever worked out from a stored last charge date plus the billing cycle (month or year); with no usable date there is none.
   Sets globalThis.SZRenewals (a plain script in the browser, imported for its side effect on the server). */
(() => {
  const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
  const utc = (iso) => { const m = ISO.exec(iso || ''); if (!m) return null; const t = Date.UTC(+m[1], +m[2] - 1, +m[3]); const d = new Date(t); return d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? t : null; };
  const fmt = (t) => new Date(t).toISOString().slice(0, 10);
  const valid = (iso) => utc(iso) !== null;
  /** `iso` plus n calendar months; the day is kept, or the last day of a shorter month (31 Jan + 1 month = 28 Feb). */
  const addMonths = (iso, n) => {
    const m = ISO.exec(iso), y0 = +m[1], mo0 = +m[2] - 1, d0 = +m[3];
    const first = new Date(Date.UTC(y0, mo0 + n, 1)), last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    return fmt(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d0, last)));
  };
  const addDays = (iso, n) => fmt(utc(iso) + n * 86_400_000);
  /** Whole days from a to b (negative when b is earlier). */
  const daysBetween = (a, b) => Math.round((utc(b) - utc(a)) / 86_400_000);
  const stepOf = (s) => (s.cycle === 'year' ? 12 : 1);

  /** Every charge of a dated subscription from `from` up to and including `to` (what the dashboard chart counts); [] without a valid last charge. */
  const dates = (lastCharge, step, from, to) => {
    if (!valid(lastCharge)) return [];
    const out = []; let k = 1, d = addMonths(lastCharge, step * k);
    for (let i = 0; i < 500 && d < from; i++) d = addMonths(lastCharge, step * ++k);   // skip the ones already past
    for (let i = 0; i < 60 && d <= to; i++) { out.push(d); d = addMonths(lastCharge, step * ++k); }
    return out;
  };

  // A last charge older than this many missed renewals (3 months, 1 year) is too stale to say anything: the subscription may have ended, or the statement is old.
  const MAX_MISSED = { month: 3, year: 1 };
  /** The next renewal (today counts) of one subscription: { date, days } or null: cancelled, no price, no valid last charge, an unknown cycle, or a last charge too old. */
  const next = (s, today) => {
    if (!s || s.cancelled || !(Number(s.amount) > 0) || !valid(s.lastCharge) || !valid(today)) return null;
    if (s.cycle !== 'month' && s.cycle !== 'year') return null;
    const step = stepOf(s); let k = 1, d = addMonths(s.lastCharge, step), missed = 0;
    while (d < today) { if (++missed > MAX_MISSED[s.cycle]) return null; d = addMonths(s.lastCharge, step * ++k); }
    return { date: d, days: daysBetween(today, d) };
  };
  /** Next renewals of a list, soonest first (then by name): [{ sub, date, days }]. Subscriptions without a renewal date are left out. */
  const upcoming = (subs, today) => subs.flatMap((sub) => { const n = next(sub, today); return n ? [{ sub, date: n.date, days: n.days }] : []; })
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.sub.name.localeCompare(b.sub.name)));
  /** A short stable id of a subscription (name, cycle, currency): the key of the "already mailed" marker. Only a-z 0-9 and "-". */
  const keyOf = (s) => (String(s.name).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'sub') + '-' + (s.cycle === 'year' ? 'y' : 'm') + '-' + String(s.currency || 'CHF').toLowerCase().replace(/[^a-z]/g, '').slice(0, 3);

  // ---- the calendar file (.ics, RFC 5545), made on the device ----
  const esc = (t) => String(t).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  const fold = (line) => { const b = new TextEncoder(), out = []; let cur = '', n = 0; for (const ch of line) { const w = b.encode(ch).length; if (n + w > (out.length ? 74 : 75)) { out.push(cur); cur = ''; n = 0; } cur += ch; n += w; } out.push(cur); return out.join('\r\n '); };
  const compact = (iso) => iso.replace(/-/g, '');
  /** The calendar file for the next 12 months of renewals: one all-day event per renewal, each with an alarm `daysBefore` days ahead (9:00). `nowMs` is the clock (the stamp of the file). */
  const ics = (subs, today, daysBefore, nowMs) => {
    const stamp = new Date(nowMs).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Subzero//Renewals//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:Subzero renewals'];
    const to = addMonths(today, 12); let count = 0;
    for (const { sub, date } of upcoming(subs, today)) {
      const money = (sub.currency || 'CHF') + ' ' + Number(sub.amount).toFixed(2);
      for (const d of dates(sub.lastCharge, stepOf(sub), date, to)) {
        count++;
        const lead = Math.max(1, Math.round(Number(daysBefore) || 3));
        lines.push('BEGIN:VEVENT', 'UID:' + keyOf(sub) + '-' + compact(d) + '@subzero', 'DTSTAMP:' + stamp, 'DTSTART;VALUE=DATE:' + compact(d), 'DTEND;VALUE=DATE:' + compact(addDays(d, 1)),
          'SUMMARY:' + esc(sub.name + ' renews (' + money + ')'), 'DESCRIPTION:' + esc('Expected from the last charge on ' + sub.lastCharge + ' (' + (sub.cycle === 'year' ? 'yearly' : 'monthly') + '). Check your bank statement; the date can differ.'),
          'TRANSP:TRANSPARENT', 'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + esc(sub.name + ' renews in ' + lead + (lead === 1 ? ' day' : ' days')), 'TRIGGER:-P' + (lead - 1 ? lead - 1 + 'D' : '') + 'T15H', 'END:VALARM', 'END:VEVENT');
      }
    }
    lines.push('END:VCALENDAR');
    return { text: lines.map(fold).join('\r\n') + '\r\n', count };
  };

  (typeof globalThis !== 'undefined' ? globalThis : window).SZRenewals = { addMonths, addDays, daysBetween, dates, next, upcoming, keyOf, ics, valid, stepOf, MAX_MISSED };
})();
