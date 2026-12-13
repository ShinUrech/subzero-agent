import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import '../public/renewals.js';
import { handleEvent, handleSession, type Deps } from '../src/experiment/handlers.js';
import { handleCron, handleReminderPrefs, handleUnsubscribe, reminderRoute, resendMailer, type Mailer } from '../src/experiment/reminders.js';
import { MemoryStore, type SubRow, type UserDoc } from '../src/experiment/store.js';
import { cronAuthorized, dueReminders, reminderEmail, remindersOn, unsubscribeToken, unsubscribeUrl, verifyUnsubscribeToken, zurichDay } from '../src/reminders.js';
import type { Mail } from '../src/reminders.js';

const R = (globalThis as unknown as { SZRenewals: { next(s: unknown, t: string): { date: string; days: number } | null; ics(s: unknown[], t: string, n: number, now: number): { text: string; count: number }; upcoming(s: unknown[], t: string): { sub: SubRow; date: string; days: number }[]; dates(l: string | null, step: number, from: string, to: string): string[]; addMonths(i: string, n: number): string } }).SZRenewals;

const ENV = { RESEND_API_KEY: 're_test_key', REMINDER_FROM: 'Subzero <reminders@example.org>', CRON_SECRET: 'cron-secret-for-tests', SITE_URL: 'https://subzero.example/' };
const sub = (over: Partial<SubRow> = {}): SubRow => ({ name: 'Netflix', amount: 18.9, cycle: 'month', currency: 'CHF', lastCharge: '2026-11-18', manual: false, cancelled: false, sample: false, how: null, hint: null, cancelUrl: null, ...over });
const user = (over: Partial<UserDoc> = {}): UserDoc => ({ uid: 'u1', email: 'ada@example.org', arm: 'p390', adFree: false, contactOk: false, consentAt: 1, createdAt: 1, emailVerified: true, reminders: { enabled: true, daysBefore: 3, updatedAt: 1 }, ...over });

describe('the date rule (public/renewals.js)', () => {
  it('next renewal: last charge plus the cycle; today counts; month ends are clamped; yearly works', () => {
    expect(R.next(sub({ lastCharge: '2026-11-18' }), '2026-12-15')).toEqual({ date: '2026-12-18', days: 3 });
    expect(R.next(sub({ lastCharge: '2026-11-15' }), '2026-12-15')).toEqual({ date: '2026-12-15', days: 0 });
    expect(R.next(sub({ lastCharge: '2026-01-31' }), '2026-02-10')).toEqual({ date: '2026-02-28', days: 18 });
    expect(R.next(sub({ lastCharge: '2026-01-31' }), '2026-03-01')).toEqual({ date: '2026-03-31', days: 30 });   // from the last charge, so the 31st comes back
    expect(R.next(sub({ cycle: 'year', lastCharge: '2026-01-10' }), '2026-12-15')).toEqual({ date: '2027-01-10', days: 26 });
  });
  it('no date, never a guess: no last charge, a bad date, cancelled, an unknown cycle, or a last charge that is too old', () => {
    for (const s of [sub({ lastCharge: null }), sub({ lastCharge: '2026-02-31' }), sub({ lastCharge: 'yesterday' }), sub({ cancelled: true }), sub({ cycle: 'week' as never }), sub({ amount: 0 }),
      sub({ lastCharge: '2026-06-01' }),                       // monthly, more than 3 renewals missed
      sub({ cycle: 'year', lastCharge: '2024-06-01' })]) {     // yearly, more than 1 renewal missed
      expect(R.next(s, '2026-12-15'), JSON.stringify(s)).toBeNull();
    }
    expect(R.next(sub({ lastCharge: '2026-09-20' }), '2026-12-15')).not.toBeNull();   // 3 missed is still within reason
  });
  it('upcoming: soonest first, undated ones left out', () => {
    const l = R.upcoming([sub({ name: 'B', lastCharge: '2026-11-25' }), sub({ name: 'X', lastCharge: null }), sub({ name: 'A', lastCharge: '2026-11-20' })], '2026-12-15');
    expect(l.map((x) => x.sub.name + ':' + x.days)).toEqual(['A:5', 'B:10']);
  });
  it('the chart uses the same function: dates() lists every charge in a range', () => {
    expect(R.dates('2026-10-31', 1, '2026-12-01', '2027-02-28')).toEqual(['2026-12-31', '2027-01-31', '2027-02-28']);
    expect(R.dates(null, 1, '2026-12-01', '2027-02-28')).toEqual([]);
  });
});

