import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { handleAudit, SYSTEM, type ModelCall } from '../src/hosted/audit-handler.js';
import { breakLongRuns, checkRedacted, STATEMENT_NOTE } from '../src/hosted/redacted.js';
import { handleAuditAuthed, handleEvent, handleSession, type Deps } from '../src/experiment/handlers.js';
import { MemoryStore } from '../src/experiment/store.js';

// POST /api/audit with `statement`: the product's opt-in way ("remove my personal details on my device first"). The page sends ONE statement
// already redacted on the device (public/redactor.js); the server redacts it once more, then the model reads it whole.
const STATEMENT = [
  'Kontoinhaber;[NAME]', 'Adresse;[ADDRESS]',
  'Datum;Text;Belastung',
  '06.09.2026;NETFLIX.COM;18.90', '06.10.2026;NETFLIX.COM;18.90', '06.11.2026;NETFLIX.COM;18.90',
].join('\n');
const REPLY = JSON.stringify({ currency: 'CHF', subscriptions: [{ name: 'Netflix', amount: 18.9, cycle: 'month', lastCharge: '2026-11-06' }] });
const spy = (seen: { system: string; user: string }[] = []): ModelCall => async (system, user) => { seen.push({ system, user }); return { text: REPLY, costUsd: 0 }; };
const req = (body: unknown, headers: Record<string, string> = {}) => new Request('http://x/api/audit', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } });

