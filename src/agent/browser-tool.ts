/**
 * The ONLY tool the AI agent may use. It drives the browser window the server opened (over a local debugging port).
 *   look                          list the buttons and links of the current page
 *   click "<name>" --why "<why>"  click the button/link with that exact name, then show the new page
 *   finish --why "<why>"          say you are done
 * Hard rule enforced HERE in code, whatever the agent decides: on the service's "stop" pages (the last step before
 * cancelling) no click is accepted. The final click is made by the server, and only after the account owner approves.
 *
 * Env: AGENT_CDP_PORT, AGENT_SERVICE, AGENT_EVENTS_FILE (progress lines for the UI), AGENT_STOP_PATH (optional override).
 */
import { appendFileSync } from 'node:fs';
import { chromium, type Page } from 'playwright';
import { flows } from '../flows/index.js';
import { listInteractive, pathOnly } from '../recon.js';
import type { Service } from '../types.js';

const [cmd, ...rest] = process.argv.slice(2);
const why = (() => { const i = rest.indexOf('--why'); return i >= 0 ? rest.slice(i + 1).join(' ') : ''; })();
const service = process.env.AGENT_SERVICE as Service;
const stop = process.env.AGENT_STOP_PATH ? new RegExp(process.env.AGENT_STOP_PATH) : flows[service]?.stopPath;
const log = (e: Record<string, unknown>) => {
  if (process.env.AGENT_EVENTS_FILE) appendFileSync(process.env.AGENT_EVENTS_FILE, JSON.stringify({ t: Date.now(), ...e }) + '\n');
};

async function show(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(1500);
  const path = pathOnly(page.url());
  const items = (await listInteractive(page)).filter((i) => /^(button|link|menuitem|radio|combobox) /.test(i)).slice(0, 40);
  console.log(`PAGE: ${path}\n${items.join('\n')}`);
  if (stop?.test(path)) console.log('\nHARD STOP: this is the last page before cancelling. Clicking is no longer allowed. Call `finish` now.');
}

async function main() {
  if (!process.env.AGENT_CDP_PORT) throw new Error('AGENT_CDP_PORT is not set');
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${process.env.AGENT_CDP_PORT}`);
  const page = browser.contexts()[0]!.pages()[0]!;
  try {
    if (cmd === 'look') {
      await show(page);
      log({ kind: 'look', page: pathOnly(page.url()) });
    } else if (cmd === 'click') {
      const name = rest[0] && rest[0] !== '--why' ? rest[0] : '';
      if (!name) throw new Error('usage: click "<exact name>" --why "<why>"');
      const path = pathOnly(page.url());
      if (stop?.test(path)) {
        console.log('HARD STOP: refused. This is the last page before cancelling. Call `finish` now.');
        log({ kind: 'refused', page: path, name, why: 'last step: owner must approve' });
        return;
      }
      const target = page.getByRole('button', { name, exact: true }).or(page.getByRole('link', { name, exact: true })).or(page.getByRole('menuitem', { name, exact: true })).first();
      try {
        await target.click({ timeout: 8000 });
      } catch (e) {
        const reason = e instanceof Error ? e.message.split('\n')[0] : String(e);
        console.log(`Could not click "${name}" (${reason}). Call \`look\` and use an exact name that is on the page.`);
        log({ kind: 'refused', page: path, name, why: 'no such button on this page' });
        return;
      }
      log({ kind: 'click', page: path, name, why });
      await show(page);
    } else if (cmd === 'finish') {
      log({ kind: 'finish', page: pathOnly(page.url()), why });
      console.log('Finished. Thank you.');
    } else {
      console.log('Commands: look | click "<name>" --why "<why>" | finish --why "<why>"');
    }
  } finally {
    await browser.close(); // only disconnects: the window the server opened stays open
  }
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
