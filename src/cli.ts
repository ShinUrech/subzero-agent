import { createInterface } from 'node:readline/promises';
import { chromium } from 'playwright';
import { aiFromEnv } from './ai/fallback.js';
import { openDb } from './db.js';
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

const HELP = `Subzero agent
  session:capture <service> --owner <name>   log in by hand once; saves the session (not the password), encrypted
  dryrun <service> --owner <name> [--n 5] [--host laptop|epfl|vps] [--assist] [--headed] [--ai] [--plan pro|copilot] [--delay-s 60]
  report                                      results per service and host
  wipe                                        delete all saved sessions
Services: ${Object.keys(flows).join(', ')}.  Needs SESSION_PASSPHRASE.  See .env.example.`;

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
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    await rl.question(`\nLog in to ${service} in the browser window (you type the password, we never see it).\nPress Enter here when you are logged in... `);
    rl.close();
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
        headless: !flag('headed'), assist: flag('assist'), flowOptions: plan ? { plan } : {},
      });
      console.log(`run ${i}/${n} #${r.runId} ${service}: ${r.reachedConfirm ? 'REACHED CONFIRM STEP (not clicked)' : `stopped at "${r.failureStep}" (${r.failureReason})`}` +
        `${r.handoffs.length ? ` handoffs=${r.handoffs.join(',')}` : ''} ${r.durationS.toFixed(1)}s ai-calls=${r.aiCalls.length}`);
      if (i < n) await new Promise((res) => setTimeout(res, Number(opt('delay-s', '60')) * 1000));
    }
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
