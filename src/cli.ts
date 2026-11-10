import { appendFileSync, mkdirSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { chromium, type Page } from 'playwright';
import { aiFromEnv } from './ai/fallback.js';
import { openDb } from './db.js';
import { listInteractive, pathOnly } from './recon.js';
import { flows, LOGIN_URL } from './flows/index.js';
import { report } from './report.js';
import { runFlow } from './runner.js';
import type { Host, Service } from './types.js';
import { loadSession, saveSession, wipeSessions } from './vault.js';

const [cmd, ...rest] = process.argv.slice(2);
// The service is always the first argument after the command.
const positional = rest[0] && !rest[0].startsWith('--') ? [rest[0]] : [];
const flag = (name: string) => rest.includes(`--${name}`);
const opt = (name: string, def?: string) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 && rest[i + 1] && !rest[i + 1]!.startsWith('--') ? rest[i + 1]! : def;
};

process.env.BROWSER_SLOWMO_MS ??= opt('slowmo');

const HELP = `Subzero agent
  session:capture <service> --owner <name> [--auto]   log in by hand once; saves the session (not the password), encrypted. --auto: no Enter needed (github, netflix, spotify, disney)
  dryrun <service> --owner <name> [--n 5] [--host laptop|epfl|vps] [--assist] [--headed] [--slowmo ms] [--pace ms] [--ai] [--plan pro|copilot] [--delay-s 60]
  recon <service> --owner <name> [--url <page>]  read-only: you click through by hand, it lists the buttons on each page (never clicks)
  report                                      results per service and host
  wipe                                        delete all saved sessions
Services: ${Object.keys(flows).join(', ')}.  Needs SESSION_PASSPHRASE.  See .env.example.`;

/** Has the owner finished logging in? Checked from what the page itself shows; no credentials involved. */
async function loggedIn(service: Service, page: Page): Promise<boolean> {
  const u = (() => { try { return new URL(page.url()); } catch { return null; } })();
  if (!u) return false;
  if (service === 'github') {
    return page.evaluate(() => !!document.querySelector('meta[name="user-login"]')?.getAttribute('content')).catch(() => false);
  }
  if (service === 'netflix') {
    return u.hostname.endsWith('netflix.com') && /\/(browse|profilesgate|youraccount|account|cancelplan)/i.test(u.pathname);
  }
  if (service === 'spotify') {
    return u.hostname.endsWith('spotify.com') && u.hostname !== 'accounts.spotify.com' && !/login|challenge/i.test(u.pathname);
  }
  if (service === 'disney') {
    return u.hostname.endsWith('disneyplus.com') && !/\/(identity|login)/i.test(u.pathname);
  }
  return false;
}

function serviceArg(): Service {
  const s = positional[0] as Service | undefined;
  if (!s || !flows[s]) throw new Error(`Unknown or missing service. Available: ${Object.keys(flows).join(', ')}`);
  return s;
}

