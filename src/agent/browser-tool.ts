/**
 * The ONLY tool the AI agent may use. It drives the browser window the server opened (over a local debugging port).
 *   look                          list the buttons and links of the current page
 *   click "<name>" --why "<why>"  click the button/link with that exact name, then show the new page
 *   wait --why "<why>"            pause 20 s (the owner logs in themselves), then show the page
 *   finish --why "<why>"          say you are done
 * Hard rule enforced HERE in code, whatever the agent decides: on the service's "stop" pages (the last step before
 * cancelling) no click is accepted. The final click is made by the server, and only after the account owner approves.
 *
 * Generic runs (any service, no known stop page): AGENT_ASK_URL is set, and every click that is not plainly navigation is sent
 * there for the account owner's approval first (see gate.ts). A declined click is never made.
 *
 * Env: AGENT_CDP_PORT, AGENT_SERVICE, AGENT_EVENTS_FILE (progress lines for the UI), AGENT_STOP_PATH (optional override),
 *      AGENT_ASK_URL (generic runs: where to ask the owner).
 */
import { appendFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { flows } from '../flows/index.js';
import type { Service } from '../types.js';
import * as act from './actions.js';

const [cmd, ...rest] = process.argv.slice(2);
const why = (() => { const i = rest.indexOf('--why'); return i >= 0 ? rest.slice(i + 1).join(' ') : ''; })();
const service = process.env.AGENT_SERVICE as Service;
const stop = process.env.AGENT_STOP_PATH ? new RegExp(process.env.AGENT_STOP_PATH) : flows[service]?.stopPath;
const log = (e: Record<string, unknown>) => {
  if (process.env.AGENT_EVENTS_FILE) appendFileSync(process.env.AGENT_EVENTS_FILE, JSON.stringify({ t: Date.now(), ...e }) + '\n');
};

/** Ask the account owner (dashboard) whether this click may be made. Anything but an explicit yes is a no. */
const askOwner = process.env.AGENT_ASK_URL
  ? async (req: act.ClickAsk): Promise<boolean> => {
    try {
      const r = await fetch(process.env.AGENT_ASK_URL!, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req), signal: AbortSignal.timeout(150_000) });
      return r.ok && ((await r.json()) as { allow?: boolean }).allow === true;
    } catch { return false; }
  }
  : undefined;

async function main() {
  if (!process.env.AGENT_CDP_PORT) throw new Error('AGENT_CDP_PORT is not set');
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${process.env.AGENT_CDP_PORT}`);
  const page = browser.contexts()[0]!.pages()[0]!;
  const ctx: act.ActionCtx = { stop, askOwner, log };
  try {
    if (cmd === 'look') console.log(await act.look(page, ctx));
    else if (cmd === 'click') {
      const name = rest[0] && rest[0] !== '--why' ? rest[0] : '';
      if (!name) throw new Error('usage: click "<exact name>" --why "<why>"');
      console.log(await act.click(page, name, why, ctx));
    } else if (cmd === 'wait') console.log(await act.wait(page, why, ctx));
    else if (cmd === 'finish') console.log(act.finish(page, why, ctx));
    else console.log('Commands: look | click "<name>" --why "<why>" | wait --why "<why>" | finish --why "<why>"');
  } finally {
    await browser.close(); // only disconnects: the window the server opened stays open
  }
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
