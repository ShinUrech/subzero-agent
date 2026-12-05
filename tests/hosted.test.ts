import { describe, expect, it } from 'vitest';
import pages from '../public/cancel-pages.json' with { type: 'json' };
import { handleAudit, SYSTEM, type ModelCall } from '../src/hosted/audit-handler.js';
import { lookupCancelPage } from '../src/hosted/cancel-pages.js';

const CSV = [
  'Booking date;Account;IBAN;Description;Balance;Amount',
  '2026-09-03;Main;CH93 0076 2011 6238 5295 7;NETFLIX.COM 800 1234567;1200.5;-18.90',
  '2026-10-03;Main;CH93 0076 2011 6238 5295 7;NETFLIX.COM 800 7654321;1190.0;-18.90',
  '2026-09-12;Main;CH93 0076 2011 6238 5295 7;EQUINOX ZURICH;1100.0;-250.00',
  '2026-10-12;Main;CH93 0076 2011 6238 5295 7;EQUINOX ZURICH;900.0;-250.00',
].join('\n');
const reply = (subs: unknown[]) => JSON.stringify({ currency: 'CHF', subscriptions: subs });
const model = (subs: unknown[], seen: string[] = []): ModelCall => async (_s, user) => { seen.push(user); return { text: reply(subs), costUsd: 0.01 }; };
const req = (body: unknown, headers: Record<string, string> = {}) => new Request('http://x/api/audit', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers });

describe('cancel-pages data', () => {
  it('is well formed: unique names, valid patterns, https pages for online services', () => {
    expect(new Set(pages.map((p) => p.name)).size).toBe(pages.length);
    for (const p of pages) {
      expect(() => new RegExp(p.match, 'i')).not.toThrow();
      const url = (p as { url?: string }).url;
      if (p.how === 'online') { if (url) expect(url).toMatch(/^https:\/\/\S+$/); } else expect(url).toBeUndefined();
      const more = p as { helpUrl?: string; steps?: unknown };
      if (more.helpUrl !== undefined) expect(more.helpUrl).toMatch(/^https:\/\/\S+$/);
      if (more.steps !== undefined) { expect(Array.isArray(more.steps)).toBe(true); for (const t of more.steps as unknown[]) expect(typeof t === 'string' && t.length > 5 && t.length < 200).toBe(true); }
    }
  });
  it('matches whole words and known aliases only, so a similar name does not get the wrong cancel page', () => {
    for (const [text, name] of [['DISNEYPLUS.COM', 'Disney+'], ['Disney+', 'Disney+'], ['APPLE.COM/BILL', 'Apple subscriptions'], ['ICLOUD.COM/BILL', 'Apple subscriptions'], ['AMAZON PRIME DE', 'Amazon Prime'],
      ['HBO Max', 'HBO Max'], ['CLAUDE.AI SUBSCRIPTION', 'Claude'], ['Claude', 'Claude'], ['RAILWAY.APP', 'Railway'], ['NZZ DIGITAL ABO', 'NZZ'], ['Swisscom (Schweiz) AG', 'Swisscom'], ['SALT MOBILE SA', 'Salt'],
      ['SUNRISE UPC GMBH', 'Sunrise'], ['Tages-Anzeiger Digital', 'Tages-Anzeiger'], ['ZATTOO AG', 'Zattoo'], ['Swisscom blue Sport', 'blue Sport'], ['GITHUB INC', 'GitHub'], ['SiriusXM', 'SiriusXM']] as const) {
      expect(lookupCancelPage(text)?.name, text).toBe(name);
    }
    for (const text of ['Pineapple Express', 'Max Mustermann', 'Rhaetian Railway', 'Claude Dubois Coiffure', 'Athletic Club Zurich', 'Salt & Pepper Restaurant', 'Sunrise Bakery', 'Disney Store Zurich', 'Precursor Labs', 'Notional AG', 'Netflixer']) {
      expect(lookupCancelPage(text)?.name ?? null, text).toBeNull();
    }
  });
  it('has the common Swiss services, with how they are cancelled and an official help page', () => {
    for (const [name, how] of [['Swisscom', 'phone'], ['Salt', 'phone'], ['Sunrise', 'phone'], ['NZZ', 'online'], ['Tages-Anzeiger', 'online'], ['Zattoo', 'online'], ['blue Sport', 'online']] as const) {
      const p = pages.find((x) => x.name === name) as { how: string; helpUrl?: string; steps?: string[] } | undefined;
      expect(p?.how, name).toBe(how);
      expect(p?.helpUrl, name).toMatch(/^https:\/\//);
      expect(p?.steps?.length, name).toBeGreaterThan(0);
    }
  });
  it('finds services from statement wording, and says nothing for unknown ones', () => {
    expect(lookupCancelPage('NETFLIX.COM')?.name).toBe('Netflix');
    expect(lookupCancelPage('Spotify AB Stockholm')?.name).toBe('Spotify');
    expect(lookupCancelPage('Disney Plus')?.name).toBe('Disney+');
    expect(lookupCancelPage('Equinox Zurich')?.how).toBe('in-person');
    expect(lookupCancelPage('SiriusXM')?.how).toBe('phone');
    expect(lookupCancelPage('Local bakery')).toBeNull();
  });
});

describe('POST /api/audit (hosted)', () => {
  it('strips the statement before the model sees it, and takes links from our data, not the model', async () => {
    const seen: string[] = [];
    const res = await handleAudit(req({ csv: CSV }), {}, model([
      { name: 'Netflix', amount: 18.9, cycle: 'month', lastCharge: '2026-10-03', cancelUrl: 'https://evil.example/phish' },
      { name: 'Equinox', amount: 250, cycle: 'month', lastCharge: '2026-10-12' },
      { name: 'Unknown Gym', amount: 30, cycle: 'month', lastCharge: null },
    ], seen));
    expect(res.status).toBe(200);
    expect(seen[0]).not.toMatch(/CH93|Main|1200|1190|800 1234567/);   // account data and references never leave
    expect(seen[0]).toContain('NETFLIX.COM');
    const body = await res.json() as { subs: { name: string; cancelUrl: string | null; how: string | null; hint: string | null }[] };
    expect(body.subs[0]).toMatchObject({ name: 'Netflix', cancelUrl: 'https://www.netflix.com/cancelplan', how: 'online' });
    expect(JSON.stringify(body)).not.toContain('evil.example');
    expect(body.subs[1]).toMatchObject({ name: 'Equinox', cancelUrl: null, how: 'in-person' });
    expect(body.subs[1]!.hint).toMatch(/certified mail/);
    expect(body.subs[2]).toMatchObject({ name: 'Unknown Gym', cancelUrl: null, how: null });
  });

  it('asks the model for subscriptions only, not shops or transport', () => {
    expect(SYSTEM).toMatch(/supermarkets/);
    expect(SYSTEM).toMatch(/ONLY one JSON object/);
  });

  it('needs the access code when one is set, and not otherwise', async () => {
    const env = { ACCESS_CODE: 'class-code-1' };
    expect((await handleAudit(req({ csv: CSV }), env, model([]))).status).toBe(401);
    expect((await handleAudit(req({ csv: CSV }, { 'x-access-code': 'nope' }), env, model([]))).status).toBe(401);
    expect((await handleAudit(req({ csv: CSV }, { 'x-access-code': 'class-code-1' }), env, model([{ name: 'Netflix', amount: 18.9, cycle: 'month', lastCharge: null }]))).status).toBe(200);
  });

  it('answers clearly to bad input, without calling the model', async () => {
    let called = 0;
    const spy: ModelCall = async () => { called++; return { text: reply([]), costUsd: 0 }; };
    expect((await handleAudit(req('not json'), {}, spy)).status).toBe(400);
    expect((await handleAudit(req({}), {}, spy)).status).toBe(400);
    expect((await handleAudit(req({ csv: 'a,b,c\n1,2,3\n' }), {}, spy)).status).toBe(400);              // unknown columns: nothing is sent
    expect((await handleAudit(req({ csv: 'x'.repeat(1_000_001) }), {}, spy)).status).toBe(413);
    expect((await handleAudit(req({ csv: 'Date,Description,Amount\n2026-10-03,One-off shop,-9.90\n' }), {}, spy)).status).toBe(422);   // nothing repeats
    expect(called).toBe(0);
  });

  it('reads several statements together, with limits on count and size', async () => {
    const jan = 'Date,Description,Amount\n2026-01-14,NETFLIX.COM,-18.90\n2026-01-27,COOP,-12\n2026-01-28,COOP,-9\n';
    const feb = 'Date,Description,Amount\n2026-02-14,NETFLIX.COM,-18.90\n2026-02-27,COOP,-7\n2026-02-28,COOP,-5\n';
    const seen: string[] = [];
    const res = await handleAudit(req({ csvs: [jan, feb] }), {}, model([{ name: 'Netflix', amount: 18.9, cycle: 'month', lastCharge: '2026-02-14' }], seen));
    expect(res.status).toBe(200);
    expect(seen[0]).toContain('2 bank statements');
    expect(seen[0]).toContain('2026-01-14,NETFLIX.COM,-18.90'); expect(seen[0]).toContain('2026-02-14,NETFLIX.COM,-18.90');
    expect((await res.json() as { stats: { files: number } }).stats.files).toBe(2);
    let called = 0; const spy: ModelCall = async () => { called++; return { text: reply([]), costUsd: 0 }; };
    expect((await handleAudit(req({ csvs: Array.from({ length: 6 }, () => jan) }), {}, spy)).status).toBe(413);          // too many
    const big = await handleAudit(req({ csvs: [jan, 'x'.repeat(1_000_001)] }), {}, spy);
    expect(big.status).toBe(413); expect(await big.json()).toMatchObject({ file: 2 });                                    // one file too large
    const bad = await handleAudit(req({ csvs: [jan, 'a,b,c\n1,2,3\n'] }), {}, spy);
    expect(bad.status).toBe(400); expect(await bad.json()).toMatchObject({ file: 2 });                                    // one file unreadable: nothing sent
    expect((await handleAudit(req({ csvs: Array.from({ length: 4 }, () => 'x'.repeat(900_000)) }), {}, spy)).status).toBe(413);   // each fits, together too large
    expect((await handleAudit(req({ csvs: [jan, 42] }), {}, spy)).status).toBe(400);
    expect((await handleAudit(req({ csvs: [] }), {}, spy)).status).toBe(400);
    expect(called).toBe(0);
  });

  it('says so when no model is configured, and hides model errors', async () => {
    expect((await handleAudit(req({ csv: CSV }), {}, null)).status).toBe(503);
    const boom: ModelCall = async () => { throw new Error('secret upstream detail'); };
    const res = await handleAudit(req({ csv: CSV }), {}, boom);
    expect(res.status).toBe(502);
    expect(JSON.stringify(await res.json())).not.toContain('secret upstream detail');
  });
});