async function main() {
  if (cmd === 'session:capture') {
    const service = serviceArg();
    const owner = opt('owner');
    if (!owner) throw new Error('--owner is required');
    const browser = await chromium.launch({ headless: false, ...(process.env.BROWSER_CHANNEL === 'chromium' ? {} : { channel: process.env.BROWSER_CHANNEL ?? 'chrome' }) });
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(LOGIN_URL[service]!);
    if (flag('auto')) {
      // No keyboard needed: wait until the page itself shows we are logged in (GitHub), or time out.
      const waitMs = Number(opt('wait-s', '300')) * 1000;
      console.log(`\nLog in to ${service} in the browser window (you type the password, we never see it). Waiting up to ${waitMs / 1000}s...`);
      const t0 = Date.now();
      let ok = false;
      while (Date.now() - t0 < waitMs && !ok) {
        ok = await loggedIn(service, page);
        if (!ok) await page.waitForTimeout(1500);
      }
      if (!ok) { await browser.close(); throw new Error('Not logged in before the time limit; nothing saved.'); }
    } else {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      await rl.question(`\nLog in to ${service} in the browser window (you type the password, we never see it).\nPress Enter here when you are logged in... `);
      rl.close();
    }
    const file = saveSession(service, owner, await context.storageState());
    await browser.close();
    console.log(`Saved encrypted session to ${file}\nDelete it at the end of the experiment: npm run cli wipe`);
  } else if (cmd === 'dryrun') {
    const service = serviceArg();
    const owner = opt('owner');
    if (!owner) throw new Error('--owner is required');
    const n = Number(opt('n', '1'));
    const host = (opt('host', 'laptop') ?? 'laptop') as Host;
    const plan = opt('plan') as 'pro' | 'copilot' | undefined;
    const ai = flag('ai') ? aiFromEnv() : null;
    if (flag('ai') && !ai) console.warn('--ai given but AI_BASE_URL / AI_MODEL are not set; running without the AI fallback.');
    const db = openDb();
    const storageState = loadSession(service, owner);
    for (let i = 1; i <= n; i++) {
      const r = await runFlow({
        flow: flows[service]!, mode: 'experiment', host, owner, storageState, ai, db,
        headless: !flag('headed'), assist: flag('assist'), ...(opt('pace') ? { demoPaceMs: Number(opt('pace')) } : {}), flowOptions: plan ? { plan } : {},
      });
      console.log(`run ${i}/${n} #${r.runId} ${service}: ${r.reachedConfirm ? 'REACHED CONFIRM STEP (not clicked)' : `stopped at "${r.failureStep}" (${r.failureReason})`}` +
        `${r.handoffs.length ? ` handoffs=${r.handoffs.join(',')}` : ''} ${r.durationS.toFixed(1)}s ai-calls=${r.aiCalls.length}`);
      if (i < n) await new Promise((res) => setTimeout(res, Number(opt('delay-s', '60')) * 1000));
    }
  } else if (cmd === 'recon') {
    const service = serviceArg();
    const owner = opt('owner');
    if (!owner) throw new Error('--owner is required');
    const START: Record<Service, string> = {
      disney: 'https://www.disneyplus.com/account/subscription',
      netflix: 'https://www.netflix.com/account',
      spotify: 'https://www.spotify.com/account/subscription/manage/',
      github: 'https://github.com/settings/billing',
    };
    const browser = await chromium.launch({ headless: false, ...(process.env.BROWSER_CHANNEL === 'chromium' ? {} : { channel: process.env.BROWSER_CHANNEL ?? 'chrome' }) });
    const context = await browser.newContext({ storageState: loadSession(service, owner) as never });
    const page = await context.newPage();
    await page.goto(opt('url', START[service])!, { waitUntil: 'domcontentloaded' }).catch(() => {});
    mkdirSync('recon', { recursive: true, mode: 0o700 });
    const file = `recon/${service}-${Date.now()}.txt`;
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    console.log(`\nRECON (read-only). Click through the cancellation pages yourself in the browser window.\nSTOP BEFORE THE FINAL BUTTON: never click the one that really cancels.\nOn each new page, come back here and press Enter to list its buttons. Type q + Enter when done.\nOutput file: ${file}\n`);
    for (let n = 1; ; n++) {
      const a = (await rl.question(`[page ${n}] Press Enter to list this page (q to quit): `)).trim().toLowerCase();
      if (a === 'q') break;
      const items = await listInteractive(page);
      const block = `--- page ${n}: ${pathOnly(page.url())} ---\n${items.join('\n')}\n`;
      appendFileSync(file, block, { mode: 0o600 });
      console.log(block);
    }
    rl.close();
    await browser.close();
    console.log(`Saved ${file}. Tell Claude the file path or paste its contents.`);
  } else if (cmd === 'report') {
    console.log(report(openDb()));
  } else if (cmd === 'wipe') {
    wipeSessions();
    console.log('Saved sessions deleted.');
  } else {
    console.log(HELP);
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
