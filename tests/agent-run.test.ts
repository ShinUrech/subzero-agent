import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { decideRun, expireIfOld, goRun, MAX_TURNS, RUN_MAX_MS, startRun, STEP_MS, stepRun, stopRun, view } from '../src/hosted/agent-run.js';
import { AgentLimit, MemoryAgentRuns, type AgentKit, type AgentRun } from '../src/hosted/agent-types.js';
import { BrowserBusy, type BrowserProvider } from '../src/hosted/browserbase.js';

// A tiny service: home (link "Account") -> account (button "Cancel subscription") -> cancelled. `hits` counts real cancellations.
let server: Server, base = '', hits = 0, browser: Browser, page: Page;
const PAGES: Record<string, string> = {
  '/': '<h1>Home</h1><a href="/account">Account</a>',
  '/account': '<h1>Your plan</h1><button onclick="location.href=\'/cancelled\'">Cancel subscription</button><a href="/">Home</a>',
  '/cancelled': '<h1>Your subscription is cancelled</h1><a href="/">Home</a>',
  '/survey': '<h1>Why are you leaving?</h1><label><input type="radio" name="r"> Other</label><label>Reason <select id="s"><option>Pick one</option><option>Too expensive</option></select></label><div role="status">One more step.</div>',
};
beforeAll(async () => {
  server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0]!;
    if (path === '/cancelled') hits++;
    res.writeHead(PAGES[path] ? 200 : 404, { 'content-type': 'text/html' }).end(`<!doctype html><title>t</title>${PAGES[path] ?? 'no'}`);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  page = await (await browser.newContext()).newPage();
});
afterAll(async () => { await browser.close(); server.close(); });

