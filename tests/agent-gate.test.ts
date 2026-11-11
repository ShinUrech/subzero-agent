import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMock, type Mock } from './mock-server.js';

let mock: Mock, browser: Browser, page: Page, ask: Server, askUrl: string;
const PORT = '9556';
const asked: { name: string; why: string }[] = [];
let answer = false;

beforeAll(async () => {
  mock = await startMock();
  // Stand-in for the dashboard: records what the agent asks and answers with the current `answer`.
  ask = createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; });
    req.on('end', () => { asked.push(JSON.parse(b || '{}')); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ allow: answer })); });
  });
  await new Promise<void>((r) => ask.listen(0, '127.0.0.1', r));
  askUrl = `http://127.0.0.1:${(ask.address() as AddressInfo).port}/ask`;
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: [`--remote-debugging-port=${PORT}`, '--remote-debugging-address=127.0.0.1'] });
  page = await (await browser.newContext()).newPage();
  await page.goto(`${mock.url}/account`);
});
afterAll(async () => { await browser.close(); await mock.close(); ask.close(); });

const tool = (...args: string[]) => new Promise<string>((resolve) => {
  // Async on purpose: a synchronous spawn would freeze this process, which owns the browser the tool clicks in.
  execFile('npx', ['tsx', 'src/agent/browser-tool.ts', ...args], {
    encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, AGENT_CDP_PORT: PORT, AGENT_SERVICE: 'other', AGENT_ASK_URL: askUrl },   // 'other': no known stop page, only the owner gate
  }, (_e, stdout, stderr) => resolve(`${stdout}${stderr}`));
});

describe('generic agent tool: nothing risky happens without the owner', () => {
  it('a declined click is not made: the page does not change', async () => {
    answer = false;
    const out = await tool('click', 'Cancel Membership', '--why', 'it starts the cancellation');
    expect(out).toContain('did not allow');
    expect(asked.at(-1)).toMatchObject({ name: 'Cancel Membership', why: 'it starts the cancellation' });
    expect(page.url()).toContain('/account');
  });

  it('an allowed click is made', async () => {
    answer = true;
    const out = await tool('click', 'Cancel Membership', '--why', 'owner said yes');
    expect(out).toContain('PAGE: /confirm');
    expect(page.url()).toContain('/confirm');
  });

  it('the FINAL button is never pressed when the owner says no, and is pressed only when they say yes', async () => {
    answer = false;
    const before = mock.confirmCount();
    const out = await tool('click', 'Finish Cancellation', '--why', 'complete it');
    expect(out).toContain('did not allow');
    expect(mock.confirmCount()).toBe(before);
    answer = true;
    await tool('click', 'Finish Cancellation', '--why', 'owner approved the final click');
    expect(mock.confirmCount()).toBe(before + 1);
  });

  it('an unreachable dashboard counts as no', async () => {
    await page.goto(`${mock.url}/confirm`);
    const before = mock.confirmCount();
    const out = await new Promise<string>((resolve) => {
      execFile('npx', ['tsx', 'src/agent/browser-tool.ts', 'click', 'Finish Cancellation', '--why', 'x'], {
        encoding: 'utf8', timeout: 60_000,
        env: { ...process.env, AGENT_CDP_PORT: PORT, AGENT_SERVICE: 'other', AGENT_ASK_URL: 'http://127.0.0.1:1/ask' },
      }, (_e, so, se) => resolve(`${so}${se}`));
    });
    expect(out).toContain('did not allow');
    expect(mock.confirmCount()).toBe(before);
  });

  it('does not bother the owner about a button that is not on the page', async () => {
    const n = asked.length;
    const out = await tool('click', 'No Such Button', '--why', 'x');
    expect(out).toContain('no such button');
    expect(asked.length).toBe(n);
  });
});
