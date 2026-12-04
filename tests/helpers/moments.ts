/**
 * Test helper for the feedback moments (docs/MOMENTS.md). Every moment asks questions in the page, which would get in the way of the older tests, so those
 * pre-mark them as done: the session answer says `done: [...]`, exactly as the server would for an account that answered or skipped them.
 * A test for one moment leaves it live: momentsSession(['guess']) / openApp({ live: ['guess'] }).
 */
import type { Page } from 'playwright';
import { MOMENT_IDS } from '../../src/experiment/moments.js';

export const ALL_MOMENTS: string[] = [...MOMENT_IDS];

/** The moment fields of a /api/session answer: every moment done except those in `live`. Merge it into the mocked session; `over` overrides single fields. */
export function momentsSession(live: string[] = [], over: Record<string, unknown> = {}) {
  return { variant: 'review', finalAt: null, finalRequired: false, finalForceFrom: null, done: ALL_MOMENTS.filter((id) => !live.includes(id)), ...over };
}

/** /preview keeps its mocked accounts in the browser: put the ids of the moments to treat as done into localStorage "sz-preview-done" before any page script runs. */
export async function preMarkPreview(page: Page, live: string[] = []) {
  await page.addInitScript((ids) => { try { localStorage.setItem('sz-preview-done', JSON.stringify(ids)); } catch { /* storage blocked */ } }, ALL_MOMENTS.filter((id) => !live.includes(id)));
}