describe('POST /api/audit with a redacted statement', () => {
  it('redacts it once more before the model sees it: an IBAN, e-mail, phone or card left in is tagged', async () => {
    const seen: { system: string; user: string }[] = [];
    const leaked = `${STATEMENT}\n07.11.2026;Twint an +41 79 123 45 67 ada.muster@gmail.com;5.00\nIBAN CH93 0076 2011 6238 5295 7\n08.11.2026;SPOTIFY Karte 4111 1111 1111 1111;12.95`;
    const res = await handleAudit(req({ statement: leaked }), {}, spy(seen));
    expect(res.status).toBe(200);
    expect(seen).toHaveLength(1);
    const user = seen[0]!.user;
    expect(user).not.toMatch(/CH93|0076 2011|ada\.muster|gmail|79 123 45 67|4111 1111/);
    expect(user).toContain('[IBAN]'); expect(user).toContain('[EMAIL]');
    expect(user).toContain('NETFLIX.COM'); expect(user).toContain('18.90'); expect(user).toContain('[NAME]');
  });

  it('the model gets the usual system prompt and STATEMENT_NOTE followed by the whole statement (not cut down to repeating payments)', async () => {
    const seen: { system: string; user: string }[] = [];
    await handleAudit(req({ statement: STATEMENT }), {}, spy(seen));
    expect(seen[0]!.system).toBe(SYSTEM);
    expect(seen[0]!.user).toBe(`${STATEMENT_NOTE}\n\n${STATEMENT}`);
  });

  it('answers like the raw audit: currency, subs with our own cancel links, stats { seconds, files }', async () => {
    const res = await handleAudit(req({ statement: STATEMENT }), {}, spy());
    const j = await res.json() as { currency: string; subs: Record<string, unknown>[]; stats: { seconds: number; files: number } };
    expect(Object.keys(j).sort()).toEqual(['currency', 'stats', 'subs']);
    expect(j.currency).toBe('CHF');
    expect(j.subs[0]).toMatchObject({ name: 'Netflix', amount: 18.9, cycle: 'month', cancelUrl: 'https://www.netflix.com/cancelplan', service: null });
    expect(j.stats).toEqual({ seconds: expect.any(Number), files: 1 });
  });

  it('counts the files joined on the device ("=== statement i of n ===")', async () => {
    const joined = `=== statement 1 of 2 ===\n${STATEMENT}\n\n=== statement 2 of 2 ===\n${STATEMENT}`;
    const j = await (await handleAudit(req({ statement: joined }), {}, spy())).json() as { stats: { files: number } };
    expect(j.stats.files).toBe(2);
  });

  it('refuses a statement that is too long, too short or not text, and one sent with csv / csvs / spending: nothing reaches the model', async () => {
    const seen: { system: string; user: string }[] = [];
    const call = spy(seen);
    const long = await handleAudit(req({ statement: 'x'.repeat(150_001) }), {}, call);
    expect(long.status).toBe(413);
    expect((await long.json() as { error: string }).error).toMatch(/too long/);
    expect((await handleAudit(req({ statement: 'x'.repeat(150_000) }), {}, call)).status).toBe(200);   // the limit itself is fine
    seen.length = 0;
    expect((await handleAudit(req({ statement: '   short    ' }), {}, call)).status).toBe(400);
    expect((await handleAudit(req({ statement: '' }), {}, call)).status).toBe(400);
    for (const bad of [null, 42, true, ['a'.repeat(40)], { text: 'a'.repeat(40) }]) expect((await handleAudit(req({ statement: bad }), {}, call)).status).toBe(400);
    for (const extra of [{ csv: 'Date,Description,Amount\n2026-10-06,NETFLIX,-18.90' }, { csvs: ['Date,Description,Amount'] }, { spending: 'negative' }]) {
      const r = await handleAudit(req({ statement: STATEMENT, ...extra }), {}, call);
      expect(r.status).toBe(400);
      expect(await r.json()).toEqual({ error: 'Bad request.' });
    }
    expect(seen).toEqual([]);
  });

  it('a run without a break (no spaces, no "@") is redacted quickly: 149,000 such characters took the redactor 11 s before', async () => {
    const runs = ['a'.repeat(149_000), '12-'.repeat(49_000), '1'.repeat(149_000), 'a.'.repeat(74_000), '•'.repeat(149_000), '*'.repeat(149_000), 'Xx'.repeat(74_000), ' '.repeat(149_000) + '06.11.2026;NETFLIX.COM;18.90', ' \t'.repeat(74_000) + '06.11.2026;NETFLIX.COM;18.90', '\u00a0'.repeat(149_000) + '06.11.2026;NETFLIX.COM;18.90'];
    for (const run of runs) {
      const t0 = performance.now();
      expect(await checkRedacted(run), JSON.stringify(run.slice(0, 4))).not.toBeNull();
      expect(performance.now() - t0, JSON.stringify(run.slice(0, 4))).toBeLessThan(1500);   // about 30-80 ms here; 11 s without breaking the runs
    }
    const seen: { system: string; user: string }[] = [];
    const t0 = performance.now();
    expect((await handleAudit(req({ statement: 'a'.repeat(149_000) }), {}, spy(seen))).status).toBe(200);
    expect(performance.now() - t0).toBeLessThan(1500);
    expect(seen[0]!.user.length).toBeLessThan(STATEMENT_NOTE.length + 2 + 150_000);
  });

  it('breaking long runs changes nothing a statement has: a run up to 256 characters stays, and what is tagged stays tagged', async () => {
    expect(breakLongRuns(STATEMENT)).toBe(STATEMENT);
    const short = 'x'.repeat(256) + ' ' + '9'.repeat(256) + '\n' + ' '.repeat(255) + '|';
    expect(breakLongRuns(short)).toBe(short);
    expect(breakLongRuns('a'.repeat(600))).toBe('a'.repeat(256) + ' ' + 'a'.repeat(256) + ' ' + 'a'.repeat(88));
    expect(breakLongRuns('•'.repeat(300))).toBe('•'.repeat(256) + ' ' + '•'.repeat(44));
    expect(breakLongRuns('A' + ' '.repeat(300) + 'B\n\nC')).toBe('A B\n\nC');   // line breaks are kept
    const leaked = `${'z'.repeat(5000)}\n07.11.2026;Twint ada.muster@gmail.com;5.00\nIBAN CH93 0076 2011 6238 5295 7\n08.11.2026;Karte 4111 1111 1111 1111;12.95\n${'-'.repeat(3000)}`;
    const out = (await checkRedacted(leaked))!;
    expect(out).not.toMatch(/ada\.muster|gmail|CH93|0076 2011|4111 1111/);
    expect(out).toContain('[EMAIL]'); expect(out).toContain('[IBAN]');
  });

  it('a failing model is a 502; no model configured is a 503', async () => {
    const res = await handleAudit(req({ statement: STATEMENT }), {}, async () => { throw new Error('down'); });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'Could not read the statement. Try again in a moment.' });
    expect((await handleAudit(req({ statement: STATEMENT }), {}, null)).status).toBe(503);
  });
});

