/** /api/study (pilot test and questionnaire) and the study numbers. */
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cleanRecord, COLUMNS } from '../src/study/fields.js';
import { checkAnonymized, fileStore, handleStudy, readFileStore, sheetStore, type StudyStore } from '../src/study/handler.js';

const { studyMetrics } = createRequire(import.meta.url)('../scripts/study/metrics.cjs') as { studyMetrics: (rows: Record<string, unknown>[]) => { n: number; sections: { title: string; rows: string[][] }[] } };
const memStore = () => { const rows = new Map<string, Record<string, unknown>>(); const s: StudyStore & { rows: typeof rows } = { kind: 'file', rows, async upsert(id, r) { rows.set(id, { ...(rows.get(id) ?? {}), ...r }); } }; return s; };
const post = (body: unknown, ip = '1.2.3.4') => new Request('http://x/api/study', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify(body) });
const ID = 'a1b2c3d4-e5f6-4711-8899-aabbccddeeff';
const ANON = 'Date,Description,Amount,Currency\n2026-09-06,NETFLIX.COM,-15.90,CHF\n2026-10-06,NETFLIX.COM,-18.90,CHF';

describe('study records', () => {
  it('keeps only known fields with the right types', () => {
    const r = cleanRecord({ source: 'pilot', t1_rows_read: '412', t1_read_ok: true, finished: 'yes', hacker: 'x', l_easy: 4, email: 'not-an-email', banks: ['ubs', 'revolut'] });
    expect(r).toEqual({ source: 'pilot', t1_rows_read: 412, t1_read_ok: true, l_easy: 4, banks: 'ubs, revolut' });
  });
  it('turns an answer taken back (null or empty) into an empty cell, so the sheet clears it', () => {
    expect(cleanRecord({ t1_sample_reason: null, t1_error: '', nps: null, unknown_field: null })).toEqual({ t1_sample_reason: '', t1_error: '', nps: '' });
  });
  it('never lets text become a spreadsheet formula', () => {
    expect(cleanRecord({ open_worry: '=HYPERLINK("http://evil")', t2_missed_names: '+Spotify' })).toEqual({ open_worry: '\'=HYPERLINK("http://evil")', t2_missed_names: "'+Spotify" });
  });
  it('has one column per field, id and time first, no duplicates', () => {
    expect(COLUMNS.slice(0, 2)).toEqual(['id', 'updated_at']);
    expect(new Set(COLUMNS).size).toBe(COLUMNS.length);
    expect(COLUMNS).toEqual(expect.arrayContaining(['t1_choice', 'trust_device', 't2_correct', 't3_method', 'plan_choice', 'pmf', 'nps', 'email']));
  });
});

