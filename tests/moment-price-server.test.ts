import { describe, expect, it } from 'vitest';
import { handleEvent, handleSession, type Deps } from '../src/experiment/handlers.js';
import { MemoryStore } from '../src/experiment/store.js';

// What the server does with the "price" moment's event (m_price): allow-list, cleaning, remembering, price group from the token.
function mk() {
  const store = new MemoryStore(() => 0.5);
  const deps: Deps = { store, now: () => Date.UTC(2026, 11, 10), env: {}, fetch: async () => new Response('{}', { status: 500 }), verify: async (t) => (t.startsWith('tok-') ? { uid: t.slice(4), email: `${t.slice(4)}@example.org` } : null) };
  return { store, deps, open: () => handleSession(post({}), deps) };
}
const post = (body: unknown, token: string | null = 'tok-u1') => new Request('http://x/api', { method: 'POST', body: JSON.stringify(body), headers: token ? { authorization: `Bearer ${token}` } : {} });
const ev = (deps: Deps, props: unknown, token: string | null = 'tok-u1') => handleEvent(post({ type: 'm_price', props }, token), deps);
const stored = async (store: MemoryStore, uid = 'u1') => (await store.userEvents(uid)).filter((e) => e.type === 'm_price').map((e) => e.props);
const done = async (deps: Deps) => ((await (await handleSession(post({}), deps)).json()) as { done: string[] }).done;

describe('m_price on the server', () => {
  it('stores a full answer as sent, with the price group of the token, and marks the moment done', async () => {
    const { deps, store } = mk();
    await handleSession(post({}), deps);
    const props = { plan_choice: 'premium_290', ads_ok: '3p', ad_format: 'video, banner, offers', premium_features: 'agent, no_ads, reminders', price_bargain: 2.5, price_too_much: 5.5, decision: 'paid', paid: true };
    expect((await ev(deps, props)).status).toBe(200);
    expect(await stored(store)).toEqual([props]);
    expect((await store.userEvents('u1')).find((e) => e.type === 'm_price')!.arm).toBe(store.users.get('u1')!.arm);
    expect(await done(deps)).toContain('price');
  });

  it('a skip is stored and counts as done; the old survey event still counts too', async () => {
    const a = mk(); await a.open(); await ev(a.deps, { skipped: true, decision: 'ad_continue', paid: false });
    expect(await stored(a.store)).toEqual([{ skipped: true, decision: 'ad_continue', paid: false }]);
    expect(await done(a.deps)).toContain('price');
    const b = mk(); await b.open(); await handleEvent(post({ type: 'survey', props: { paid: true } }), b.deps);
    expect(await done(b.deps)).toContain('price');
  });

  it('drops out-of-range prices instead of clamping, keeps the rest; long lists are kept (up to 200), other strings are clipped to 80', async () => {
    const { deps, store, open } = mk(); await open();
    const list = 'agent, no_ads, reminders, price_alerts, multi_bank, family, none';
    await ev(deps, { price_bargain: -1, price_too_much: 1001, ad_format: list, decision: 'x'.repeat(100), paid: false });
    await ev(deps, { price_bargain: 0, price_too_much: 1000, plan_choice: 'y'.repeat(200) });
    expect(await stored(store)).toEqual([{ ad_format: list, decision: 'x'.repeat(80), paid: false }, { price_bargain: 0, price_too_much: 1000, plan_choice: 'y'.repeat(80) }]);
  });

  it('refuses a nested value, a bad key, no login, and does not let the props pick the account or price group', async () => {
    const { deps, store, open } = mk(); await open();
    expect((await ev(deps, { plan_choice: { a: 1 } })).status).toBe(400);
    expect((await ev(deps, { 'Plan-1': 'x' })).status).toBe(400);
    expect((await ev(deps, { plan_choice: 'none' }, null)).status).toBe(401);
    await ev(deps, { plan_choice: 'none', uid: 'u2', arm: 'p590' });
    const [e] = await store.userEvents('u1');
    expect(e!.uid).toBe('u1'); expect(e!.arm).toBe(store.users.get('u1')!.arm);
    expect(await store.userEvents('u2')).toEqual([]);
  });
});
