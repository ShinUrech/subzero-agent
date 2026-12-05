import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { momentsSession } from './helpers/moments.js';

// The hosted cancel agent in the page (public/app.js pollAgent): a cloud browser shown in the dialog, the tester logs in there, the agent asks before clicks.
// Every /api/* call and the live view are answered here: nothing leaves the machine.
let server: Server, base: string, browser: Browser;
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.csv': 'text/csv' };
beforeAll(async () => {
  server = createServer((rq, rs) => {
    const raw = (rq.url ?? '/').split('?')[0]!, path = raw === '/' ? '/index.html' : raw;
    const file = join(process.cwd(), 'public', path);
    if (!path.includes('..') && existsSync(file)) { rs.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'text/plain' }); createReadStream(file).pipe(rs); } else { rs.writeHead(404); rs.end(); }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? 'chrome', headless: true });
});
afterAll(async () => { await browser.close(); server.close(); });

const LIVE = 'https://www.browserbase.com/devtools-fullscreen/inspector.html?wss=test';
const ok = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
const view = (status: string, o: Record<string, unknown> = {}) => ({ id: 'a1', status, steps: ['Opened www.netflix.com'], liveUrl: ['login', 'running', 'awaiting_approval'].includes(status) ? LIVE : null, pending: null, message: null, ...o });
type Reply = { status?: number; body: unknown };
interface Ev { type: string; props: Record<string, unknown> }
interface Body { action: string; id?: string; approve?: boolean; service?: string; url?: string | null }
interface Opts { agent?: boolean; agentBy?: string; script?: Record<string, Reply[]>; cancelMoment?: boolean; clock?: boolean }

/** The app with Netflix in the list. `script`: the answers to each /api/agent action in order (the last one repeats). */
async function openApp(o: Opts = {}): Promise<{ p: Page; events: Ev[]; calls: Body[]; live: () => number }> {
  const events: Ev[] = [], calls: Body[] = [];
  let liveLoads = 0;
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  await p.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());   // anything not answered below never reaches the network
  await p.route('https://www.browserbase.com/**', (r) => { liveLoads++; return r.fulfill({ contentType: 'text/html', body: '<p>the service, in a cloud browser</p>' }); });
  await p.route('https://identitytoolkit.googleapis.com/**', (r) => r.fulfill(ok({ idToken: 'tok-u1', refreshToken: 'rt-1', expiresIn: '3600' })));
  await p.route('https://securetoken.googleapis.com/**', (r) => r.fulfill(ok({ id_token: 'tok-u1', refresh_token: 'rt-1', expires_in: '3600' })));
  await p.route('**/api/config', (r) => r.fulfill(ok({ firebaseApiKey: 'test-key', agent: o.agent !== false, agentBy: o.agentBy ?? 'Browserbase' })));
  await p.route('**/api/session', (r) => r.fulfill(ok({ email: 'ada@example.org', adFree: true, arm: 'p390', priceChf: 3.9, ...momentsSession(o.cancelMoment ? ['cancel'] : []) })));
  await p.route('**/api/event', (r) => { events.push(JSON.parse(r.request().postData() ?? '{}')); return r.fulfill(ok({ ok: true })); });
  await p.route('**/api/subs', (r) => r.fulfill(r.request().method() === 'PUT' ? ok({ ok: true }) : ok({ subs: [{ name: 'Netflix', amount: 18.9, cycle: 'month', lastCharge: '2026-10-14', cancelUrl: 'https://www.netflix.com/cancelplan', how: 'online', hint: null }] })));
  const queues: Record<string, Reply[]> = { start: [{ body: view('login') }], go: [{ body: view('running') }], step: [{ body: view('finished') }], stop: [{ body: view('stopped') }], ...o.script };
  await p.route('**/api/agent**', (r) => {
    const b = JSON.parse(r.request().postData() ?? '{}') as Body;
    calls.push(b);
    const q = queues[b.action] ?? [{ status: 400, body: { error: 'Unknown action.' } }];
    const next = q.length > 1 ? q.shift()! : q[0]!;
    return r.fulfill(ok(next.body, next.status ?? 200));
  });
  if (o.clock) await p.clock.install();   // the page's timers run on a clock the test can move forward
  await p.goto(base);
  await p.evaluate(() => localStorage.setItem('sz-rt', 'rt-1')); await p.reload();
  await p.locator('.row').first().waitFor();
  return { p, events, calls, live: () => liveLoads };
}
const modal = (p: Page) => p.locator('#modal');
const title = (p: Page) => modal(p).locator('h2').first();
async function toLogin(p: Page) {
  await p.locator('.row').first().getByRole('button', { name: 'Cancel' }).click();
  await p.getByRole('button', { name: 'Yes, cancel it for me' }).click();
  await expect.poll(() => title(p).textContent()).toBe('Log in to Netflix');
}
const types = (events: Ev[]) => events.map((e) => e.type);

