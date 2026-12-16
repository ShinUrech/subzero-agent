import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { momentsSession, preMarkPreview } from './helpers/moments.js';
import { openAccount } from './helpers/account.js';

// Accounts and privacy in the browser: the footer links, /privacy, the /contact form, Firebase's confirmation e-mail after sign-up,
// "Delete my data" (a request, on / and in the /preview simulation) and the team's lists on the results page. Static files only; every API call is answered here.
let server: Server, base: string, browser: Browser;
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.csv': 'text/csv' };
beforeAll(async () => {
  server = createServer((rq, rs) => {
    let path = (rq.url ?? '/').split('?')[0]!;
    if (path === '/') path = '/index.html'; else if (!extname(path)) path += '.html';   // like cleanUrls on Vercel
    const file = join(process.cwd(), 'public', path);
    if (!path.includes('..') && existsSync(file)) { rs.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }); createReadStream(file).pipe(rs); } else { rs.writeHead(404); rs.end(); }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? 'chrome', headless: true });
});
afterAll(async () => { await browser.close(); server.close(); });

const ok = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
async function page(): Promise<{ p: Page; errors: string[] }> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.route('https://www.youtube-nocookie.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<p>video</p>' }));
  return { p, errors };
}

describe('footer links', () => {
  it('/, /preview, /pilot and /survey link to /privacy and /contact', async () => {
    const { p } = await page();
    await p.route('**/api/config', (r) => r.fulfill(ok({ firebaseApiKey: 'test-key' })));
    for (const path of ['/', '/preview', '/pilot', '/survey']) {
      await p.goto(base + path);
      const nav = p.locator('nav.legal');
      expect(await nav.getByRole('link', { name: 'Privacy' }).getAttribute('href'), path).toBe('/privacy');
      expect(await nav.getByRole('link', { name: 'Contact' }).getAttribute('href'), path).toBe('/contact');
    }
    await p.goto(base + '/');
    await p.locator('#a-consent').waitFor();
    expect(await p.locator('.auth-more a').getAttribute('href')).toBe('/privacy');   // next to the consent box
    expect((await p.locator('nav.legal a').first().boundingBox())!.height).toBeGreaterThanOrEqual(44 - 0.5);
    await p.context().close();
  });
});

describe('/privacy', () => {
  it('says what is stored, where it goes and how to ask for deletion; names the agent browser the site uses', async () => {
    const { p, errors } = await page();
    await p.route('**/api/config', (r) => r.fulfill(ok({ firebaseApiKey: 'k', agent: true, agentBy: 'Kernel' })));
    await p.goto(base + '/privacy');
    const heads = await p.locator('h2').allInnerTexts();
    expect(heads).toEqual(expect.arrayContaining(['Who runs Subzero', 'What is stored with your account', 'Where your data goes', 'How long data is kept', 'Asking for deletion']));
    const text = await p.locator('.legal-text').innerText();
    for (const w of ['Firebase', 'Anthropic', 'Stripe', 'Google Sheet', 'YouTube', 'Vercel', 'CS-500', 'Nothing is deleted automatically', 'Delete my data', 'occupation, age range and country', 'right or wrong', 'last digits of a card', 'conversation with the model is emptied when the run ends', 'can include your e-mail address and are removed when you log out', 'CHF 2.90, 3.90 or 5.90', 'do not tell other testers', 'A test session without an account']) expect(text).toContain(w);
    expect(text).not.toMatch(/@[a-z0-9-]+\.[a-z]/i);   // no e-mail address is published
    // what the merged features store or send: Stripe codes after a test payment, each row's currency, the example-statement and cancel marks,
    // files turned into rows on the device, and the agent's page text and choices (never field values)
    for (const w of ['Stripe customer and subscription codes', 'prices and their currency', 'came from the example statement', 'still showed a charge after that day',
      'text recognition that runs on your device', 'checkboxes and dropdown options', 'a little of the page\'s text', 'The value of a form field', 'Chose "Too expensive" in "Reason"']) expect(text).toContain(w);
    // /pilot and /survey keep their answers (and the optional e-mail) in local storage; the IP count is a code, not called one-way (a plain hash can be reversed)
    for (const w of ['keep your answers (and the e-mail address, if you give one) in this browser\'s local storage', 'clear this site\'s data', 'a scrambled value (a hash) of your IP address, not the address itself', 'counts tries to open it']) expect(text).toContain(w);
    expect(text).not.toContain('one-way code made from your IP');
    await p.locator('#agent-by', { hasText: 'Kernel' }).waitFor();
    expect(await p.locator('#agent-by').innerText()).toBe('on this site: Kernel');
    expect(errors).toEqual([]);
    await p.context().close();
  });
  it('says the agent is off when the site has no agent keys', async () => {
    const { p } = await page();
    await p.route('**/api/config', (r) => r.fulfill(ok({ firebaseApiKey: 'k', agent: false, agentBy: null })));
    await p.goto(base + '/privacy');
    await p.locator('#agent-by', { hasText: 'switched off' }).waitFor();
    await p.context().close();
  });
});