describe('POST /api/audit with a redacted statement (logged in)', () => {
  function mk() {
    const store = new MemoryStore(() => 0.5);
    const deps: Deps = { store, now: () => Date.UTC(2026, 11, 4, 12), env: {}, fetch: async () => new Response('{}', { status: 500 }),
      verify: async (t) => (t.startsWith('tok-') ? { uid: t.slice(4), email: `${t.slice(4)}@example.org` } : null) };
    return { store, deps };
  }
  const clean = (body: unknown, token: string | null = 'tok-u1') => req(body, { 'x-anon-mode': 'clean', ...(token ? { authorization: `Bearer ${token}` } : {}) });

  it('needs a login, counts against the daily cap of 10, records statement_read with anon_mode clean and stores no statement text', async () => {
    const { store, deps } = mk();
    expect((await handleAuditAuthed(clean({ statement: STATEMENT }, null), deps, spy())).status).toBe(401);
    await handleSession(clean({}), deps);
    const leaked = `${STATEMENT}\nIBAN CH93 0076 2011 6238 5295 7`;
    for (let i = 0; i < 10; i++) expect((await handleAuditAuthed(clean({ statement: leaked }), deps, spy())).status).toBe(200);
    const eleventh = await handleAuditAuthed(clean({ statement: STATEMENT }), deps, spy());
    expect(eleventh.status).toBe(429);
    const reads = store.events.filter((e) => e.type === 'statement_read');
    expect(reads).toHaveLength(10);
    expect(reads[0]!.props).toEqual({ subs: 1, seconds: expect.any(Number), files: 1, anon_mode: 'clean', cost_usd: expect.any(Number) });   // the model's cost, since Dec 2026
    expect(JSON.stringify([...store.events, ...store.users.values(), ...store.subs.values()])).not.toMatch(/NETFLIX\.COM|CH93|Kontoinhaber|\[NAME\]/);
  });
});

describe('privacy_review event (the opt-in way\'s privacy screen)', () => {
  it('keeps every property of the contract, the redacted counts up to ten kinds unclipped', async () => {
    const store = new MemoryStore(() => 0.5);
    const deps: Deps = { store, now: () => Date.UTC(2026, 11, 4, 12), env: {}, fetch: async () => new Response('{}', { status: 500 }),
      verify: async (t) => (t.startsWith('tok-') ? { uid: t.slice(4), email: `${t.slice(4)}@example.org` } : null) };
    const post = (body: unknown) => new Request('http://x/api/event', { method: 'POST', body: JSON.stringify(body), headers: { authorization: 'Bearer tok-u1' } });
    await handleSession(post({}), deps);
    const redacted = 'name 12, address 3, iban 2, account 4, customer 1, card 10, phone 2, email 1, tax 1, dob 1';
    expect(redacted.length).toBeGreaterThan(80);
    const props = { anon_mode: 'clean', variant: 'review', rows_read: 120, rows_sent: 120, kind: 'pdf', sample: false, opened_rows: true, redacted, ocr: true, name_in_text: true };
    expect((await handleEvent(post({ type: 'privacy_review', props }), deps)).status).toBe(200);
    const stop = { anon_mode: 'clean', stopped: true, sample: true, variant: 'summary' };
    expect((await handleEvent(post({ type: 'privacy_review', props: stop }), deps)).status).toBe(200);
    expect(store.events.filter((e) => e.type === 'privacy_review').map((e) => e.props)).toEqual([props, stop]);
  });
});

describe('vercel.json', () => {
  it('ships public/redactor.js with api/audit.ts (and still with api/study.ts): the server imports it', () => {
    const v = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')) as { functions: Record<string, { includeFiles?: string }> };
    expect(v.functions['api/audit.ts']?.includeFiles).toBe('public/redactor.js');
    expect(v.functions['api/study.ts']?.includeFiles).toBe('public/redactor.js');
  });
});
