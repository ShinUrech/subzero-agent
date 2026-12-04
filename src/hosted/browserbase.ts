/**
 * The cancel agent's browser on the hosted site: a Chrome run by Browserbase (browserbase.com), one per agent run.
 * The tester sees it inside the page (Browserbase's "live view") and logs in to the service THEMSELVES there; the agent
 * (src/hosted/agent-run.ts) connects to the same browser over CDP for a few seconds at a time to look and click.
 * Recording and logging are switched off at creation, so Browserbase keeps no video and no input or network log of the run.
 * Env: BROWSERBASE_API_KEY (and optionally BROWSERBASE_PROJECT_ID; without it Browserbase takes the key's project).
 * keepAlive needs a paid Browserbase plan: without it the browser would end the first time the agent disconnects.
 */
import type { Page } from 'playwright';

export interface RemoteBrowser { id: string; connectUrl: string; liveUrl: string }
export interface Connected { page: Page; disconnect: () => Promise<void> }
export interface BrowserProvider {
  create(): Promise<RemoteBrowser>;
  connect(connectUrl: string): Promise<Connected>;
  release(id: string): Promise<void>;
}
/** Browserbase said no because too many browsers are open or were started (HTTP 429). */
export class BrowserBusy extends Error {}

const API = 'https://api.browserbase.com/v1';
/** How long one run's browser may live at most (seconds). The agent run itself expires earlier (agent-run.ts). */
export const SESSION_SECONDS = 20 * 60;

/** Only a Browserbase https page may be embedded in our page (the CSP's frame-src allows that host only). */
export function safeLiveUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && (u.hostname === 'browserbase.com' || u.hostname.endsWith('.browserbase.com')) ? u.toString() : null;
  } catch { return null; }
}

export function browserbase(apiKey: string, projectId: string | undefined, f: typeof fetch = fetch): BrowserProvider {
  const headers = { 'x-bb-api-key': apiKey, 'content-type': 'application/json' };
  const call = async (path: string, init: RequestInit = {}) => {
    const r = await f(API + path, { ...init, headers, signal: AbortSignal.timeout(20_000) });
    if (r.status === 429) throw new BrowserBusy('Browserbase: too many browsers right now');
    if (!r.ok) throw new Error(`Browserbase ${path.split('/').slice(0, 3).join('/')}: HTTP ${r.status}`);
    return r.json() as Promise<Record<string, unknown>>;
  };
  const release = async (id: string) => {
    await call(`/sessions/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify({ status: 'REQUEST_RELEASE', ...(projectId ? { projectId } : {}) }) }).catch(() => {});
  };
  return {
    release,
    async create() {
      const s = await call('/sessions', {
        method: 'POST',
        body: JSON.stringify({
          ...(projectId ? { projectId } : {}),
          keepAlive: true,
          timeout: SESSION_SECONDS,
          browserSettings: { recordSession: false, logSession: false, viewport: { width: 1280, height: 800 } },
        }),
      });
      const id = typeof s.id === 'string' ? s.id : '', connectUrl = typeof s.connectUrl === 'string' ? s.connectUrl : '';
      if (!id || !connectUrl) throw new Error('Browserbase: no session id or connect URL');
      const dbg = await call(`/sessions/${encodeURIComponent(id)}/debug`).catch(() => null);
      const liveUrl = safeLiveUrl(dbg?.debuggerFullscreenUrl);
      if (!liveUrl) { await release(id); throw new Error('Browserbase: no usable live view URL'); }
      return { id, connectUrl, liveUrl };
    },
    async connect(connectUrl) {
      const { chromium } = await import('playwright');
      const browser = await chromium.connectOverCDP(connectUrl, { timeout: 15_000 });
      const ctx = browser.contexts()[0] ?? await browser.newContext();
      const page = ctx.pages()[0] ?? await ctx.newPage();
      // close() on a browser we only connected to disconnects; with keepAlive the remote browser (and the login) stays.
      return { page, disconnect: () => browser.close().catch(() => {}) };
    },
  };
}