describe('the hosted cancel agent in the page', () => {
  it('says what really happens before it starts; the footer says the agent asks before every click that is not plain navigation', async () => {
    const { p } = await openApp();
    await p.locator('.row').first().getByRole('button', { name: 'Cancel' }).click();
    expect(await modal(p).locator('p.note').textContent()).toBe('Subzero can do it for you. A browser opens here and you log in to Netflix yourself: Subzero never asks for your password and does not keep it. Then its AI agent goes through the cancel pages and asks you before every click that is not plain navigation, including the final one, and before it chooses any option, such as a reason in a cancel survey. It cannot type anything. The browser is run for Subzero by Browserbase. Browserbase makes no video of it, and it is closed when the agent is done, or after 20 minutes at the latest. The agent is an AI model from Anthropic: on each page it sees the names of the buttons, links and options and the headings and short messages, which can include your name, e-mail address, plan or the last digits of a card. It never sees your password or anything you type. Subzero keeps a short list of the pages it opened, the buttons it clicked and the options it chose. Or do it yourself with a short checklist.');
    for (const b of ['Yes, cancel it for me', "I'll do it myself", 'No, keep it']) await expect.poll(() => p.getByRole('button', { name: b }).count()).toBe(1);
    expect(await p.locator('#foot').textContent()).toContain('Prototype: the agent asks you before every click that is not plain navigation and before every choice. Ads are simulated and payments are in test mode.');
    await p.context().close();
    const k = await openApp({ agentBy: 'Kernel' });   // Kernel deletes an idle browser about 5 minutes after the page stops showing it
    await k.p.locator('.row').first().getByRole('button', { name: 'Cancel' }).click();
    expect(await modal(k.p).locator('p.note').textContent()).toContain('The browser is run for Subzero by Kernel. Kernel makes no video of it, and it is closed when the agent is done, or about 5 minutes after you close this page. The agent is an AI model from Anthropic: on each page it sees the names of the buttons, links and options and the headings and short messages, which can include your name, e-mail address, plan or the last digits of a card. It never sees your password or anything you type. Subzero keeps a short list of the pages it opened, the buttons it clicked and the options it chose. Or do it yourself');
    await k.p.context().close();
    const off = await openApp({ agent: false });
    await expect.poll(() => off.p.locator('#foot').textContent()).toContain('Prototype: Subzero does not cancel anything for you. Ads are simulated and payments are in test mode.');
    await off.p.context().close();
  });

  it('login, start, a click to allow, finished: one iframe for the whole run, "Yes, it is cancelled" marks it and opens the cancel moment', async () => {
    const pending = { name: 'Cancel membership', why: 'This button ends the Netflix plan.', page: '/account' };
    const { p, events, calls, live } = await openApp({ cancelMoment: true, script: {
      step: [{ body: view('awaiting_approval', { pending, steps: ['Opened www.netflix.com', 'Clicked "Account"'] }) }, { body: view('finished', { steps: ['Opened www.netflix.com', 'Clicked "Account"', 'Clicked "Cancel membership"'], message: 'The page says the membership ends on 14 Nov.' }) }],
      decision: [{ body: view('running') }],
    } });
    await toLogin(p);
    expect(calls[0]).toEqual({ action: 'start', service: 'Netflix', url: 'https://www.netflix.com/cancelplan' });
    const frame = modal(p).locator('iframe.agent-live');
    expect(await frame.evaluate((f) => [f.getAttribute('src'), f.getAttribute('sandbox'), f.getAttribute('allow'), f.getAttribute('title')])).toEqual([LIVE, 'allow-same-origin allow-scripts', 'clipboard-read; clipboard-write', 'Netflix in a browser run for Subzero']);
    expect(await modal(p).evaluate((m) => m.classList.contains('agent-wide'))).toBe(true);
    await frame.evaluate((f) => { (f as unknown as { mark: number }).mark = 1; });
    await p.keyboard.press('Escape');                                        // locked: Escape does not close it by accident
    expect(await title(p).textContent()).toBe('Log in to Netflix');

    await p.getByRole('button', { name: 'Start the agent' }).click();
    await expect.poll(() => title(p).textContent()).toBe('The agent wants to click "Cancel membership"');
    expect(await modal(p).innerText()).toContain('This button ends the Netflix plan.');
    expect(await modal(p).innerText()).toContain('Allow this click?');
    expect(await frame.evaluate((f) => (f as unknown as { mark?: number }).mark)).toBe(1);   // the same node: the tester's login is not reloaded
    expect(live()).toBe(1);

    await p.getByRole('button', { name: 'Yes, click it' }).click();
    await expect.poll(() => title(p).textContent()).toBe('The agent is done');
    expect(calls.map((c) => c.action)).toEqual(['start', 'go', 'step', 'decision', 'step']);
    expect(calls[3]).toEqual({ action: 'decision', id: 'a1', approve: true });
    expect(await modal(p).locator('iframe').count()).toBe(0);              // the browser is released at the end
    expect(await modal(p).innerText()).toContain('The page says the membership ends on 14 Nov.');
    expect(await modal(p).innerText()).toContain('Is your Netflix subscription cancelled now? Check your e-mail or the Netflix account page for the confirmation.');
    expect(live()).toBe(1);

    await p.getByRole('button', { name: 'Yes, it is cancelled' }).click();
    await modal(p).locator('h2', { hasText: 'About cancelling' }).waitFor();
    expect(await p.locator('.row').first().innerText()).toContain('Cancelled');
    await p.getByRole('button', { name: 'Skip' }).click();
    await expect.poll(() => events.find((e) => e.type === 'm_cancel')?.props).toEqual({ skipped: true, service: 'Netflix', via: 'agent', outcome: 'cancelled' });
    expect(types(events)).toEqual(expect.arrayContaining(['agent_started', 'agent_confirmed', 'marked_cancelled']));
    expect(events.find((e) => e.type === 'marked_cancelled')!.props).toEqual({ service: 'Netflix', via: 'agent' });
    await p.context().close();
  });

  it('a choice to allow (a reason in a cancel survey) says what will be chosen; "Yes, choose it" sends approve true', async () => {
    const { p, calls } = await openApp({ script: {
      step: [{ body: view('awaiting_approval', { pending: { name: 'Reason', option: 'Too expensive', kind: 'choose', why: 'The survey needs a reason.', page: '/survey' } }) },
        { body: view('awaiting_approval', { pending: { name: 'I understand', option: '', kind: 'choose', why: 'Required.', page: '/survey' } }) }],
      decision: [{ body: view('running') }, { body: view('declined') }],
    } });
    await toLogin(p);
    await p.getByRole('button', { name: 'Start the agent' }).click();
    await expect.poll(() => title(p).textContent()).toBe('The agent wants to choose "Too expensive" in "Reason"');
    expect(await modal(p).innerText()).toContain('The survey needs a reason.');
    expect(await modal(p).innerText()).toContain('Allow this choice?');
    expect(await p.getByRole('button', { name: 'Yes, click it' }).count()).toBe(0);
    await p.getByRole('button', { name: 'Yes, choose it' }).click();
    await expect.poll(() => title(p).textContent()).toBe('The agent wants to choose "I understand"');
    expect(calls.find((c) => c.action === 'decision')).toEqual({ action: 'decision', id: 'a1', approve: true });
    await p.getByRole('button', { name: 'No, stop' }).click();
    await expect.poll(() => title(p).textContent()).toBe('Stopped');
    expect(await modal(p).innerText()).toContain('You allowed at least one click or choice');
    await p.context().close();
  });

  it('"No, stop" sends approve false; the run ends as declined and nothing is marked', async () => {
    const { p, events, calls } = await openApp({ script: {
      step: [{ body: view('awaiting_approval', { pending: { name: 'Cancel membership', why: 'Ends the plan.', page: '/account' } }) }, { body: view('declined') }],
      decision: [{ body: view('declined') }],   // the server ends the run at once
    } });
    await toLogin(p);
    await p.getByRole('button', { name: 'Start the agent' }).click();
    await p.getByRole('button', { name: 'No, stop' }).click();
    await expect.poll(() => title(p).textContent()).toBe('Stopped');
    expect(calls.find((c) => c.action === 'decision')).toEqual({ action: 'decision', id: 'a1', approve: false });
    expect(calls.map((c) => c.action)).toEqual(['start', 'go', 'step', 'decision']);   // no step after the no
    expect(await modal(p).innerText()).toContain('The agent stopped, and you did not allow any click or choice. Check the Netflix account page if you want to be sure it is still active.');
    expect(types(events)).toContain('agent_declined');
    expect(await p.locator('.row').first().innerText()).not.toContain('Cancelled');
    await p.context().close();
  });

  it('Stop on the login screen sends stop and says no click was allowed', async () => {
    const { p, events, calls } = await openApp({ cancelMoment: true });
    await toLogin(p);
    await p.getByRole('button', { name: 'Stop' }).click();
    await expect.poll(() => title(p).textContent()).toBe('Stopped');
    expect(calls.map((c) => c.action)).toEqual(['start', 'stop']);
    expect(calls[1]).toEqual({ action: 'stop', id: 'a1' });
    expect(types(events)).toContain('agent_declined');
    expect(await modal(p).innerText()).toContain('The agent stopped, and you did not allow any click or choice. Check the Netflix account page if you want to be sure it is still active.');
    await p.getByRole('button', { name: 'OK' }).click();
    await modal(p).locator('h2', { hasText: 'About cancelling' }).waitFor();
    await p.getByRole('button', { name: 'Skip' }).click();
    await expect.poll(() => events.find((e) => e.type === 'm_cancel')?.props).toEqual({ skipped: true, service: 'Netflix', via: 'agent', outcome: 'not_cancelled' });
    await p.context().close();
  });

  it('a tab left open on the login or approval screen stops the run itself after 17 minutes (the server only checks its 18 when called)', async () => {
    const a = await openApp({ clock: true });
    await toLogin(a.p);
    await a.p.clock.fastForward('16:00');
    expect(await title(a.p).textContent()).toBe('Log in to Netflix');
    expect(a.calls.map((c) => c.action)).toEqual(['start']);
    await a.p.clock.fastForward('01:01');
    await expect.poll(() => title(a.p).textContent()).toBe('This took too long, so the agent stopped.');
    expect(a.calls.map((c) => c.action)).toEqual(['start', 'stop']);
    expect(await modal(a.p).locator('iframe').count()).toBe(0);
    await a.p.context().close();

    const pending = { name: 'Cancel membership', why: 'Ends the plan.', page: '/account' };
    const b = await openApp({ clock: true, script: { step: [{ body: view('awaiting_approval', { pending }) }] } });
    await toLogin(b.p);
    await b.p.getByRole('button', { name: 'Start the agent' }).click();
    await expect.poll(() => title(b.p).textContent()).toBe('The agent wants to click "Cancel membership"');
    await b.p.clock.fastForward('17:01');
    await expect.poll(() => title(b.p).textContent()).toBe('This took too long, so the agent stopped.');
    expect(b.calls.map((c) => c.action)).toEqual(['start', 'go', 'step', 'stop']);
    await b.p.context().close();

    const c = await openApp({ clock: true });   // a run that ended in time leaves no timer behind
    await toLogin(c.p);
    await c.p.getByRole('button', { name: 'Stop' }).click();
    await expect.poll(() => title(c.p).textContent()).toBe('Stopped');
    await c.p.clock.fastForward('20:00');
    expect(await title(c.p).textContent()).toBe('Stopped');
    expect(c.calls.map((x) => x.action)).toEqual(['start', 'stop']);
    await c.p.context().close();
  });

  it('a failed run and a used-up daily limit offer the checklist', async () => {
    const a = await openApp({ script: { step: [{ body: view('failed', { message: 'This took too long, so the agent stopped.' }) }] } });
    await toLogin(a.p);
    await a.p.getByRole('button', { name: 'Start the agent' }).click();
    await expect.poll(() => title(a.p).textContent()).toBe('The agent could not finish.');
    expect(await modal(a.p).innerText()).toContain('This took too long, so the agent stopped.');
    await a.p.getByRole('button', { name: 'Show me how' }).click();
    await expect.poll(() => title(a.p).textContent()).toBe('How to cancel Netflix');
    await a.p.context().close();

    const error = 'You have used the agent 3 times today. Use the checklist, or try again tomorrow.';
    const b = await openApp({ script: { start: [{ status: 429, body: { error, code: 'agent_limit' } }] } });
    await b.p.locator('.row').first().getByRole('button', { name: 'Cancel' }).click();
    await b.p.getByRole('button', { name: 'Yes, cancel it for me' }).click();
    await expect.poll(() => title(b.p).textContent()).toBe('No agent runs left today');
    expect(await modal(b.p).innerText()).toContain(error);
    expect(await modal(b.p).locator('iframe').count()).toBe(0);
    await b.p.getByRole('button', { name: 'Show me how' }).click();
    await expect.poll(() => title(b.p).textContent()).toBe('How to cancel Netflix');
    await b.p.context().close();
  });

  it('a failing step is tried again (3 times, 2 s apart), then the checklist is offered and the browser is stopped', async () => {
    const a = await openApp({ script: { step: [{ status: 502, body: {} }, { status: 502, body: {} }, { body: view('finished') }] } });
    await toLogin(a.p);
    await a.p.getByRole('button', { name: 'Start the agent' }).click();
    await expect.poll(() => title(a.p).textContent(), { timeout: 15_000 }).toBe('The agent is done');
    expect(a.calls.filter((c) => c.action === 'step')).toHaveLength(3);
    await a.p.context().close();

    const b = await openApp({ script: { step: [{ status: 502, body: { error: 'Something went wrong.' } }] } });
    await toLogin(b.p);
    await b.p.getByRole('button', { name: 'Start the agent' }).click();
    await expect.poll(() => title(b.p).textContent(), { timeout: 15_000 }).toBe('The agent stopped working.');
    // the stop is sent without waiting (the page does not make the tester wait for it), so it reaches the server just after the dialog changes
    await expect.poll(() => b.calls.map((c) => c.action)).toEqual(['start', 'go', 'step', 'step', 'step', 'step', 'stop']);
    await expect.poll(() => b.p.getByRole('button', { name: 'Show me how' }).count()).toBe(1);
    await b.p.context().close();
  });
});
