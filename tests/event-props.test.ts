import { describe, expect, it } from 'vitest';
import { handleEvent, handleSession, type Deps } from '../src/experiment/handlers.js';
import { MemoryStore, USER_EVENTS_MAX } from '../src/experiment/store.js';

// What the server keeps of an event's properties (cleanProps in src/experiment/handlers.ts), for hand-made requests too.
function mk() {
  const store = new MemoryStore(() => 0.5);
  const deps: Deps = { store, now: () => Date.UTC(2026, 11, 10), env: {}, fetch: async () => new Response('{}', { status: 500 }), verify: async (t) => (t.startsWith('tok-') ? { uid: t.slice(4), email: `${t.slice(4)}@example.org` } : null) };
  return { store, deps };
}
const post = (body: unknown) => new Request('http://x/api', { method: 'POST', body: JSON.stringify(body), headers: { authorization: 'Bearer tok-u1' } });
const send = async (deps: Deps, type: string, props: unknown) => handleEvent(post({ type, props }), deps);
const last = async (store: MemoryStore, type: string) => (await store.userEvents('u1')).filter((e) => e.type === type).at(-1)!.props;

describe('event properties', () => {
  it('anon_mode (raw | clean) passes cleanProps on the privacy and results events', async () => {
    const { store, deps } = mk();
    await handleSession(post({}), deps);
    expect((await send(deps, 'm_privacy', { l_priv_trust: 4, variant: 'review', anon_mode: 'clean' })).status).toBe(200);
    expect(await last(store, 'm_privacy')).toEqual({ l_priv_trust: 4, variant: 'review', anon_mode: 'clean' });
    await send(deps, 'm_results', { found_count: 2, anon_mode: 'raw' });
    expect(await last(store, 'm_results')).toEqual({ found_count: 2, anon_mode: 'raw' });
    await send(deps, 'privacy_review', { anon_mode: 'clean', variant: 'summary', rows_read: 10, rows_sent: 4, series: 2, unticked: 0, opened_rows: false, kind: 'csv', sample: false });
    expect((await last(store, 'privacy_review')).anon_mode).toBe('clean');
  });

  it('every key ending _count is a whole number 0..200, price_wrong_count included; price_ keys are 0..1000', async () => {
    const { store, deps } = mk(); await handleSession(post({}), deps);
    await send(deps, 'm_results', { found_count: 5, right_count: 1.5, wrong_count: 900, price_wrong_count: 900, missed_count: -1 });
    expect(await last(store, 'm_results')).toEqual({ found_count: 5 });
    await send(deps, 'm_results', { price_wrong_count: 1.5 });
    expect(await last(store, 'm_results')).toEqual({});
    await send(deps, 'm_results', { price_wrong_count: 2 });
    expect(await last(store, 'm_results')).toEqual({ price_wrong_count: 2 });
    await send(deps, 'm_price', { price_bargain: 999.5, price_too_much: 1001 });
    expect(await last(store, 'm_price')).toEqual({ price_bargain: 999.5 });
  });

  it('free text loses e-mail addresses, IBANs and long numbers before it is stored; ordinary text and prices stay', async () => {
    const { store, deps } = mk(); await handleSession(post({}), deps);
    await send(deps, 'm_final', { open_worry: 'call me at max.muster@example.com or +41 79 123 45 67, IBAN CH93 0076 2011 6238 5295 7', open_one_thing: 'Disney+ costs 11.90 or 119 a year, cancel in 2 clicks' });
    expect(await last(store, 'm_final')).toEqual({ open_worry: 'call me at [removed] or [removed], IBAN [removed]', open_one_thing: 'Disney+ costs 11.90 or 119 a year, cancel in 2 clicks' });
    await send(deps, 'm_results', { missed: 'Disney+, hans@example.org' });
    expect(await last(store, 'm_results')).toEqual({ missed: 'Disney+, [removed]' });
  });

  it('what /api/session reads of an account\'s events is bounded', async () => {
    const { store, deps } = mk(); await handleSession(post({}), deps);
    for (let i = 0; i < USER_EVENTS_MAX + 50; i++) await store.addEvent({ uid: 'u1', arm: 'p390', type: 'sub_verdict', ts: i, props: { service: 'x', verdict: 'right' } });
    expect((await store.userEvents('u1')).length).toBe(USER_EVENTS_MAX);
  });
});