describe('/api/study', () => {
  it('saves and updates one row per participant', async () => {
    const store = memStore();
    expect((await handleStudy(post({ action: 'save', id: ID, record: { source: 'pilot', variant: 'review' } }), { store, call: null })).status).toBe(200);
    await handleStudy(post({ action: 'save', id: ID, record: { t1_choice: 'own' } }), { store, call: null });
    expect(store.rows.get(ID)).toMatchObject({ source: 'pilot', variant: 'review', t1_choice: 'own' });
    expect(store.rows.size).toBe(1);
  });
  it('says so when no sheet is set up, and refuses bad ids', async () => {
    expect((await handleStudy(post({ action: 'save', id: ID, record: {} }), { store: null, call: null })).status).toBe(503);
    expect((await handleStudy(post({ action: 'save', id: '../../etc', record: {} }), { store: memStore(), call: null })).status).toBe(400);
  });
  it('limits saves per address', async () => {
    const deps = { store: memStore(), call: null, limits: { savesPerIpHour: 2, detectsPerIpHour: 1, detectsPerDay: 10 } };
    const codes = [];
    for (let i = 0; i < 3; i++) codes.push((await handleStudy(post({ action: 'save', id: ID, record: {} }, '9.9.9.9'), deps)).status);
    expect(codes).toEqual([200, 200, 429]);
  });
  it('reports what is switched on', async () => {
    const r = await handleStudy(new Request('http://x/api/study'), { store: memStore(), call: async () => ({ text: '', costUsd: null }) });
    expect(await r.json()).toEqual({ ai: true, sheet: false, store: true });
  });
  it('AI naming: accepts only the anonymized list, never a raw statement', async () => {
    let seen = '';
    const call = async (_s: string, u: string) => { seen = u; return { text: '{"currency":"CHF","subscriptions":[{"name":"Netflix","amount":18.9,"cycle":"month","lastCharge":"2026-10-06"}]}', costUsd: 0.001 }; };
    const raw = 'Buchungsdatum;Avisierungstext;Lastschrift;Saldo\n06.10.2026;NETFLIX.COM KARTE 4521;18.90;9876.54';
    expect((await handleStudy(post({ action: 'detect', id: ID, csv: raw }, '5.5.5.5'), { store: null, call })).status).toBe(400);
    expect(seen).toBe('');
    const r = await handleStudy(post({ action: 'detect', id: ID, csv: ANON }, '5.5.5.6'), { store: null, call });
    expect(r.status).toBe(200);
    const d = await r.json() as { engine: string; subs: { name: string; cancelUrl: string }[] };
    expect(d.engine).toBe('ai');
    expect(d.subs[0]).toMatchObject({ name: 'Netflix', cancelUrl: 'https://www.netflix.com/cancelplan' });
    expect(seen).toContain('NETFLIX.COM');
  });
  it('AI naming of a redacted statement: the server redacts it once more, and refuses an empty or huge one', async () => {
    let seen = '';
    const call = async (_s: string, u: string) => { seen = u; return { text: '{"currency":"CHF","subscriptions":[{"name":"Netflix","amount":18.9,"cycle":"month","lastCharge":"2026-10-06"}]}', costUsd: 0.001 }; };
    // the browser missed the IBAN and the card (or was bypassed): they must not reach the model
    const statement = 'Kontoinhaber;[NAME]\nIBAN;CH93 0076 2011 6238 5295 7\nDatum;Text;Belastung\n06.10.2026;NETFLIX.COM Karte 4111 1111 1111 1111;18.90\n06.11.2026;NETFLIX.COM;18.90';
    const r = await handleStudy(post({ action: 'detect', id: ID, statement }, '5.5.5.7'), { store: null, call });
    expect(r.status).toBe(200);
    expect((await r.json() as { subs: { name: string }[] }).subs[0]!.name).toBe('Netflix');
    expect(seen).toContain('NETFLIX.COM'); expect(seen).toContain('[NAME]'); expect(seen).toContain('18.90');
    expect(seen).not.toMatch(/CH93|0076 2011|4111 1111/);
    expect((await handleStudy(post({ action: 'detect', id: ID, statement: 'short' }, '5.5.5.8'), { store: null, call })).status).toBe(400);
    expect((await handleStudy(post({ action: 'detect', id: ID, statement: 'x'.repeat(150_001) }, '5.5.5.9'), { store: null, call })).status).toBe(400);
  });
  it('cleans descriptions a second time on the server', () => {
    const out = checkAnonymized('Date,Description,Amount,Currency\n2026-10-06,"NETFLIX CH93 0076 2011 6238 5295 7 x@y.ch",-18.90,CHF')!;
    expect(out).not.toMatch(/CH93|x@y/);
    expect(checkAnonymized('Date,Description,Amount,Currency\n2026-10-06,NETFLIX,-18.90,CHF,extra')).toBeNull();
  });
});

