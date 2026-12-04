/**
 * The cancel agent's browser from Kernel (kernel.sh), the other choice next to Browserbase. Same shape: one cloud Chrome per run,
 * shown in the page through Kernel's live view, where the tester logs in themselves; the agent connects over CDP for a few seconds at a time.
 * REST API (https://www.kernel.sh/docs/api-reference/browsers/create-a-browser-session): POST /browsers, DELETE /browsers/{id_or_name}.
 * timeout_seconds is an idle timeout: the browser is active while a CDP or live view client is connected, goes to standby about
 * 10 s after the last one leaves (no usage cost), and is deleted once standby has lasted timeout_seconds (docs/browsers/standby).
 * A browser in standby still holds one of the plan's concurrent browsers (5 on the free plan), so the timeout is short.
 * Env: KERNEL_API_KEY. When both KERNEL_API_KEY and BROWSERBASE_API_KEY are set, Kernel is used.
 */
import { BrowserBusy, browserbase, type BrowserProvider } from './browserbase.js';

const API = 'https://api.onkernel.com';
/**
 * Standby time before Kernel deletes the browser. While the page shows the live view the browser never idles (the only gap is the ad before it),
 * and Kernel sets no upper limit then, also while the page waits on the login or approval screen: the page stops the run itself before
 * RUN_MAX_MS (public/app.js pollAgent), and a start that finds no free browser ends overdue runs (agent-run.ts openBrowser).
 */
export const KERNEL_IDLE_SECONDS = 5 * 60;

/** Only a Kernel https page may be embedded (the CSP's frame-src allows *.onkernel.com and *.kernel.sh, on port 443 or 8443). */
export function safeKernelLiveUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const u = new URL(raw);
    const host = u.hostname.endsWith('.onkernel.com') || u.hostname.endsWith('.kernel.sh');
    return u.protocol === 'https:' && host && (u.port === '' || u.port === '8443') && !u.username && !u.password ? u.toString() : null;
  } catch { return null; }
}

export function kernel(apiKey: string, f: typeof fetch = fetch): BrowserProvider {
  const headers = { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' };
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await f(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    // 429: rate limit. 529: "Capacity Exhausted". The docs do not say what the 5-browser limit of the free plan answers.
    if (r.status === 429 || r.status === 529) throw new BrowserBusy('Kernel: too many browsers right now');
    if (!r.ok) throw Object.assign(new Error(`Kernel ${method} ${path.split('/').slice(0, 2).join('/')}: HTTP ${r.status}`), { status: r.status });
    return r;
  };
  const release = async (id: string) => { await call('DELETE', `/browsers/${encodeURIComponent(id)}`).catch(() => {}); };
  return {
    release,
    async create() {
      const plain = {
        headless: false,                   // the live view needs a headful browser
        viewport: { width: 1280, height: 800 },   // same size as Browserbase; Kernel's 1920x1080 default shows tiny in the modal
        timeout_seconds: KERNEL_IDLE_SECONDS,   // a tab closed or reloaded mid-run frees its browser after about 5 minutes
        start_replay: false,               // no video of the run
      };
      // Stealth: the documented replacement for the deprecated `stealth: true` (CAPTCHA solver + Kernel's default proxy).
      // Not confirmed on the free plan: if Kernel refuses the request (400/402/403/422), the browser is made once more without it.
      const res = await call('POST', '/browsers', { ...plain, captcha_solver: { enabled: true }, proxy: { mode: 'default' } }).catch((e: unknown) => {
        const st = (e as { status?: number }).status;
        if (st === 400 || st === 402 || st === 403 || st === 422) return call('POST', '/browsers', plain);
        throw e;
      });
      const s = await res.json() as Record<string, unknown>;
      const id = typeof s.session_id === 'string' ? s.session_id : '', connectUrl = typeof s.cdp_ws_url === 'string' ? s.cdp_ws_url : '';
      if (!id) throw new Error('Kernel: no session id');
      const liveUrl = safeKernelLiveUrl(s.browser_live_view_url);
      if (!connectUrl || !liveUrl) { await release(id); throw new Error('Kernel: no connect URL or usable live view URL'); }
      return { id, connectUrl, liveUrl };
    },
    // Same Playwright connection as Browserbase (connect() there uses no key). Closing it only disconnects: Kernel keeps the browser.
    connect: (connectUrl) => browserbase('', undefined, f).connect(connectUrl),
  };
}

/** The browser for the hosted agent: Kernel when KERNEL_API_KEY is set, else Browserbase when BROWSERBASE_API_KEY is set, else none. */
export function agentBrowser(env: NodeJS.ProcessEnv, f: typeof fetch = fetch): BrowserProvider | null {
  if (env.KERNEL_API_KEY) return kernel(env.KERNEL_API_KEY, f);
  if (env.BROWSERBASE_API_KEY) return browserbase(env.BROWSERBASE_API_KEY, env.BROWSERBASE_PROJECT_ID || undefined, f);
  return null;
}

/** The agent is on only with a browser key and ANTHROPIC_API_KEY (the same test in deps.ts and api/config.ts). */
export const agentOn = (env: NodeJS.ProcessEnv): boolean => !!((env.KERNEL_API_KEY || env.BROWSERBASE_API_KEY) && env.ANTHROPIC_API_KEY);

/** Who runs the browser, for the page's "Cancel it for me" text (same choice as agentBrowser); null when the agent is off. */
export const agentBy = (env: NodeJS.ProcessEnv): 'Kernel' | 'Browserbase' | null => !agentOn(env) ? null : env.KERNEL_API_KEY ? 'Kernel' : 'Browserbase';
