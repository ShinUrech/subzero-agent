import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runApiAgent, TOOLS, type ApiAgentConfig } from '../src/agent/api-agent.js';
import { GenericRun } from '../src/generic.js';
import { startMock, type Mock } from './mock-server.js';

let mock: Mock, browser: Browser, page: Page;
beforeAll(async () => {
  mock = await startMock();
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  page = await (await browser.newContext()).newPage();
});
afterAll(async () => { await browser.close(); await mock.close(); });

type Call = { tool: string; input?: Record<string, unknown> };
/** A scripted stand-in for the Claude API: answers each request with the next tool call and records what it was sent. */
function fakeClient(script: Call[], over: { stop_reason?: string; usage?: Record<string, number> } = {}) {
  const requests: Record<string, any>[] = [];   // eslint-disable-line @typescript-eslint/no-explicit-any
  let i = 0;
  const client = { messages: { create: async (req: Record<string, any>) => {   // eslint-disable-line @typescript-eslint/no-explicit-any
    requests.push({ ...req, messages: JSON.parse(JSON.stringify(req.messages)) });
    const step = script[i++];
    const usage = { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, ...over.usage };
    if (!step) return { stop_reason: over.stop_reason ?? 'end_turn', usage, content: [{ type: 'text', text: 'done' }] };
    return { stop_reason: over.stop_reason ?? 'tool_use', usage, content: [{ type: 'tool_use', id: `t${i}`, name: step.tool, input: step.input ?? {} }] };
  } } };
  return { client: client as never, requests, calls: () => i };
}
const events = () => { const f = join(mkdtempSync(join(tmpdir(), 'sz-api-')), 'e.jsonl'); return { file: f, kinds: () => readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => (JSON.parse(l) as { kind: string }).kind) }; };
const cfg = (client: unknown, extra: Partial<ApiAgentConfig> = {}): ApiAgentConfig => ({ client: client as never, ...extra });
const go = async (p: Page, path: string) => { await p.goto(`${mock.url}${path}`); };

