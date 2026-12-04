import { describe, expect, it, vi } from 'vitest';
import { handleAudit, type ModelCall } from '../src/hosted/audit-handler.js';

// POST /api/audit and the question "which sign means money out?": a file that does not say gets a 422 with a code (nothing goes to the model),
// the page asks the user and resends the same files with `spending`.
const months = ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'];
/** An incoming-heavy account: three clients pay every month, Netflix is charged every month (a quarter of the rows are negative). */
const AMBIGUOUS = ['Date,Description,Amount', ...months.flatMap((m) => [`${m}-01,Honorar Kunde Anna Weber,1200.00`, `${m}-02,Miete Eingang Fakemieter,1500.00`, `${m}-03,Auftrag Rolf Meier,800.00`, `${m}-05,NETFLIX.COM,-15.90`])].join('\n');
const CLEAR = ['Date,Description,Amount', ...months.map((m) => `${m}-05,NETFLIX.COM,-15.90`), ...months.map((m) => `${m}-09,SPOTIFY,-12.95`)].join('\n');
const CARD = ['Date,Description,Amount', ...months.map((m) => `${m}-05,NETFLIX.COM,15.90`), ...months.map((m) => `${m}-09,SPOTIFY,12.95`)].join('\n');   // positive charges: not clear either
const req = (body: unknown) => new Request('http://x/api/audit', { method: 'POST', body: JSON.stringify(body) });
const model = (seen: string[] = []): ModelCall => async (_s, user) => { seen.push(user); return { text: JSON.stringify({ currency: 'CHF', subscriptions: [{ name: 'Netflix', amount: 15.9, cycle: 'month', lastCharge: null }] }), costUsd: 0 }; };

describe('audit handler: spending sign', () => {
  it('an ambiguous file is a 422 with the code and no model call', async () => {
    const seen: string[] = [];
    const res = await handleAudit(req({ csv: AMBIGUOUS }), {}, model(seen));
    expect(res.status).toBe(422);
    const j = await res.json() as { error: string; code: string; file?: number };
    expect(j.code).toBe('ambiguous-direction');
    expect(j.error).toMatch(/could not tell money in from money out/);
    expect(seen).toEqual([]);
  });
  it('says which file when there are several', async () => {
    const res = await handleAudit(req({ csvs: [CLEAR, AMBIGUOUS] }), {}, model());
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ code: 'ambiguous-direction', file: 2 });
  });
  it('resent with spending, the same files are read, and only the recurring spending reaches the model', async () => {
    const seen: string[] = [];
    const res = await handleAudit(req({ csv: AMBIGUOUS, spending: 'negative' }), {}, model(seen));
    expect(res.status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(/NETFLIX/);
    expect(seen[0]).not.toMatch(/Weber|Fakemieter|Meier/);
    const seen2: string[] = [];
    expect((await handleAudit(req({ csvs: [CARD], spending: 'positive' }), {}, model(seen2))).status).toBe(200);
    expect(seen2[0]).toMatch(/NETFLIX/);
    const wrong = await handleAudit(req({ csvs: [CARD] }), {}, model());
    expect(wrong.status).toBe(422);
  });
  it('an S/H marker in the file wins over the answer', async () => {
    const sh = ['Datum;Text;Betrag', ...months.map((m) => `${m}-05;NETFLIX.COM;15,90 S`), ...months.map((m) => `${m}-01;Honorar Kunde Anna Weber;1.200,00 H`), ...months.map((m) => `${m}-02;Honorar Kunde Anna Weber;1.200,00 H`)].join('\n');
    const seen: string[] = [];
    expect((await handleAudit(req({ csv: sh, spending: 'positive' }), {}, model(seen))).status).toBe(200);
    expect(seen[0]).toMatch(/NETFLIX/);
    expect(seen[0]).not.toMatch(/Weber/);
  });
  it('spending is validated strictly', async () => {
    for (const bad of ['minus', '', 'NEGATIVE', 1, true, ['negative'], {}]) {
      const res = await handleAudit(req({ csv: CLEAR, spending: bad }), {}, model());
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
    for (const fine of [null, undefined]) expect((await handleAudit(req({ csv: CLEAR, spending: fine }), {}, model())).status).toBe(200);
  });
  it('never logs the body', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
    await handleAudit(req({ csv: AMBIGUOUS }), {}, model());
    await handleAudit(req({ csv: AMBIGUOUS, spending: 'maybe' }), {}, model());
    for (const s of spies) expect(JSON.stringify(s.mock.calls)).not.toMatch(/Weber|NETFLIX/);
    spies.forEach((s) => s.mockRestore());
  });
});