type Call = { tool: string; input?: Record<string, unknown> };
/** A scripted stand-in for the Claude API: each request gets the next tool call; requests are recorded. */
function fakeClient(script: Call[], over: { stop_reason?: string; before?: (n: number) => Promise<void> } = {}) {
  const requests: Record<string, any>[] = [], options: unknown[] = [];   // eslint-disable-line @typescript-eslint/no-explicit-any
  let i = 0;
  const client = { messages: { create: async (req: Record<string, any>, opts?: unknown) => {   // eslint-disable-line @typescript-eslint/no-explicit-any
    requests.push({ ...req, messages: JSON.parse(JSON.stringify(req.messages)) }); options.push(opts);
    await over.before?.(requests.length);
    const step = script[i++];
    const usage = { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    if (!step) return { stop_reason: over.stop_reason ?? 'end_turn', usage, content: [{ type: 'text', text: 'done' }] };
    return { stop_reason: over.stop_reason ?? 'tool_use', usage, content: [{ type: 'tool_use', id: `t${i}`, name: step.tool, input: step.input ?? {} }] };
  } } };
  return { client: client as never, requests, options };
}

/** Browserbase stand-in: connect() hands out `page` (a stub during startRun, so nothing goes to the internet). */
function fakeBrowser() {
  const gotos: string[] = [], released: string[] = [];
  const stub = { goto: async (u: string) => { gotos.push(u); return null; } } as unknown as Page;
  const b = {
    gotos, released, page: stub, fail: null as Error | null, created: 0,
    create: async () => { b.created++; return { id: 'bb1', connectUrl: 'wss://connect.browserbase.com?apiKey=SECRET', liveUrl: 'https://www.browserbase.com/devtools-fullscreen/x' }; },
    connect: async () => { if (b.fail) throw b.fail; return { page: b.page, disconnect: async () => {} }; },
    release: async (id: string) => { released.push(id); },
  };
  return b;
}

let fb: ReturnType<typeof fakeBrowser>, runs: MemoryAgentRuns;
const kitWith = (client: unknown, perDay = 3): AgentKit => ({ browser: fb as BrowserProvider, runs, client: client as never, model: 'claude-sonnet-5-5', perDay });
const T0 = Date.UTC(2026, 11, 4, 12);
const get = async (id: string) => (await runs.get(id))!;
beforeEach(() => { fb = fakeBrowser(); runs = new MemoryAgentRuns(); });

/** Start a run, put the real page on `path` of the local service, and let the agent go (as after the tester's login). */
async function running(kit: AgentKit, path = '/') {
  const v = await startRun(kit, 'u1', { service: 'Streamy', url: null }, T0);
  fb.page = page;
  await page.goto(base + path);
  await goRun(kit, await get(v.id), T0);
  return v.id;
}
const step = async (kit: AgentKit, id: string, budget = 60_000, now = T0 + 1000) => { await runs.claim(id, now, 60_000); return stepRun(kit, await get(id), now, budget); };

describe('hosted agent run: start', () => {
  it('opens the browser on a search for the cancel page when the URL is not a public https page, and returns the view', async () => {
    const kit = kitWith(fakeClient([]).client);
    for (const url of [null, 'http://streamy.com/', 'https://localhost/x', 'https://10.0.0.1/', 'https://intranet/', 'https://a.internal/', 'https://10.0.0.1.nip.io/', 'https://192-168-1-1.sslip.io/', 'https://x.xip.io/', 'https://printer.local/', 'https://app.localhost/', 'nonsense']) {
      const v = await startRun(kit, 'u' + url, { service: 'Streamy', url }, T0);
      expect((await get(v.id)).startUrl).toBe('https://www.google.com/search?q=cancel%20Streamy%20subscription');
    }
    expect(fb.gotos.at(-1)).toBe('https://www.google.com/search?q=cancel%20Streamy%20subscription');
    const v = await startRun(kit, 'u9', { service: '  Stre\u0000amy\n ', url: 'https://www.streamy.com/account' }, T0);
    expect(v).toEqual({ id: v.id, status: 'login', steps: ['Opened www.streamy.com'], liveUrl: 'https://www.browserbase.com/devtools-fullscreen/x', pending: null, message: null });
    const r = await get(v.id);
    expect(r).toMatchObject({ service: 'Streamy', startUrl: 'https://www.streamy.com/account', bbId: 'bb1', uid: 'u9', day: '2026-12-04', turns: 0, messages: '', lockUntil: 0 });
    expect(r).not.toHaveProperty('expireAt');   // run documents are kept: no Firestore TTL
    expect(fb.gotos.at(-1)).toBe('https://www.streamy.com/account');
    await expect(startRun(kit, 'u9', { service: ' \u0001 ', url: null }, T0)).rejects.toThrow('service');
    expect((await startRun(kit, 'u9', { service: 'x'.repeat(80), url: null }, T0)).id).toBeTruthy();
  });

  it('daily limit holds for starts sent at the same time; a start that could not open a browser gives its run back', async () => {
    const kit = kitWith(fakeClient([]).client, 3);
    const out = await Promise.allSettled(Array.from({ length: 10 }, () => startRun(kit, 'u1', { service: 'Streamy', url: null }, T0)));
    expect(out.filter((o) => o.status === 'fulfilled')).toHaveLength(3);
    expect(out.filter((o) => o.status === 'rejected' && o.reason instanceof AgentLimit)).toHaveLength(7);
    expect(fb.created).toBe(3);
    const one = kitWith(fakeClient([]).client, 1), create = fb.create;
    fb.create = async () => { throw new BrowserBusy('busy'); };
    await expect(startRun(one, 'u2', { service: 'Streamy', url: null }, T0)).rejects.toBeInstanceOf(BrowserBusy);
    fb.create = create;
    expect((await startRun(one, 'u2', { service: 'Streamy', url: null }, T0)).status).toBe('login');
  });

  it('daily limit: AgentLimit and no new browser; BrowserBusy passes through', async () => {
    const kit = kitWith(fakeClient([]).client, 1);
    await startRun(kit, 'u1', { service: 'Streamy', url: null }, T0);
    await expect(startRun(kit, 'u1', { service: 'Streamy', url: null }, T0 + 1000)).rejects.toBeInstanceOf(AgentLimit);
    expect(fb.created).toBe(1);
    await startRun(kit, 'u1', { service: 'Streamy', url: null }, T0 + 86_400_000);   // next UTC day
    fb.create = async () => { throw new BrowserBusy('busy'); };
    await expect(startRun(kit, 'u2', { service: 'Streamy', url: null }, T0)).rejects.toBeInstanceOf(BrowserBusy);
  });
});

describe('hosted agent run: steps', () => {
  it('go: nothing happens before the tester is logged in; a navigation click needs no approval; finish releases the browser', async () => {
    const fc = fakeClient([{ tool: 'look' }, { tool: 'click', input: { name: 'Account', why: 'open the account' } }, { tool: 'finish', input: { why: 'no cancel needed' } }]);
    const kit = kitWith(fc.client);
    const v = await startRun(kit, 'u1', { service: 'Streamy', url: null }, T0);
    fb.page = page; await page.goto(base + '/');
    expect((await step(kit, v.id)).status).toBe('login');
    expect(fc.requests).toHaveLength(0);
    expect((await goRun(kit, await get(v.id), T0)).status).toBe('running');
    const out = await step(kit, v.id);
    expect(out.status).toBe('finished');
    expect(out.steps).toEqual(['Opened www.google.com', 'Looked at /', 'Clicked "Account"', 'Done: no cancel needed']);
    expect(out.liveUrl).toBeNull();
    expect(page.url()).toBe(base + '/account');
    expect(fb.released).toEqual(['bb1']);
    expect(await get(v.id)).toMatchObject({ messages: '', connectUrl: '', lockUntil: 0, turns: 3 });
    // the request: generic prompt plus the logged-in note, the five tools, wait says 10 seconds
    const req = fc.requests[0]!;
    expect(req.system[0].text).toContain('THEIR OWN Streamy subscription');
    expect(req.system[0].text).toContain('normally logged in already');
    expect(req.tools.map((t: { name: string }) => t.name)).toEqual(['look', 'click', 'choose', 'wait', 'finish']);
    expect(req.tools[3].description).toContain('10 seconds');
    expect(req.tool_choice).toEqual({ type: 'auto', disable_parallel_tool_use: true });
    expect(req.max_tokens).toBe(4096);
  });

  it('a risky click pauses for the tester; approve: the next step makes the click', async () => {
    const fc = fakeClient([{ tool: 'click', input: { name: 'Cancel subscription', why: 'cancel it' } }, { tool: 'finish', input: { why: 'cancelled' } }]);
    const kit = kitWith(fc.client);
    const id = await running(kit, '/account');
    hits = 0;
    let v = await step(kit, id);
    expect(v.status).toBe('awaiting_approval');
    expect(v.pending).toEqual({ name: 'Cancel subscription', why: 'cancel it', page: '/account' });
    expect(v.liveUrl).toBeTruthy();
    expect(hits).toBe(0);
    v = await step(kit, id);   // no answer yet: nothing happens
    expect(v.status).toBe('awaiting_approval');
    expect(fc.requests).toHaveLength(1);
    v = await decideRun(kit, await get(id), true, T0 + 2000);
    expect(v).toMatchObject({ status: 'running', pending: null });
    v = await step(kit, id);
    expect(hits).toBe(1);
    expect(v.status).toBe('finished');
    expect(v.steps).toContain('Clicked "Cancel subscription"');
    expect(JSON.stringify(fc.requests[1]!.messages)).toContain('PAGE: /cancelled');   // the model saw the result of the click
    expect(fc.requests).toHaveLength(2);   // the approved click was not a new model turn
  });

  it('decline: a no ends the run as declined at once, closes the browser, and the model gets no more turns', async () => {
    const fc = fakeClient([{ tool: 'click', input: { name: 'Cancel subscription', why: 'cancel it' } }, { tool: 'finish', input: { why: 'owner said no' } }]);
    const kit = kitWith(fc.client);
    const id = await running(kit, '/account');
    hits = 0;
    expect((await step(kit, id)).status).toBe('awaiting_approval');
    const v = await decideRun(kit, await get(id), false, T0 + 2000);
    expect(v).toMatchObject({ status: 'declined', liveUrl: null, pending: null });
    expect(v.steps).toContain('Did not click "Cancel subscription" (you said no)');
    expect(fb.released).toEqual(['bb1']);
    expect(await get(id)).toMatchObject({ declined: true, messages: '', connectUrl: '', decision: null });
    expect((await step(kit, id)).status).toBe('declined');
    expect(hits).toBe(0);
    expect(fc.requests).toHaveLength(1);
  });

  it('a choice pauses for the tester like a risky click (kind choose); yes: the next step makes it; the step says what was chosen', async () => {
    const fc = fakeClient([{ tool: 'choose', input: { name: 'Reason', option: 'Too expensive', why: 'a neutral reason' } }, { tool: 'choose', input: { name: 'Other', option: '', why: 'also asked' } }, { tool: 'finish', input: { why: 'done' } }]);
    const kit = kitWith(fc.client);
    const id = await running(kit, '/survey');
    let v = await step(kit, id);
    expect(v).toMatchObject({ status: 'awaiting_approval', pending: { name: 'Reason', option: 'Too expensive', kind: 'choose', why: 'a neutral reason', page: '/survey' } });
    expect(await page.locator('#s').inputValue()).toBe('Pick one');
    await decideRun(kit, await get(id), true, T0 + 2000);
    v = await step(kit, id);
    expect(await page.locator('#s').inputValue()).toBe('Too expensive');
    expect(v).toMatchObject({ status: 'awaiting_approval', pending: { name: 'Other', option: '', kind: 'choose' } });   // the second choice is asked about too
    expect(v.steps).toContain('Chose "Too expensive" in "Reason"');
    expect(JSON.stringify(fc.requests[1]!.messages)).toContain('status: One more step.');   // the model reads the page text after the choice
    v = await decideRun(kit, await get(id), false, T0 + 3000);
    expect(v.status).toBe('declined');
    expect(v.steps).toContain('Did not choose "Other" (you said no)');
    expect(await page.getByRole('radio', { name: 'Other' }).isChecked()).toBe(false);
  });

  it("the agent's prompt carries the service's hint and way to cancel from cancel-pages.json (same matching as the page)", async () => {
    const fc = fakeClient([{ tool: 'finish', input: { why: 'x' } }]);
    const kit = kitWith(fc.client);
    for (const [service, has] of [['AMAZON PRIME MEMBERSHIP', 'Amazon Prime is cancelled online. Expect several confirmation screens and retention offers.'],
      ['SiriusXM radio', 'SiriusXM is cancelled by phone, not online. Cancel by phone and expect discount offers. If the pages offer no way to cancel online'],
      ['Streamy', null]] as const) {
      const v = await startRun(kit, 'u-' + service, { service, url: null }, T0);
      fb.page = page; await page.goto(base + '/');
      await goRun(kit, await get(v.id), T0);
      await step(kit, v.id);
      const sys = fc.requests.at(-1)!.system[0].text as string;
      if (has) expect(sys).toContain('Hint from the service guide: ' + has); else expect(sys).not.toContain('Hint from the service guide');
      fc.requests.length = 0;
      fb.page = { goto: async () => null } as unknown as Page;
    }
  });

  it('an allowed click is used up before it is made: if the step dies after the click, the retried step asks again', async () => {
    let saved: AgentRun | null = null, id = '';
    // The model call after the approved click: note what the store holds right then, then die (as when Vercel ends the function).
    const fc = fakeClient([{ tool: 'click', input: { name: 'Cancel subscription', why: 'cancel it' } }], { before: async (n) => { if (n === 2) { saved = await get(id); throw new Error('killed'); } } });
    const kit = kitWith(fc.client);
    id = await running(kit, '/account');
    hits = 0;
    await step(kit, id);
    await decideRun(kit, await get(id), true, T0 + 2000);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await step(kit, id);
    vi.mocked(console.error).mockRestore();
    expect(hits).toBe(1);
    expect(saved).toMatchObject({ status: 'running', decision: null, pending: null });
    // Nothing of the killed step was saved but that: put it back, on a page that still shows a button with the same name (a confirm box).
    runs.runs.set(id, { ...saved!, lockUntil: 0 });
    await page.goto(base + '/account');
    const v = await step(kit, id);
    expect(v).toMatchObject({ status: 'awaiting_approval', pending: { name: 'Cancel subscription', page: '/account' } });
    expect(hits).toBe(1);   // not clicked again without a new yes
  });

  it('keeps a step short: page waits capped at 5 s, model calls 20 s with one retry, new turns only for STEP_MS', async () => {
    const fc = fakeClient([{ tool: 'look' }, { tool: 'finish', input: { why: 'x' } }]);
    const kit = kitWith(fc.client);
    const id = await running(kit);
    const spy = vi.spyOn(page, 'setDefaultTimeout');
    await runs.claim(id, T0 + 1000, 60_000);
    expect((await stepRun(kit, await get(id), T0 + 1000)).status).toBe('finished');
    expect(spy).toHaveBeenCalledWith(5_000);
    spy.mockRestore(); page.setDefaultTimeout(30_000);
    expect(fc.options).toEqual([{ timeout: 20_000, maxRetries: 1 }, { timeout: 20_000, maxRetries: 1 }]);
    expect(STEP_MS).toBe(10_000);
  });

  it('budget: with no time left each step does one model turn, and the conversation carries over', async () => {
    const fc = fakeClient([{ tool: 'look' }, { tool: 'click', input: { name: 'Account', why: 'go' } }, { tool: 'finish', input: { why: 'ok' } }]);
    const kit = kitWith(fc.client);
    const id = await running(kit);
    expect((await step(kit, id, 0)).status).toBe('running');
    expect(fc.requests).toHaveLength(1);
    expect((await get(id)).lockUntil).toBe(0);
    expect((await step(kit, id, 0)).status).toBe('running');
    expect(fc.requests[1]!.messages).toHaveLength(3);   // Begin, look, its result
    expect((await step(kit, id, 0)).status).toBe('finished');
    expect(fc.requests).toHaveLength(3);
  });

  it('turn limit ends the run as failed', async () => {
    const fc = fakeClient([{ tool: 'look' }, { tool: 'look' }]);
    const kit = kitWith(fc.client);
    const id = await running(kit);
    await runs.update(id, { turns: MAX_TURNS - 1 });
    const v = await step(kit, id);
    expect(fc.requests).toHaveLength(1);
    expect(v.status).toBe('failed');
    expect(v.message).toContain('too many steps');
    expect(fb.released).toEqual(['bb1']);
  });

  it('a model refusal ends the run as failed with a plain message', async () => {
    const fc = fakeClient([{ tool: 'look' }], { stop_reason: 'refusal' });
    const kit = kitWith(fc.client);
    const id = await running(kit);
    const v = await step(kit, id);
    expect(v).toMatchObject({ status: 'failed', liveUrl: null, message: 'The AI model would not do this, so the agent stopped. Nothing more was clicked.' });
    expect((await get(id)).messages).toBe('');
  });

  it('an error in a step fails the run without showing or logging the connect URL', async () => {
    const kit = kitWith(fakeClient([]).client);
    const id = await running(kit);
    fb.fail = new Error('connect failed: wss://connect.browserbase.com?apiKey=SECRET');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const v = await step(kit, id);
    expect(v).toMatchObject({ status: 'failed', message: 'The agent stopped because of an error. Nothing more was clicked.' });
    expect(JSON.stringify(log.mock.calls)).not.toContain('SECRET');
    log.mockRestore();
  });
});

describe('hosted agent run: stop, expiry, lock', () => {
  it('stop ends the run and releases the browser; later steps do nothing', async () => {
    const fc = fakeClient([{ tool: 'look' }]);
    const kit = kitWith(fc.client);
    const id = await running(kit);
    const v = await stopRun(kit, await get(id), T0 + 1000);
    expect(v).toMatchObject({ status: 'stopped', liveUrl: null });
    expect(fb.released).toEqual(['bb1']);
    expect((await step(kit, id)).status).toBe('stopped');
    expect(fc.requests).toHaveLength(0);
  });

  it('a Stop pressed during a step wins: the step does not bring the run back or write the conversation again', async () => {
    let id = '';
    const kit: AgentKit = kitWith(fakeClient([{ tool: 'look' }, { tool: 'look' }], { before: async () => { await stopRun(kit, await get(id), T0 + 1500); } }).client);
    id = await running(kit);
    const v = await step(kit, id);
    expect(v).toMatchObject({ status: 'stopped', liveUrl: null });
    expect(await get(id)).toMatchObject({ status: 'stopped', messages: '', connectUrl: '', lockUntil: 0 });
    expect(fb.released).toEqual(['bb1']);
    expect(await runs.updateLive(id, { status: 'running', messages: '[]' })).toBe(false);   // the save is refused once the run has ended
    expect((await get(id)).status).toBe('stopped');
  });

  it('a run older than RUN_MAX_MS ends as failed before anything else', async () => {
    const fc = fakeClient([{ tool: 'look' }]);
    const kit = kitWith(fc.client);
    const id = await running(kit);
    const v = await step(kit, id, 60_000, T0 + RUN_MAX_MS + 1);
    expect(v).toMatchObject({ status: 'failed', message: 'This took too long, so the agent stopped.', liveUrl: null });
    expect(fc.requests).toHaveLength(0);
    expect(fb.released).toEqual(['bb1']);
    expect(view(await get(id)).status).toBe('failed');
  });

  it('read (GET): an overdue run left on the login or approval screen is ended and its browser released; a run in time is only read', async () => {
    const kit = kitWith(fakeClient([]).client);
    const v = await startRun(kit, 'u1', { service: 'Streamy', url: null }, T0);
    expect(await expireIfOld(kit, await get(v.id), T0 + RUN_MAX_MS)).toEqual(v);
    expect(fb.released).toEqual([]);
    await runs.update(v.id, { status: 'awaiting_approval', pending: { name: 'Cancel', why: '', page: '/' } });
    expect(await expireIfOld(kit, await get(v.id), T0 + RUN_MAX_MS + 1)).toMatchObject({ status: 'failed', message: 'This took too long, so the agent stopped.', liveUrl: null, pending: null });
    expect(fb.released).toEqual(['bb1']);
    expect(await get(v.id)).toMatchObject({ status: 'failed', messages: '', connectUrl: '' });
  });

  it('a start that finds no free browser ends overdue live runs (releasing their browsers) and tries once more', async () => {
    const kit = kitWith(fakeClient([]).client, 5);
    const old = await startRun(kit, 'u1', { service: 'Streamy', url: null }, T0);
    const young = await startRun(kit, 'u2', { service: 'Streamy', url: null }, T0 + RUN_MAX_MS);
    const done = await startRun(kit, 'u3', { service: 'Streamy', url: null }, T0);
    await stopRun(kit, await get(done.id), T0 + 1);
    fb.released.length = 0;
    const create = fb.create;
    let busy = 1;
    fb.create = async () => { if (busy-- > 0) throw new BrowserBusy('busy'); return create(); };
    expect((await startRun(kit, 'u4', { service: 'Streamy', url: null }, T0 + RUN_MAX_MS + 1)).status).toBe('login');
    expect(await get(old.id)).toMatchObject({ status: 'failed', message: 'This took too long, so the agent stopped.' });
    expect((await get(young.id)).status).toBe('login');
    expect((await get(done.id)).status).toBe('stopped');
    expect(fb.released).toEqual(['bb1']);
    // nothing overdue: the busy error goes to the caller without a second try
    busy = 1; const before = fb.created;
    await expect(startRun(kit, 'u5', { service: 'Streamy', url: null }, T0 + RUN_MAX_MS + 2)).rejects.toBeInstanceOf(BrowserBusy);
    expect(fb.created).toBe(before);
  });

  it('claim: only one step at a time until the lock runs out or the step gives it back', async () => {
    const kit = kitWith(fakeClient([{ tool: 'finish', input: { why: 'x' } }]).client);
    const id = await running(kit);
    expect(await runs.claim(id, T0, 60_000)).toBe(true);
    expect(await runs.claim(id, T0 + 1000, 60_000)).toBe(false);
    expect(await runs.claim(id, T0 + 60_001, 60_000)).toBe(true);
    await stepRun(kit, await get(id), T0 + 60_002, 60_000);
    expect(await runs.claim(id, T0 + 60_003, 60_000)).toBe(true);
    expect(await runs.claim('nope', T0, 1)).toBe(false);
  });
});