describe('/contact', () => {
  it('needs a message, sends it with the optional reply address, and shows the server\'s refusal', async () => {
    const { p, errors } = await page();
    const sent: { body: Record<string, unknown>; auth: string | undefined }[] = [];
    let reply = ok({ ok: true });
    await p.route('**/api/config', (r) => r.fulfill(ok({ firebaseApiKey: 'k' })));
    await p.route('**/api/contact', (r) => { sent.push({ body: JSON.parse(r.request().postData() ?? '{}'), auth: r.request().headers().authorization }); return r.fulfill(reply); });
    await p.goto(base + '/contact');
    await p.getByRole('button', { name: 'Send' }).click();
    expect(await p.locator('#ct-err').innerText()).toBe('Write a message first.');
    expect(await p.locator('#ct-msg').getAttribute('aria-invalid')).toBe('true');
    expect(sent).toHaveLength(0);
    await p.getByLabel('Your message').fill('Does it read PostFinance PDFs?');
    await p.getByLabel(/Your e-mail address/).fill('me@example.com');
    await p.getByRole('button', { name: 'Send' }).click();
    await p.locator('#ct-err.is-ok').waitFor();
    expect(await p.locator('#ct-err').innerText()).toBe('Sent. The team has your message.');
    expect(sent[0]).toEqual({ body: { kind: 'message', message: 'Does it read PostFinance PDFs?', replyTo: 'me@example.com' }, auth: undefined });   // not logged in: no token
    expect(await p.locator('#ct-msg').inputValue()).toBe('');
    reply = ok({ error: 'Too many messages today. Try again tomorrow.' }, 429);
    await p.getByLabel('Your message').fill('again');
    await p.getByRole('button', { name: 'Send' }).click();
    await p.locator('#ct-err', { hasText: 'Too many' }).waitFor();
    expect(await p.locator('#ct-msg').inputValue()).toBe('again');   // kept, so nothing typed is lost
    expect(errors).toEqual([]);
    await p.context().close();
  });
  it('a browser logged in to Subzero sends its login, so the message is linked to the account', async () => {
    const { p } = await page();
    const auth: (string | undefined)[] = [];
    await p.route('**/api/config', (r) => r.fulfill(ok({ firebaseApiKey: 'k' })));
    await p.route('https://securetoken.googleapis.com/**', (r) => r.fulfill(ok({ id_token: 'tok-u1', refresh_token: 'rt-1', expires_in: '3600' })));
    await p.route('**/api/contact', (r) => { auth.push(r.request().headers().authorization); return r.fulfill(ok({ ok: true })); });
    await p.addInitScript(() => localStorage.setItem('sz-rt', 'rt-1'));
    await p.goto(base + '/contact');
    await p.getByLabel('Your message').fill('Hello');
    await p.getByRole('button', { name: 'Send' }).click();
    await p.locator('#ct-err.is-ok').waitFor();
    expect(auth).toEqual(['Bearer tok-u1']);
    await p.context().close();
  });
});

