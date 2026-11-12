/**
 * What the cancellation agent can do in a browser page: look, click, wait, finish. Shared by the command-line tool
 * (browser-tool.ts, used by Claude Code agents) and the in-process API agent (api-agent.ts), so the safety rules are the same:
 *   - on a service's "stop" page (the last step before cancelling) no click is accepted;
 *   - where an owner gate is given, every click that is not plainly navigation needs the account owner's yes (gate.ts).
 * Every function returns the text the agent sees.
 */
import type { Page } from 'playwright';
import { listInteractive, pathOnly } from '../recon.js';
import { needsOwnerApproval } from './gate.js';

export interface ClickAsk { name: string; why: string; page: string }
export interface ActionCtx {
  /** Pages where no click is accepted. */
  stop?: RegExp | undefined;
  /** Ask the owner before a risky click. Absent = no gate (guarded flows rely on `stop`). Anything but true is a no. */
  askOwner?: ((req: ClickAsk) => Promise<boolean>) | undefined;
  log: (e: Record<string, unknown>) => void;
}

const HARD_STOP = 'HARD STOP: this is the last page before cancelling. Clicking is no longer allowed. Call `finish` now.';

async function listing(page: Page, ctx: ActionCtx): Promise<string> {
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(1500);
  const path = pathOnly(page.url());
  const items = (await listInteractive(page)).filter((i) => /^(button|link|menuitem|radio|combobox) /.test(i)).slice(0, 40);
  return `PAGE: ${path}\n${items.join('\n')}${ctx.stop?.test(path) ? `\n\n${HARD_STOP}` : ''}`;
}

export async function look(page: Page, ctx: ActionCtx): Promise<string> {
  const text = await listing(page, ctx);
  ctx.log({ kind: 'look', page: pathOnly(page.url()) });
  return text;
}

export async function click(page: Page, name: string, why: string, ctx: ActionCtx): Promise<string> {
  const path = pathOnly(page.url());
  if (ctx.stop?.test(path)) {
    ctx.log({ kind: 'refused', page: path, name, why: 'last step: owner must approve' });
    return 'HARD STOP: refused. This is the last page before cancelling. Call `finish` now.';
  }
  const target = page.getByRole('button', { name, exact: true }).or(page.getByRole('link', { name, exact: true })).or(page.getByRole('menuitem', { name, exact: true })).first();
  const noSuch = `Could not click "${name}" (no such button or link on this page). Call \`look\` and use an exact name that is on the page.`;
  if ((await target.count()) === 0) {
    ctx.log({ kind: 'refused', page: path, name, why: 'no such button on this page' });
    return noSuch;
  }
  if (ctx.askOwner && needsOwnerApproval(name) && !(await ctx.askOwner({ name, why, page: path }).catch(() => false))) {
    ctx.log({ kind: 'refused', page: path, name, why: 'the owner did not allow this click' });
    return `The account owner did not allow clicking "${name}". Do NOT look for another way to do it. Call \`finish\` now.`;
  }
  try {
    await target.click({ timeout: 8000 });
  } catch (e) {
    ctx.log({ kind: 'refused', page: path, name, why: 'no such button on this page' });
    return `Could not click "${name}" (${e instanceof Error ? e.message.split('\n')[0] : String(e)}). Call \`look\` and use an exact name that is on the page.`;
  }
  ctx.log({ kind: 'click', page: path, name, why });
  return listing(page, ctx);
}

/** The owner logs in (or types a code) themselves in the window; give them time, then show the page again. */
export async function wait(page: Page, why: string, ctx: ActionCtx, ms = 20_000): Promise<string> {
  ctx.log({ kind: 'wait', page: pathOnly(page.url()), why });
  await page.waitForTimeout(ms);
  return listing(page, ctx);
}

export function finish(page: Page, why: string, ctx: ActionCtx): string {
  ctx.log({ kind: 'finish', page: pathOnly(page.url()), why });
  return 'Finished. Thank you.';
}
