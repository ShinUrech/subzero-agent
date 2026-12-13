import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import pages from '../public/cancel-pages.json' with { type: 'json' };
import { cancelNote, lookupCancelPage } from '../src/hosted/cancel-pages.js';

// How a detected subscription becomes a guide entry: the name (the AI's well-known name, or the cleaned statement label on the
// device-only path of the pilot) is matched against `match` of public/cancel-pages.json, first entry wins. The page (public/app.js pageOf)
// uses the same list and the same regular expressions, so this table covers both.
const REAL: [string, string][] = [
  // streaming
  ['NETFLIX.COM', 'Netflix'], ['NETFLIX INTERNATIONAL B.V.', 'Netflix'], ['PAYPAL *NETFLIX', 'Netflix'], ['TWINT Netflix', 'Netflix'],
  ['SPOTIFY P3A1B2C3D4', 'Spotify'], ['Spotify AB Stockholm', 'Spotify'], ['SPOTIFY PREMIUM FAMILY', 'Spotify'],
  ['PAYPAL *DISNEYPLUS', 'Disney+'], ['DISNEY PLUS', 'Disney+'], ['Disney+', 'Disney+'], ['DISNEYPLUS.COM', 'Disney+'], ['Disney Streaming Services', 'Disney+'],
  ['GOOGLE *YOUTUBEPREMIUM', 'YouTube Premium'], ['YouTube Premium', 'YouTube Premium'], ['Google YouTube Music Premium', 'YouTube Premium'], ['YOUTUBE TV', 'YouTube TV'],
  ['AMAZON PRIME*2K3L9', 'Amazon Prime'], ['AMZN Prime Video', 'Amazon Prime'], ['Amazon.de Prime', 'Amazon Prime'], ['Prime Video', 'Amazon Prime'], ['Amazon Prime', 'Amazon Prime'],
  ['HBO Max', 'HBO Max'], ['PARAMOUNT+', 'Paramount+'], ['Paramount Plus', 'Paramount+'], ['Hulu', 'Hulu'], ['Peacock', 'Peacock'], ['ZATTOO INTERNATIONAL AG', 'Zattoo'],
  ['Swisscom blue Sport', 'blue Sport'], ['BLUE SPORT', 'blue Sport'], ['bluesport', 'blue Sport'],
  // Apple: every Apple billing line is the same account page; Apple Music is not a separate guide
  ['APPLE.COM/BILL', 'Apple subscriptions'], ['APPLE.COM/CH', 'Apple subscriptions'], ['ICLOUD.COM/BILL', 'Apple subscriptions'], ['iCloud+', 'Apple subscriptions'], ['ITUNES.COM/BILL', 'Apple subscriptions'],
  ['Apple Music', 'Apple subscriptions'], ['Apple TV+', 'Apple subscriptions'], ['Apple One', 'Apple subscriptions'], ['Apple News+', 'Apple subscriptions'], ['Apple Arcade', 'Apple subscriptions'], ['Apple', 'Apple subscriptions'],
  // AI and software
  ['OpenAI *ChatGPT SUBSCR', 'ChatGPT'], ['CHATGPT PLUS', 'ChatGPT'], ['OPENAI', 'ChatGPT'],
  ['ANTHROPIC, CLAUDE.AI SUBSCRIPTION', 'Claude'], ['Claude Pro', 'Claude'], ['Claude Max', 'Claude'], ['Claude Teams', 'Claude'], ['Claude', 'Claude'],
  ['ADOBE *CREATIVE CLOUD', 'Adobe'], ['Adobe Acrobat', 'Adobe'], ['ADOBE SYSTEMS SOFTWARE', 'Adobe'], ['CANVA* 04512-7', 'Canva'], ['Canva Pro', 'Canva'],
  ['DROPBOX*ABCDEF', 'Dropbox'], ['Dropbox', 'Dropbox'], ['MICROSOFT*365 PERSONAL', 'Microsoft 365'], ['Microsoft 365 Family', 'Microsoft 365'], ['Office 365', 'Microsoft 365'],
  ['GOOGLE *Google One', 'Google One'], ['GOOGLE *GOOGLE STORAGE', 'Google One'], ['Google One', 'Google One'],
  ['GITHUB, INC.', 'GitHub'], ['GitHub Copilot', 'GitHub'], ['NOTION LABS, INC.', 'Notion'], ['Notion', 'Notion'], ['notion.so', 'Notion'],
  ['LINKEDIN PREMIUM', 'LinkedIn Premium'], ['LinkedIn Corporation', 'LinkedIn Premium'], ['X Premium', 'X Premium'], ['X CORP. PAID FEATURES', 'X Premium'], ['Twitter', 'X Premium'],
  ['Cursor', 'Cursor'], ['CURSOR, AI POWERED IDE', 'Cursor'], ['1PASSWORD', '1Password'], ['AgileBits', '1Password'], ['Vercel Inc.', 'Vercel'], ['Midjourney Inc.', 'Midjourney'],
  ['SLACK T04ABC', 'Slack'], ['Discord Nitro', 'Discord Nitro'], ['TODOIST', 'Todoist'], ['Evernote', 'Evernote'],
  // news
  ['NZZ DIGITAL', 'NZZ'], ['NZZ Digital-Abo', 'NZZ'], ['Neue Zürcher Zeitung AG', 'NZZ'], ['NEUE ZUERCHER ZEITUNG', 'NZZ'], ['Neue Zurcher Zeitung', 'NZZ'],
  ['Tages-Anzeiger Digital', 'Tages-Anzeiger'], ['TAGES ANZEIGER AG', 'Tages-Anzeiger'], ['Tagesanzeiger.ch', 'Tages-Anzeiger'], ['TAGES-ANZEIGER', 'Tages-Anzeiger'],
  ['NYTimes.com', 'The New York Times'], ['New York Times', 'The New York Times'], ['WSJ', 'The Wall Street Journal'], ['The Athletic', 'The Athletic'], ['Substack', 'Substack'],
  // Swiss telecoms
  ['Swisscom (Schweiz) AG', 'Swisscom'], ['SWISSCOM', 'Swisscom'], ['SALT MOBILE SA', 'Salt'], ['Salt Home', 'Salt'], ['SALT.CH', 'Salt'], ['Salt', 'Salt'],
  ['SUNRISE UPC GMBH', 'Sunrise'], ['SUNRISE COMMUNICATIONS AG', 'Sunrise'], ['Sunrise', 'Sunrise'], ['Sunrise TV', 'Sunrise'], ['SUNRISE.CH', 'Sunrise'],
  // gyms
  ['FITNESS PARK ZURICH', 'Fitness Park'], ['Migros Fitnesspark', 'Fitness Park'], ['FITNESSPARK', 'Fitness Park'], ['EQUINOX ZURICH', 'Equinox'], ['Planet Fitness', 'Planet Fitness'], ['ANYTIME FITNESS', 'Anytime Fitness'], ['SiriusXM', 'SiriusXM'],
];
// Looks like a service but is not a subscription of it: no wrong guide.
const NOT: string[] = [
  'Pineapple Express', 'Apple Store Zurich', 'Appleton Bakery', 'Max Mustermann', 'Rhaetian Railway', 'Claude Dubois Coiffure', 'Athletic Club Zurich', 'Salt & Pepper Restaurant', 'Salt Lake Bar',
  'Sunrise Bakery', 'Disney Store Zurich', 'Disneyland Paris', 'Precursor Labs', 'Notional AG', 'Netflixer', 'AMZN Mktp DE', 'AMAZON.DE MARKETPLACE', 'Primetime Pizza', 'X Games Shop',
  'Google Play Store Purchase', 'Googleone Bakery', 'Microsoft Store Purchase', 'Zurich Insurance', 'Fitness Center Oerlikon', 'Canvas Print AG', 'Oneplus Store',
];

