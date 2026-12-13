import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lastStep } from './helpers/steps.js';
import { anonCalls, spyAnon } from './helpers/anon.js';
import { preMarkPreview } from './helpers/moments.js';
import { accountText, logOutViaChip } from './helpers/account.js';
import { vercelHeaders } from './helpers/vercel.js';

// The preview pages (public/preview*.html) must work with NO server behind them: only static files, as on a Vercel deployment without any keys.
let server: Server, base: string, browser: Browser;
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.csv': 'text/csv' };
// The security headers of vercel.json (CSP, X-Frame-Options) of every rule whose source matches the path. Two rules that set the same header
// send it twice (the browser then enforces both CSPs), so a later rule can never loosen an earlier one here.
beforeAll(async () => {
  server = createServer((rq, rs) => {
    const raw = (rq.url ?? '/').split('?')[0]!;
    let path = raw;
    if (path === '/') path = '/index.html'; else if (!extname(path)) path += '.html';   // Vercel "cleanUrls"
    const file = join(process.cwd(), 'public', path);
    if (!path.includes('..') && existsSync(file)) { rs.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'text/plain', ...vercelHeaders(rq.url ?? '/') }); createReadStream(file).pipe(rs); } else { rs.writeHead(404); rs.end(); }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ channel: 'chrome', headless: true });
});
afterAll(async () => { await browser.close(); server.close(); });

/** `live`: moments to leave unanswered; all the others are pre-marked as done (tests/helpers/moments.ts). */
async function open(path = '/preview', live: string[] = []): Promise<{ p: Page; errors: string[] }> {
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.clock.install();
  await preMarkPreview(p, live);
  await p.route('https://www.youtube-nocookie.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<p>video</p>' }));
  await p.route('https://i.ytimg.com/**', (r) => r.fulfill({ status: 204 }));
  await p.goto(base + path);
  return { p, errors };
}
const TEST = { email: 'test@subzero.demo', pw: 'Subzero-test1' };
/** Ticks "Remove my personal details on my device first" and types the holder's name (the field shows only while the box is ticked). */
const optIn = async (p: Page, name = 'Laura Meier') => { await p.locator('#f-anon').check(); await p.locator('#f-name').fill(name); };
/** Log in with the test account, download the fake bank statement, upload it and read it. Ends on the dashboard. By default the statement is sent as it is (no review screen); `clean` ticks "Remove my personal details on my device first", types the holder's name (needed for an own file) and goes through the review. */
async function toDashboard(p: Page, guess = false, clean = false): Promise<void> {
  await p.getByRole('button', { name: 'Fill it in' }).click();
  await p.getByRole('button', { name: 'Log in' }).click();
  await p.locator('.drop').waitFor();
  const [dl] = await Promise.all([p.waitForEvent('download'), p.locator('#dl-fake').click()]);
  const file = join(tmpdir(), `fake-${Date.now()}.csv`);
  await dl.saveAs(file);
  await p.locator('#f-anon').uncheck(); await p.locator('#f-file').setInputFiles(file);
  if (clean) await optIn(p);
  await p.getByRole('button', { name: 'Read my statement' }).click();
  if (guess) { await p.locator('#g-count').fill('4'); await p.locator('#g-total').fill('60'); await p.getByRole('button', { name: 'Continue' }).click(); }   // the guess comes before the statement is read
  if (clean) { await p.locator('.pv').waitFor(); await p.getByRole('button', { name: 'Find my subscriptions' }).click(); }   // the on-device privacy review
  await p.getByRole('button', { name: 'Skip ad (preview only)' }).click();
  await p.clock.runFor(2000);
  await p.locator('.row').first().waitFor();
  await p.clock.runFor(1000);                                   // the list is saved half a second after a change
}

