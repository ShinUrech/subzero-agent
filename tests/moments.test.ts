import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { handleEvent, handleResults, handleSession, type Deps } from '../src/experiment/handlers.js';
import finalSurveyConfig, { isFinalRequired, parseForceFrom } from '../src/experiment/final-survey.js';
import { doneMoments, MOMENT_EVENTS, MOMENT_EVENT_TYPES, MOMENT_IDS } from '../src/experiment/moments.js';
import { MemoryStore } from '../src/experiment/store.js';
import { ARMS, PRICE_CHF } from '../src/experiment/plans.js';

const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);
function mk(env: Deps['env'] = {}, now = NOW) {
  const store = new MemoryStore(() => 0.5);
  const deps: Deps = { store, now: () => now, env, fetch: async () => new Response('{}', { status: 500 }), verify: async (t) => (t.startsWith('tok-') ? { uid: t.slice(4), email: `${t.slice(4)}@example.org` } : null) };
  return { store, deps };
}
const post = (body: unknown, token: string | null = 'tok-u1') => new Request('http://x/api', { method: 'POST', body: JSON.stringify(body), headers: token ? { authorization: `Bearer ${token}` } : {} });
const session = async (d: Deps, token = 'tok-u1') => (await handleSession(post({}, token), d)).json() as Promise<{ variant: string; done: string[]; finalAt: number | null; finalRequired: boolean; finalForceFrom: number | null }>;

describe('moments: what the session tells the page', () => {
  it('gives the privacy screen, the finished moments and the final-feedback state; a skip counts as done, except for the final feedback', async () => {
    const { deps, store } = mk();
    const a = await session(deps);
    expect(['review', 'summary']).toContain(a.variant);
    expect(a).toMatchObject({ done: [], finalAt: null, finalRequired: false, finalForceFrom: null });
    expect((await session(deps)).variant).toBe(a.variant);                   // the same screen on every call
    for (const [type, props] of [['m_signup', { occupation: 'student' }], ['guess', { skipped: true }], ['m_privacy', { l_priv_trust: 4 }], ['habits', { skipped: true }], ['survey', { paid: true }], ['m_final', { skipped: true }]] as const) {
      expect((await handleEvent(post({ type, props }), deps)).status).toBe(200);
    }
    expect((await session(deps)).done.sort()).toEqual(['guess', 'habits', 'price', 'privacy', 'signup']);   // "m_final" with skipped:true does not finish the final feedback
    expect(store.users.get('u1')!.finalAt).toBeUndefined();
    await handleEvent(post({ type: 'm_results', props: { found_count: 3 } }), deps); await handleEvent(post({ type: 'm_cancel', props: {} }), deps);
    expect((await session(deps)).done).toEqual(expect.arrayContaining(['results', 'cancel']));
    expect((await session(deps, 'tok-u2')).done).toEqual([]);                // nobody else's events count
  });

  it('the page and the server agree on which events finish which moment (public/moments.js carries a copy of the table)', () => {
    const win: { SZMoments?: { DONE_EVENT: Record<string, string[]> } } = {};
    runInNewContext(readFileSync('public/moments.js', 'utf8'), { window: win, document: {} });
    expect(win.SZMoments!.DONE_EVENT).toEqual(MOMENT_EVENTS);
    expect(doneMoments([], {})).toEqual([]);
    expect(MOMENT_IDS).toEqual(['signup', 'guess', 'privacy', 'results', 'habits', 'cancel', 'sample', 'price', 'final', 'contact']);
  });
});