describe('the calendar file (.ics)', () => {
  const f = R.ics([sub({ name: 'Net, flix; "x"', lastCharge: '2026-11-18' }), sub({ name: 'Old', lastCharge: null }), sub({ name: 'Cancelled', cancelled: true })], '2026-12-15', 3, Date.UTC(2026, 11, 15, 8, 30, 5));
  it('is a valid calendar of all-day events with an alarm, CRLF lines and escaped text; undated and cancelled ones are not in it', () => {
    expect(f.count).toBe(12);
    expect(f.text.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n')).toBe(true);
    expect(f.text.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(f.text).not.toMatch(/[^\r]\n/);
    expect(f.text).toContain('DTSTART;VALUE=DATE:20261218\r\nDTEND;VALUE=DATE:20261219');
    expect(f.text).toContain('DTSTAMP:20261215T083005Z');
    expect(f.text).toContain('UID:net-flix-x-m-chf-20261218@subzero');
    expect(f.text).toContain('SUMMARY:Net\\, flix\\; "x" renews (CHF 18.90)');
    expect(f.text).toContain('TRIGGER:-P2DT15H');
    expect(f.text).toContain('DTSTART;VALUE=DATE:20271118');   // 12 months on
    expect(f.text).not.toContain('Old'); expect(f.text).not.toContain('Cancelled');
    expect((f.text.match(/BEGIN:VEVENT/g) ?? []).length).toBe(12);
    expect(f.text.split('\r\n').every((l) => new TextEncoder().encode(l).length <= 75)).toBe(true);   // folded
  });
  it('nothing to put in it gives count 0', () => { expect(R.ics([sub({ lastCharge: null })], '2026-12-15', 3, 0).count).toBe(0); });
});

describe('who is due (time zone: the Zurich day)', () => {
  const TODAY = '2026-12-15';
  const due = (u: UserDoc, subs: SubRow[]) => dueReminders(u, subs, TODAY).map((d) => d.sub.name + '@' + d.date);
  it('zurichDay is the Zurich calendar day, not the server\'s', () => {
    expect(zurichDay(Date.UTC(2026, 11, 14, 23, 30))).toBe('2026-12-15');    // 00:30 in Zurich (UTC+1)
    expect(zurichDay(Date.UTC(2026, 11, 15, 22, 59))).toBe('2026-12-15');
    expect(zurichDay(Date.UTC(2026, 11, 15, 23, 0))).toBe('2026-12-16');
    expect(zurichDay(Date.UTC(2026, 5, 30, 22, 30))).toBe('2026-07-01');     // summer time (UTC+2)
  });
  it('renewing today and inside the window is due; outside it is not', () => {
    expect(due(user(), [sub({ name: 'Today', lastCharge: '2026-11-15' })])).toEqual(['Today@2026-12-15']);
    expect(due(user(), [sub({ name: 'In3', lastCharge: '2026-11-18' })])).toEqual(['In3@2026-12-18']);   // exactly daysBefore
    expect(due(user(), [sub({ name: 'In4', lastCharge: '2026-11-19' })])).toEqual([]);
    expect(due(user({ reminders: { enabled: true, daysBefore: 7, updatedAt: 1 } }), [sub({ name: 'In4', lastCharge: '2026-11-19' })])).toEqual(['In4@2026-12-19']);
    expect(due(user({ reminders: { enabled: true, daysBefore: 1, updatedAt: 1 } }), [sub({ name: 'In3', lastCharge: '2026-11-18' })])).toEqual([]);
  });
  it('a renewal that was already mailed is not mailed again, the next one is', () => {
    const lastSent = { 'netflix-m-chf': '2026-12-18' };
    expect(due(user({ reminders: { enabled: true, daysBefore: 3, updatedAt: 1, lastSent } }), [sub()])).toEqual([]);
    expect(dueReminders(user({ reminders: { enabled: true, daysBefore: 7, updatedAt: 1, lastSent } }), [sub({ lastCharge: '2026-12-18' })], '2027-01-14').map((d) => d.date)).toEqual(['2027-01-18']);
  });
  it('nothing for: reminders off or never set, an unconfirmed address, a guest, a deletion request, cancelled, example rows, no date', () => {
    const s = [sub()];
    expect(due(user({ reminders: { enabled: false, daysBefore: 3, updatedAt: 1 } }), s)).toEqual([]);
    expect(due(user({ reminders: undefined }), s)).toEqual([]);
    expect(due(user({ emailVerified: false }), s)).toEqual([]);
    expect(due(user({ emailVerified: undefined }), s)).toEqual([]);
    expect(due(user({ email: 'guest-abc123@example.com' }), s)).toEqual([]);
    expect(due(user({ email: '' }), s)).toEqual([]);
    expect(due(user({ deletionRequestedAt: 5 }), s)).toEqual([]);
    expect(due(user(), [sub({ cancelled: true })])).toEqual([]);
    expect(due(user(), [sub({ sample: true })])).toEqual([]);
    expect(due(user(), [sub({ lastCharge: null })])).toEqual([]);
    expect(due(user(), s)).toEqual(['Netflix@2026-12-18']);   // and the same account with all in order
  });
});

describe('cron authorization and the sender being switched on', () => {
  it('only the exact bearer secret passes; missing secret or header fails closed', () => {
    expect(cronAuthorized('Bearer abc', 'abc')).toBe(true);
    for (const h of [null, '', 'abc', 'Bearer abd', 'Bearer abc ', 'bearer abc', 'Bearer abcd']) expect(cronAuthorized(h, 'abc'), String(h)).toBe(false);
    expect(cronAuthorized('Bearer ', '')).toBe(false);
    expect(cronAuthorized('Bearer undefined', undefined)).toBe(false);
  });
  it('remindersOn needs all four variables (and a plain http(s) SITE_URL)', () => {
    expect(remindersOn(ENV)).toBe(true);
    for (const k of Object.keys(ENV)) expect(remindersOn({ ...ENV, [k]: undefined }), k).toBe(false);
    expect(remindersOn({ ...ENV, SITE_URL: 'not a url' })).toBe(false);
    expect(remindersOn({})).toBe(false);
  });
});

describe('the unsubscribe token', () => {
  it('a valid token gives its account; tampering, another key, a malformed token or no secret gives nothing', () => {
    const t = unsubscribeToken(ENV, 'u1')!;
    expect(verifyUnsubscribeToken(ENV, t)).toBe('u1');
    const [a, b] = t.split('.') as [string, string];
    expect(verifyUnsubscribeToken(ENV, Buffer.from('u2').toString('base64url') + '.' + b)).toBeNull();   // another account, same signature
    expect(verifyUnsubscribeToken(ENV, a + '.' + b.slice(0, -2) + 'AA')).toBeNull();
    expect(verifyUnsubscribeToken(ENV, a + '.')).toBeNull();
    expect(verifyUnsubscribeToken(ENV, 'x')).toBeNull();
    expect(verifyUnsubscribeToken(ENV, t + '.more')).toBeNull();
    expect(verifyUnsubscribeToken({ ...ENV, CRON_SECRET: 'another' }, t)).toBeNull();
    expect(verifyUnsubscribeToken({}, t)).toBeNull();
    expect(unsubscribeToken({}, 'u1')).toBeNull();
    expect(unsubscribeUrl({}, 'https://x', 'u1')).toBeNull();
  });
  it('REMINDER_SIGNING_SECRET takes over from CRON_SECRET, so rotating the cron secret keeps old links working', () => {
    const t = unsubscribeToken({ ...ENV, REMINDER_SIGNING_SECRET: 'sign-key' }, 'u1')!;
    expect(verifyUnsubscribeToken({ ...ENV, REMINDER_SIGNING_SECRET: 'sign-key', CRON_SECRET: 'rotated' }, t)).toBe('u1');
    expect(verifyUnsubscribeToken(ENV, t)).toBeNull();
  });
  it('does not contain the secret and is URL safe', () => {
    const url = unsubscribeUrl(ENV, 'https://subzero.example', 'u1')!;
    expect(url).toMatch(/^https:\/\/subzero\.example\/api\/reminders\/unsubscribe\?t=[A-Za-z0-9_.-]+$/);
    expect(url).not.toContain(ENV.CRON_SECRET);
  });
});

describe('the e-mail', () => {
  const link = 'https://subzero.example/api/reminders/unsubscribe?t=abc';
  const two = [{ sub: sub({ name: 'Netflix' }), key: 'netflix-m-chf', date: '2026-12-18', days: 3 }, { sub: sub({ name: 'A <b>&Co', amount: 120, cycle: 'year', currency: 'EUR', lastCharge: '2026-01-02' }), key: 'x', date: '2026-12-16', days: 1 }];
  it('says what renews, when and for how much, links the app and the one-click unsubscribe, in text and HTML', () => {
    const m = reminderEmail('ada@example.org', [two[0]!], 'https://subzero.example', link);
    expect(m.subject).toBe('Netflix renews in 3 days');
    expect(m.text).toContain('Netflix: CHF 18.90 on Fri, 18 Dec 2026 (in 3 days; last charge 2026-11-18)');
    expect(m.text).toContain('https://subzero.example/');
    expect(m.text).toContain(link);
    expect(m.html).toContain('<a href="' + link + '">');
    expect(m.html).toContain('<b>Netflix</b>: CHF 18.90');
    expect(m.to).toBe('ada@example.org');
    // free and the same for every price group: nothing about plans, ads or prices of Subzero
    expect(m.text + m.html).not.toMatch(/ad-free|premium|upgrade|plan/i);
  });
  it('several subscriptions: one mail, a count in the subject, HTML-escaped names', () => {
    const m = reminderEmail('a@b.ch', two, 'https://subzero.example', link);
    expect(m.subject).toBe('2 subscriptions renew soon');
    expect(m.html).toContain('A &lt;b&gt;&amp;Co');
    expect(m.html).not.toContain('<b>&Co');
    expect(m.text).toContain('A <b>&Co: EUR 120.00 on Wed, 16 Dec 2026 (tomorrow;');
  });
});

// ---- the routes ----
const NOW = Date.UTC(2026, 11, 15, 6, 0, 0);   // 07:00 in Zurich on 2026-12-15
function mk(env: Record<string, string | undefined> = ENV) {
  const store = new MemoryStore(() => 0.5);
  const sent: Mail[] = [];
  const mail: Mailer = async (m) => { sent.push(m); return true; };
  const deps: Deps = { store, now: () => NOW, env, fetch: async () => { throw new Error('the network must not be used'); }, mail,
    verify: async (t) => (t.startsWith('tok-') ? { uid: t.slice(4), email: t === 'tok-g' ? '' : `${t.slice(4)}@example.org`, emailVerified: !t.startsWith('tok-un') } : null) };
  return { store, deps, sent };
}
const req = (url: string, init: Omit<RequestInit, 'body'> & { token?: string; body?: unknown } = {}) => new Request('http://x' + url, { method: init.method ?? 'GET', headers: { ...(init.token ? { authorization: 'Bearer ' + init.token } : {}), ...(init.headers as Record<string, string> | undefined), 'content-type': 'application/json' }, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
const cronReq = (secret = ENV.CRON_SECRET) => req('/api/reminders/cron', { headers: { authorization: 'Bearer ' + secret } });
async function addAccount(t: ReturnType<typeof mk>, uid: string, subs: SubRow[], over: Partial<UserDoc> = {}) {
  await t.store.getOrCreateUser({ uid, email: `${uid}@example.org`, contactOk: false, emailVerified: true, now: 1 });
  Object.assign(t.store.users.get(uid)!, { reminders: { enabled: true, daysBefore: 3, updatedAt: 1 }, ...over });
  await t.store.putSubs(uid, subs);
}

describe('GET /api/reminders/cron', () => {
  it('rejects a wrong, missing or unconfigured secret and sends nothing', async () => {
    const t = mk(); await addAccount(t, 'u1', [sub()]);
    for (const r of [req('/api/reminders/cron'), cronReq('wrong'), req('/api/reminders/cron', { headers: { authorization: ENV.CRON_SECRET } })]) expect((await handleCron(r, t.deps)).status).toBe(401);
    const none = mk({ ...ENV, CRON_SECRET: undefined }); await addAccount(none, 'u1', [sub()]);
    expect((await handleCron(cronReq('undefined'), none.deps)).status).toBe(401);
    expect(t.sent.length + none.sent.length).toBe(0);
  });
  it('mails each account once with what is due, marks it, and does not mail again on the next run', async () => {
    const t = mk();
    await addAccount(t, 'u1', [sub(), sub({ name: 'Spotify', lastCharge: '2026-11-16' }), sub({ name: 'Later', lastCharge: '2026-11-25' })]);
    await addAccount(t, 'u2', [sub({ name: 'Gym' })], { reminders: { enabled: false, daysBefore: 3, updatedAt: 1 } });
    await addAccount(t, 'u3', [sub({ name: 'Unconfirmed' })], { emailVerified: false });
    await addAccount(t, 'u4', [sub({ name: 'Cancelled', cancelled: true })]);
    const r = await handleCron(cronReq(), t.deps);
    expect(await r.json()).toEqual({ ok: true, sent: 1, failed: 0 });
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]!.to).toBe('u1@example.org');
    expect(t.sent[0]!.subject).toBe('2 subscriptions renew soon');
    expect(t.sent[0]!.text).toContain('Spotify'); expect(t.sent[0]!.text).toContain('Netflix'); expect(t.sent[0]!.text).not.toContain('Later');
    expect(t.sent[0]!.unsubscribe).toMatch(/^https:\/\/subzero\.example\/api\/reminders\/unsubscribe\?t=/);   // SITE_URL's trailing slash is dropped
    expect(t.store.users.get('u1')!.reminders!.lastSent).toEqual({ 'netflix-m-chf': '2026-12-18', 'spotify-m-chf': '2026-12-16' });
    expect(await (await handleCron(cronReq(), t.deps)).json()).toEqual({ ok: true, sent: 0, failed: 0 });
    expect(t.sent).toHaveLength(1);
  });
  it('a failed send is not marked, so the next run tries again; one account failing does not stop the others', async () => {
    const t = mk(); let fail = true;
    t.deps.mail = async (m) => { if (m.to.startsWith('u1') && fail) return false; t.sent.push(m); return true; };
    await addAccount(t, 'u1', [sub()]); await addAccount(t, 'u2', [sub()]);
    expect(await (await handleCron(cronReq(), t.deps)).json()).toEqual({ ok: true, sent: 1, failed: 1 });
    expect(t.store.users.get('u1')!.reminders!.lastSent).toBeUndefined();
    fail = false;
    expect(await (await handleCron(cronReq(), t.deps)).json()).toEqual({ ok: true, sent: 1, failed: 0 });
    expect(t.sent.map((m) => m.to).sort()).toEqual(['u1@example.org', 'u2@example.org']);
  });
  it('without the keys it does nothing at all (no mail, no marker) and says so', async () => {
    for (const missing of ['RESEND_API_KEY', 'REMINDER_FROM', 'SITE_URL']) {
      const t = mk({ ...ENV, [missing]: undefined }); await addAccount(t, 'u1', [sub()]);
      expect(await (await handleCron(cronReq(), t.deps)).json()).toMatchObject({ ok: true, sent: 0, skipped: expect.stringContaining('not switched on') });
      expect(t.sent).toHaveLength(0); expect(t.store.users.get('u1')!.reminders!.lastSent).toBeUndefined();
    }
  });
  it('through the real sender it calls Resend once with the sender, the recipient, both bodies and the List-Unsubscribe headers (a fake fetch, no network)', async () => {
    const t = mk(); const calls: { url: string; init: RequestInit }[] = [];
    delete t.deps.mail;   // use resendMailer(env, fetch)
    t.deps.fetch = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response('{"id":"x"}', { status: 200 }); }) as never;
    await addAccount(t, 'u1', [sub()]);
    expect(await (await handleCron(cronReq(), t.deps)).json()).toEqual({ ok: true, sent: 1, failed: 0 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://api.resend.com/emails');
    const h = calls[0]!.init.headers as Record<string, string>, b = JSON.parse(calls[0]!.init.body as string);
    expect(h.authorization).toBe('Bearer ' + ENV.RESEND_API_KEY);
    expect(b).toMatchObject({ from: ENV.REMINDER_FROM, to: ['u1@example.org'], subject: 'Netflix renews in 3 days' });
    expect(b.text).toContain('Netflix'); expect(b.html).toContain('<b>Netflix</b>');
    expect(b.headers['List-Unsubscribe']).toMatch(/^<https:\/\/subzero\.example\/api\/reminders\/unsubscribe\?t=.+>$/);
    expect(b.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    // a provider error counts as failed, a network error too
    const bad = resendMailer(ENV, (async () => new Response('no', { status: 422 })) as never)!;
    expect(await bad({ to: 'a@b.ch', subject: 's', text: 't', html: 'h', unsubscribe: 'u' })).toBe(false);
    expect(await resendMailer(ENV, (async () => { throw new Error('down'); }) as never)!({ to: 'a@b.ch', subject: 's', text: 't', html: 'h', unsubscribe: 'u' })).toBe(false);
    expect(resendMailer({ ...ENV, RESEND_API_KEY: '' }, fetch)).toBeNull();
    expect(resendMailer({ ...ENV, REMINDER_FROM: undefined }, fetch)).toBeNull();
  });
  it('is reached by the rewritten path or by ?reminders=cron, and other paths of /api/subs are not touched', async () => {
    const t = mk(); await addAccount(t, 'u1', [sub()]);
    expect((await reminderRoute(req('/api/subs?reminders=cron'), t.deps))!.status).toBe(401);
    expect((await reminderRoute(req('/api/reminders/cron'), t.deps))!.status).toBe(401);
    expect(await reminderRoute(req('/api/subs', { token: 'tok-u1' }), t.deps)).toBeNull();
    expect(await reminderRoute(req('/api/subs?reminders=nope'), t.deps)).toBeNull();
  });
});

describe('unsubscribe link', () => {
  it('GET and the one-click POST turn reminders off without a login; the marker and the days stay; repeating is harmless', async () => {
    const t = mk(); await addAccount(t, 'u1', [sub()], { reminders: { enabled: true, daysBefore: 7, updatedAt: 1, lastSent: { 'netflix-m-chf': '2026-12-18' } } });
    const url = unsubscribeUrl(ENV, 'https://subzero.example', 'u1')!.replace('https://subzero.example', '');
    const r = await handleUnsubscribe(req(url), t.deps);
    expect(r.status).toBe(200); expect(r.headers.get('content-type')).toContain('text/html');
    expect(await r.text()).toContain('Renewal reminders are off');
    expect(t.store.users.get('u1')!.reminders).toMatchObject({ enabled: false, daysBefore: 7, updatedAt: NOW, lastSent: { 'netflix-m-chf': '2026-12-18' } });
    const p = await handleUnsubscribe(req(url, { method: 'POST', body: 'List-Unsubscribe=One-Click' }), t.deps);
    expect(p.status).toBe(200);
    expect(await handleCron(cronReq(), t.deps).then((x) => x.json())).toMatchObject({ sent: 0 });
    expect(t.sent).toHaveLength(0);
  });
  it('a tampered or missing token changes nothing and says so', async () => {
    const t = mk(); await addAccount(t, 'u1', [sub()]);
    const tok = unsubscribeToken(ENV, 'u1')!;
    for (const q of ['', '?t=', '?t=' + tok.slice(0, -3) + 'abc', '?t=' + Buffer.from('u1').toString('base64url') + '.AAAA']) {
      const r = await handleUnsubscribe(req('/api/reminders/unsubscribe' + q), t.deps);
      expect(r.status, q).toBe(400);
    }
    expect((await handleUnsubscribe(req('/api/reminders/unsubscribe?t=bad', { method: 'POST' }), t.deps)).status).toBe(400);
    expect(t.store.users.get('u1')!.reminders!.enabled).toBe(true);
    const unset = mk({ ...ENV, CRON_SECRET: undefined }); await addAccount(unset, 'u1', [sub()]);
    expect((await handleUnsubscribe(req('/api/reminders/unsubscribe?t=' + tok), unset.deps)).status).toBe(400);   // fails closed without a secret
  });
});

describe('PUT /api/subs?reminders=prefs (the account menu)', () => {
  const put = (t: ReturnType<typeof mk>, body: unknown, token = 'tok-u1') => handleReminderPrefs(req('/api/subs?reminders=prefs', { method: 'PUT', token, body }), t.deps);
  it('turns it on with a lead time, off again, and /api/session reports it; off by default', async () => {
    const t = mk(); await t.store.getOrCreateUser({ uid: 'u1', email: 'u1@example.org', contactOk: false, emailVerified: true, now: 1 });
    const s0 = await (await handleSession(req('/api/session', { method: 'POST', token: 'tok-u1', body: {} }), t.deps)).json() as { reminders: unknown };
    expect(s0.reminders).toEqual({ enabled: false, daysBefore: 3 });
    const on = await put(t, { enabled: true, daysBefore: 7 });
    expect(on.status).toBe(200); expect(await on.json()).toEqual({ reminders: { enabled: true, daysBefore: 7 } });
    expect(t.store.users.get('u1')!.reminders).toMatchObject({ enabled: true, daysBefore: 7, updatedAt: NOW });
    expect(((await (await handleSession(req('/api/session', { method: 'POST', token: 'tok-u1', body: {} }), t.deps)).json()) as { reminders: unknown }).reminders).toEqual({ enabled: true, daysBefore: 7 });
    await put(t, { daysBefore: 1 });   // only the lead time: stays on
    expect(t.store.users.get('u1')!.reminders).toMatchObject({ enabled: true, daysBefore: 1 });
    await put(t, { enabled: false });
    expect(t.store.users.get('u1')!.reminders).toMatchObject({ enabled: false, daysBefore: 1 });
  });
  it('is refused for a guest, an unconfirmed address, a site without keys; bad input is a 400; nothing is stored then; turning off always works', async () => {
    const t = mk(); await t.store.getOrCreateUser({ uid: 'g', email: '', contactOk: false, now: 1 });
    expect((await put(t, { enabled: true }, 'tok-g')).status).toBe(403);
    await t.store.getOrCreateUser({ uid: 'un', email: 'un@example.org', contactOk: false, now: 1 });
    const un = await put(t, { enabled: true }, 'tok-un');
    expect(un.status).toBe(403); expect(await un.json()).toMatchObject({ code: 'unverified' });
    await t.store.getOrCreateUser({ uid: 'u1', email: 'u1@example.org', contactOk: false, emailVerified: true, now: 1 });
    for (const body of [{ enabled: 'yes' }, { daysBefore: 2 }, { daysBefore: '3' }]) expect((await put(t, body)).status, JSON.stringify(body)).toBe(400);
    expect((await handleReminderPrefs(req('/api/subs?reminders=prefs', { method: 'PUT', body: {} }), t.deps)).status).toBe(401);
    expect([...t.store.users.values()].some((u) => u.reminders)).toBe(false);
    const off = mk({}); await off.store.getOrCreateUser({ uid: 'u1', email: 'u1@example.org', contactOk: false, emailVerified: true, now: 1 });
    const r = await put(off, { enabled: true });
    expect(r.status).toBe(503); expect(await r.json()).toMatchObject({ code: 'off' });
    Object.assign(off.store.users.get('u1')!, { reminders: { enabled: true, daysBefore: 3, updatedAt: 1 } });
    expect((await put(off, { enabled: false })).status).toBe(200);
  });
});

describe('events', () => {
  it('reminders_on, reminders_off and ics_download are accepted, with a small number and no personal data', async () => {
    const t = mk(); await t.store.getOrCreateUser({ uid: 'u1', email: 'u1@example.org', contactOk: false, now: 1 });
    for (const [type, props] of [['reminders_on', { days_before: 3 }], ['reminders_off', { days_before: 3 }], ['ics_download', { subs: 4 }]] as const) {
      expect((await handleEvent(req('/api/event', { method: 'POST', token: 'tok-u1', body: { type, props } }), t.deps)).status, type).toBe(200);
    }
    expect(t.store.events.map((e) => e.type)).toEqual(['reminders_on', 'reminders_off', 'ics_download']);
  });
});

describe('the site wiring', () => {
  it('vercel.json: a daily cron on the rewritten path, and rewrites into api/subs (no new function)', () => {
    const v = JSON.parse(readFileSync(join(process.cwd(), 'vercel.json'), 'utf8')) as { crons: { path: string; schedule: string }[]; rewrites: { source: string; destination: string }[] };
    expect(v.crons).toEqual([{ path: '/api/reminders/cron', schedule: '0 6 * * *' }]);
    expect(v.rewrites).toEqual(expect.arrayContaining([{ source: '/api/reminders/cron', destination: '/api/subs?reminders=cron' }, { source: '/api/reminders/unsubscribe', destination: '/api/subs?reminders=unsub' }]));
  });
  it('/api/config says whether e-mail can be sent, never a value', async () => {
    const { GET } = await import('../api/config.js');
    const keep = { ...process.env };
    try {
      for (const k of ['RESEND_API_KEY', 'REMINDER_FROM', 'CRON_SECRET', 'SITE_URL']) delete process.env[k];
      expect(await GET().json()).toMatchObject({ emailReminders: false });
      Object.assign(process.env, ENV);
      const on = await GET().json() as Record<string, unknown>;
      expect(on.emailReminders).toBe(true);
      expect(JSON.stringify(on)).not.toContain(ENV.RESEND_API_KEY); expect(JSON.stringify(on)).not.toContain(ENV.CRON_SECRET);
    } finally { for (const k of ['RESEND_API_KEY', 'REMINDER_FROM', 'CRON_SECRET', 'SITE_URL']) { if (keep[k] === undefined) delete process.env[k]; else process.env[k] = keep[k]; } }
  });
});
