import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDb } from '../src/db.js';
import { GenericRun } from '../src/generic.js';
import { createApp } from '../src/server.js';
import type { Flow, Service } from '../src/types.js';

let server: ReturnType<typeof createApp>, base: string;
const mk = (extra = {}) => createApp({ passcode: 'tester-pass-1', deps: {
  flows: {} as Record<Service, Flow>, logins: {} as never, db: openDb(':memory:'), ai: null, host: 'laptop', adSeconds: 1,
  generic: true, serverUrl: 'http://127.0.0.1:1', askTimeoutMs: 400, ...extra,
} });
const listen = async (s: ReturnType<typeof createApp>) => { await new Promise<void>((r) => s.listen(0, '127.0.0.1', r)); return `http://127.0.0.1:${(s.address() as AddressInfo).port}`; };
const post = (url: string, body: unknown = {}) => fetch(url, { method: 'POST', body: JSON.stringify(body) });
const create = async (b: string, over = {}) => post(`${b}/api/generic`, { name: 'Adobe', url: 'https://account.adobe.com/plans', consent: true, ...over });

beforeAll(async () => { server = mk(); base = await listen(server); });
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe('generic run: creating', () => {
  it('advertises the mode and creates a run for an https cancel page', async () => {
    expect((await (await fetch(`${base}/api/config`)).json() as { generic: boolean }).generic).toBe(true);
    const r = await create(base);
    expect(r.status).toBe(201);
    expect((await r.json() as { sid: string }).sid).toMatch(/^[0-9a-f-]{36}$/);
  });
  it('refuses without consent, a name, or an https link', async () => {
    expect((await create(base, { consent: false })).status).toBe(400);
    expect((await create(base, { name: '' })).status).toBe(400);
    expect((await create(base, { url: 'http://insecure.example' })).status).toBe(400);
    expect((await create(base, { url: 'javascript:alert(1)' })).status).toBe(400);
  });
  it('is off unless the server enables it', async () => {
    const s = mk({ generic: false }), b = await listen(s);
    expect((await create(b)).status).toBe(404);
    s.close();
  });
});

describe('generic run: the owner approves risky clicks', () => {
  const deps = { adSeconds: 1, askTimeoutMs: 300 } as never;
  const running = () => { const r = new GenericRun(deps, 'Adobe', 'https://account.adobe.com/plans', null); r.status = 'running'; return r; };
  const click = { name: 'Cancel subscription', why: 'moves toward cancelling', page: '/plans' };

  it('waits for the owner, shows what the agent wants, and returns the answer', async () => {
    const r = running();
    const answer = r.ask(click);
    expect(r.status).toBe('awaiting_click');
    expect(r.askInfo).toEqual(click);
    expect(r.decideClick(true)).toBe(true);
    expect(await answer).toBe(true);
    expect(r.status).toBe('running');
    expect(r.askInfo).toBeUndefined();
  });

  it('a declined click is a no', async () => {
    const r = running();
    const answer = r.ask(click);
    r.decideClick(false);
    expect(await answer).toBe(false);
  });

  it('no answer within the timeout is a no', async () => {
    const r = running();
    expect(await r.ask(click)).toBe(false);
    expect(r.status).toBe('running');
  });

  it('stopping the run answers a waiting click with no', async () => {
    const r = running();
    const answer = r.ask(click);
    r.stop();
    expect(await answer).toBe(false);
  });

  it('handles one question at a time and nothing when the run is not running', async () => {
    const r = running();
    const first = r.ask(click);
    expect(await r.ask({ ...click, name: 'Confirm' })).toBe(false);   // a second question while one is open is refused, not queued
    r.decideClick(true);
    expect(await first).toBe(true);
    const idle = new GenericRun(deps, 'Adobe', 'https://x.example', null);   // status 'created'
    expect(await idle.ask(click)).toBe(false);
    expect(idle.decideClick(true)).toBe(false);
  });

  it('after stop() nothing can be approved any more', async () => {
    const r = running();
    r.stop();
    expect(await r.ask(click)).toBe(false);
  });
});
