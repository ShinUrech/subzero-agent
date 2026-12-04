// The Kernel browser provider with a fake fetch (no network), and the choice between Kernel and Browserbase.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserBusy } from '../src/hosted/browserbase.js';
import { agentBrowser, agentBy, agentOn, kernel, safeKernelLiveUrl } from '../src/hosted/kernel.js';
import { GET } from '../api/config.js';

const LIVE = 'https://api.onkernel.com/browser/live/tok123';
type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };

function fake(create: { status?: number; body?: unknown }, del: { status?: number; error?: boolean } = {}) {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ url, method, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : undefined });
    if (method === 'DELETE') { if (del.error) throw new Error('network down'); return new Response(null, { status: del.status ?? 204 }); }
    return Response.json(create.body ?? {}, { status: create.status ?? 200 });
  }) as typeof fetch;
  return { f, calls };
}

describe('kernel provider', () => {
  it('creates a headful stealth browser, deleted after 5 idle minutes (standby still holds a browser slot), without a replay, and maps the fields', async () => {
    const { f, calls } = fake({ body: { session_id: 'k1', cdp_ws_url: 'wss://cdp.onkernel.com/k1', browser_live_view_url: LIVE } });
    expect(await kernel('key-1', f).create()).toEqual({ id: 'k1', connectUrl: 'wss://cdp.onkernel.com/k1', liveUrl: LIVE });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: 'https://api.onkernel.com/browsers', method: 'POST', headers: { authorization: 'Bearer key-1' } });
    expect(calls[0]!.body).toEqual({ headless: false, viewport: { width: 1280, height: 800 }, timeout_seconds: 300, start_replay: false, captcha_solver: { enabled: true }, proxy: { mode: 'default' } });
  });

  it('when Kernel refuses the stealth options (e.g. 403 on the free plan), makes the browser once more without them', async () => {
    const bodies: unknown[] = [];
    const f = (async (_url: string, init: RequestInit = {}) => {
      bodies.push(JSON.parse(String(init.body)));
      return bodies.length === 1 ? new Response('{}', { status: 403 }) : Response.json({ session_id: 'k9', cdp_ws_url: 'wss://cdp.onkernel.com/k9', browser_live_view_url: LIVE });
    }) as typeof fetch;
    expect(await kernel('k', f).create()).toEqual({ id: 'k9', connectUrl: 'wss://cdp.onkernel.com/k9', liveUrl: LIVE });
    expect(bodies[0]).toMatchObject({ proxy: { mode: 'default' } });
    expect(bodies[1]).toEqual({ headless: false, viewport: { width: 1280, height: 800 }, timeout_seconds: 300, start_replay: false });
  });

  it('says busy on HTTP 429 and 529, and fails plainly on other errors', async () => {
    await expect(kernel('k', fake({ status: 429 }).f).create()).rejects.toBeInstanceOf(BrowserBusy);
    await expect(kernel('k', fake({ status: 529 }).f).create()).rejects.toBeInstanceOf(BrowserBusy);
    const other = kernel('k', fake({ status: 403 }).f).create();
    await expect(other).rejects.toThrow('HTTP 403');
    await expect(other).rejects.not.toBeInstanceOf(BrowserBusy);
  });

  it('releases the browser and throws when the live view URL is not a Kernel https page', async () => {
    for (const bad of ['http://api.onkernel.com/browser/live/t', 'https://evil.example/live', 'https://onkernel.com.evil.example/x', null]) {
      const { f, calls } = fake({ body: { session_id: 'k2', cdp_ws_url: 'wss://x.onkernel.com/k2', browser_live_view_url: bad } });
      await expect(kernel('k', f).create()).rejects.toThrow('live view');
      expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['POST https://api.onkernel.com/browsers', 'DELETE https://api.onkernel.com/browsers/k2']);
    }
  });

  it('release deletes the browser and ignores errors', async () => {
    const ok = fake({});
    await kernel('key-2', ok.f).release('a/b');
    expect(ok.calls[0]).toMatchObject({ url: 'https://api.onkernel.com/browsers/a%2Fb', method: 'DELETE', headers: { authorization: 'Bearer key-2' } });
    await expect(kernel('k', fake({}, { status: 404 }).f).release('x')).resolves.toBeUndefined();
    await expect(kernel('k', fake({}, { error: true }).f).release('x')).resolves.toBeUndefined();
  });

  it('accepts only Kernel https hosts on the ports the CSP allows', () => {
    expect(safeKernelLiveUrl(LIVE)).toBe(LIVE);
    expect(safeKernelLiveUrl('https://live.kernel.sh:8443/v?x=1')).toBe('https://live.kernel.sh:8443/v?x=1');
    for (const bad of ['https://onkernel.com/x', 'https://a.onkernel.com:9000/x', 'https://u:p@a.onkernel.com/x', 'wss://a.onkernel.com/x', 'not a url', 42])
      expect(safeKernelLiveUrl(bad), String(bad)).toBeNull();
  });
});

describe('which browser the agent uses', () => {
  const create = async (env: NodeJS.ProcessEnv) => {
    const { f, calls } = fake({ body: { session_id: 's', cdp_ws_url: 'wss://x/s', browser_live_view_url: LIVE } });
    await agentBrowser(env, f)!.create().catch(() => {});
    return calls[0]!.url;
  };
  it('uses Kernel when KERNEL_API_KEY is set (even with a Browserbase key), else Browserbase, else none', async () => {
    expect(await create({ KERNEL_API_KEY: 'k', BROWSERBASE_API_KEY: 'b' })).toBe('https://api.onkernel.com/browsers');
    expect(await create({ BROWSERBASE_API_KEY: 'b' })).toBe('https://api.browserbase.com/v1/sessions');
    expect(agentBrowser({ ANTHROPIC_API_KEY: 'a' })).toBeNull();
  });
  it('is on only with a browser key and ANTHROPIC_API_KEY, in deps and in /api/config', async () => {
    expect(agentOn({ KERNEL_API_KEY: 'k', ANTHROPIC_API_KEY: 'a' })).toBe(true);
    expect(agentOn({ BROWSERBASE_API_KEY: 'b', ANTHROPIC_API_KEY: 'a' })).toBe(true);
    expect(agentOn({ KERNEL_API_KEY: 'k' })).toBe(false);
    expect(agentOn({ ANTHROPIC_API_KEY: 'a' })).toBe(false);
    vi.stubEnv('BROWSERBASE_API_KEY', undefined); vi.stubEnv('KERNEL_API_KEY', 'k'); vi.stubEnv('ANTHROPIC_API_KEY', 'a');
    expect(await GET().json()).toMatchObject({ agent: true, agentBy: 'Kernel' });
    vi.stubEnv('ANTHROPIC_API_KEY', undefined);
    expect(await GET().json()).toMatchObject({ agent: false, agentBy: null });
  });
  it('names who runs the browser, with the same choice as agentBrowser, so the page says the right thing', () => {
    expect(agentBy({ KERNEL_API_KEY: 'k', BROWSERBASE_API_KEY: 'b', ANTHROPIC_API_KEY: 'a' })).toBe('Kernel');
    expect(agentBy({ BROWSERBASE_API_KEY: 'b', ANTHROPIC_API_KEY: 'a' })).toBe('Browserbase');
    expect(agentBy({ KERNEL_API_KEY: 'k' })).toBeNull();
  });
  afterEach(() => { vi.unstubAllEnvs(); });
});
