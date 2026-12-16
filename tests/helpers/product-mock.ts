import type { Page } from 'playwright';

/**
 * A stand-in backend for the page tests that serve public/ statically: /api/config, /api/session, /api/subs, /api/event, /api/contact, /api/audit, /api/agent
 * and Firebase's sign-in REST calls are answered here, so the product can be used in a real browser with no server. `loggedIn` puts a refresh token in the
 * browser, as after an earlier login; without it the page shows the login screen.
 */
export const ok = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
const pad = (n: number) => String(n).padStart(2, '0');
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const LIVE = 'https://www.browserbase.com/devtools-fullscreen/inspector.html?wss=test';

/** Four monthly subscriptions whose last charge was a few days ago (so the charts have upcoming months). Netflix has a cancel page. */
export function demoSubs() {
  const ago = (n: number) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - n); return iso(d); };
  const row = (name: string, amount: number, n: number, extra: Record<string, unknown> = {}) => ({ name, amount, cycle: 'month', currency: 'CHF', lastCharge: ago(n), manual: false, cancelled: false, sample: false, how: 'online', hint: null, cancelUrl: null, ...extra });
  return [row('Netflix', 18.9, 5, { cancelUrl: 'https://www.netflix.com/cancelplan' }), row('Spotify', 12.95, 9), row('Gym', 49, 13, { how: 'in-person' }), row('Cloud storage', 2.99, 20)];
}

export interface ProductMock { events: { type: string; props: Record<string, unknown> }[]; sessionBodies: unknown[]; contactBodies: unknown[]; agentCalls: { action: string }[] }
export interface MockOpts { loggedIn?: boolean; subs?: unknown[]; config?: Record<string, unknown>; session?: Record<string, unknown> }

export async function mockProduct(p: Page, o: MockOpts = {}): Promise<ProductMock> {
  const m: ProductMock = { events: [], sessionBodies: [], contactBodies: [], agentCalls: [] };
  if (o.loggedIn !== false) await p.addInitScript(() => { try { localStorage.setItem('sz-rt', 'rt-1'); } catch { /* blocked */ } });
  await p.route('https://www.browserbase.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<p>the service, in a cloud browser</p>' }));
  await p.route('https://securetoken.googleapis.com/**', (r) => r.fulfill(ok({ id_token: 'tok-u1', refresh_token: 'rt-1', expires_in: '3600' })));
  await p.route('https://identitytoolkit.googleapis.com/**', (r) => {
    const b = JSON.parse(r.request().postData() ?? '{}') as { password?: string };
    if (r.request().url().includes('signInWithPassword') && b.password === 'wrong password') return r.fulfill(ok({ error: { message: 'INVALID_LOGIN_CREDENTIALS' } }, 400));
    return r.fulfill(ok({ idToken: 'tok-u1', refreshToken: 'rt-1', expiresIn: '3600' }));
  });
  await p.route('**/api/config', (r) => r.fulfill(ok({ firebaseApiKey: 'test-key', agent: true, agentBy: 'Browserbase', emailReminders: false, ...o.config })));
  await p.route('**/api/session', (r) => { m.sessionBodies.push(JSON.parse(r.request().postData() ?? 'null')); return r.fulfill(ok({ id: 'u1', email: 'ada@example.org', emailVerified: true, reminders: { enabled: false, daysBefore: 3 }, ...o.session })); });
  await p.route('**/api/event', (r) => { m.events.push(JSON.parse(r.request().postData() ?? '{}')); return r.fulfill(ok({ ok: true })); });
  await p.route('**/api/contact', (r) => r.fulfill(ok({ ok: true, requestedAt: Date.now() })));
  await p.route('**/api/subs**', (r) => r.fulfill(r.request().method() === 'PUT' ? ok({ ok: true }) : ok({ subs: o.subs ?? demoSubs() })));
  await p.route('**/api/audit', (r) => r.fulfill(ok({ subs: demoSubs().slice(0, 2), currency: 'CHF', stats: { seconds: 3 } })));
  await p.route('**/api/agent**', (r) => {
    const b = JSON.parse(r.request().postData() ?? '{}') as { action: string };
    m.agentCalls.push(b);
    const view = (status: string, extra: Record<string, unknown> = {}) => ({ id: 'a1', status, steps: ['Opened www.netflix.com'], liveUrl: ['login', 'running', 'awaiting_approval'].includes(status) ? LIVE : null, pending: null, message: null, ...extra });
    if (b.action === 'start') return r.fulfill(ok(view('login')));
    if (b.action === 'go' || b.action === 'step') return r.fulfill(ok(view('awaiting_approval', { pending: { name: 'Cancel membership', why: 'It ends the plan.' } })));
    if (b.action === 'decision') return r.fulfill(ok(view('finished', { message: 'Done.' })));
    return r.fulfill(ok(view('stopped')));
  });
  return m;
}