describe('privacy screens: one per account, balanced', () => {
  it('31 accounts end up within one of each other per screen, independent of the price group, and an account keeps its screen', async () => {
    const { store } = mk();
    for (let i = 0; i < 31; i++) await store.getOrCreateUser({ uid: `u${i}`, email: `u${i}@x.org`, contactOk: false, now: NOW });
    const users = [...store.users.values()], n = (v: string) => users.filter((u) => u.variant === v).length;
    expect(Math.abs(n('review') - n('summary'))).toBeLessThanOrEqual(1);
    expect(users.every((u) => u.variant === 'review' || u.variant === 'summary')).toBe(true);
    const arms = (v: string) => new Set(users.filter((u) => u.variant === v).map((u) => u.arm)).size;
    expect(arms('review')).toBe(3); expect(arms('summary')).toBe(3);         // both screens are tested in every price group
    const before = store.users.get('u3')!.variant;
    expect((await store.getOrCreateUser({ uid: 'u3', email: 'x@x.org', contactOk: true, now: NOW + 1 })).variant).toBe(before);
  });
});

describe('moments: the final feedback', () => {
  it('an answered final feedback calls setFinal once for the signed-in account only; skipping, or a second answer, does not', async () => {
    const { deps, store } = mk();
    const calls: [string, number][] = []; const real = store.setFinal.bind(store);
    store.setFinal = async (uid, at) => { calls.push([uid, at]); return real(uid, at); };
    await session(deps); await session(deps, 'tok-u2');
    await handleEvent(post({ type: 'm_final', props: { skipped: true } }), deps);
    expect(calls).toEqual([]);
    expect((await handleEvent(post({ type: 'm_final', props: { nps: 9, l_easy: 5, open_one_thing: 'x'.repeat(300), uid: 'u2' } }), deps)).status).toBe(200);
    expect(calls).toEqual([['u1', NOW]]);                                     // "uid" in the props is just a prop: only the token decides
    expect(store.users.get('u2')!.finalAt).toBeUndefined();
    await handleEvent(post({ type: 'm_final', props: { nps: 3 } }), deps);
    expect(calls).toHaveLength(1);
    expect((await session(deps))).toMatchObject({ finalAt: NOW, done: ['final'], finalRequired: false });
    expect((await handleEvent(post({ type: 'm_final', props: { nps: 9 } }, null), deps)).status).toBe(401);
  });

  it('the debrief after it names the real price groups (public/moments/final.js keeps a copy of src/experiment/plans.ts)', () => {
    const m = /const PRICES = \[([^\]]*)\]/.exec(readFileSync('public/moments/final.js', 'utf8'));
    expect(m![1]!.split(',').map(Number)).toEqual(ARMS.map((a) => PRICE_CHF[a]));
  });
  it('is mandatory from FINAL_SURVEY_FORCE_FROM until answered; unset or invalid means never', async () => {
    const before = mk({ FINAL_SURVEY_FORCE_FROM: '2026-12-11' }), after = mk({ FINAL_SURVEY_FORCE_FROM: '2026-12-10' }), bad = mk({ FINAL_SURVEY_FORCE_FROM: 'soon' });
    expect((await session(before.deps)).finalRequired).toBe(false);
    const a = await session(after.deps);
    expect(a).toMatchObject({ finalRequired: true, finalForceFrom: Date.UTC(2026, 11, 9, 23, 0, 0) });   // midnight in Zurich (UTC+1 in winter)
    await handleEvent(post({ type: 'm_final', props: { nps: 8 } }), after.deps);
    expect((await session(after.deps)).finalRequired).toBe(false);
    expect(await session(bad.deps)).toMatchObject({ finalRequired: false, finalForceFrom: null });
  });

  it('reads the date: a day starts at midnight in Zurich (summer and winter), a time without an offset is Zurich time, bad values are never', () => {
    expect(parseForceFrom('2026-12-10')).toBe(Date.UTC(2026, 11, 9, 23));
    expect(parseForceFrom('2026-07-01')).toBe(Date.UTC(2026, 5, 30, 22));
    expect(parseForceFrom('2026-07-01T08:30')).toBe(Date.UTC(2026, 6, 1, 6, 30));
    expect(parseForceFrom('2026-12-10T08:30:00Z')).toBe(Date.UTC(2026, 11, 10, 8, 30));
    expect(parseForceFrom('2026-12-10T08:30:00+05:30')).toBe(Date.UTC(2026, 11, 10, 3));
    expect(parseForceFrom('2026-03-29')).toBe(Date.UTC(2026, 2, 28, 23));     // the day Zurich goes to summer time: midnight is still winter time
    for (const x of [undefined, '', 'soon', '2026-02-31', '2026-13-01', '2026-12-10T25:00', '10.12.2026']) expect(parseForceFrom(x)).toBeNull();
    expect(isFinalRequired(null, NOW, false)).toBe(false);
    expect(isFinalRequired(NOW, NOW, false)).toBe(true); expect(isFinalRequired(NOW, NOW - 1, false)).toBe(false); expect(isFinalRequired(NOW, NOW, true)).toBe(false);
    expect(finalSurveyConfig({ FINAL_SURVEY_FORCE_FROM: '2026-12-10' }).forceFromMs).toBe(Date.UTC(2026, 11, 9, 23));
    expect(finalSurveyConfig({}).forceFromMs).toBeNull();
  });
});

