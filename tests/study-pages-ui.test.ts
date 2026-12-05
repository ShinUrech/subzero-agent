import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * /pilot, /survey and /study-results as on the live site: static files only, every /api/* answers 404.
 * The app links go to the real product at / (which needs an account), never to the /preview simulation;
 * /study-results says where the live numbers are.
 */
let server: Server, base: string, browser: Browser;
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
beforeAll(async () => {
  server = createServer((rq, rs) => {
    const raw = (rq.url ?? '/').split('?')[0]!, path = raw === '/' ? '/index.html' : extname(raw) ? raw : raw + '.html';
    const file = join(process.cwd(), 'public', path);
    if (!path.includes('..') && existsSync(file)) { rs.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'text/plain' }); createReadStream(file).pipe(rs); } else { rs.writeHead(404); rs.end(); }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? 'chrome', headless: true });
});
afterAll(async () => { await browser.close(); server.close(); });

async function open(path: string, stored?: { key: string; step: string; data: Record<string, unknown> }): Promise<Page> {
  const p = await (await browser.newContext()).newPage();
  if (stored) await p.addInitScript((st) => localStorage.setItem(st.key, JSON.stringify({ id: '12345678-aaaa', t0: Date.now(), step: st.step, data: st.data })), stored);
  await p.goto(base + path);
  return p;
}
const appLink = async (p: Page, name: string) => {
  const a = p.getByRole('link', { name, exact: true });
  await a.waitFor();
  expect(await a.getAttribute('href')).toBe('/');
  expect(await p.locator('a[href^="/preview"]').count()).toBe(0);
};

describe('links from the study pages to the real app', () => {
  it('/pilot intro and end page', async () => {
    const p = await open('/pilot');
    await appLink(p, 'Use the Subzero app (needs an account)');
    const end = await open('/pilot', { key: 'sz-study-pilot', step: 'done', data: { source: 'pilot', variant: 'review' } });
    await appLink(end, 'Try the Subzero app (needs an account)');
    expect(await end.locator('main').innerText()).toContain('write through the contact page (/contact)');
  });
  it('/pilot names every file type it reads', async () => {
    const p = await open('/pilot', { key: 'sz-study-pilot', step: 't1', data: { source: 'pilot', variant: 'review' } });
    const zone = p.locator('.drop');
    await zone.waitFor();
    expect(await zone.innerText()).toContain('CSV, Excel, bank XML (camt), PDF');
    expect(await zone.getAttribute('aria-label')).toContain('Excel, bank XML');
    expect(await p.locator('input[type=file]').getAttribute('accept')).toMatch(/\.xlsx.*\.xml/);
  });

  it('/survey: the nudge for people who have not tried it, and the end page', async () => {
    const p = await open('/survey');
    await p.getByRole('button', { name: 'Not yet' }).or(p.getByText('Not yet', { exact: true })).first().click();
    await appLink(p, 'Open the Subzero app (needs an account)');
    const end = await open('/survey', { key: 'sz-study-survey', step: 'done', data: { source: 'survey', tried_before: 'app' } });
    await appLink(end, 'Open the Subzero app (needs an account)');
    expect(await end.locator('main').innerText()).toContain('contact page (/contact)');
  });
});

describe('/study-results on the live site', () => {
  it('says where the live numbers are and links the team page', async () => {
    const p = await open('/study-results');
    await expect.poll(() => p.locator('#sub').textContent()).toContain('Summary tab of the study\'s Google Sheet');
    expect(await p.locator('#sub').textContent()).toContain('needs the team code');
    expect(await p.locator('#sub a').getAttribute('href')).toBe('/results');
  });
});
