import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { momentsSession } from './helpers/moments.js';

// Moment "cancel" (public/moments/cancel.js): four optional questions right after the cancel step ends, for the checklist and the agent, cancelled or not.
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

const ok = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
interface Ev { type: string; props: Record<string, unknown> }
interface Opts { agent?: 'done' | 'declined' | null; finished?: boolean; viewport?: { width: number; height: number } }
/** The app with every call answered by us. Only the cancel moment is live (unless `finished`: the session lists it as done). */
async function openApp(o: Opts = {}): Promise<{ p: Page; events: Ev[] }> {
  const events: Ev[] = [];
  const ctx = await browser.newContext(o.viewport ? { viewport: o.viewport } : {});
  const p = await ctx.newPage();
  await p.clock.install();
  await p.route('https://www.youtube-nocookie.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<p>video</p>' }));
  await p.route('https://identitytoolkit.googleapis.com/**', (r) => r.fulfill(ok({ idToken: 'tok-u1', refreshToken: 'rt-1', expiresIn: '3600' })));
  await p.route('https://securetoken.googleapis.com/**', (r) => r.fulfill(ok({ id_token: 'tok-u1', refresh_token: 'rt-1', expires_in: '3600' })));
  await p.route('**/api/config', (r) => r.fulfill(ok({ firebaseApiKey: 'test-key', agent: !!o.agent })));
  await p.route('**/api/session', (r) => r.fulfill(ok({ email: 'ada@example.org', adFree: false, arm: 'p390', priceChf: 3.9, ...momentsSession(o.finished ? [] : ['cancel']) })));
  await p.route('**/api/event', (r) => { events.push(JSON.parse(r.request().postData() ?? '{}')); return r.fulfill(ok({ ok: true })); });
  await p.route('**/api/subs', (r) => r.fulfill(r.request().method() === 'PUT' ? ok({ ok: true }) : ok({ subs: [] })));
  // The hosted agent: start -> login (the cloud browser, routed here to a blank page), go -> running, step -> finished or declined.
  await p.route('https://live.browserbase.test/**', (r) => r.fulfill({ contentType: 'text/html', body: '<p>browser</p>' }));
  await p.route('**/api/agent**', (r) => {
    const a = (JSON.parse(r.request().postData() ?? '{}') as { action?: string }).action;
    const view = (status: string, steps: string[]) => ok({ id: 'a1', status, steps, liveUrl: status === 'login' || status === 'running' ? 'https://live.browserbase.test/v' : null, pending: null, message: null });
    if (a === 'start') return r.fulfill(view('login', ['Opened www.netflix.com']));
    if (a === 'go') return r.fulfill(view('running', ['Opened www.netflix.com']));
    return r.fulfill(o.agent === 'declined' ? view('declined', ['Opened www.netflix.com']) : view('finished', ['Opened www.netflix.com', 'Clicked "Finish cancellation"']));
  });
  await p.route('**/api/audit', (r) => r.fulfill(ok({ currency: 'CHF', stats: { seconds: 1 }, subs: [{ name: 'Netflix', amount: 18.9, cycle: 'month', lastCharge: '2026-10-14', cancelUrl: 'https://www.netflix.com/cancelplan', how: 'online', hint: null }] })));
  await p.goto(base);
  await p.evaluate(() => localStorage.setItem('sz-rt', 'rt-1')); await p.reload();
  return { p, events };
}
/** Sample statement -> results list -> the Cancel button of the first row (the confirm dialog opens). */
async function toConfirm(p: Page) {
  await p.locator('#f-anon').uncheck(); await p.getByRole('link', { name: 'Use a sample statement' }).click();   // sent as it is (box unticked; ticked by default since Dec 2026): no review screen
  await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();
  await p.locator('.row').first().getByRole('button', { name: 'Cancel' }).click();
}
async function viaChecklist(p: Page) {
  await toConfirm(p);
  await p.getByRole('button', { name: /^(Yes, show me how|I'll do it myself)$/ }).click();
  await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();
}
const dlg = (p: Page) => p.locator('#modal').locator('h2', { hasText: 'About cancelling' });
const run = (p: Page, ctx: Record<string, unknown>) => p.evaluate((c) => (window as never as { SZMoments: { run(i: string, c: unknown): Promise<{ status: string; props?: unknown }> } }).SZMoments.run('cancel', c), ctx);
const sent = (events: Ev[]) => events.filter((e) => e.type === 'm_cancel').map((e) => e.props);

describe('moment cancel', () => {
  it('after the checklist ("I cancelled it"): the five questions, one m_cancel event with the context, then closed and remembered', async () => {
    const { p, events } = await openApp();
    await viaChecklist(p);
    await p.getByRole('button', { name: 'I cancelled it' }).click();
    await dlg(p).waitFor();
    const text = await p.locator('#modal').innerText();
    expect(text).not.toMatch(/Subzero (has )?cancelled/i);               // nothing is cancelled by Subzero
    expect(await p.locator('#modal .mm-q').count()).toBe(5);              // seq_cancel first (the pilot's task 3 ease question, Dec 2026)
    expect(await p.locator('[data-q="seq_cancel"] input').count()).toBe(7);
    await p.locator('[data-q="seq_cancel"]').getByRole('radio', { name: /^6$/ }).check();
    await p.locator('[data-q="l_cancel_important"]').getByRole('radio', { name: /^4, / }).check();
    await p.locator('[data-q="l_agent_trust"]').getByRole('radio', { name: /^2, / }).check();
    await p.getByLabel('Do the steps, ask me before the final click').check();
    await p.getByLabel('It cancels the wrong thing').check(); await p.getByLabel('It gets stuck halfway').check();
    await p.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => sent(events)).toEqual([{ seq_cancel: 6, l_cancel_important: 4, l_agent_trust: 2, cancel_pref: 'confirm', cancel_worry: 'wrong, stuck', service: 'Netflix', via: 'checklist', outcome: 'cancelled' }]);
    await p.locator('#veil').waitFor({ state: 'hidden' });
    expect(await run(p, { service: 'Netflix', via: 'checklist', outcome: 'cancelled' })).toEqual({ status: 'done' });   // never again
    await p.reload(); await p.getByRole('button', { name: 'Read my statement' }).waitFor();   // the local mirror remembers across a reload
    expect(await run(p, { service: 'Hulu', via: 'agent', outcome: 'not_cancelled' })).toEqual({ status: 'done' });
    expect(sent(events)).toHaveLength(1);
    await p.context().close();
  });

  it('a user who abandons the cancel ("Not yet") is asked too, and Skip records a skip with the context', async () => {
    const { p, events } = await openApp();
    await viaChecklist(p);
    await p.getByRole('button', { name: 'Not yet' }).click();
    await dlg(p).waitFor();
    await p.getByRole('button', { name: 'Skip' }).click();
    await p.locator('#veil').waitFor({ state: 'hidden' });
    expect(sent(events)).toEqual([{ skipped: true, service: 'Netflix', via: 'checklist', outcome: 'not_cancelled' }]);
    await p.context().close();
    const b = await openApp();                                           // abandoned, but answers
    await viaChecklist(b.p);
    await b.p.getByRole('button', { name: 'Not yet' }).click();
    await dlg(b.p).waitFor();
    await b.p.getByLabel('Nothing worries me').check();
    await b.p.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => sent(b.events)).toEqual([{ cancel_worry: 'nothing', service: 'Netflix', via: 'checklist', outcome: 'not_cancelled' }]);
    await b.p.context().close();
  });

  it('the agent: finished ("Yes, it is cancelled") and declined ("OK") both lead to the questions', async () => {
    for (const [agent, button, outcome] of [['done', 'Yes, it is cancelled', 'cancelled'], ['declined', 'OK', 'not_cancelled']] as const) {
      const { p, events } = await openApp({ agent });
      await toConfirm(p);
      await p.getByRole('button', { name: 'Yes, cancel it for me' }).click();
      await p.clock.runFor(16_000); await p.getByRole('button', { name: 'Continue' }).click();
      await p.getByRole('button', { name: 'Start the agent' }).click();
      await p.getByRole('button', { name: button, exact: true }).click();
      await dlg(p).waitFor();
      await p.getByRole('radio', { name: /^5, / }).first().check();
      await p.getByLabel('Fully automatic, no question asked').check();
      await p.getByRole('button', { name: 'Send' }).click();
      await expect.poll(() => sent(events)).toEqual([{ l_cancel_important: 5, cancel_pref: 'auto', service: 'Netflix', via: 'agent', outcome }]);
      await p.context().close();
    }
  });

  it('Escape is a skip (a click outside does nothing), an empty Send is a skip, and a moment the session lists as done never opens', async () => {
    for (const how of ['escape', 'empty']) {
      const { p, events } = await openApp();
      await viaChecklist(p);
      await p.getByRole('button', { name: 'Not yet' }).click();
      await dlg(p).waitFor();
      if (how === 'escape') { await p.mouse.click(5, 5); expect(await dlg(p).isVisible()).toBe(true); await p.keyboard.press('Escape'); }
      else await p.getByRole('button', { name: 'Send' }).click();
      await p.locator('#veil').waitFor({ state: 'hidden' });
      expect(sent(events)).toEqual([{ skipped: true, service: 'Netflix', via: 'checklist', outcome: 'not_cancelled' }]);
      await p.context().close();
    }
    const { p, events } = await openApp({ finished: true });
    await viaChecklist(p);
    await p.getByRole('button', { name: 'I cancelled it' }).click();
    await p.locator('#veil').waitFor({ state: 'hidden' });
    expect(events.filter((e) => e.type === 'm_cancel')).toEqual([]);
    await p.context().close();
  });

  it('bad input: at most 2 worries, "nothing" is exclusive, a hostile or huge service name stays text and is clipped, unknown via/outcome are left out', async () => {
    const { p, events } = await openApp();
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    const pending = run(p, { service: '<img src=x onerror="window.__x=1"> ' + 'N'.repeat(200), via: 'carrier pigeon', outcome: 'maybe' });
    await dlg(p).waitFor();
    for (const l of ['It cancels the wrong thing', 'It gets stuck halfway', 'It needs my password for that service']) await p.getByLabel(l).check();   // the first drops out
    await p.getByRole('button', { name: 'Send' }).click();
    const r = await pending;
    expect(r.status).toBe('answered');
    const props = sent(events)[0]!;
    expect(props.cancel_worry).toBe('stuck, password');
    expect(String(props.service).length).toBe(80);
    expect(props).not.toHaveProperty('via'); expect(props).not.toHaveProperty('outcome');
    expect(await p.evaluate(() => (window as never as { __x?: number }).__x)).toBeUndefined();
    await p.context().close();

    const b = await openApp();
    await b.p.getByRole('button', { name: 'Read my statement' }).waitFor();
    const second = run(b.p, { service: 'Netflix', via: 'agent', outcome: 'cancelled' });
    await dlg(b.p).waitFor();
    await b.p.getByLabel('It cancels the wrong thing').check(); await b.p.getByLabel('Nothing worries me').check();   // "nothing" clears the other
    await b.p.getByLabel('Nothing worries me').click();                                                              // a second click clears it: empty Send
    await b.p.getByRole('button', { name: 'Send' }).click();
    expect((await second).status).toBe('skipped');
    await b.p.context().close();
  });

  it('works from the keyboard: radios by Space, Send by Enter, Escape skips; focus starts inside the dialog', async () => {
    const { p, events } = await openApp();
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    const pending = run(p, { service: 'Netflix', via: 'checklist', outcome: 'cancelled' });
    await dlg(p).waitFor();
    expect(await p.evaluate(() => !!document.activeElement?.closest('#modal'))).toBe(true);
    await p.locator('[data-q="l_cancel_important"] input[value="3"]').focus();
    await p.keyboard.press('Space');
    await p.locator('[data-q="cancel_pref"] input[value="guide"]').focus();
    await p.keyboard.press('Space');
    await p.getByRole('button', { name: 'Send' }).focus();
    await p.keyboard.press('Enter');
    expect((await pending).status).toBe('answered');
    expect(sent(events)).toEqual([{ l_cancel_important: 3, cancel_pref: 'guide', service: 'Netflix', via: 'checklist', outcome: 'cancelled' }]);
    await p.context().close();
  });

  it('fits a 390px phone: no sideways scroll, every question and both buttons reachable', async () => {
    const { p } = await openApp({ viewport: { width: 390, height: 700 } });
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    const open = run(p, { service: 'Netflix', via: 'checklist', outcome: 'cancelled' });
    await dlg(p).waitFor();
    const m = await p.evaluate(() => { const e = document.getElementById('modal')!; return { sw: e.scrollWidth, cw: e.clientWidth, doc: document.documentElement.scrollWidth }; });
    expect(m.sw).toBeLessThanOrEqual(m.cw); expect(m.doc).toBeLessThanOrEqual(390);
    for (const name of ['Send', 'Skip']) {
      const b = p.getByRole('button', { name, exact: true }); await b.scrollIntoViewIfNeeded();
      const box = (await b.boundingBox())!; expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(390); expect(box.y + box.height).toBeLessThanOrEqual(700);
    }
    for (const q of ['seq_cancel', 'l_cancel_important', 'l_agent_trust', 'cancel_pref', 'cancel_worry']) {
      const box = (await p.locator(`[data-q="${q}"]`).boundingBox())!; expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(390);
    }
    await p.getByRole('button', { name: 'Skip', exact: true }).click(); await open;
    await p.context().close();
  });
});
