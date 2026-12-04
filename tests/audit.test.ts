import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { networkInterfaces, tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { apiRunner, auditStatement, minimizeCsv, minimizeStatements, parseAmount, parseAudit, scrubDescription, type AuditRunner } from '../src/audit.js';
import { openDb } from '../src/db.js';
import { createApp } from '../src/server.js';
import type { Flow, Service } from '../src/types.js';

const reply = (subs: unknown[], extra = {}) => JSON.stringify({ result: '```json\n' + JSON.stringify({ currency: 'CHF', subscriptions: subs }) + '\n```', total_cost_usd: 0.14, ...extra });
const CSV = 'Date,Description,Amount\n2026-09-03,DISNEY PLUS,-13.90\n2026-10-03,DISNEY PLUS,-13.90\n';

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

describe('parseAmount / scrubDescription', () => {
  it('reads Swiss, European and bracket formats', () => {
    expect(parseAmount("-1'234.50")).toBe(-1234.5);
    expect(parseAmount('1.234,50')).toBe(1234.5);
    expect(parseAmount('CHF -18.90')).toBe(-18.9);
    expect(parseAmount('(18.90)')).toBe(-18.9);
    expect(parseAmount('18.90-')).toBe(-18.9);
    expect(parseAmount('abc')).toBeNaN();
  });
  it('cuts IBANs, card digits, e-mails and reference numbers out of descriptions', () => {
    const d = scrubDescription('NETFLIX.COM CH93 0076 2011 6238 5295 7 card XXXX 4821 ref 8839201 max@mail.ch +41 79 123 45 67');
    expect(d).toBe('NETFLIX.COM card ref');
  });
});

describe('minimizeCsv', () => {
  const stmt = [
    'Booking date;Account;IBAN;Description;Balance;Amount',
    '2026-09-03;Main;CH93 0076;"DISNEY PLUS; EU 8839201";1200.5;-13.90',
    '2026-10-03;Main;CH93 0076;"DISNEY PLUS; EU 9912004";1190.0;-13.90',
    '2026-10-09;Main;CH93 0076;Hans Muster private;1100.0;-50.00',
    '2026-09-25;Main;CH93 0076;Lohn ACME AG;5300.0;4200.00',
    '2026-10-25;Main;CH93 0076;Lohn ACME AG;5300.0;4200.00',
    '2026-09-01;Main;CH93 0076;Dauerauftrag Miete Frau Beispiel;900.0;-1500.00',
    '2026-10-01;Main;CH93 0076;Dauerauftrag Miete Frau Beispiel;900.0;-1500.00',
  ].join('\n');
  it('keeps only date, a scrubbed description and the amount of recurring spending', () => {
    const out = minimizeCsv(stmt).split('\n');
    expect(out).toEqual(['Booking date;Description;Amount', '2026-09-03;"DISNEY PLUS; EU";-13.90', '2026-10-03;"DISNEY PLUS; EU";-13.90']);
    expect(out.join()).not.toMatch(/CH93|1200|Main|Hans|Muster|ACME|Miete|Beispiel|8839201/);
  });
  it('does not guess the sign of a card statement that shows purchases as positive (Apple Card): fails closed, then obeys the user', () => {
    const apple = 'Transaction Date,Description,Amount (CHF)\n2026-09-03,SPOTIFY,12.95\n2026-10-03,SPOTIFY,12.95\n2026-10-05,PAYMENT THANK YOU,-500\n';
    expect(() => minimizeCsv(apple)).toThrow(/could not tell money in from money out.*Nothing was passed to the AI model/);
    expect(minimizeCsv(apple, { spending: 'positive' }).split('\n')).toEqual(['Transaction Date,Description,Amount (CHF)', '2026-09-03,SPOTIFY,12.95', '2026-10-03,SPOTIFY,12.95']);
  });
  it('handles separate debit and credit columns', () => {
    const out = minimizeCsv('Datum;Text;Soll;Haben\n2026-09-03;NETFLIX;18.90;\n2026-10-03;NETFLIX;18.90;\n2026-10-25;ACME;;4200\n2026-11-25;ACME;;4200\n');
    expect(out.split('\n')).toEqual(['Datum;Text;Soll', '2026-09-03;NETFLIX;18.90', '2026-10-03;NETFLIX;18.90']);
  });
  it('finds the real table in a multi-section export with French headers (Revolut-style)', () => {
    const q = (...c: string[]) => c.map((x) => `"${x}"`).join(',');
    const stmt = [
      q('Comptes courants Récapitulatifs') + ',,,,', ',,,,', q('Compte personnel (CHF)') + ',,,,',
      q('Numéro de compte (IBAN)') + ',LT563250007821757215,' + q("Date d'ouverture", '11 juil. 2021'),
      q('Adresse et pays', 'Rue Exemple 1, 1000 Lausanne') + ',,,', '---------,,,,', ',,,,',
      q('Comptes courants Relevés de transactions') + ',,,,', q('Compte personnel (CHF)') + ',,,,',
      'Date,Description,Catégorie,"Argent entrant/sortant",Solde,Frais',
      q('20 janv. 2026', 'Disney+', 'Commerçant', '-16,90 CHF', '23,71 CHF', '0,00 CHF'),
      q('9 févr. 2026', 'Paiement envoyé par JANE DOE', 'Rechargez', '70,00 CHF', '73,06 CHF', '0,00 CHF'),
      q('20 févr. 2026', 'Disney+', 'Commerçant', '-16,90 CHF', '81,44 CHF', '0,00 CHF'),
      q('17 juin 2026', 'Virement international à : John Smith', 'Autres', '-35,60 CHF', '12,07 CHF', '1,60 CHF'),
      q('6 mars 2026', 'Spotify', 'Commerçant', '-8,95 CHF', '9,24 CHF', '0,00 CHF'),
      q('14 avr. 2026', 'Spotify', 'Commerçant', '-8,95 CHF', '109,37 CHF', '0,00 CHF'),
      q('1 mai 2026', 'Retrait d\'espèces à Epfl', 'DAB', '-20,00 CHF', '90,00 CHF', '0,00 CHF'),
      q('2 mai 2026', 'Retrait d\'espèces à Epfl', 'DAB', '-20,00 CHF', '70,00 CHF', '0,00 CHF'),
      'Total,,,"17,39 CHF",,"0,00 CHF"', ',,,,', '---------,,,,', ',,,,',
      q('Compte personnel (HKD)') + ',,,,',
      'Date,Description,Catégorie,"Argent entrant/sortant",Solde',
      'Total,,,"0,00 HKD",', ',,,,', '---------,,,,',
      q('Compte personnel (DKK)') + ',,,,',
      'Date,Description,Catégorie,"Argent entrant/sortant","Argent entrant/sortant",Solde,Solde',
      q('28 sept. 2026', 'Change en DKK', 'Changes', '694,82 DKK', '87,97 CHF', '1 DKK', '1 CHF'),
    ].join('\n');
    const out = minimizeCsv(stmt).split('\n');
    expect(out[0]).toBe('Date,Description,Argent entrant/sortant');
    expect(out.slice(1).sort()).toEqual([
      '20 janv. 2026,Disney+,"-16,90 CHF"',
      '20 févr. 2026,Disney+,"-16,90 CHF"', '14 avr. 2026,Spotify,"-8,95 CHF"', '6 mars 2026,Spotify,"-8,95 CHF"',
    ].sort());
    expect(out.join('\n')).not.toMatch(/LT5632|JANE|DOE|John|Smith|Lausanne|Retrait|Epfl|Rechargez|Solde|DKK/);
  });
  it('says so when the table has no repeating spending', async () => {
    await expect(auditStatement('Date,Description,Amount\n2026-10-03,One-off shop,-9.90\n', async () => '')).rejects.toThrow(/No recurring charges/);
  });
  it('fails closed when the columns cannot be found: nothing is sent', () => {
    expect(() => minimizeCsv('a,b,c\n1,2,3\n')).toThrow(/Nothing was passed to the AI model/);
  });
});

describe('apiRunner', () => {
  const skillDir = mkdtempSync(join(tmpdir(), 'skill-'));
  mkdirSync(join(skillDir, 'references'));
  writeFileSync(join(skillDir, 'SKILL.md'), 'STEPS-MARKER');
  writeFileSync(join(skillDir, 'references', 'common-services.md'), 'SERVICES-MARKER');
  const file = join(skillDir, 'statement.csv');
  writeFileSync(file, 'Date,Description,Amount,IBAN\n2026-09-03,NETFLIX.COM,-18.90,CH9300762011623852957\n2026-10-03,NETFLIX.COM,-18.90,CH9300762011623852957\n');
  const fake = (over: Record<string, unknown> = {}) => {
    const calls: Record<string, any>[] = [];   // eslint-disable-line @typescript-eslint/no-explicit-any
    const client = { messages: { create: async (req: Record<string, any>) => { calls.push(req); return { stop_reason: 'end_turn', usage: { input_tokens: 2000, output_tokens: 300, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, content: [{ type: 'text', text: JSON.stringify({ currency: 'CHF', subscriptions: [{ name: 'Netflix', amount: 18.9, cycle: 'month', lastCharge: '2026-10-03', cancelUrl: 'https://netflix.com/cancelplan', note: null }] }) }], ...over }; } } };
    return { client: client as never, calls };
  };

  it('sends the skill as a cached system prompt, a schema, and only the minimised CSV', async () => {
    const { client, calls } = fake();
    const r = parseAudit(await apiRunner({ skillDir }, client)(file));
    const req = calls[0]!;
    expect(req.model).toBe('claude-sonnet-5-5');
    expect(req.system[0].text).toContain('STEPS-MARKER');
    expect(req.system[0].text).toContain('SERVICES-MARKER');
    expect(req.system[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(req.output_config.format.type).toBe('json_schema');
    expect(req.thinking).toEqual({ type: 'adaptive' });
    expect(req).not.toHaveProperty('temperature');
    expect(req.messages[0].content).toContain('NETFLIX.COM');
    expect(req.messages[0].content).not.toContain('CH9300762011623852957');
    expect(r.subs[0]).toMatchObject({ name: 'Netflix', service: 'netflix' });
    expect(r.stats.costUsd).toBeCloseTo((2000 * 2 + 300 * 10) / 1e6, 6);
  });
  it('turns a refusal or truncation into a failure, not a list', async () => {
    for (const stop_reason of ['refusal', 'max_tokens']) {
      const { client } = fake({ stop_reason });
      expect(() => parseAudit(JSON.stringify({ is_error: true }))).toThrow();
      await expect(apiRunner({ skillDir }, client)(file).then((o) => parseAudit(o))).rejects.toThrow(/failed/);
    }
  });
});

describe('public audit limits', () => {
  // A request to the machine's LAN address reaches the server as a non-local caller.
  const lan = Object.values(networkInterfaces()).flat().find((n) => n && n.family === 'IPv4' && !n.internal)?.address;
  const mk = (auditPublic?: { perIpPerHour: number; perDay: number }) => createApp({ passcode: 'tester-pass-1', deps: {
    flows: {} as Record<Service, Flow>, logins: {} as never, db: openDb(':memory:'), ai: null, host: 'laptop', adSeconds: 1,
    audit: async () => reply([{ name: 'Spotify', amount: 12.95, cycle: 'month' }]), ...(auditPublic ? { auditPublic } : {}),
  } });
  const up = async (srv: ReturnType<typeof createApp>) => { await new Promise<void>((r) => srv.listen(0, '0.0.0.0', r)); return (srv.address() as AddressInfo).port; };
  const post = (host: string, port: number) => fetch(`http://${host}:${port}/api/audit`, { method: 'POST', body: JSON.stringify({ csv: CSV }) });

  it.skipIf(!lan)('refuses remote callers when public mode is off', async () => {
    const srv = mk(), port = await up(srv);
    expect((await post(lan!, port)).status).toBe(403);
    expect((await post('127.0.0.1', port)).status).toBe(202);   // the owner's own computer is unaffected
    srv.close();
  });
  it.skipIf(!lan)('caps remote callers per IP and per day, never the local owner', async () => {
    const perIp = mk({ perIpPerHour: 1, perDay: 50 }), p1 = await up(perIp);
    expect((await post(lan!, p1)).status).toBe(202);
    await new Promise((r) => setTimeout(r, 150));   // let the first job finish: single-flight would answer 429 for a different reason
    expect((await post(lan!, p1)).status).toBe(429);
    expect((await post('127.0.0.1', p1)).status).toBe(202);
    const perDay = mk({ perIpPerHour: 50, perDay: 1 }), p2 = await up(perDay);
    expect((await post(lan!, p2)).status).toBe(202);
    await new Promise((r) => setTimeout(r, 150));
    const capped = await post(lan!, p2);
    expect(capped.status).toBe(429);
    expect((await capped.json() as { error: string }).error).toMatch(/capacity/);
    perIp.close(); perDay.close();
  });
});

describe('minimizeStatements (several files)', () => {
  const jan = 'Date,Description,Amount\n2026-01-14,NETFLIX.COM,-18.90\n2026-01-20,ONE-OFF SHOP,-40.00\n2026-01-25,SALARY ACME,4200\n2026-01-27,COOP,-12\n2026-01-28,COOP,-9\n';
  const feb = 'Date,Description,Amount\n2026-02-14,NETFLIX.COM,-18.90\n2026-02-21,OTHER SHOP,-15.00\n2026-02-25,SALARY ACME,4200\n2026-02-27,COOP,-7\n2026-02-28,COOP,-5\n';
  it('finds a charge that appears once in each file, which no single file would show as recurring', () => {
    expect(minimizeCsv(jan)).not.toContain('NETFLIX');          // once in January alone: dropped
    const out = minimizeStatements([jan, feb]).split('\n');
    expect(out[0]).toBe('Date,Description,Amount');
    expect(out.filter((l) => l.includes('NETFLIX.COM'))).toEqual(['2026-01-14,NETFLIX.COM,-18.90', '2026-02-14,NETFLIX.COM,-18.90']);
    expect(out.join()).not.toMatch(/ONE-OFF|OTHER SHOP|SALARY/);   // one-offs and income still leave
  });
  it('counts a transaction once when two exports overlap, but keeps real repeats inside one file', () => {
    const a = 'Date,Description,Amount\n2026-03-01,GYM,-59\n2026-03-05,COFFEE,-4.50\n2026-03-05,COFFEE,-4.50\n2026-03-09,COOP,-3\n2026-03-10,COOP,-4\n';
    const b = 'Date,Description,Amount\n2026-03-01,GYM,-59\n2026-04-01,GYM,-59\n2026-03-05,COFFEE,-4.50\n2026-04-09,COOP,-3\n2026-04-10,COOP,-4\n';
    const out = minimizeStatements([a, b]).split('\n').slice(1);
    expect(out.filter((l) => l.startsWith('2026-03-01,GYM'))).toHaveLength(1);       // the overlap is not doubled
    expect(out.filter((l) => l.includes('GYM'))).toHaveLength(2);
    expect(out.filter((l) => l.includes('COFFEE'))).toHaveLength(2);                 // two coffees on one day stay two
  });
  it('merges files from different banks: other separators, headers, languages and amount formats', () => {
    const ch = 'Buchungsdatum;Text;Betrag\n03.09.2026;Spotify AB;-12.95\n05.09.2026;MIGROS;-8\n06.09.2026;MIGROS;-9\n';
    const fr = 'Date,Description,"Argent entrant/sortant",Solde\n"3 oct. 2026",Spotify AB,"-12,95 CHF","80,00 CHF"\n"4 oct. 2026",Migros,"-6,00 CHF","74,00 CHF"\n"5 oct. 2026",Migros,"-2,00 CHF","72,00 CHF"\n';
    const out = minimizeStatements([ch, fr]);
    expect(out.split('\n').filter((l) => /spotify/i.test(l))).toEqual(['03.09.2026,Spotify AB,-12.95', '3 oct. 2026,Spotify AB,"-12,95 CHF"']);
    expect(out).not.toMatch(/Solde|80,00|74,00/);
  });
  it('names the unreadable file by position and sends nothing, and one file behaves exactly as before', () => {
    expect(() => minimizeStatements([jan, 'a,b,c\n1,2,3\n'])).toThrow(/^File 2: .*Nothing was passed to the AI model/);
    expect(minimizeStatements([jan])).toBe(minimizeCsv(jan));
  });
});
