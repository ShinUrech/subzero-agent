import { describe, expect, it } from 'vitest';
import { handleEvent, handleSession, type Deps } from '../src/experiment/handlers.js';
import finalSurveyConfig, { isFinalRequired, parseForceFrom } from '../src/experiment/final-survey.js';
import { MemoryStore } from '../src/experiment/store.js';

// The final feedback, server side: FINAL_SURVEY_FORCE_FROM (unset, invalid, date, date-time), answered early, answered after, and the m_final event.
const zurich = (y: number, mo: number, d: number, hh = 0, mi = 0) => Date.UTC(y, mo - 1, d, hh, mi);   // helper for readability: UTC instants
function mk(env: Deps['env'], now: number) {
  const c = { now };
  const store = new MemoryStore(() => 0.5);
  const deps: Deps = { store, now: () => c.now, env, fetch: async () => new Response('{}', { status: 500 }), verify: async (t) => (t.startsWith('tok-') ? { uid: t.slice(4), email: `${t.slice(4)}@example.org` } : null) };
  return { store, deps, c };
}
const post = (body: unknown, token = 'tok-u1') => new Request('http://x/api', { method: 'POST', body: JSON.stringify(body), headers: { authorization: `Bearer ${token}` } });
type S = { done: string[]; finalAt: number | null; finalRequired: boolean; finalForceFrom: number | null };
const session = async (d: Deps, token = 'tok-u1') => (await handleSession(post({}, token), d)).json() as Promise<S>;
const answer = (d: Deps, props: Record<string, unknown>, token = 'tok-u1') => handleEvent(post({ type: 'm_final', props }, token), d);

describe('final feedback: FINAL_SURVEY_FORCE_FROM', () => {
  it('unset, empty, blank or invalid values never force it', async () => {
    for (const v of [undefined, '', '   ', 'soon', 'tomorrow', '2026-02-31', '2026-13-01', '2026-00-10', '2026-12-32', '2026-12-10T24:00', '2026-12-10T08:60', '2026-12-10T08:30:00+99:99', '10.12.2026', '2026-12', '1999-01-01', 'NaN', '0']) {
      const { deps } = mk({ FINAL_SURVEY_FORCE_FROM: v }, Date.UTC(2030, 0, 1));
      expect(parseForceFrom(v)).toBeNull();
      expect(await session(deps)).toMatchObject({ finalRequired: false, finalForceFrom: null });
    }
    expect((await session(mk({}, Date.UTC(2030, 0, 1)).deps)).finalRequired).toBe(false);
  });

  it('a date-only value is the start of that day in Europe/Zurich, in winter and in summer', async () => {
    expect(parseForceFrom('2026-12-10')).toBe(zurich(2026, 12, 9, 23));      // UTC+1
    expect(parseForceFrom('2026-07-01')).toBe(zurich(2026, 6, 30, 22));      // UTC+2
    expect(parseForceFrom(' 2026-12-10 ')).toBe(zurich(2026, 12, 9, 23));
    expect(parseForceFrom('2026-03-29')).toBe(zurich(2026, 3, 28, 23));      // clocks go forward at 02:00, midnight is still winter time
    expect(parseForceFrom('2026-10-25')).toBe(zurich(2026, 10, 24, 22));     // clocks go back at 03:00, midnight is still summer time
    const env = { FINAL_SURVEY_FORCE_FROM: '2026-12-10' };
    const before = mk(env, zurich(2026, 12, 9, 22, 59)), at = mk(env, zurich(2026, 12, 9, 23, 0)), later = mk(env, zurich(2027, 1, 5));
    expect(await session(before.deps)).toMatchObject({ finalRequired: false, finalForceFrom: zurich(2026, 12, 9, 23) });
    expect(await session(at.deps)).toMatchObject({ finalRequired: true, finalForceFrom: zurich(2026, 12, 9, 23) });
    expect((await session(later.deps)).finalRequired).toBe(true);
  });

  it('a date-time without an offset is Zurich time, with Z or an offset it is exact', async () => {
    expect(parseForceFrom('2026-12-10T08:30')).toBe(zurich(2026, 12, 10, 7, 30));
    expect(parseForceFrom('2026-12-10T08:30:15')).toBe(zurich(2026, 12, 10, 7, 30) + 15_000);
    expect(parseForceFrom('2026-12-10 08:30')).toBe(zurich(2026, 12, 10, 7, 30));
    expect(parseForceFrom('2026-07-01T08:30')).toBe(zurich(2026, 7, 1, 6, 30));
    expect(parseForceFrom('2026-12-10T08:30:00Z')).toBe(zurich(2026, 12, 10, 8, 30));
    expect(parseForceFrom('2026-12-10T08:30:00+05:30')).toBe(zurich(2026, 12, 10, 3));
    expect(parseForceFrom('2026-12-10T08:30:00-0800')).toBe(zurich(2026, 12, 10, 16, 30));
    expect(parseForceFrom('2026-03-29T01:59')).toBe(zurich(2026, 3, 29, 0, 59));   // still winter time
    expect(parseForceFrom('2026-03-29T03:00')).toBe(zurich(2026, 3, 29, 1, 0));    // first minute of summer time
    const env = { FINAL_SURVEY_FORCE_FROM: '2026-12-10T08:30' };
    expect((await session(mk(env, zurich(2026, 12, 10, 7, 29)).deps)).finalRequired).toBe(false);
    expect((await session(mk(env, zurich(2026, 12, 10, 7, 30)).deps)).finalRequired).toBe(true);
  });

  it('isFinalRequired and finalSurveyConfig are pure: only a valid, passed date and an unanswered account', () => {
    const T = zurich(2026, 12, 10);
    expect(isFinalRequired(null, T, false)).toBe(false);
    expect(isFinalRequired(T, T - 1, false)).toBe(false);
    expect(isFinalRequired(T, T, false)).toBe(true);
    expect(isFinalRequired(T, T + 1e9, true)).toBe(false);
    expect(finalSurveyConfig({ FINAL_SURVEY_FORCE_FROM: '2026-12-10' }).forceFromMs).toBe(zurich(2026, 12, 9, 23));
    expect(finalSurveyConfig({ FINAL_SURVEY_FORCE_FROM: 'x' }).forceFromMs).toBeNull();
    expect(finalSurveyConfig({}).forceFromMs).toBeNull();
  });
});

