/**
 * What the cancellation agent can do in a browser page: look, click, choose, wait, finish. Shared by the command-line tool
 * (browser-tool.ts, used by Claude Code agents; look / click / wait / finish only) and the in-process API agent (api-agent.ts, and the
 * hosted agent in src/hosted/agent-run.ts), so the safety rules are the same:
 *   - on a service's "stop" page (the last step before cancelling) no click and no choice is accepted;
 *   - where an owner gate is given, every click that is not plainly navigation, and every choice, needs the account owner's yes (gate.ts).
 * The agent never types: there is no tool for it, so it never enters a password or any other text.
 * What it sees of a page (see `listing`): the path, the role and name of buttons, links, menu items, radio buttons, checkboxes,
 * dropdowns and their options (with checked / selected), and a little page text: headings, alert / status / dialog messages and
 * short paragraphs, capped. Never the value of a form field (text typed in a field, a password, a code).
 * Every function returns the text the agent sees.
 */
import type { Locator, Page } from 'playwright';
import { pathOnly } from '../recon.js';
import { choiceNeedsOwnerApproval, needsOwnerApproval } from './gate.js';

/** What the agent asks the owner about. kind 'choose': choose `option` in the dropdown `name`, or (option '') the radio button / checkbox `name`. */
export interface ClickAsk { name: string; why: string; page: string; kind?: 'click' | 'choose'; option?: string }
export interface ActionCtx {
  /** Pages where no click is accepted. */
  stop?: RegExp | undefined;
  /** Ask the owner before a risky click. Absent = no gate (guarded flows rely on `stop`). Anything but true is a no. */
  askOwner?: ((req: ClickAsk) => Promise<boolean>) | undefined;
  log: (e: Record<string, unknown>) => void;
}

const HARD_STOP = 'HARD STOP: this is the last page before cancelling. Clicking is no longer allowed. Call `finish` now.';
const LOGIN = 'LOGIN PAGE: this page has a password field, so the account owner is not logged in yet, whatever its heading or buttons say. Do not click its buttons: call `wait` so the owner can log in.';

/** A visible password field: the owner still has to log in here (e.g. Netflix's sign-in page headed "Cancel membership" with a "Finish Cancellation" button). */
export async function asksLogin(page: Page): Promise<boolean> {
  return (await page.locator('input[type="password"]:visible').count().catch(() => 0)) > 0;
}

const CONTROL = /^(button|link|menuitem|radio|checkbox|combobox|listbox)$/;
const STATE = /\[(checked|checked=mixed|selected|disabled)\]/g;
export const MAX_CONTROLS = 40, MAX_OPTIONS = 12;

/**
 * The page's controls, one per line: role, name and state, e.g. `radio "Too expensive" [checked]`, and under a dropdown its
 * options (indented, at most MAX_OPTIONS). Only role, name and state are kept from the accessibility snapshot: it also holds the
 * value of every field (even a password field), which is dropped here.
 */
export async function controls(page: Page): Promise<string[]> {
  const yaml = await page.locator('body').ariaSnapshot({ timeout: 8000 }).catch(() => '');
  const out: string[] = [];
  let n = 0, opts = 0, more = 0;
  const flush = () => { if (more) out.push(`  (${more} more options)`); opts = 0; more = 0; };
  for (const line of yaml.split('\n')) {
    const m = line.match(/^\s*- ([a-z]+)(?: "((?:[^"\\]|\\.)*)")?((?: \[[^\]]*\])*)/);
    if (!m) continue;
    const role = m[1]!, state = (m[3] ?? '').match(STATE)?.join(' ') ?? '';
    const item = `${role} "${m[2] ?? ''}"${state ? ' ' + state : ''}`;
    if (role === 'option') {
      if (n > MAX_CONTROLS) continue;
      if (opts < MAX_OPTIONS) { out.push('  ' + item); opts++; } else more++;
      continue;
    }
    if (!CONTROL.test(role)) continue;
    flush();
    if (++n > MAX_CONTROLS) continue;
    out.push(item);
  }
  flush();
  return out;
}

