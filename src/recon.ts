/**
 * Read-only reconnaissance: list the buttons, links and form controls of the page the owner is looking at.
 * The tool NEVER clicks anything here. The owner navigates by hand, up to but NOT including the final button.
 * Only role + accessible name are kept (no page text), but names can include personal data (profile names):
 * the output file is local, mode 0600 and git-ignored.
 */
import type { Page } from 'playwright';

const ROLES = /^(button|link|radio|checkbox|textbox|combobox|menuitem|tab|switch|option)$/;

export async function listInteractive(page: Page): Promise<string[]> {
  const yaml = await page.locator('body').ariaSnapshot({ timeout: 8000 }).catch(() => '');
  const out: string[] = [];
  for (const line of yaml.split('\n')) {
    const m = line.match(/^\s*- ([a-z]+)(?: "((?:[^"\\]|\\.)*)")?/);
    if (m && ROLES.test(m[1]!)) out.push(`${m[1]} "${m[2] ?? ''}"`);
  }
  return out;
}

export function pathOnly(url: string): string {
  try { return new URL(url).pathname; } catch { return '(unknown)'; }
}
