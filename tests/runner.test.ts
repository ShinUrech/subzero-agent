import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AiFallback } from '../src/ai/fallback.js';
import { openDb } from '../src/db.js';
import { report } from '../src/report.js';
import { runFlow } from '../src/runner.js';
import type { Flow } from '../src/types.js';
import { startMock, type Mock } from './mock-server.js';

let mock: Mock;
beforeAll(async () => { mock = await startMock(); });
afterAll(async () => { await mock.close(); });

const FINAL = /finish cancell?ation/i;

/** A flow shaped like the real ones, aimed at the mock site. */
const flowFor = (start: string, extra?: Flow['run']): Flow => ({
  service: 'netflix', verified: false, finalButton: FINAL,
  async run(ctx) {
    const { page, step, reachConfirm } = ctx;
    await step('open', async () => { await page.goto(`${mock.url}${start}`); }, { goal: 'Open the account page.' });
    await step('start cancellation', async () => {
      await page.getByRole('button', { name: /^cancel membership$/i }).click({ timeout: 1500 });
    }, { goal: 'Click the button that starts cancelling the membership.' });
    await reachConfirm(page.getByRole('button', { name: FINAL }));
    if (extra) await extra(ctx);
  },
});

const base = { mode: 'experiment' as const, host: 'laptop' as const, owner: 'test', stepTimeoutMs: 2500 };

