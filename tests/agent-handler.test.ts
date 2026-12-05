// /api/agent (handleAgent) with a fake browser provider and a fake Anthropic client: no Browserbase, no model calls.
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { handleAgent, type Deps } from '../src/experiment/handlers.js';
import { MemoryStore } from '../src/experiment/store.js';
import { MemoryAgentRuns, type AgentKit, type RunView } from '../src/hosted/agent-types.js';
import { BrowserBusy, type BrowserProvider } from '../src/hosted/browserbase.js';

const NOW = Date.UTC(2026, 11, 4, 12, 0, 0);
const LIVE = 'https://www.browserbase.com/devtools-fullscreen/inspector.html?wss=connect.browserbase.com/debug/bb1';

function mk(opts: { createError?: Error } = {}) {
  const calls = { create: 0, connect: 0, released: [] as string[], gotos: [] as string[], model: 0 };
  const page = { goto: async (u: string) => { calls.gotos.push(u); return null; }, url: () => calls.gotos.at(-1) ?? 'about:blank' } as unknown as Page;
  const browser: BrowserProvider = {
    async create() { calls.create++; if (opts.createError) throw opts.createError; return { id: `bb${calls.create}`, connectUrl: 'wss://connect.browserbase.com/x', liveUrl: LIVE }; },
    async connect() { calls.connect++; return { page, disconnect: async () => {} }; },
    async release(id) { calls.released.push(id); },
  };
  const client = { messages: { create: async () => { calls.model++; throw new Error('no model calls in these tests'); } } } as unknown as AgentKit['client'];
  const runs = new MemoryAgentRuns();
  const agent: AgentKit = { browser, runs, client, model: 'test-model', perDay: 2 };
  const deps: Deps = { store: new MemoryStore(() => 0.5), now: () => NOW, env: {}, fetch: async () => new Response('{}', { status: 500 }), agent,
    verify: async (t) => (t.startsWith('tok-') ? { uid: t.slice(4), email: `${t.slice(4)}@example.org` } : null) };
  return { deps, runs, calls };
}
const post = (body: unknown, token: string | null = 'tok-u1') => new Request('http://x/api/agent', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: token ? { authorization: `Bearer ${token}` } : {} });
const get = (id: string, token = 'tok-u1') => new Request(`http://x/api/agent?id=${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${token}` } });
const start = async (deps: Deps, token = 'tok-u1') => (await (await handleAgent(post({ action: 'start', service: 'Netflix', url: 'https://www.netflix.com/account' }, token), deps)).json()) as RunView;

