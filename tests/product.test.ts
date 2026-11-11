import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDb, type Db } from '../src/db.js';
import { logins as realLogins } from '../src/logins.js';
import { createApp } from '../src/server.js';
import type { Flow, Service } from '../src/types.js';
import { startMock, type Mock } from './mock-server.js';

const SERVICES: Service[] = ['netflix', 'spotify', 'disney', 'github'];
const PASS = 'hunter2-secret-pw';
let mock: Mock, server: Server, base: string, db: Db;
let loginPath = '/auth';

beforeAll(async () => {
  mock = await startMock();
  db = openDb(':memory:');
  const flow = (service: Service): Flow => ({
    service, verified: false, finalButton: /finish cancell?ation/i,
    async run({ page, step, reachConfirm }) {
      await step('open', async () => { await page.goto(`${mock.url}/account`); });
      await step('start cancellation', async () => { await page.getByRole('button', { name: /^cancel membership$/i }).click(); });
      await reachConfirm(page.getByRole('button', { name: /finish cancell?ation/i }));
    },
  });
  const flows = Object.fromEntries(SERVICES.map((s) => [s, flow(s)])) as Record<Service, Flow>;
  const logins = Object.fromEntries(SERVICES.map((s) => [s, async ({ page, step }: Parameters<typeof realLogins.github>[0], c: { username: string; password: string }) => {
    await step('log in', async () => {
      await page.goto(`${mock.url}${loginPath}`);
      await page.getByLabel('Username').fill(c.username);
      await page.getByLabel('Password').fill(c.password);
      await page.getByRole('button', { name: 'Continue' }).click();
      await page.waitForLoadState('domcontentloaded');
    }, { rerunAfterHuman: false });
  }])) as typeof realLogins;
  server = createApp({
    passcode: 'tester-pass-1',
    deps: { flows, logins, db, ai: null, host: 'laptop', adSeconds: 1, stepTimeoutMs: 4000, codeTimeoutMs: 20_000, approvalTimeoutMs: 20_000 },
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { server.close(); await mock.close(); });

const api = async (path: string, method = 'GET', body?: unknown) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, data: (await r.json()) as Record<string, any> };
};
const create = (over: object = {}) => api('/api/runs', 'POST', {
  service: 'netflix', owner: 'Test Owner', passcode: 'tester-pass-1', consent: true, username: 'me@example.com', password: PASS, ...over,
});
const until = async (sid: string, status: string, ms = 30_000) => {
  const t0 = Date.now();
  for (;;) {
    const s = (await api(`/api/runs/${sid}`)).data;
    if (s.status === status) return s;
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${status}, last: ${s.status} (${s.message})`);
    await new Promise((r) => setTimeout(r, 300));
  }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('product mode API', () => {
  it('rejects a wrong passcode and missing consent', async () => {
    expect((await create({ passcode: 'nope' })).status).toBe(403);
    expect((await create({ consent: false })).status).toBe(400);
    expect((await create({ service: 'hbo' })).status).toBe(400);
  });

  it('serves the dashboard page and its files', async () => {
    for (const f of ['/dashboard', '/dashboard.js', '/dashboard.css']) expect((await fetch(base + f)).status).toBe(200);
    expect(await (await fetch(base + '/dashboard')).text()).toContain('your subscriptions');
  });

  it('has nothing pending when no agent is being waited for', async () => {
    expect((await api('/api/pending')).data).toEqual({ pending: null });
  });

  it('serves the pages and config', async () => {
    const page = await fetch(base + '/');
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('Authorization');
    expect((await api('/api/config')).data.services).toHaveLength(4);
  });

  it('will not start before the ad is over', async () => {
    const { data } = await create();
    expect((await api(`/api/runs/${data.sid}/start`, 'POST')).status).toBe(425);
    await sleep(1100);
    expect((await api(`/api/runs/${data.sid}/start`, 'POST')).status).toBe(202);
    await until(data.sid, 'awaiting_approval');
    await api(`/api/runs/${data.sid}/decision`, 'POST', { approve: false });
    await until(data.sid, 'stopped');
  });

  it('stops before the final click, and only presses it after the owner approves', async () => {
    loginPath = '/auth';
    const before = mock.confirmCount();
    const { data } = await create();
    await sleep(1100);
    await api(`/api/runs/${data.sid}/start`, 'POST');
    const waiting = await until(data.sid, 'awaiting_approval');
    expect(waiting.summary).toContain('Are you sure?');
    expect(waiting.steps.map((x: { name: string }) => x.name)).toEqual(expect.arrayContaining(['log in', 'open', 'start cancellation', 'reach confirm step']));
    expect(mock.confirmCount()).toBe(before);          // nothing pressed yet
    await sleep(500);
    expect(mock.confirmCount()).toBe(before);
    await api(`/api/runs/${data.sid}/decision`, 'POST', { approve: true });
    await until(data.sid, 'done');
    expect(mock.confirmCount()).toBe(before + 1);      // pressed exactly once, after approval
    const row = db.prepare("SELECT mode, confirmed, reached_confirm FROM runs WHERE mode='product' AND confirmed=1").get() as Record<string, unknown>;
    expect(row).toMatchObject({ mode: 'product', confirmed: 1, reached_confirm: 1 });
  });

  it('declining cancels nothing', async () => {
    const before = mock.confirmCount();
    const { data } = await create({ service: 'spotify' });
    await sleep(1100);
    await api(`/api/runs/${data.sid}/start`, 'POST');
    await until(data.sid, 'awaiting_approval');
    await api(`/api/runs/${data.sid}/decision`, 'POST', { approve: false });
    await until(data.sid, 'stopped');
    expect(mock.confirmCount()).toBe(before);
  });

  it('asks the owner for a login code and continues after it is typed', async () => {
    loginPath = '/auth?code=1';
    const { data } = await create({ service: 'disney' });
    await sleep(1100);
    await api(`/api/runs/${data.sid}/start`, 'POST');
    await until(data.sid, 'needs_code');
    expect((await api(`/api/runs/${data.sid}/code`, 'POST', { code: '123456' })).status).toBe(200);
    await until(data.sid, 'awaiting_approval');
    await api(`/api/runs/${data.sid}/decision`, 'POST', { approve: false });
    await until(data.sid, 'stopped');
    loginPath = '/auth';
  });

  it('allows only one active run at a time', async () => {
    const first = (await create()).data;
    await sleep(1100);
    await api(`/api/runs/${first.sid}/start`, 'POST');
    await until(first.sid, 'awaiting_approval');
    expect((await create()).status).toBe(429);
    await api(`/api/runs/${first.sid}/decision`, 'POST', { approve: false });
    await until(first.sid, 'stopped');
  });

  it('never stores the password anywhere in the database', () => {
    const dump = JSON.stringify(['runs', 'steps', 'ai_calls'].map((t) => db.prepare(`SELECT * FROM ${t}`).all()));
    expect(dump).not.toContain(PASS);
    expect(dump).not.toContain('me@example.com');
  });
});