describe('final feedback: answering', () => {
  const env = { FINAL_SURVEY_FORCE_FROM: '2026-12-10' };
  const BEFORE = zurich(2026, 12, 5, 12), AFTER = zurich(2026, 12, 12, 12);

  it('answered early: finalAt is set, and the date passing later never forces it on that account (others are forced)', async () => {
    const { deps, store, c } = mk(env, BEFORE);
    await session(deps); await session(deps, 'tok-u2');
    expect(await session(deps)).toMatchObject({ finalRequired: false, finalAt: null, done: [] });
    expect((await answer(deps, { l_easy: 4, nps: 9, forced: false })).status).toBe(200);
    expect(store.users.get('u1')!.finalAt).toBe(BEFORE);
    expect(await session(deps)).toMatchObject({ finalAt: BEFORE, done: ['final'], finalRequired: false });
    c.now = AFTER;
    expect(await session(deps)).toMatchObject({ finalAt: BEFORE, finalRequired: false });
    expect(await session(deps, 'tok-u2')).toMatchObject({ finalAt: null, finalRequired: true });
  });

  it('answered after the date: required until the answer, then lifted for good', async () => {
    const { deps, store, c } = mk(env, AFTER);
    expect(await session(deps)).toMatchObject({ finalRequired: true, finalAt: null });
    expect(await session(deps)).toMatchObject({ finalRequired: true });      // asking again does not lift it
    expect((await answer(deps, { skipped: true })).status).toBe(200);        // a stray skip is stored but is not an answer
    expect(await session(deps)).toMatchObject({ finalRequired: true, finalAt: null });
    expect(store.users.get('u1')!.finalAt).toBeUndefined();
    expect((await answer(deps, { l_again: 5, forced: true })).status).toBe(200);
    expect(await session(deps)).toMatchObject({ finalRequired: false, finalAt: AFTER });
    c.now = AFTER + 86_400_000 * 40;
    expect(await session(deps)).toMatchObject({ finalRequired: false, finalAt: AFTER });
  });

  it('the answer is stored with the account\'s own uid, a second answer keeps the first finalAt, and an anonymous call is refused', async () => {
    const { deps, store, c } = mk(env, AFTER);
    await session(deps);
    await answer(deps, { nps: 2, uid: 'u9' });
    c.now = AFTER + 5000;
    await answer(deps, { nps: 3 });
    expect(store.users.get('u1')!.finalAt).toBe(AFTER);
    expect(store.events.filter((e) => e.type === 'm_final').map((e) => [e.uid, e.props.nps])).toEqual([['u1', 2], ['u1', 3]]);
    const anon = await handleEvent(new Request('http://x/api', { method: 'POST', body: JSON.stringify({ type: 'm_final', props: { nps: 1 } }) }), deps);
    expect(anon.status).toBe(401);
  });

  it('a full answer (11 questions + forced) is kept whole; texts are clipped at 280, out-of-range scales are dropped; 13 props are refused', async () => {
    const { deps, store } = mk({}, BEFORE);
    await session(deps); await session(deps, 'tok-u3');
    const full = { l_easy: 5, l_understand: 4, l_needs: 3, l_again: 2, pmf: 'very', nps: 10, data_pref: 'statement', open_one_thing: 'x'.repeat(200), open_worry: 'y', followup_ok: true, launch_ok: true, forced: false };
    expect(Object.keys(full)).toHaveLength(12);
    expect((await answer(deps, full)).status).toBe(200);
    expect(store.events.at(-1)!.props).toEqual(full);
    await answer(deps, { open_one_thing: 'z'.repeat(500), nps: 11, l_easy: 6, l_again: 0 }, 'tok-u3');
    const last = store.events.at(-1)!.props;
    expect(String(last.open_one_thing)).toHaveLength(280); expect(last.nps).toBeUndefined(); expect(last.l_easy).toBeUndefined(); expect(last.l_again).toBeUndefined();
    expect((await answer(deps, { ...full, extra_key: 1 })).status).toBe(400);
  });
});