describe('moments: what an event may carry', () => {
  it('knows every moment event type; open text and option lists may be longer, scales and prices are range-checked, the other rules stay', async () => {
    const { deps, store } = mk();
    await session(deps);
    for (const type of MOMENT_EVENT_TYPES) expect((await handleEvent(post({ type, props: {} }), deps)).status).toBe(200);
    const last = () => store.events.at(-1)!.props;
    const ev = (props: Record<string, unknown>) => handleEvent(post({ type: 'm_final', props: { skipped: true, ...props } }), deps);
    await ev({ open_one_thing: 'a'.repeat(400), open_worry: 'b'.repeat(100), missed: 'c'.repeat(400), plan_choice: 'd'.repeat(100), banks: 'ubs, postfinance, raiffeisen, cantonal, revolut, neobank_ch, wise, foreign, other' });
    expect(String(last().open_one_thing)).toHaveLength(280); expect(String(last().open_worry)).toHaveLength(100); expect(String(last().missed)).toHaveLength(280);
    expect(String(last().plan_choice)).toHaveLength(80);                     // every other string: still 80
    expect(last().banks).toBe('ubs, postfinance, raiffeisen, cantonal, revolut, neobank_ch, wise, foreign, other');   // 81 characters: the whole list of banks fits
    await ev({ l_easy: 5, l_again: 6, l_needs: 0, l_priv_see: 2.5, nps: 10, l_understand: 1 }); expect(last()).toEqual({ skipped: true, l_easy: 5, nps: 10, l_understand: 1 });
    await ev({ nps: 11 }); expect(last().nps).toBeUndefined();
    await ev({ price_bargain: 2.5, price_too_much: 5000 }); expect(last().price_bargain).toBe(2.5); expect(last().price_too_much).toBeUndefined();
    await ev({ right_count: 3, wrong_count: 2.5, missed_count: 300 }); expect(last().right_count).toBe(3); expect(last().wrong_count).toBeUndefined(); expect(last().missed_count).toBeUndefined();
    const all = Object.fromEntries(['l_easy', 'l_understand', 'l_needs', 'l_again', 'pmf', 'nps', 'data_pref', 'open_one_thing', 'open_worry', 'followup_ok', 'launch_ok'].map((k) => [k, 1]));
    expect((await handleEvent(post({ type: 'm_final', props: all }), deps)).status).toBe(200);   // the longest moment: 11 answers fit in the 12 properties
    expect((await handleEvent(post({ type: 'm_final', props: { ...all, skipped: true, variant: 'review' } }), deps)).status).toBe(400);   // 13 do not
    expect((await handleEvent(post({ type: 'm_final', props: { open_worry: { a: 1 } } }), deps)).status).toBe(400);
  });

  it('the results page has a place for the moment summaries', async () => {
    const { deps } = mk({ ADMIN_CODE: 'team-code' });
    const out = await (await handleResults(new Request('http://x/api/results', { headers: { 'x-admin-code': 'team-code' } }), deps)).json() as { moments: unknown };
    expect(Object.keys(out.moments as object)).toEqual(['signup', 'privacy', 'results', 'cancel', 'price', 'final']);   // summaries (src/experiment/handlers.ts momentsSummary), empty without events
  });
});