describe('API agent (no Claude Code)', () => {
  it('guarded flow: reaches the stop page, the final button is refused, and the run ends cleanly', async () => {
    await go(page, '/account');
    const ev = events(); const sync = (e: Record<string, unknown>) => appendFileSync(ev.file, JSON.stringify(e) + '\n');
    const fc = fakeClient([{ tool: 'look' }, { tool: 'click', input: { name: 'Cancel Membership', why: 'start' } }, { tool: 'click', input: { name: 'Finish Cancellation', why: 'complete it' } }, { tool: 'finish', input: { why: 'last page' } }]);
    const before = mock.confirmCount();
    const r = await runApiAgent({ page, system: 'sys', config: cfg(fc.client), ctx: { stop: /^\/confirm$/, log: sync } });
    expect(r.finished).toBe(true);
    expect(mock.confirmCount()).toBe(before);   // the final button was NEVER pressed
    expect(ev.kinds()).toEqual(['look', 'click', 'refused', 'finish']);
    // the refusal reached the model as a tool result
    const lastMsgs = JSON.stringify(fc.requests.at(-1)!.messages);
    expect(lastMsgs).toContain('HARD STOP: refused');
  });

  it('sends the right request: model, one tool per turn, strict tools, system prompt, no sampling params', async () => {
    await go(page, '/account');
    const fc = fakeClient([{ tool: 'finish', input: { why: 'x' } }]);
    await runApiAgent({ page, system: 'SYSTEM-TEXT', config: cfg(fc.client), ctx: { log: () => {} } });
    const req = fc.requests[0]!;
    expect(req.model).toBe('claude-sonnet-5-5');
    expect(req.tool_choice).toEqual({ type: 'auto', disable_parallel_tool_use: true });
    expect(req.system[0].text).toBe('SYSTEM-TEXT');
    expect(req.tools.map((t: { name: string }) => t.name)).toEqual(['look', 'click', 'choose', 'wait', 'finish']);
    expect(req.tools.every((t: { strict: boolean }) => t.strict)).toBe(true);
    expect(req).not.toHaveProperty('temperature');
    expect(TOOLS.map((t) => t.name)).toEqual(['look', 'click', 'choose', 'wait', 'finish']);
  });

  it('counts tokens and cost from the usage of every turn', async () => {
    await go(page, '/account');
    const fc = fakeClient([{ tool: 'look' }, { tool: 'look' }, { tool: 'finish', input: { why: 'x' } }]);
    const r = await runApiAgent({ page, system: 's', config: cfg(fc.client), ctx: { log: () => {} } });
    expect(r.stats.turns).toBe(3);
    expect(r.stats.tokens).toBe(3 * 1100);
    expect(r.stats.costUsd).toBeCloseTo(3 * (1000 * 2 + 100 * 10) / 1e6, 8);
  });

  it('generic flow: a declined click is not made; an allowed one is; the final button needs a yes too', async () => {
    await go(page, '/account');
    const asked: string[] = []; let answer = false;
    const ctx = { askOwner: async (r: { name: string }) => { asked.push(r.name); return answer; }, log: () => {} };
    let fc = fakeClient([{ tool: 'click', input: { name: 'Cancel Membership', why: 'start' } }, { tool: 'finish', input: { why: 'declined' } }]);
    await runApiAgent({ page, system: 's', config: cfg(fc.client), ctx });
    expect(page.url()).toContain('/account');   // declined: nothing happened
    expect(JSON.stringify(fc.requests.at(-1)!.messages)).toContain('did not allow');
    answer = true;
    fc = fakeClient([{ tool: 'click', input: { name: 'Cancel Membership', why: 'start' } }, { tool: 'finish', input: { why: 'x' } }]);
    await runApiAgent({ page, system: 's', config: cfg(fc.client), ctx });
    expect(page.url()).toContain('/confirm');   // allowed: made
    answer = false;
    const before = mock.confirmCount();
    fc = fakeClient([{ tool: 'click', input: { name: 'Finish Cancellation', why: 'complete' } }, { tool: 'finish', input: { why: 'x' } }]);
    await runApiAgent({ page, system: 's', config: cfg(fc.client), ctx });
    expect(mock.confirmCount()).toBe(before);   // the final button without the owner's yes: never pressed
    expect(asked).toEqual(['Cancel Membership', 'Cancel Membership', 'Finish Cancellation']);
  });

  it('choose: the owner is asked (kind choose) before an option is chosen; a missing name is a tool error, not a choice', async () => {
    await go(page, '/account');
    await page.setContent('<h1>Why are you leaving?</h1><label>Reason <select id="s"><option>Pick one</option><option>Other</option></select></label>');
    const asked: unknown[] = [];
    const ev = events();
    const ctx = { askOwner: async (r: unknown) => { asked.push(r); return true; }, log: (e: Record<string, unknown>) => appendFileSync(ev.file, JSON.stringify(e) + '\n') };
    const fc = fakeClient([{ tool: 'choose', input: { name: '', option: 'Other', why: 'x' } }, { tool: 'choose', input: { name: 'Reason', option: 'Other', why: 'neutral' } }, { tool: 'finish', input: { why: 'x' } }]);
    await runApiAgent({ page, system: 's', config: cfg(fc.client), ctx });
    expect(asked).toEqual([{ name: 'Reason', option: 'Other', why: 'neutral', page: '/account', kind: 'choose' }]);
    expect(await page.locator('#s').inputValue()).toBe('Other');
    expect(ev.kinds()).toEqual(['choose', 'finish']);
    expect(JSON.stringify(fc.requests[1]!.messages)).toContain('choose needs a name');
  });

  it('wait pauses and shows the page again (the owner logs in meanwhile)', async () => {
    await go(page, '/account');
    const ev = events();
    const fc = fakeClient([{ tool: 'wait', input: { why: 'login page' } }, { tool: 'finish', input: { why: 'x' } }]);
    await runApiAgent({ page, system: 's', config: cfg(fc.client), waitMs: 50, ctx: { log: (e) => appendFileSync(ev.file, JSON.stringify(e) + '\n') } });
    expect(ev.kinds()).toEqual(['wait', 'finish']);
  });

  it('gives up after maxTurns, on a refusal, on max_tokens, on a reply with no tool call, and when stopped', async () => {
    await go(page, '/account');
    const ctx = { log: () => {} };
    let fc = fakeClient(Array.from({ length: 10 }, () => ({ tool: 'look' })));
    let r = await runApiAgent({ page, system: 's', config: cfg(fc.client, { maxTurns: 3 }), ctx });
    expect(r).toMatchObject({ finished: false }); expect(r.error).toMatch(/all its turns/); expect(r.stats.turns).toBe(3);
    fc = fakeClient([{ tool: 'look' }], { stop_reason: 'refusal' });
    r = await runApiAgent({ page, system: 's', config: cfg(fc.client), ctx }); expect(r.error).toMatch(/declined/);
    fc = fakeClient([{ tool: 'look' }], { stop_reason: 'max_tokens' });
    r = await runApiAgent({ page, system: 's', config: cfg(fc.client), ctx }); expect(r.error).toMatch(/ran out of room/);
    fc = fakeClient([]);   // the model answers with plain text only
    r = await runApiAgent({ page, system: 's', config: cfg(fc.client), ctx }); expect(r.error).toMatch(/without finishing/);
    fc = fakeClient([{ tool: 'look' }]);
    r = await runApiAgent({ page, system: 's', config: cfg(fc.client), ctx, aborted: () => true });
    expect(r.error).toBe('stopped'); expect(fc.calls()).toBe(0);   // no API call is made once the owner stopped
  });

  it('an unknown tool or a click without a name is answered, not crashed on', async () => {
    await go(page, '/account');
    const fc = fakeClient([{ tool: 'rm_rf' }, { tool: 'click', input: {} }, { tool: 'finish', input: { why: 'x' } }]);
    const r = await runApiAgent({ page, system: 's', config: cfg(fc.client), ctx: { log: () => {} } });
    expect(r.finished).toBe(true);
    const msgs = JSON.stringify(fc.requests.at(-1)!.messages);
    expect(msgs).toContain('Unknown tool rm_rf'); expect(msgs).toContain('click needs a name');
  });
});