export const TEXT_PIECE = 200, TEXT_PARAGRAPH = 240, TEXT_TOTAL = 1500;
/**
 * A little of the page's text, so the agent can read a confirmation ("Your membership ends on 4 January"): visible headings,
 * alert / status / dialog messages and paragraphs of at most TEXT_PARAGRAPH characters, each cut to TEXT_PIECE, TEXT_TOTAL in all.
 * Text inside form fields (input, textarea, select, contenteditable) is never read, so nothing typed in the page is ever sent.
 */
export async function pageText(page: Page): Promise<string[]> {
  return page.evaluate(({ piece, para, total }) => {
    const FIELD = 'input, textarea, select, option, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], script, style, noscript, template';
    const shown = (el: Element) => {
      const e = el as HTMLElement & { checkVisibility?: () => boolean };
      return e.checkVisibility ? e.checkVisibility() : !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
    };
    const textOf = (el: Element) => {
      let t = '';
      const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement?.closest(FIELD) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
      for (let n = w.nextNode(); n; n = w.nextNode()) t += ' ' + (n.nodeValue ?? '');
      return t.replace(/\s+/g, ' ').trim();
    };
    const out: string[] = [], seen = new Set<string>();
    let used = 0;
    const sel = 'h1, h2, h3, h4, [role="heading"], [role="alert"], [role="status"], [role="alertdialog"], [role="dialog"], dialog[open], p';
    for (const el of Array.from(document.querySelectorAll(sel))) {
      if (el.closest(FIELD) || !shown(el)) continue;
      // A paragraph inside a message box is already in that box's text.
      if (el.tagName === 'P' && el.parentElement?.closest('[role="alert"], [role="status"], [role="alertdialog"], [role="dialog"], dialog')) continue;
      let t = textOf(el);
      if (!t || (el.tagName === 'P' && t.length > para)) continue;
      if (t.length > piece) t = t.slice(0, piece - 1) + '…';
      if (seen.has(t)) continue;
      if (used + t.length > total) break;
      seen.add(t); used += t.length;
      const tag = el.tagName.toLowerCase(), role = el.getAttribute('role');
      out.push(`${/^h\d$/.test(tag) || role === 'heading' ? 'heading' : role ?? (tag === 'dialog' ? 'dialog' : 'text')}: ${t}`);
    }
    return out;
  }, { piece: TEXT_PIECE, para: TEXT_PARAGRAPH, total: TEXT_TOTAL }).catch(() => []);
}