describe('runner against the mock site', () => {
  it('reaches the confirm step and never presses it', async () => {
    const db = openDb(':memory:');
    const before = mock.confirmCount();
    const r = await runFlow({ ...base, flow: flowFor('/account'), db });
    expect(r.reachedConfirm).toBe(true);
    expect(mock.confirmCount()).toBe(before);
    const row = db.prepare('SELECT reached_confirm, ai_used, flow_verified FROM runs WHERE id=?').get(r.runId) as Record<string, number>;
    expect(row).toMatchObject({ reached_confirm: 1, ai_used: 0, flow_verified: 0 });
  });

  it('demo pace slows the run down and adds nothing to the page', async () => {
    const t0 = Date.now();
    const r = await runFlow({ ...base, flow: flowFor('/account', async ({ page }) => {
      expect(await page.locator('#__sz_banner, #__sz_cursor').count()).toBe(0);
    }), db: openDb(':memory:'), demoPaceMs: 300 });
    expect(r.reachedConfirm).toBe(true);
    expect(Date.now() - t0).toBeGreaterThan(2000);   // 3 steps x 450 ms + 600 ms at the end, plus browser start
  });

  it('demo pace scrolls a tall page once, smoothly (no big jumps), without scrolling back up', async () => {
    const samples: number[] = [];
    let timer: ReturnType<typeof setInterval> | undefined;
    const r = await runFlow({
      ...base, db: openDb(':memory:'), demoPaceMs: 200,
      flow: {
        service: 'netflix', verified: false, finalButton: FINAL,
        async run({ page, step }) {
          await step('open tall page', async () => {
            await page.goto(`${mock.url}/tall`);
            timer = setInterval(() => { page.evaluate('window.scrollY').then((y) => samples.push(Number(y))).catch(() => {}); }, 80);
          });
          await step('wait', async () => { await page.waitForTimeout(100); });   // the scroll glide runs between the two steps
          clearInterval(timer);
        },
      },
    });
    clearInterval(timer);
    expect(r.failureReason).toBeUndefined();
    expect(Math.max(...samples)).toBeGreaterThan(300);                           // it really scrolled down
    expect(samples[samples.length - 1]).toBeGreaterThan(300);                     // and stayed there: no second scroll back up
    expect(samples.every((y, i) => i === 0 || y >= samples[i - 1]! - 1)).toBe(true); // never moves up
    const biggestJump = Math.max(...samples.slice(1).map((y, i) => Math.abs(y - samples[i]!)));
    expect(biggestJump).toBeLessThan(250);                                        // glides, does not jump
  });

  it('safety net: even a buggy flow that clicks the final button changes nothing', async () => {
    const db = openDb(':memory:');
    const before = mock.confirmCount();
    const r = await runFlow({
      ...base, db,
      flow: flowFor('/account', async ({ page }) => {
        await page.getByRole('button', { name: FINAL }).click(); // simulated bug
        await page.waitForTimeout(500);
      }),
    });
    expect(r.reachedConfirm).toBe(true);
    expect(mock.confirmCount()).toBe(before);
    const row = db.prepare('SELECT blocked_writes FROM runs WHERE id=?').get(r.runId) as { blocked_writes: number };
    expect(row.blocked_writes).toBeGreaterThanOrEqual(1);
  });

  it('logs an expired session as a failure, not a success', async () => {
    const r = await runFlow({ ...base, flow: flowFor('/protected'), db: openDb(':memory:') });
    expect(r.reachedConfirm).toBe(false);
    expect(r.failureReason).toBe('session_expired');
  });

  it('logs a CAPTCHA page as a captcha blocker', async () => {
    const r = await runFlow({ ...base, flow: flowFor('/captcha'), db: openDb(':memory:') });
    expect(r.reachedConfirm).toBe(false);
    expect(r.failureReason).toBe('captcha');
  });

  it('without AI, a renamed button is logged as selector_changed', async () => {
    const r = await runFlow({ ...base, flow: flowFor('/account-renamed'), db: openDb(':memory:') });
    expect(r.reachedConfirm).toBe(false);
    expect(r.failureReason).toBe('selector_changed');
    expect(r.failureStep).toBe('start cancellation');
  });

  const fakeAi = (suggestion: object) => new AiFallback({
    baseUrl: 'http://ai.test/v1', model: 'fake-model',
    fetchImpl: (async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify(suggestion) } }],
      usage: { prompt_tokens: 1200, completion_tokens: 40 },
    }), { status: 200 })) as typeof fetch,
  });

  it('AI fallback repairs a renamed button, and its tokens are logged', async () => {
    const db = openDb(':memory:');
    const r = await runFlow({
      ...base, db, flow: flowFor('/account-renamed'),
      ai: fakeAi({ action: 'click', role: 'button', name: 'Stop membership' }),
    });
    expect(r.reachedConfirm).toBe(true);
    expect(r.aiCalls).toHaveLength(1);
    const row = db.prepare('SELECT ai_used, ai_calls, tokens_in, tokens_out FROM runs WHERE id=?').get(r.runId) as Record<string, number>;
    expect(row).toEqual({ ai_used: 1, ai_calls: 1, tokens_in: 1200, tokens_out: 40 });
  });

  it('AI is refused if it suggests the final button', async () => {
    const before = mock.confirmCount();
    const r = await runFlow({
      ...base, db: openDb(':memory:'), flow: flowFor('/account-renamed'),
      ai: fakeAi({ action: 'click', role: 'button', name: 'Finish Cancellation' }),
    });
    expect(r.reachedConfirm).toBe(false);
    expect(r.failureReason).toBe('selector_changed');
    expect(mock.confirmCount()).toBe(before);
  });

  it('report summarises runs and applies the 4-of-5 rule', async () => {
    const db = openDb(':memory:');
    for (let i = 0; i < 5; i++) await runFlow({ ...base, flow: flowFor(i === 0 ? '/protected' : '/account'), db });
    const text = report(db);
    expect(text).toContain('netflix');
    expect(text).toMatch(/netflix\s+4\/5\s+WORKS/);
    expect(text).toContain('session_expired');
  });
});

import { listInteractive } from '../src/recon.js';
import { chromium } from 'playwright';

describe('recon', () => {
  it('lists only roles and names, and never clicks', async () => {
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    const page = await browser.newPage();
    const before = mock.confirmCount();
    await page.goto(`${mock.url}/confirm`);
    const items = await listInteractive(page);
    await browser.close();
    expect(items).toContain('button "Finish Cancellation"');
    expect(items.join('\n')).not.toContain('Are you sure');   // headings/text are not kept
    expect(mock.confirmCount()).toBe(before);
  });
});