describe('the product page /', () => {
  async function openApp(session: Record<string, unknown>) {
    const { p, errors } = await page();
    const firebase: Record<string, unknown>[] = [], contact: Record<string, unknown>[] = [];
    let contactReply = ok({ ok: true, requestedAt: Date.UTC(2026, 11, 5), already: false });
    await p.route('https://identitytoolkit.googleapis.com/**', async (r) => { firebase.push({ path: new URL(r.request().url()).pathname, ...JSON.parse(r.request().postData() ?? '{}') }); await r.fulfill(ok({ idToken: 'tok-u1', refreshToken: 'rt-1', expiresIn: '3600', email: 'ada@example.org' })); });
    await p.route('https://securetoken.googleapis.com/**', (r) => r.fulfill(ok({ id_token: 'tok-u1', refresh_token: 'rt-1', expires_in: '3600' })));
    await p.route('**/api/config', (r) => r.fulfill(ok({ firebaseApiKey: 'test-key' })));
    await p.route('**/api/session', (r) => r.fulfill(ok({ email: 'ada@example.org', arm: 'p390', priceChf: 3.9, adFree: false, ...momentsSession(), ...session })));
    await p.route('**/api/event', (r) => r.fulfill(ok({ ok: true })));
    await p.route('**/api/subs', (r) => r.fulfill(ok({ subs: [] })));
    await p.route('**/api/contact', (r) => { contact.push(JSON.parse(r.request().postData() ?? '{}')); return r.fulfill(contactReply); });
    await p.goto(base + '/');
    return { p, errors, firebase, contact, setContactReply: (x: ReturnType<typeof ok>) => { contactReply = x; } };
  }

  it('sign-up asks Firebase to send its confirmation e-mail and does not wait for it; the account menu can send it again', async () => {
    const { p, errors, firebase } = await openApp({ emailVerified: false, contactOk: true });
    const consent = await p.locator('label[for=a-consent]').innerText();   // the real product (not /preview): short, the details are on /privacy (Dec 2026)
    for (const w of ['student experiment', 'not stored', 'can miss some', 'AI model', 'keeps my e-mail address with my answers', 'ask for deletion in the account menu']) expect(consent).toContain(w);
    for (const w of ['Google Sheet', 'Anthropic', 'HTTPS']) expect(consent).not.toContain(w);   // no tool names
    await p.locator('#a-email').fill('ada@example.org'); await p.locator('#a-pw').fill('correct horse battery'); await p.locator('#a-consent').check(); await p.locator('#a-contact').check();
    await p.getByRole('button', { name: 'Create account' }).click();
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();   // not blocked
    expect(firebase.map((x) => x.path)).toEqual(['/v1/accounts:signUp', '/v1/accounts:sendOobCode']);
    expect(firebase[1]).toMatchObject({ requestType: 'VERIFY_EMAIL', idToken: 'tok-u1' });
    await openAccount(p);
    const sheet = p.locator('#modal');
    expect(await sheet.innerText()).toContain('Your e-mail address is not confirmed yet. Only confirmed addresses are on the team\'s main list of people who agreed to be e-mailed. The team sees unconfirmed ones apart and may ask you to confirm first.');
    await sheet.getByRole('button', { name: 'Send a confirmation link' }).click();
    await p.locator('#acct-sent', { hasText: 'Sent to ada@example.org' }).waitFor();
    expect(firebase.filter((x) => x.requestType === 'VERIFY_EMAIL')).toHaveLength(2);
    expect(errors).toEqual([]);
    await p.context().close();
  });

  it('a guest session (/testing: no e-mail address) says so in the account menu, offers no confirmation link, and still has Delete my data and Log out', async () => {
    const { p, errors } = await openApp({ id: 'anon-1', email: '', guest: true, emailVerified: false });
    await p.evaluate(() => localStorage.setItem('sz-rt', 'rt-1')); await p.reload();
    await openAccount(p);
    const t = await p.locator('#modal').innerText();
    expect(t).toContain('Test session (no account)');
    expect(t).toContain('Subzero has no e-mail address for you');
    expect(t).not.toContain('not confirmed');
    for (const name of ['Delete my data', 'Log out']) expect(await p.locator('#modal').getByRole('button', { name }).count()).toBe(1);
    expect(await p.locator('#modal').getByRole('button', { name: 'Send a confirmation link' }).count()).toBe(0);
    expect(errors).toEqual([]);
    await p.context().close();
  });

  it('a confirmed account sees no confirmation line', async () => {
    const { p } = await openApp({ emailVerified: true, contactOk: true });
    await p.evaluate(() => localStorage.setItem('sz-rt', 'rt-1')); await p.reload();
    await openAccount(p);
    expect(await p.locator('#modal').innerText()).not.toContain('not confirmed');
    await p.context().close();
  });

  it('"Delete my data" sends a request after a second step, says the team deletes by hand, and is not offered again', async () => {
    const { p, errors, contact, setContactReply } = await openApp({ emailVerified: true, deletionRequestedAt: null });
    await p.evaluate(() => localStorage.setItem('sz-rt', 'rt-1')); await p.reload();
    await openAccount(p);
    const sheet = p.locator('#modal');
    await sheet.getByRole('button', { name: 'Delete my data' }).click();
    await sheet.getByRole('heading', { name: 'Delete my data' }).waitFor();
    expect(contact).toHaveLength(0);                                          // nothing is sent before the second step
    await sheet.getByRole('button', { name: 'Back' }).click();
    await sheet.getByRole('heading', { name: 'Account' }).waitFor();
    await sheet.getByRole('button', { name: 'Delete my data' }).click();
    setContactReply(ok({ error: 'x' }, 500));
    await sheet.getByRole('button', { name: 'Send the request' }).click();
    await sheet.locator('.err', { hasText: 'Could not send the request' }).waitFor();
    setContactReply(ok({ ok: true, requestedAt: Date.UTC(2026, 11, 5), already: false }));
    await sheet.getByRole('button', { name: 'Send the request' }).click();
    await sheet.getByRole('heading', { name: 'Request received' }).waitFor();
    expect(await sheet.innerText()).toContain('The team has your request and will delete your account and data by hand.');
    expect(contact.at(-1)).toEqual({ kind: 'deletion' });
    await sheet.getByRole('button', { name: 'OK' }).click();
    await p.locator('#veil').waitFor({ state: 'hidden' });
    await openAccount(p);
    expect(await sheet.getByRole('button', { name: 'Delete my data' }).count()).toBe(0);
    expect(await p.locator('#acct-deletion').innerText()).toBe('You asked for deletion on 5 December 2026. The team has your request and will delete your account and data by hand.');
    expect(errors).toEqual([]);
    await p.context().close();
  });
});