describe('preview mode: the whole site, with a test account and a fake bank statement, no backend', () => {
  it('starts at the login screen and shows the test account; sign-up works and refuses a taken email', async () => {
    const { p, errors } = await open();
    await p.locator('#a-email').waitFor();
    expect(await p.locator('#test-acct').innerText()).toContain(TEST.email);
    await p.locator('#a-email').fill(TEST.email); await p.locator('#a-pw').fill('another password'); await p.locator('#a-consent').check();
    await p.getByRole('button', { name: 'Create account' }).click();
    expect(await p.locator('.err').innerText()).toContain('already exists');
    await p.locator('#a-email').fill('ada@example.org');
    await p.getByRole('button', { name: 'Create account' }).click();
    await p.locator('.drop').waitFor();                         // new account lands on the upload screen
    expect(await accountText(p)).toContain('ada@example.org');
    expect(errors).toEqual([]);
  });

  it('"Delete my data" in the preview says that nothing was sent', async () => {
    const { p } = await open();
    await p.locator('#a-email').fill('ada@example.org'); await p.locator('#a-pw').fill('correct horse battery'); await p.locator('#a-consent').check();
    await p.getByRole('button', { name: 'Create account' }).click();
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await p.locator('#acct .acct-chip').click();
    await p.getByRole('button', { name: 'Delete my data' }).click();
    await p.locator('#modal').getByRole('button', { name: /Send|Request|Yes/ }).first().click();
    await p.locator('#modal h2', { hasText: 'Request received' }).waitFor();
    const t = await p.locator('#modal').innerText();
    expect(t).toContain('Preview: nothing was sent');
    expect(t).not.toContain('The team has your request');
    await p.context().close();
  });

  it('login checks the password; log out returns to the login screen', async () => {
    const { p } = await open();
    await p.getByRole('button', { name: 'Fill it in' }).click();
    await p.locator('#a-pw').fill('wrong password');
    await p.getByRole('button', { name: 'Log in' }).click();
    expect(await p.locator('.err').innerText()).toContain('Wrong email or password');
    await p.getByRole('button', { name: 'Fill it in' }).click();
    await p.getByRole('button', { name: 'Log in' }).click();
    await p.locator('.drop').waitFor();
    await logOutViaChip(p);
    await p.locator('#a-email').waitFor();
  });

  it('the fake statement is really read: 8 subscriptions found, rent, insurance, salary and shopping left out', async () => {
    const { p, errors } = await open();
    await toDashboard(p);
    expect(await p.locator('.row').count()).toBe(8);
    const list = await p.locator('#list').innerText();
    for (const n of ['Netflix', 'Spotify', 'Disney+', 'Adobe', 'Apple subscriptions', 'Fitness Park', 'NZZ', 'Amazon Prime']) expect(list).toContain(n);
    for (const n of ['RENT', 'Rent', 'Helsana', 'SALARY', 'Coop', 'Migros']) expect(list).not.toContain(n);
    expect(list).not.toContain('false');
    expect(await p.locator('#total').innerText()).toContain('8 subscriptions');
    expect(errors).toEqual([]);
  });

  it('default upload: the fake statement is sent as it is, there is no review screen and the anonymizer is not called', async () => {
    const { p, errors } = await open();
    await spyAnon(p);
    await p.reload();
    await toDashboard(p);
    expect(await p.locator('.row').count()).toBeGreaterThan(3);
    expect(await p.locator('.pv').count()).toBe(0);
    expect(await anonCalls(p)).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('opt-in upload: the box leads through the on-device removal and its review screen first, and the demo reads the redacted statement', async () => {
    const { p, errors } = await open();
    await toDashboard(p, false, true);
    expect(await p.locator('.row').count()).toBe(8);                 // the same 8 subscriptions as the file sent as it is
    expect(await p.locator('#f-name').count()).toBe(0);
    expect(await p.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toContain('Laura Meier');   // the typed name is not kept
    expect(errors).toEqual([]);
  });

  it('a file that is not a statement (sent as it is) is refused by the server after the ad, with a readable error', async () => {
    const { p } = await open();
    await p.getByRole('button', { name: 'Fill it in' }).click();
    await p.getByRole('button', { name: 'Log in' }).click();
    await p.locator('.drop').waitFor();
    await p.locator('#f-anon').uncheck(); await p.locator('#f-file').setInputFiles({ name: 'notes.csv', mimeType: 'text/csv', buffer: Buffer.from('hello,world\n1,2\n') });
    await p.getByRole('button', { name: 'Read my statement' }).click();
    await p.getByRole('button', { name: 'Skip ad (preview only)' }).click();
    await p.clock.runFor(2000);
    await p.locator('.err').waitFor();
    expect(await p.locator('.err').innerText()).toContain('Could not find the date');
    expect(await p.locator('.pv').count()).toBe(0);
  });

  it('opt-in: a file with no statement text is refused on the device, and a bad upload does not crash', async () => {
    const { p, errors } = await open();
    await p.getByRole('button', { name: 'Fill it in' }).click();
    await p.getByRole('button', { name: 'Log in' }).click();
    await p.locator('.drop').waitFor();
    await p.locator('#f-anon').check();
    await p.locator('#f-file').setInputFiles({ name: 'notes.csv', mimeType: 'text/csv', buffer: Buffer.from('hello,world\n1,2\n') });
    await p.locator('#f-name').fill('Laura Meier');
    await p.getByRole('button', { name: 'Read my statement' }).click();
    await p.locator('.err', { hasText: 'notes.csv' }).waitFor();  // refused on the device, before the privacy review and before any ad
    expect(await p.locator('.err').innerText()).toBe('notes.csv: no text could be read from this file.');
    expect(await p.locator('.pv').count()).toBe(0);
    expect(await p.locator('.adframe').count()).toBe(0);
    expect(errors).toEqual([]);
  });

  it('insights: totals, a chart that follows the range, a tooltip, a table view and what is due soon', async () => {
    const { p, errors } = await open();
    await toDashboard(p);
    await p.locator('.ins-svg').waitFor();
    const tiles = await p.locator('.ins-tiles').innerText();
    expect(tiles).toContain('CHF 212.49');                     // per month, same as the header
    expect(tiles).toContain('CHF 2549.88');                    // per year
    expect(await p.locator('.ins-col').count()).toBe(6);
    await p.getByRole('button', { name: '12 months' }).click();
    expect(await p.locator('.ins-col').count()).toBe(12);
    await p.getByRole('button', { name: '3 months' }).click();
    expect(await p.locator('.ins-col').count()).toBe(3);
    await p.locator('.ins-col rect').nth(1).hover();
    expect(await p.locator('.ins-tip').innerText()).toContain('Adobe');
    await p.locator('.ins-table summary').click();
    expect(await p.locator('.ins-table table').innerText()).toContain('Total');
    expect(await p.locator('.ins-up li').count()).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });

  it('cancel flow and insights: question, ad, checklist, "I cancelled it" lowers the totals and shows the saving', async () => {
    const { p, errors } = await open();
    await toDashboard(p);
    await p.locator('.row', { hasText: 'Netflix' }).getByRole('button', { name: 'Cancel' }).click();
    expect(await p.locator('.modal').innerText()).toContain('Do you really want to cancel');
    await p.getByRole('button', { name: "I'll do it myself" }).click();
    await p.getByRole('button', { name: 'Skip ad (preview only)' }).click();
    expect(await p.locator('.modal').innerText()).toContain('Netflix');
    await p.getByRole('button', { name: 'I cancelled it' }).click();
    const tiles = await p.locator('.ins-tiles').innerText();
    expect(tiles).toContain('CHF 196.59');                     // 212.49 - 15.90
    expect(tiles).toContain('Saved by cancelling');
    expect(tiles).toContain('CHF 190.80');                     // 15.90 x 12
    expect(errors).toEqual([]);
  });

  const editAccount = (p: Page, fn: string) => p.evaluate((body) => {   // changes the stored preview account, as a test hook
    const d = JSON.parse(localStorage.getItem('sz-preview-v2')!), a = d.accounts[d.current];
    new Function('a', body)(a);
    localStorage.setItem('sz-preview-v2', JSON.stringify(d));
  }, fn);
  it('cancel: a service cancelled by phone gets only its own checklist and help page, no agent; one whose way varies keeps the agent but says it may not work online', async () => {
    const { p, errors } = await open();
    await toDashboard(p);
    await editAccount(p, `a.adFree = true;
      a.subs.push({ name: 'Swisscom', amount: 65, cycle: 'month', lastCharge: null, manual: true, cancelled: false, how: 'phone', hint: null, cancelUrl: null });
      a.subs.push({ name: 'Anytime Fitness', amount: 39, cycle: 'month', lastCharge: null, manual: true, cancelled: false, how: 'varies', hint: null, cancelUrl: null });`);
    await p.reload(); await p.locator('.row', { hasText: 'Swisscom' }).waitFor();
    await p.locator('.row', { hasText: 'Swisscom' }).getByRole('button', { name: 'Cancel' }).click();
    const ask = await p.locator('.modal').innerText();
    expect(ask).toContain('Swisscom is cancelled by phone, not on a web page, so the agent cannot do it.');
    expect(ask).toContain('60 days');                                                // its own hint, from cancel-pages.json
    expect(await p.getByRole('button', { name: 'Yes, cancel it for me' }).count()).toBe(0);
    await p.getByRole('button', { name: 'Yes, show me how' }).click();
    await p.locator('.modal ol.how').waitFor();
    const how = await p.locator('.modal ol.how').innerText();
    expect(how).toContain('Anruftermin buchen');                                     // Swisscom's own steps, not the general list
    expect(how).not.toContain('Open the billing, plan or membership page');
    expect(await p.getByRole('link', { name: 'Open the Swisscom help page' }).getAttribute('href')).toBe('https://www.swisscom.ch/de/privatkunden/hilfe/daten-und-rechnungen/anschluss-kuendigen-pausieren.html');
    await p.getByRole('button', { name: 'Not yet' }).click();

    await p.locator('.row', { hasText: 'Anytime Fitness' }).getByRole('button', { name: 'Cancel' }).click();
    expect(await p.locator('#modal p.note').textContent()).toMatch(/^It may not be possible to cancel Anytime Fitness online: The way to cancel depends on the franchise: read your contract\. Preview: the agent is simulated\./);
    expect(await p.getByRole('button', { name: 'Yes, cancel it for me' }).count()).toBe(1);
    await p.getByRole('button', { name: "I'll do it myself" }).click();
    await p.locator('.modal ol.how').waitFor();
    expect(await p.locator('.modal ol.how').innerText()).toContain('The way to cancel depends on the franchise: read your contract.');
    expect(await p.getByRole('link', { name: 'Search how to cancel' }).count()).toBe(1);
    expect(errors).toEqual([]);
  });

  it('a "Cancelled" mark can be undone, and a later statement with a charge after the mark flags the row "Still being charged" and takes it out of the saving', async () => {
    const { p, errors } = await open();
    await toDashboard(p);
    await editAccount(p, 'a.adFree = true;');
    await p.reload(); await p.locator('.row').first().waitFor();
    const netflix = p.locator('.row', { hasText: 'Netflix' });
    const markNetflix = async () => {
      await netflix.getByRole('button', { name: 'Cancel' }).click();
      await p.getByRole('button', { name: "I'll do it myself" }).click();
      await p.getByRole('button', { name: 'I cancelled it' }).click();
    };
    await markNetflix();
    expect(await netflix.innerText()).toContain('Cancelled (marked ');
    const tiles = await p.locator('.ins-tiles').innerText();
    expect(tiles).toContain('Saved by cancelling (estimate)');
    expect(tiles).toContain('if the 1 subscription you marked cancelled is not charged again');
    await netflix.getByRole('link', { name: 'Not cancelled after all' }).click();
    expect(await netflix.innerText()).not.toContain('Cancelled');
    expect(await netflix.getByRole('button', { name: 'Cancel' }).count()).toBe(1);
    expect(await p.locator('.ins-tiles').innerText()).not.toContain('Saved by cancelling');
    expect(await p.locator('#total').innerText()).toContain('CHF 212.49');

    await markNetflix();
    await p.clock.runFor(1000);                                                     // saved half a second after the change
    const saved = await p.evaluate(() => { const d = JSON.parse(localStorage.getItem('sz-preview-v2')!); return d.accounts[d.current].subs.find((s: { name: string }) => s.name === 'Netflix'); });
    expect(saved).toMatchObject({ cancelled: true, stillCharged: false });
    expect(saved.cancelledAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // as if it had been marked long ago: the statement read next has Netflix charges after that day
    await editAccount(p, `a.subs.find((s) => s.name === 'Netflix').cancelledAt = '2000-01-01';`);
    await p.reload(); await p.locator('.row').first().waitFor();
    await p.getByRole('button', { name: 'Upload statements' }).click();
    await p.locator('.drop').waitFor();
    const [dl] = await Promise.all([p.waitForEvent('download'), p.locator('#dl-fake').click()]);
    const file = join(tmpdir(), `fake-again-${Date.now()}.csv`);
    await dl.saveAs(file);
    await p.locator('#f-anon').uncheck(); await p.locator('#f-file').setInputFiles(file);
    await p.getByRole('button', { name: 'Read my statement' }).click();
    await p.clock.runFor(2000);
    await netflix.waitFor();
    expect(await netflix.innerText()).toContain('Still being charged');
    expect(await netflix.getByRole('button', { name: 'Cancel' }).count()).toBe(1);   // it can be cancelled again
    expect(await p.locator('.ins-tiles').innerText()).not.toContain('Saved by cancelling');
    expect(await p.locator('#total').innerText()).toContain('CHF 212.49');            // it is paid again in the totals
    await p.clock.runFor(1000);
    expect(await p.evaluate(() => { const d = JSON.parse(localStorage.getItem('sz-preview-v2')!); return d.accounts[d.current].events.some((e: { type: string }) => e.type === 'still_charged'); })).toBe(true);
    await netflix.getByRole('link', { name: 'Not cancelled after all' }).click();
    expect(await netflix.innerText()).not.toContain('Still being charged');
    expect(errors).toEqual([]);
  });

  it('adding a subscription by hand works and survives a reload (stored per account)', async () => {
    const { p } = await open();
    await toDashboard(p);
    await p.getByRole('button', { name: '+ Add a subscription' }).click();
    expect(await p.locator('.modal').count()).toBeGreaterThan(0);
    await p.keyboard.press('Escape');
    await p.clock.runFor(1000);                                // the list is saved half a second after a change
    await p.reload();
    await p.locator('.row').first().waitFor();                 // still logged in, list restored
    expect(await p.locator('.row').count()).toBe(8);
  });

  /** Cancels the first active subscription with the checklist (the preview's ad has a Skip button). */
  const cancelFirst = async (p: Page) => {
    await p.locator('.row:not(.cancelled)').first().getByRole('button', { name: 'Cancel subscription' }).click();
    await p.getByRole('button', { name: "I'll do it myself" }).click();
    await p.getByRole('button', { name: /Skip ad/ }).click();
    await p.getByRole('button', { name: 'I cancelled it' }).click();
  };
  it('continuing an ad without the offer asks the price questions once, after a cancellation; the offer in a later ad still leads to the fake checkout and back, ad-free', async () => {
    const { p, errors } = await open('/preview', ['price']);
    await toDashboard(p);
    await p.locator('#veil').waitFor({ state: 'hidden' });
    expect(await p.locator('#modal [data-q]').count()).toBe(0);           // not right after the results any more (Dec 2026)
    await cancelFirst(p);
    await p.locator('#modal h2', { hasText: 'About the free version' }).waitFor();   // the offer was passed by: the price questions, after the cancellation
    await lastStep(p);
    await p.locator('#mm-n-price_bargain').fill('2.5'); await p.locator('#mm-n-price_too_much').fill('6');
    await p.getByRole('button', { name: 'Send' }).click();
    await p.locator('#veil').waitFor({ state: 'hidden' });
    await p.locator('.row:not(.cancelled)', { hasText: /Spotify|Netflix/ }).first().getByRole('button', { name: 'Cancel subscription' }).click();   // an online service: the in-person ones (Fitness Park) have no agent and no "I'll do it myself"
    await p.getByRole('button', { name: "I'll do it myself" }).click();
    await p.locator('a.offer').click();
    await p.waitForURL(/\/preview-checkout/);
    expect(await p.locator('#price').innerText()).toMatch(/CHF [2-5]\.[0-9]{2} per month/);
    await p.getByRole('button', { name: 'Pay (test)' }).click();
    await p.waitForURL(/\/preview/);
    await p.clock.runFor(2000);
    await p.locator('#acct .acct-chip').waitFor();
    await p.locator('#modal h2', { hasText: 'Thank you, ads are off' }).waitFor();
    expect(await p.locator('#modal [data-q]').count()).toBe(0);   // asked before: never again (only the thanks)
    await p.getByRole('button', { name: 'Continue' }).click();
    await p.locator('#veil').waitFor({ state: 'hidden' });
    expect(await accountText(p)).toMatch(/ad-free/i);              // the badge is in the account sheet
    expect(errors).toEqual([]);
  });

  it('leaving the checkout without paying leaves nothing locked and the free tier as it was', async () => {
    const { p, errors } = await open('/preview', ['price']);
    await toDashboard(p);
    await p.locator('#veil').waitFor({ state: 'hidden' });
    await p.locator('.row').first().getByRole('button', { name: 'Cancel subscription' }).click();
    await p.getByRole('button', { name: "I'll do it myself" }).click();
    await p.locator('a.offer').click();
    await p.waitForURL(/\/preview-checkout/);
    await p.getByRole('button', { name: 'Back' }).click();
    await p.locator('.row').first().waitFor();
    expect(await p.locator('#veil').isHidden()).toBe(true);
    expect(await p.locator('.badge').count()).toBe(0);         // still on the free tier
    expect(errors).toEqual([]);
  });

  /** Advance the fake clock until a button shows up (each simulated agent step takes one second). */
  const until = async (p: Page, name: string | RegExp) => { for (let i = 0; i < 40; i++) { if (await p.getByRole('button', { name }).count()) return; await p.clock.runFor(1000); } throw new Error('never saw ' + String(name)); };
  const agentTitle = (p: Page) => p.locator('#modal h2').first().textContent();
  /** The agent window shows the simulated page of this site (public/preview-agent.html), never a real service. */
  const simulatedPage = async (p: Page, name: string) => {
    expect(await p.locator('iframe.agent-live').getAttribute('src')).toBe(base + '/preview-agent?service=' + encodeURIComponent(name));
    await expect.poll(() => p.frameLocator('iframe.agent-live').locator('#sim').textContent()).toBe('Simulated ' + name + ' page (preview only, no real account)');
  };

  it('the agent, free tier: an ad, the simulated page to log in, a click to allow, and cancelled only after "Yes, it is cancelled"', async () => {
    const { p, errors } = await open();
    await toDashboard(p);
    await p.locator('.row', { hasText: 'Netflix' }).getByRole('button', { name: 'Cancel' }).click();
    expect(await p.locator('#modal p.note').textContent()).toBe('Preview: the agent is simulated. A made-up account page opens here instead of Netflix, with nothing to log in to, and nothing real is clicked or cancelled. Or do it yourself with a short checklist.');
    await p.getByRole('button', { name: 'Yes, cancel it for me' }).click();
    await p.getByRole('button', { name: 'Skip ad (preview only)' }).click();       // the free tier sees an ad while the agent starts
    await until(p, 'Start the agent');
    expect(await agentTitle(p)).toBe('Log in to Netflix');
    expect(await p.locator('.modal').innerText()).toContain('Nothing to log in to in the preview: the window below shows a made-up account page. Press "Start the agent".');
    expect(await p.locator('.modal').innerText()).not.toContain('as you normally do');
    await simulatedPage(p, 'Netflix');
    expect(await p.frameLocator('iframe.agent-live').locator('#nologin').textContent()).toBe('Nothing to log in to in the preview: press "Start the agent".');
    expect(await p.locator('.modal').innerText()).toContain('Opened Netflix (simulated)');
    await p.getByRole('button', { name: 'Start the agent' }).click();
    await until(p, 'Yes, click it');
    expect(await agentTitle(p)).toBe('The agent wants to click "Cancel membership"');
    expect(await p.locator('.modal').innerText()).toContain('This is the button that ends the subscription.');
    expect(await p.locator('.row', { hasText: 'Netflix' }).innerText()).not.toContain('Cancelled');   // nothing cancelled yet
    await p.getByRole('button', { name: 'Yes, click it' }).click();
    await until(p, 'Yes, it is cancelled');
    expect(await agentTitle(p)).toBe('The agent is done');
    const done = await p.locator('.modal').innerText();
    expect(done).toContain('Clicked "Account" (simulated)');
    expect(done).toContain('Clicked "Cancel membership" (simulated)');
    expect(done).toContain('Done (simulated): a real page would say the subscription ends on');
    expect(done).toContain('Preview: this was a simulation. No real account was opened and nothing was cancelled at Netflix.');
    expect(done).toContain('In the real product you would now check your e-mail or the Netflix account page for the confirmation. Mark Netflix as cancelled in this preview?');
    expect(done).not.toContain('Is your Netflix subscription cancelled now?');
    expect(await p.locator('iframe.agent-live').count()).toBe(0);                 // the window is gone at the end
    expect(await p.locator('.row', { hasText: 'Netflix' }).innerText()).not.toContain('Cancelled');
    await p.getByRole('button', { name: 'Yes, it is cancelled' }).click();
    expect(await p.locator('.row', { hasText: 'Netflix' }).innerText()).toContain('Cancelled');
    expect(await p.locator('.ins-tiles').innerText()).toContain('Saved by cancelling');
    expect(errors).toEqual([]);
  });

  it('the agent, any tier: "No, stop" cancels nothing; an ad-free account sees no ad', async () => {
    const { p, errors } = await open();
    await toDashboard(p);
    await p.evaluate(() => { const d = JSON.parse(localStorage.getItem('sz-preview-v2')!); d.accounts[d.current].adFree = true; localStorage.setItem('sz-preview-v2', JSON.stringify(d)); });
    await p.reload(); await p.locator('.row').first().waitFor();
    await p.locator('.row', { hasText: 'Spotify' }).getByRole('button', { name: 'Cancel' }).click();
    await p.getByRole('button', { name: 'Yes, cancel it for me' }).click();
    expect(await p.locator('#skip-ad').count()).toBe(0);                            // ad-free: no ad
    await until(p, 'Start the agent');
    await simulatedPage(p, 'Spotify');
    await p.getByRole('button', { name: 'Start the agent' }).click();
    await until(p, 'No, stop');
    await p.getByRole('button', { name: 'No, stop' }).click();
    await expect.poll(() => agentTitle(p)).toBe('Stopped');
    expect(await p.locator('.modal').innerText()).toContain('The agent stopped, and you did not allow any click or choice.');
    await p.getByRole('button', { name: 'OK' }).click();
    expect(await p.locator('.row', { hasText: 'Spotify' }).innerText()).not.toContain('Cancelled');
    expect(errors).toEqual([]);
  });

  it('the agent: a service without a cancel page fails at the first step, clicks nothing and offers the checklist', async () => {
    const { p, errors } = await open();
    await toDashboard(p);
    await p.evaluate(() => {   // a service that is not in cancel-pages.json (the statement's Fitness Park now is: it is cancelled in writing, so it gets no agent)
      const d = JSON.parse(localStorage.getItem('sz-preview-v2')!), a = d.accounts[d.current];
      a.subs.push({ name: 'Local Gym Zurich', amount: 49, cycle: 'month', lastCharge: null, manual: true, cancelled: false, how: null, hint: null, cancelUrl: null });
      localStorage.setItem('sz-preview-v2', JSON.stringify(d));
    });
    await p.reload(); await p.locator('.row', { hasText: 'Local Gym Zurich' }).waitFor();
    await p.locator('.row', { hasText: 'Local Gym Zurich' }).getByRole('button', { name: 'Cancel' }).click();
    await p.getByRole('button', { name: 'Yes, cancel it for me' }).click();
    await p.getByRole('button', { name: 'Skip ad (preview only)' }).click();
    await until(p, 'Start the agent');
    await simulatedPage(p, 'Local Gym Zurich');
    await p.getByRole('button', { name: 'Start the agent' }).click();
    await until(p, 'Show me how');
    expect(await agentTitle(p)).toBe('The agent could not finish.');
    expect(await p.locator('.modal').innerText()).toContain('This preview has no cancel page for Local Gym Zurich, so the agent stopped. Nothing was clicked.');
    await p.getByRole('button', { name: 'Show me how' }).click();
    expect(await p.locator('.modal').innerText()).toContain('How to cancel');
    expect(await p.locator('.row', { hasText: 'Local Gym Zurich' }).innerText()).not.toContain('Cancelled');
    expect(errors).toEqual([]);
  });

  it('the agent: Stop on the login screen cancels nothing; a service cancelled offline fails at the first step and clicks nothing', async () => {
    const { p, errors } = await open();
    await toDashboard(p);
    await p.evaluate(() => {   // ad-free, plus a gym whose way to cancel depends on the franchise (how 'varies' in cancel-pages.json)
      const d = JSON.parse(localStorage.getItem('sz-preview-v2')!), a = d.accounts[d.current];
      a.adFree = true;
      a.subs.push({ name: 'Anytime Fitness', amount: 39, cycle: 'month', lastCharge: null, manual: true, cancelled: false, how: 'varies', hint: 'The way to cancel depends on the franchise: read your contract.', cancelUrl: null });
      localStorage.setItem('sz-preview-v2', JSON.stringify(d));
    });
    await p.reload(); await p.locator('.row', { hasText: 'Anytime Fitness' }).waitFor();
    const startAgent = async () => {
      await p.locator('.row', { hasText: 'Anytime Fitness' }).getByRole('button', { name: 'Cancel' }).click();
      await p.getByRole('button', { name: 'Yes, cancel it for me' }).click();
      await until(p, 'Start the agent');
    };
    await startAgent();
    await p.getByRole('button', { name: 'Stop' }).click();
    await expect.poll(() => agentTitle(p)).toBe('Stopped');
    expect(await p.locator('.modal').innerText()).toContain('The agent stopped, and you did not allow any click or choice.');
    expect(await p.locator('iframe.agent-live').count()).toBe(0);
    await p.getByRole('button', { name: 'OK' }).click();
    expect(await p.locator('.row', { hasText: 'Anytime Fitness' }).innerText()).not.toContain('Cancelled');

    await startAgent();
    await p.getByRole('button', { name: 'Start the agent' }).click();
    await until(p, 'Show me how');
    expect(await agentTitle(p)).toBe('The agent could not finish.');
    expect(await p.locator('.modal').innerText()).toContain('Subzero has no online cancel page for Anytime Fitness, so the agent stopped. Nothing was clicked.');
    expect(await p.locator('.row', { hasText: 'Anytime Fitness' }).innerText()).not.toContain('Cancelled');
    expect(errors).toEqual([]);
  });

  it('shows the dummy team results without a server or a code', async () => {
    const { p, errors } = await open('/preview-results');
    await p.getByText('Who clicked "Remove ads", by price').waitFor();
    expect(await p.locator('table').first().innerText()).toContain('2.90');
    await p.getByText('What people guessed before the results').waitFor();
    expect(await p.locator('table').nth(-2).innerText()).toContain('Subzero found');
    await p.getByText('After the results: rarely used').waitFor();
    expect(await p.locator('table').last().innerText()).toContain('Last cancellation took');
    expect(errors).toEqual([]);
  });

  it('asks a guess before the statement is read and three questions after the results, once', async () => {
    const { p, errors } = await open('/preview', ['guess', 'habits']);
    await toDashboard(p, true);
    const events = () => p.evaluate(() => { const d = JSON.parse(localStorage.getItem('sz-preview-v2')!); return d.accounts[d.current].events as { type: string; props: Record<string, unknown> }[]; });
    await p.getByText('3 quick questions about your subscriptions').waitFor();
    await p.getByRole('button', { name: 'Answer' }).click();
    await p.locator('#h-sub-0').check();                                  // the most expensive one, Adobe, CHF 69.99
    expect(await p.locator('#h-sum').innerText()).toBe('1 ticked, CHF 69.99 per month.');
    await p.getByLabel('1 to 3 months ago').check(); await p.locator('#h-amount').fill('12');
    await p.getByLabel('Under 5 minutes').check();
    await p.getByRole('button', { name: 'Send' }).click();
    expect(await p.locator('#habits').isHidden()).toBe(true);
    const ev = await events();
    expect(ev.find((e) => e.type === 'guess')!.props).toEqual({ guess_count: 4, guess_chf: 60 });
    expect(ev.find((e) => e.type === 'guess_result')!.props).toEqual({ found_count: 8, found_chf: 212.49 });   // people guess 4, the fake statement has 8
    expect(ev.find((e) => e.type === 'habits')!.props).toEqual({ unused_count: 1, unused_chf: 69.99, surprise: 'quarter', surprise_chf: 12, cancel_time: 'lt5m' });
    expect(errors).toEqual([]);
  });

  it('the mocked session carries what the feedback moments need, and events finish moments like on the server', async () => {
    const { p, errors } = await open('/preview', ['signup', 'final']);
    await p.getByRole('button', { name: 'Fill it in' }).click();
    await p.getByRole('button', { name: 'Log in' }).click();
    await p.locator('.drop').waitFor();
    const call = (path: string, body?: unknown) => p.evaluate(async ([u, b]) => (await fetch(u as string, { method: 'POST', body: JSON.stringify(b ?? {}) })).json(), [path, body] as const) as Promise<{ variant: string; done: string[]; finalAt: number | null; finalRequired: boolean }>;
    const a = await call('/api/session');
    expect(['review', 'summary']).toContain(a.variant);
    expect(a.done.sort()).toEqual(['cancel', 'guess', 'habits', 'price', 'privacy', 'results', 'sample']);   // the pre-marked ones; signup and final are live
    expect(a).toMatchObject({ finalAt: null, finalRequired: false });
    await call('/api/event', { type: 'm_signup', props: { skipped: true } }); await call('/api/event', { type: 'm_final', props: { skipped: true } });
    const b = await call('/api/session');
    expect(b.done).toContain('signup'); expect(b.done).not.toContain('final'); expect(b.variant).toBe(a.variant);
    await call('/api/event', { type: 'm_final', props: { nps: 9 } });
    const c = await call('/api/session');
    expect(c.done).toContain('final'); expect(c.finalAt).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });

  it('lets the visitor pick the price group once logged in, and reset', async () => {
    const { p } = await open();
    await p.getByRole('button', { name: 'Preview tools' }).click();                 // the tools start collapsed behind the round button
    expect(await p.locator('[aria-label="Price group"]').isDisabled()).toBe(true);   // nobody logged in yet
    await p.getByRole('button', { name: 'Fill it in' }).click();
    await p.getByRole('button', { name: 'Log in' }).click();
    await p.locator('.drop').waitFor();
    await p.getByRole('button', { name: 'Preview tools' }).click();                 // a tap outside the bar had closed it
    await p.locator('[aria-label="Price group"]').selectOption('p590');
    await p.locator('.drop').waitFor();
    expect(await p.getByRole('button', { name: 'Reset preview' }).isVisible()).toBe(true);   // the open bar is remembered for this tab, also across the reload
    expect(await p.evaluate(() => { const d = JSON.parse(localStorage.getItem('sz-preview-v2')!); return d.accounts[d.current].arm; })).toBe('p590');
    await p.getByRole('button', { name: 'Reset preview' }).click();
    await p.locator('#a-email').waitFor();
  });
});