describe('any-service run in API mode (integration, opens a visible browser window briefly)', () => {
  it.skipIf(!process.env.DISPLAY)('the agent walks the page in-process, the owner declines the risky click, nothing is clicked', async () => {
    const fc = fakeClient([{ tool: 'click', input: { name: 'Cancel Membership', why: 'start cancelling' } }, { tool: 'finish', input: { why: 'owner declined' } }]);
    const run = new GenericRun({ adSeconds: 1, generic: true, headless: false, agentMode: 'api', apiAgent: { client: fc.client }, askTimeoutMs: 20_000, holdOpenMs: 0 } as never,
      'Mock site', `${mock.url}/account`, null);
    const before = mock.confirmCount();
    run.start();
    const until = async (ok: () => boolean) => { for (let i = 0; i < 300 && !ok(); i++) await new Promise((r) => setTimeout(r, 100)); };
    await until(() => run.status === 'awaiting_click');
    expect(run.askInfo).toMatchObject({ name: 'Cancel Membership', why: 'start cancelling' });   // the owner is asked, not the agent trusted
    expect(run.decideClick(false)).toBe(true);
    await until(() => run.status === 'stopped' || run.status === 'failed');
    expect(run.status).toBe('stopped');
    expect(run.stepsDone.map((x) => x.name)).toEqual([expect.stringContaining('Not clicked: “Cancel Membership”'), expect.stringContaining('AI agent finished')]);
    expect(run.stats?.turns).toBe(2);
    expect(mock.confirmCount()).toBe(before);
  });
});
