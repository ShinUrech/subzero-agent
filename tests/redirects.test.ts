import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

type Redirect = { source: string; destination: string; statusCode?: number; permanent?: boolean };
const config = JSON.parse(readFileSync(join(process.cwd(), 'vercel.json'), 'utf8')) as {
  cleanUrls?: boolean; redirects: Redirect[]; rewrites: { source: string; destination: string }[]; crons: { path: string; schedule: string }[];
};
const to = (source: string) => config.redirects.find((r) => r.source === source);

// The old experiment pages are gone; their links (bookmarks, mails, the team's notes) land on the app.
const REMOVED = ['pilot', 'survey', 'study-results', 'results', 'testing', 'preview', 'preview-results', 'preview-checkout', 'preview-agent', 'checkout'];
const KEPT = ['/', '/docs', '/privacy', '/contact', '/install', '/offline', '/redact-lab'];

describe('vercel.json redirects of the removed experiment pages', () => {
  for (const name of REMOVED) {
    it(`/${name} and /${name}.html go to the front page with a temporary redirect`, () => {
      for (const source of [`/${name}`, `/${name}.html`]) {
        expect(to(source), source).toMatchObject({ destination: '/', statusCode: 307 });
      }
    });
  }
  it('the pages that stay are not redirected (the poster QR codes point at / and /docs)', () => {
    for (const path of KEPT) {
      for (const source of [path, path + '.html']) {
        const hit = config.redirects.find((r) => r.source === source);
        // the only redirect for a kept page is the old upper-case /DOCS alias, which is a different source
        expect(hit, source).toBeUndefined();
      }
    }
    expect(to('/DOCS')).toMatchObject({ destination: '/docs' });
  });
  it('no redirect rule uses a pattern that could catch a kept page', () => {
    for (const r of config.redirects) expect(r.source, r.source).not.toMatch(/[(*:]/);
  });
  it('the reminders rewrites and the daily cron are still there', () => {
    expect(config.rewrites).toContainEqual({ source: '/api/reminders/cron', destination: '/api/subs?reminders=cron' });
    expect(config.rewrites).toContainEqual({ source: '/api/reminders/unsubscribe', destination: '/api/subs?reminders=unsub' });
    expect(config.crons).toContainEqual({ path: '/api/reminders/cron', schedule: '0 6 * * *' });
  });
  it('the Stripe checkout and webhook functions are gone', () => {
    const text = readFileSync(join(process.cwd(), 'vercel.json'), 'utf8');
    expect(text).not.toMatch(/stripe/i);
    expect(text).not.toContain('preview-agent(.*)');
  });
});