describe('/api/agent', () => {
  it('needs a login, and says the agent is not connected when the site has no agent keys', async () => {
    const { deps } = mk();
    expect((await handleAgent(post({ action: 'start', service: 'Netflix' }, null), deps)).status).toBe(401);
    const r = await handleAgent(post({ action: 'start', service: 'Netflix' }), { ...deps, agent: null });
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ code: 'agent_unavailable' });
  });

  it('start opens the browser on the given page and answers with the run view (live view while logging in)', async () => {
    const { deps, calls, runs } = mk();
    const r = await handleAgent(post({ action: 'start', service: 'Netflix', url: 'https://www.netflix.com/account' }), deps);
    expect(r.status).toBe(200);
    const v = await r.json() as RunView;
    expect(Object.keys(v).sort()).toEqual(['id', 'liveUrl', 'message', 'pending', 'status', 'steps']);
    expect(v).toMatchObject({ status: 'login', liveUrl: LIVE, pending: null, message: null, steps: ['Opened www.netflix.com'] });
    expect(calls.gotos).toEqual(['https://www.netflix.com/account']);
    expect((await runs.get(v.id))!.uid).toBe('u1');
    expect(calls.model).toBe(0);
  });

  it('refuses (422) a service cancelled by phone or in person: no browser, no daily run used; a service whose way varies still starts', async () => {
    const { deps, calls } = mk();
    for (const [service, how] of [['Swisscom', 'by phone'], ['SiriusXM', 'by phone'], ['Equinox', 'in person']]) {
      const r = await handleAgent(post({ action: 'start', service, url: null }), deps);
      expect(r.status, service).toBe(422);
      expect(await r.json()).toEqual({ error: `${service} is cancelled ${how}, so the agent cannot do it. Use the checklist.`, code: 'agent_offline' });
    }
    expect(calls.create).toBe(0);
    expect((await handleAgent(post({ action: 'start', service: 'Anytime Fitness', url: null }), deps)).status).toBe(200);
    expect((await handleAgent(post({ action: 'start', service: 'Netflix', url: 'https://www.netflix.com/account' }), deps)).status).toBe(200);   // perDay 2: the refused ones did not count
  });

  it('refuses bad input with 400', async () => {
    const { deps } = mk();
    for (const body of [{ action: 'start' }, { action: 'start', service: 42 }, { action: 'start', service: '   ' }, { action: 'start', service: 'X', url: 5 }, { action: 'dance', id: 'x' }, 'not json', 'x'.repeat(2001)]) {
      expect((await handleAgent(post(body), deps)).status, JSON.stringify(body).slice(0, 40)).toBe(400);
    }
  });

  it('stops at the daily limit with 429 and the number in plain words', async () => {
    const { deps } = mk();
    await start(deps); await start(deps);
    const r = await handleAgent(post({ action: 'start', service: 'Spotify', url: null }), deps);
    expect(r.status).toBe(429);
    expect(await r.json()).toEqual({ error: 'You have used the agent 2 times today. Use the checklist, or try again tomorrow.', code: 'agent_limit' });
    expect((await handleAgent(post({ action: 'start', service: 'Spotify' }, 'tok-u2'), deps)).status).toBe(200);   // the limit is per account
  });

  it('stops all accounts together at the global daily limit with a true message, and gives the per-account count back', async () => {
    const { deps, runs, calls } = mk();
    deps.agent!.perDayAll = 2;
    await start(deps, 'tok-u1'); await start(deps, 'tok-u2');
    const r = await handleAgent(post({ action: 'start', service: 'Spotify', url: null }, 'tok-u3'), deps);
    expect(r.status).toBe(429);
    expect(await r.json()).toEqual({ error: 'The agent is at its daily limit for everyone today. Use the checklist, or try again tomorrow.', code: 'agent_limit_all' });
    expect(calls.create).toBe(2);                                                   // no browser was opened for it
    expect(await runs.takeDay('u3', '2026-12-04', 1)).toBe(true);                   // u3's own count was not used up
  });

  it('says busy (503) when Browserbase has no browser free, and 502 on any other browser error', async () => {
    const busy = await handleAgent(post({ action: 'start', service: 'Netflix' }), mk({ createError: new BrowserBusy('429') }).deps);
    expect(busy.status).toBe(503);
    expect(await busy.json()).toMatchObject({ code: 'agent_busy' });
    const other = await handleAgent(post({ action: 'start', service: 'Netflix' }), mk({ createError: new Error('boom') }).deps);
    expect(other.status).toBe(502);
    expect(await other.json()).toEqual({ error: 'The agent could not open a browser.', code: 'agent_error' });
  });

  it("answers 404 for another account's run and for unknown ids", async () => {
    const { deps } = mk();
    const v = await start(deps);
    expect((await handleAgent(get(v.id, 'tok-u2'), deps)).status).toBe(404);
    for (const action of ['go', 'step', 'stop']) expect((await handleAgent(post({ action, id: v.id }, 'tok-u2'), deps)).status).toBe(404);
    expect((await handleAgent(post({ action: 'decision', id: v.id, approve: true }, 'tok-u2'), deps)).status).toBe(404);
    expect((await handleAgent(post({ action: 'go', id: 'nope' }), deps)).status).toBe(404);
    expect((await handleAgent(get(v.id), deps)).status).toBe(200);
  });

  it('go moves from login to running; GET reads the same view', async () => {
    const { deps } = mk();
    const v = await start(deps);
    const g = await (await handleAgent(post({ action: 'go', id: v.id }), deps)).json() as RunView;
    expect(g.status).toBe('running');
    expect(await (await handleAgent(get(v.id), deps)).json()).toEqual(g);
  });

  it('GET ends a run older than 18 minutes and releases its browser (a tab left open on the login screen sends nothing else)', async () => {
    const { deps, calls } = mk();
    const v = await start(deps);
    const later = { ...deps, now: () => NOW + 18 * 60_000 + 1 };
    expect(await (await handleAgent(get(v.id), later)).json()).toMatchObject({ status: 'failed', liveUrl: null, message: 'This took too long, so the agent stopped.' });
    expect(calls.released).toEqual(['bb1']);
  });

  it('step while another step holds the lock returns the view unchanged and runs nothing', async () => {
    const { deps, runs, calls } = mk();
    const v = await start(deps);
    const g = await (await handleAgent(post({ action: 'go', id: v.id }), deps)).json() as RunView;
    expect(await runs.claim(v.id, NOW, 60_000)).toBe(true);
    const connects = calls.connect;
    const r = await handleAgent(post({ action: 'step', id: v.id }), deps);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual(g);
    expect(calls.connect).toBe(connects);
    expect(calls.model).toBe(0);
  });

  it('decision stores the answer and puts the run back to running; a non-boolean answer is refused', async () => {
    const { deps, runs } = mk();
    const v = await start(deps);
    await runs.update(v.id, { status: 'awaiting_approval', pending: { name: 'Cancel membership', why: 'ends the plan', page: '/account' } });
    expect((await handleAgent(post({ action: 'decision', id: v.id, approve: 'yes' }), deps)).status).toBe(400);
    const d = await (await handleAgent(post({ action: 'decision', id: v.id, approve: true }), deps)).json() as RunView;
    expect(d.status).toBe('running');
    expect((await runs.get(v.id))!.decision).toBe(true);
  });

  it('stop ends the run, releases the browser and hides the live view', async () => {
    const { deps, calls } = mk();
    const v = await start(deps);
    const s = await (await handleAgent(post({ action: 'stop', id: v.id }), deps)).json() as RunView;
    expect(s).toMatchObject({ status: 'stopped', liveUrl: null });
    expect(calls.released).toEqual(['bb1']);
    // a step on an ended run changes nothing
    expect(await (await handleAgent(post({ action: 'step', id: v.id }), deps)).json()).toMatchObject({ status: 'stopped', liveUrl: null });
    expect(calls.model).toBe(0);
  });
});