describe('/preview simulates the same', () => {
  it('the test account can ask for deletion (kept in this browser), and the confirmation link says the preview sends nothing', async () => {
    const { p, errors } = await page();
    await preMarkPreview(p);
    await p.goto(base + '/preview');
    await p.getByRole('button', { name: 'Fill it in' }).click();
    await p.getByRole('button', { name: 'Log in' }).click();
    await p.locator('.drop').waitFor();
    await openAccount(p);
    const sheet = p.locator('#modal');
    await sheet.getByRole('button', { name: 'Send a confirmation link' }).click();
    await p.locator('#acct-sent', { hasText: 'Preview: no e-mail is sent from here.' }).waitFor();
    await sheet.getByRole('button', { name: 'Delete my data' }).click();
    await sheet.getByRole('button', { name: 'Send the request' }).click();
    await sheet.getByRole('heading', { name: 'Request received' }).waitFor();
    await p.reload();
    await p.locator('.drop').waitFor();
    await openAccount(p);
    expect(await p.locator('#acct-deletion').innerText()).toContain('You asked for deletion on');
    expect(errors).toEqual([]);
    await p.context().close();
  });

  it('the team page shows the contact list, the deletion requests and the messages', async () => {
    const { p, errors } = await page();
    await p.goto(base + '/preview-results');
    await p.locator('#team-lists').waitFor();
    expect(await p.locator('#team-lists').innerText()).not.toContain('example.org');   // the summaries come without addresses: the lists load when asked
    await p.getByRole('button', { name: 'Show contact list' }).click();
    await p.locator('#team-lists-body h3').first().waitFor();
    const t = await p.locator('#team-lists').innerText();
    expect(t).toContain('May be e-mailed about Subzero (3)');
    expect(t).toContain('ada@example.org');
    expect(t).toContain('Opted in, address not confirmed (2)');
    expect(t).toContain('finn@example.org');
    expect(t).toContain('Deletion requests (1)');
    expect(t).toContain('Nothing is deleted automatically');
    for (const step of ['contactMessages with that uid or account e-mail', 'limits/contact-uid-{uid}_*', 'stripeCustomer', 'Do not delete deletionRequests/{uid}']) expect(t).toContain(step);
    const del = p.locator('#team-lists table').nth(2);                       // the deletion requests: how many contact messages carry that account
    expect(await del.locator('th').allInnerTexts()).toEqual(['E-mail', 'Account id', 'Asked on', 'Contact messages']);
    expect(await del.locator('tbody tr td').last().innerText()).toBe('1');
    expect(t).toContain('Messages from the contact form (2)');
    expect(await p.locator('#sub').innerText()).toContain('3 may be e-mailed (opted in, address confirmed), 2 opted in without confirming');
    expect(errors).toEqual([]);
    await p.context().close();
  });
});
