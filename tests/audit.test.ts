import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditStatement, parseAudit, type AuditRunner } from '../src/audit.js';
import { openDb } from '../src/db.js';
import { createApp } from '../src/server.js';
import type { Flow, Service } from '../src/types.js';

const reply = (subs: unknown[], extra = {}) => JSON.stringify({ result: '```json\n' + JSON.stringify({ currency: 'CHF', subscriptions: subs }) + '\n```', total_cost_usd: 0.14, ...extra });
const CSV = 'Date,Description,Amount\n2026-10-03,DISNEY PLUS,-13.90\n';

describe('parseAudit', () => {
  it('reads a fenced reply, maps known services, drops junk and unsafe links', () => {
    const r = parseAudit(reply([
      { name: 'Disney+', amount: 13.9, cycle: 'month', lastCharge: '2026-10-03', cancelUrl: 'https://disneyplus.com/account', note: 'Under subscription' },
      { name: 'Gym', amount: 59, cycle: 'month', cancelUrl: 'javascript:alert(1)', note: null },
      { name: 'Broken', amount: 'abc' }, { amount: 5 }, { name: 'Free', amount: 0 },
    ]), 7);
    expect(r.subs.map((s) => s.name)).toEqual(['Disney+', 'Gym']);
    expect(r.subs[0]).toMatchObject({ service: 'disney', cancelUrl: 'https://disneyplus.com/account' });
    expect(r.subs[1]).toMatchObject({ service: null, cancelUrl: null });
    expect(r.stats).toEqual({ seconds: 7, costUsd: 0.14 });
  });
  it('rejects a failed or list-less reply', () => {
    expect(() => parseAudit(JSON.stringify({ is_error: true, result: 'x' }))).toThrow();
    expect(() => parseAudit(JSON.stringify({ result: 'no json here' }))).toThrow();
  });
});

describe('auditStatement', () => {
  it('hands the reader a file and deletes it afterwards', async () => {
    let seen = '';
    const run: AuditRunner = async (p) => { seen = p; return reply([{ name: 'Netflix', amount: 18.9, cycle: 'month' }]); };
    const before = readdirSync(tmpdir()).filter((f) => f.startsWith('subzero-audit-')).length;
    const r = await auditStatement(CSV, run);
    expect(r.subs[0]!.service).toBe('netflix');
    expect(seen).toMatch(/statement\.csv$/);
    expect(readdirSync(tmpdir()).filter((f) => f.startsWith('subzero-audit-')).length).toBe(before);
  });
  it('refuses oversized and non-statement input without calling the reader', async () => {
    const run: AuditRunner = async () => { throw new Error('should not run'); };
    await expect(auditStatement('x'.repeat(1_000_001), run)).rejects.toThrow(/too large/);
    await expect(auditStatement('one line only', run)).rejects.toThrow(/statement/);
  });
});

describe('audit API', () => {
  let server: ReturnType<typeof createApp>, base: string;
  beforeAll(async () => {
    server = createApp({ passcode: 'tester-pass-1', deps: {
      flows: {} as Record<Service, Flow>, logins: {} as never, db: openDb(':memory:'), ai: null, host: 'laptop', adSeconds: 1,
      audit: async () => reply([{ name: 'Spotify', amount: 12.95, cycle: 'month', cancelUrl: 'https://spotify.com/account' }]),
    } });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('advertises the feature, runs a job and returns the list', async () => {
    expect((await (await fetch(`${base}/api/config`)).json() as { audit: boolean }).audit).toBe(true);
    const start = await fetch(`${base}/api/audit`, { method: 'POST', body: JSON.stringify({ csv: CSV }) });
    expect(start.status).toBe(202);
    const { id } = await start.json() as { id: string };
    let d: { status: string; result: { subs: { name: string; service: string | null }[] } };
    for (let i = 0; i < 40; i++) { d = await (await fetch(`${base}/api/audit/${id}`)).json() as typeof d; if (d.status !== 'running') break; await new Promise((r) => setTimeout(r, 25)); }
    expect(d!.status).toBe('done');
    expect(d!.result.subs).toEqual([expect.objectContaining({ name: 'Spotify', service: 'spotify' })]);
  });
  it('serves the sample statement and rejects an unknown audit id', async () => {
    expect((await fetch(`${base}/sample.csv`)).headers.get('content-type')).toContain('text/csv');
    expect((await fetch(`${base}/api/audit/00000000-0000-0000-0000-000000000000`)).status).toBe(404);
  });
});
