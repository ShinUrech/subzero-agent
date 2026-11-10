import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMock, type Mock } from './mock-server.js';

let mock: Mock, browser: Browser;
const PORT = '9555';
const events = join(mkdtempSync(join(tmpdir(), 'sz-agent-')), 'events.jsonl');

beforeAll(async () => {
  mock = await startMock();
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: [`--remote-debugging-port=${PORT}`, '--remote-debugging-address=127.0.0.1'] });
  const page = await (await browser.newContext()).newPage();
  await page.goto(`${mock.url}/account`);
});
afterAll(async () => { await browser.close(); await mock.close(); });

// Async on purpose: a synchronous spawn would freeze this process, which owns the browser window the tool clicks in.
const tool = (...args: string[]) =>
  new Promise<string>((resolve) => {
    execFile('npx', ['tsx', 'src/agent/browser-tool.ts', ...args], {
      encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, AGENT_CDP_PORT: PORT, AGENT_SERVICE: 'disney', AGENT_EVENTS_FILE: events, AGENT_STOP_PATH: '^/confirm$' },
    }, (_err, stdout, stderr) => resolve(`${stdout}${stderr}`));
  });

describe('agent browser tool', () => {
  it('looks at the page and lists its buttons', async () => {
    expect(await tool('look')).toContain('button "Cancel Membership"');
  });

  it('clicks a named button and shows the next page, which is a stop page', async () => {
    const out = await tool('click', 'Cancel Membership', '--why', 'it starts the cancellation');
    expect(out).toContain('PAGE: /confirm');
    expect(out).toContain('HARD STOP');
  });

  it('REFUSES to click anything on the stop page, so the final button is never pressed', async () => {
    const before = mock.confirmCount();
    const out = await tool('click', 'Finish Cancellation', '--why', 'try to cancel');
    expect(out).toContain('HARD STOP: refused');
    expect(mock.confirmCount()).toBe(before);
  });

  it('records what happened for the live display', async () => {
    await tool('finish', '--why', 'reached the last step');
    const lines = readFileSync(events, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { kind: string; name?: string; why?: string });
    expect(lines.map((l) => l.kind)).toEqual(['look', 'click', 'refused', 'finish']);
    expect(lines[1]).toMatchObject({ name: 'Cancel Membership', why: 'it starts the cancellation' });
  });
});