describe('storage', () => {
  it('local file: newest values per participant win', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sz-study-'));
    try {
      const path = join(dir, 'r.jsonl'), s = fileStore(path);
      await s.upsert(ID, { source: 'pilot', last_step: 't1' });
      await s.upsert(ID, { last_step: 't2' });
      await s.upsert('bbbbbbbb-1', { source: 'survey' });
      const rows = await readFileStore(path);
      expect(rows).toHaveLength(2);
      expect(rows.find((r) => r.id === ID)).toMatchObject({ source: 'pilot', last_step: 't2' });
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
  it('Google Sheet: posts the secret, columns and record to the Apps Script', async () => {
    let sent: { secret: string; columns: string[]; notes: string[]; id: string; record: Record<string, unknown> } | null = null;
    const fakeFetch = (async (_u: string, init: RequestInit) => { sent = JSON.parse(String(init.body)); return new Response('{"ok":true}'); }) as unknown as typeof fetch;
    await sheetStore('https://script.google.com/macros/s/x/exec', 's3cret', fakeFetch).upsert(ID, { source: 'pilot' });
    expect(sent!).toMatchObject({ secret: 's3cret', id: ID, record: { source: 'pilot' } });
    expect(sent!.columns.length).toBe(sent!.notes.length);
    const failing = (async () => new Response('{"ok":false,"error":"forbidden"}')) as unknown as typeof fetch;
    await expect(sheetStore('https://x', 'bad', failing).upsert(ID, {})).rejects.toThrow(/forbidden/);
  });
});

describe('study numbers', () => {
  const person = (i: number, own: boolean, extra: Record<string, unknown> = {}) => ({
    id: 'p' + i, source: 'pilot', variant: i % 2 ? 'review' : 'summary', last_step: 'done', finished: true, occupation: i % 3 ? 'student' : 'employed_ft', subs_count: '3_5',
    t1_attempts: own ? 1 : 0, t1_choice: own ? 'own' : 'sample', t1_read_ok: own, t1_privacy: own ? 'continued' : '', t1_sample_reason: own ? '' : 'privacy',
    t2_found: 5, t2_correct: 4, t2_missed: 1, t2_seq: 6, t3_method: i % 4 ? 'agent' : 'checklist', t3_seq: 6, trust_device: 4, comfort_pre: 2, comfort_post: 4, pmf: i % 2 ? 'very' : 'somewhat', nps: 8, plan_choice: 'free_ads', ...extra,
  });
  it('gives the pre-registered verdicts', () => {
    const rows = Array.from({ length: 20 }, (_, i) => person(i, i < 12));
    const m = studyMetrics(rows);
    const dec = m.sections.find((s) => s.title.startsWith('Decisions'))!.rows;
    const row = (p: string) => dec.find((r) => (r[0] ?? '').startsWith(p))!;
    expect(row('H1')[1]).toMatch(/^60% \(12\/20/);
    expect(row('H1')[2]).toMatch(/^SUCCESS/);
    expect(row('H3 Detection precision')[1]).toBe('80% (48/60)');
    expect(row('H3 Detection recall')[1]).toBe('80% (48/60)');
    expect(row('H4')[2]).toMatch(/^SUCCESS/);
  });
  it('privacy screen numbers come from the fields /pilot really saves (t1_redacted, t1_name_in_text, t1_holder_auto), not the removed tick list', () => {
    // what public/pilot.js saves on a read and on "Continue with this statement": no t1_unticked, and t1_rows_sent = t1_rows_read
    const own = (i: number, redacted: string, extra: Record<string, unknown> = {}) => person(i, true, { t1_rows_read: 100 + i, t1_rows_sent: 100 + i, t1_redacted: redacted, t1_name_in_text: true, t1_holder_auto: i === 1, ...extra });
    const rows = [own(1, 'name 2, iban 1'), own(2, 'name 1'), own(3, '', { t1_name_in_text: false }), own(4, 'iban 3, card no 1'), person(5, false)];
    const sec = studyMetrics(rows).sections.find((s) => s.title.startsWith('Privacy screen'))!.rows;
    const row = (p: string) => sec.find((r) => String(r[0]).startsWith(p))!;
    // variant A = odd ids (1, 3), B = even ids (2, 4): 1 and 2 and 4 had something removed
    expect(row('A:')[2]).toMatch(/had details removed 1$/);
    expect(row('B:')[2]).toMatch(/had details removed 2$/);
    expect(row('Rows read (median)')[1]).toBe('102.5');
    expect(row('What the redactor removed')[1]).toBe('iban 2, name 2, card no 1');
    expect(row('What the redactor removed')[2]).toBe('statements with each kind removed · nothing removed: 1 · typed name found in the text: 3 · holder found by the rules alone: 1');
    expect(sec.some((r) => /unticked|rows that would leave/.test(String(r[0]) + String(r[2])))).toBe(false);
  });
  it('"What the redactor removed" counts only statements that went through the redactor, not product statements sent as they are', () => {
    const own = (i: number, extra: Record<string, unknown>) => person(i, true, { t1_rows_read: 100, t1_redacted: '', t1_name_in_text: false, ...extra });
    const rows = [own(1, { t1_redacted: 'name 1' }),
      own(2, { source: 'mvp', mvp_own_reads: 1, mvp_anon_mode: 'raw', t1_privacy: '' }),                    // sent as it is: nothing was run
      own(3, { source: 'mvp', mvp_own_reads: 1, mvp_anon_mode: 'clean', t1_privacy: 'continued', t1_redacted: 'iban 1' }),
      own(4, { source: 'mvp', mvp_own_reads: 1, mvp_anon_mode: 'clean', t1_privacy: 'continued' })];       // redacted, nothing found
    const sec = studyMetrics(rows).sections.find((s) => s.title.startsWith('Privacy screen'))!.rows;
    const r = sec.find((x) => String(x[0]).startsWith('What the redactor removed'))!;
    expect(r[1]).toBe('iban 1, name 1');
    expect(r[2]).toMatch(/nothing removed: 1 ·/);
  });
  it('says inconclusive with too few people', () => {
    const m = studyMetrics([person(1, true), person(2, false)]);
    expect(m.sections.find((s) => s.title.startsWith('Decisions'))!.rows[0]![2]).toMatch(/^INCONCLUSIVE \(only 2/);
  });
});