describe('statement wording maps to the right guide entry', () => {
  it.each(REAL)('%s -> %s', (text, name) => { expect(lookupCancelPage(text)?.name, text).toBe(name); });
  it.each(NOT)('%s -> no entry', (text) => { expect(lookupCancelPage(text)?.name ?? null, text).toBeNull(); });
  it('is case and accent tolerant for Swiss spellings', () => {
    for (const t of ['NEUE ZÜRCHER ZEITUNG', 'neue zürcher zeitung', 'Neue Zuercher Zeitung']) expect(lookupCancelPage(t)?.name, t).toBe('NZZ');
  });
  it('every entry is found by its own name, not shadowed by an earlier entry', () => {
    for (const p of pages) expect(lookupCancelPage(p.name)?.name, p.name).toBe(p.name);
  });
  it('the page and the server use the same list in the same order, so they pick the same entry', () => {
    const app = readFileSync('public/app.js', 'utf8');
    expect(app).toContain("pages.find((x) => { try { return new RegExp(x.match, 'i').test(name); }");
    for (const [text, name] of REAL) {
      const viaApp = (pages as { name: string; match: string }[]).find((x) => new RegExp(x.match, 'i').test(text));
      expect(viaApp?.name, text).toBe(name);
    }
  });
});

describe('the guide data is true to how the service is handled', () => {
  it('a service cancelled by phone, in person or in writing has no web start page and the agent is told so', () => {
    for (const p of pages as { name: string; how: string; url?: string }[]) {
      if (p.how === 'online') continue;
      expect(p.url, p.name).toBeUndefined();
      expect(cancelNote(p.name), p.name).toMatch(/do not click anything more: call finish/);
    }
  });
  it('an online service says so to the agent, which may then start from its page', () => {
    expect(cancelNote('Microsoft 365')).toMatch(/cancelled online/);
    expect(cancelNote('Fitness Park Zurich')).toMatch(/in person or in writing, not online/);
  });
});

// The example statement the site offers (public/sample.csv), read like the device-only path of the pilot reads a statement (no AI):
// every subscription in it is found, with its guide entry; shops, restaurants and transport are not.
describe('public/sample.csv', () => {
  let A: { anonymise(files: { name?: string; text: string }[]): { series: { label: string }[] }; findSubscriptions(r: unknown, pages: unknown[]): { name: string; known: boolean; how: string | null; cancelUrl: string | null }[] };
  // @ts-expect-error plain browser script, no types: it sets globalThis.SZAnon
  beforeAll(async () => { await import('../public/anonymizer.js'); A = (globalThis as unknown as { SZAnon: typeof A }).SZAnon; });
  it('has a guide entry for each subscription it shows, and the agent only for online ones', () => {
    const subs = A.findSubscriptions(A.anonymise([{ name: 'sample.csv', text: readFileSync('public/sample.csv', 'utf8') }]), pages);
    const names = Object.fromEntries(subs.map((s) => [s.name, s]));
    expect(Object.keys(names).sort()).toEqual(['Adobe', 'Apple subscriptions', 'Disney+', 'Fitness Park', 'GitHub', 'NZZ', 'Netflix', 'Spotify']);
    for (const s of subs) expect(s.known, s.name).toBe(true);
    expect(names['Fitness Park']!.how).toBe('in-person');
    for (const n of ['Adobe', 'Apple subscriptions', 'Disney+', 'GitHub', 'Netflix', 'Spotify']) { expect(names[n]!.how, n).toBe('online'); expect(names[n]!.cancelUrl, n).toMatch(/^https:\/\//); }
    expect(names['NZZ']!.how).toBe('online');
  });
});