async function listing(page: Page, ctx: ActionCtx): Promise<string> {
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(1500);
  const path = pathOnly(page.url());
  const [items, text] = [await controls(page), await pageText(page)];
  return `PAGE: ${path}\n${items.join('\n')}${text.length ? `\n\nPAGE TEXT (headings and short messages):\n${text.join('\n')}` : ''}${ctx.stop?.test(path) ? `\n\n${HARD_STOP}` : ''}${await asksLogin(page) ? `\n\n${LOGIN}` : ''}`;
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
  // A click that would need the owner's yes is never made (or asked for) on a login form: it could only submit the empty form.
  if (needsOwnerApproval(name) && (await asksLogin(page))) {
    ctx.log({ kind: 'refused', page: path, name, why: 'login page' });
    return `Not clicked: "${name}" is on a login page (it has a password field). The account owner logs in themselves: call \`wait\`.`;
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

/**
 * Choose an option: with `option` '', check the radio button or checkbox named `name` (never uncheck); otherwise pick `option` (its
 * visible text) in the dropdown named `name`. Same rules as a click: refused on a stop page and on a login form, and with an owner
 * gate every choice needs the owner's yes first (gate.ts choiceNeedsOwnerApproval). Nothing is ever typed.
 */
export async function choose(page: Page, name: string, option: string, why: string, ctx: ActionCtx): Promise<string> {
  const path = pathOnly(page.url());
  const label = option ? `"${option}" in "${name}"` : `"${name}"`;
  if (ctx.stop?.test(path)) {
    ctx.log({ kind: 'refused', page: path, name, option, why: 'last step: owner must approve' });
    return 'HARD STOP: refused. This is the last page before cancelling. Call `finish` now.';
  }
  const opts = { name, exact: true };
  const target: Locator = option
    ? page.getByRole('combobox', opts).or(page.getByRole('listbox', opts)).first()
    : page.getByRole('radio', opts).or(page.getByRole('checkbox', opts)).or(page.getByRole('option', opts)).first();
  if ((await target.count().catch(() => 0)) === 0) {
    ctx.log({ kind: 'refused', page: path, name, option, why: 'no such option on this page' });
    return `Could not choose ${label} (no such ${option ? 'dropdown' : 'radio button, checkbox or option'} on this page). Call \`look\` and use exact names from the listing.`;
  }
  const isSelect = option ? await target.evaluate((e) => e.tagName === 'SELECT').catch(() => false) : false;
  if (option && isSelect) {
    const has = await target.evaluate((e, o) => Array.from((e as HTMLSelectElement).options).some((x) => x.label.trim() === o || x.text.trim() === o), option).catch(() => false);
    if (!has) {
      ctx.log({ kind: 'refused', page: path, name, option, why: 'no such option on this page' });
      return `Could not choose ${label} (that dropdown has no such option). Call \`look\` and use exact names from the listing.`;
    }
  }
  // Without `option`: 'check' (radio button, checkbox), 'aria' (an option of an open custom list) or 'native' (an option of a <select>, chosen through its dropdown).
  const what = option ? 'select' : await target.evaluate((e) => (e.tagName === 'OPTION' ? 'native' : e.getAttribute('role') === 'option' ? 'aria' : 'check')).catch(() => 'check');
  if (what === 'native') return `"${name}" is an option of a dropdown: call choose with the dropdown's name as name and "${name}" as option.`;
  if (what === 'check' && await target.isChecked().catch(() => false)) return `${label} is already chosen.\n\n${await listing(page, ctx)}`;
  if (await asksLogin(page)) {
    ctx.log({ kind: 'refused', page: path, name, option, why: 'login page' });
    return `Not chosen: ${label} is on a login page (it has a password field). The account owner logs in themselves: call \`wait\`.`;
  }
  if (ctx.askOwner && choiceNeedsOwnerApproval(name, option) && !(await ctx.askOwner({ name, why, page: path, kind: 'choose', option }).catch(() => false))) {
    ctx.log({ kind: 'refused', page: path, name, option, why: 'the owner did not allow this choice' });
    return `The account owner did not allow choosing ${label}. Do NOT look for another way to do it. Call \`finish\` now.`;
  }
  try {
    if (option && isSelect) await target.selectOption({ label: option }, { timeout: 8000 });
    else if (option) {   // a custom dropdown: open it, then click the option INSIDE it (never one of the same name in another list on the page)
      await target.click({ timeout: 8000 });
      const choice = await optionIn(page, target, option);
      if (!choice) {
        ctx.log({ kind: 'refused', page: path, name, option, why: 'no such option in that dropdown' });
        return `Could not choose ${label} (that dropdown has no such option). Call \`look\` and use exact names from the listing.`;
      }
      await choice.click({ timeout: 8000 });
    } else if (what === 'aria') await target.click({ timeout: 8000 });
    else await target.check({ timeout: 8000 });
  } catch (e) {
    ctx.log({ kind: 'refused', page: path, name, option, why: 'could not choose it' });
    return `Could not choose ${label} (${e instanceof Error ? e.message.split('\n')[0] : String(e)}). Call \`look\` and use exact names from the listing.`;
  }
  ctx.log({ kind: 'choose', page: path, name, option, why });
  return listing(page, ctx);
}

/**
 * The option named `option` of the custom dropdown `target`: among its own descendants, else in the popup it names with aria-controls / aria-owns.
 * null when neither holds it, so a choice never lands in a different list that happens to have an option of the same name.
 */
async function optionIn(page: Page, target: Locator, option: string): Promise<Locator | null> {
  const opts = { name: option, exact: true };
  const own = target.getByRole('option', opts);
  if ((await own.count().catch(() => 0)) > 0) return own.first();
  const ids = await target.evaluate((e) => [e.getAttribute('aria-controls'), e.getAttribute('aria-owns')].join(' ').split(/\s+/).filter(Boolean)).catch(() => [] as string[]);
  for (const id of ids) {
    const popup = page.locator(`[id="${id.replace(/["\\]/g, '\\$&')}"]`).getByRole('option', opts);
    try { await popup.first().waitFor({ state: 'attached', timeout: 3000 }); return popup.first(); } catch { /* not in this popup */ }
  }
  return null;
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
