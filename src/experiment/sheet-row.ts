/**
 * The product's answers in the pilot's Google Sheet: one row per account in the `responses` tab, `source = mvp`.
 * The row is rebuilt from ALL of the account's events every time (latest answer per question wins), so a failed write is repaired by
 * the next one, and `npm run sheet:sync-mvp` can rewrite every row from Firestore. Every column the product writes is sent on every write
 * (empty when there is nothing), so a cell never keeps a value the account no longer has.
 * Firestore stays the source of truth; the sheet is a copy for reading. Never in the row: the Firebase uid (the row id is a one-way hash of it), statement
 * content. The account's e-mail address is in the row when the account was made with the sign-up text that says so (user.emailInSheet, the team's
 * decision, Dec 2026; /privacy says so too), and for /testing accounts (ref = testing, no address or a made-up one); older accounts were told "without my
 * e-mail address", so theirs stays out. Accounts of the account-less test (Dec 2026) have the address they typed at the end (user.contactEmail). mvp_contact_ok
 * says whether the person agreed to be contacted (the sign-up box "you may email me", or a follow-up chat / "tell me at launch" in the final
 * feedback): only those may be e-mailed.
 */
import { createHash } from 'node:crypto';
import { cleanRecord } from '../study/fields.js';
import type { StudyStore } from '../study/handler.js';
import { PRICE_CHF, VARIANTS } from './plans.js';
import { pickVariant, type EventDoc, type EventProps, type Store, type SubRow, type UserDoc } from './store.js';

/** Row id in the sheet: "mvp-" and 24 hex characters of sha256(uid). The sheet script accepts [a-z0-9-]{8,40}. */
export const sheetId = (uid: string) => 'mvp-' + createHash('sha256').update('subzero-mvp:' + uid).digest('hex').slice(0, 24);

/**
 * Events that change what the row shows. `sub_verdict` is left out: the results moment sends one per marked subscription and only then
 * `m_results` (public/moments/results.js), whose write carries them all. `survey` is the price survey of accounts from before the merge.
 */
// The offer and checkout steps and the end of an agent run rewrite the row too (pricing and cancelling behaviour); ads and offer_shown come often, so they
// are only counted on the next write.
export const SHEET_EVENT_TYPES = new Set(['m_signup', 'guess', 'guess_result', 'statement_read', 'privacy_review', 'm_privacy', 'm_results', 'habits', 'm_cancel', 'm_sample', 'm_price', 'survey', 'm_final', 'checkout_completed',
  'offer_clicked', 'checkout_started', 'checkout_cancelled', 'agent_run', 'statement_failed', 'visit']);

/** Moment id -> its event type, for mvp_skipped (same ids as src/experiment/moments.ts). */
const MOMENT_TYPE: [string, string][] = [['signup', 'm_signup'], ['guess', 'guess'], ['privacy', 'm_privacy'], ['results', 'm_results'], ['habits', 'habits'], ['cancel', 'm_cancel'], ['sample', 'm_sample'], ['price', 'm_price'], ['final', 'm_final']];

const COPY: Record<string, string[]> = {
  m_signup: ['occupation', 'age', 'country', 'banks', 'tracking', 'unwanted_charge', 'comfort_pre'],
  m_privacy: ['l_priv_understand', 'l_priv_trust', 'l_priv_see'],
  m_cancel: ['l_cancel_important', 'l_agent_trust', 'cancel_pref', 'cancel_worry'],
  m_price: ['plan_choice', 'ads_ok', 'ad_format', 'premium_features', 'price_bargain', 'price_too_much'],
  m_final: ['l_easy', 'l_understand', 'l_needs', 'l_again', 'pmf', 'nps', 'data_pref', 'open_one_thing', 'open_worry', 'followup_ok', 'launch_ok'],
};
/** Event key -> sheet column, where the names differ. */
const RENAME: Record<string, Record<string, string>> = {
  m_results: { found_count: 't2_found', right_count: 't2_correct', wrong_count: 't2_not_sub', price_wrong_count: 't2_wrong_price', missed_count: 't2_missed', missed: 't2_missed_names', l_keep_list: 'l_keep_list',
    seq_list: 't2_seq', comfort_post: 'comfort_post' },
  // the pilot's task 3 ease question (event keys may not hold a digit); why the sample (the pilot's task 1)
  m_cancel: { seq_cancel: 't3_seq' },
  m_sample: { sample_reason: 't1_sample_reason' },
  // the pilot asked "Subzero kept my name, IBAN and other private details on my device" (trust_device) after its privacy screen; the product asks the
  // same in the privacy moment as l_priv_trust, so it fills both columns (the Summary's privacy A/B reads trust_device)
  m_privacy: { l_priv_trust: 'trust_device' },
  guess: { guess_count: 'mvp_guess_count', guess_chf: 'mvp_guess_chf' },
  guess_result: { found_count: 'mvp_found_count', found_chf: 'mvp_found_chf' },
  // cancel_time is the pilot's question with the same option ids
  habits: { unused_count: 'mvp_unused_count', unused_chf: 'mvp_unused_chf', surprise: 'mvp_surprise', surprise_chf: 'mvp_surprise_chf', cancel_time: 'cancel_time' },
  // the surprise charge also fills the pilot's unwanted_charge (Dec 2026: the same question, same option ids; the sign-up no longer asks it), below
  // the privacy review screen, as the pilot's task 1 records it (redacted = counts per kind, e.g. "name 2, iban 1": never the values;
  // series / unticked come only from events of the older privacy screen, before the redactor)
  privacy_review: { rows_read: 't1_rows_read', rows_sent: 't1_rows_sent', series: 't1_series', unticked: 't1_unticked', opened_rows: 't1_opened_rows', kind: 't1_kind',
    redacted: 't1_redacted', ocr: 't1_ocr', name_in_text: 't1_name_in_text', holder_auto: 't1_holder_auto' },
};
/** Every column this file may fill (besides source, variant, started_at, mvp_price_chf, which are always set): sent empty when there is nothing. */
const MANAGED = [...new Set([
  ...Object.values(COPY).flat(), ...Object.values(RENAME).flatMap((m) => Object.values(m)),
  'subs_count', 'subs_spend', 't1_bank', 't1_privacy', 't1_choice', 't1_read_ok', 'subs_found', 't3_service', 't3_method', 't3_completed', 'mvp_cancel_outcome',
  'mvp_decision', 'mvp_paid', 'mvp_reads', 'mvp_anon_mode', 'finished', 'mvp_final_forced', 'mvp_skipped',
  'mvp_own_reads', 'mvp_sample_reads', 'mvp_read_seconds', 'mvp_ai_cost_usd', 'mvp_read_errors', 't1_attempts', 't1_error',
  'mvp_ads_started', 'mvp_ads_finished', 'mvp_offers_shown', 'mvp_offer_clicks', 'mvp_checkouts_started', 'mvp_checkouts_cancelled',
  'mvp_agent_runs', 'mvp_agent_finished', 'mvp_agent_last', 'mvp_agent_minutes', 'mvp_agent_cost_usd',
  'ref', 'device', 't1_files', 't1_seconds', 't2_seconds', 't3_seconds', 'minutes_total', 'email', 'mvp_contact_ok', 'mvp_subs', 'mvp_subs_count', 'mvp_subs_manual', 'mvp_reviews', 'mvp_reviews_own',
])];

/** The guess, in the option ids of the pilot's subs_count / subs_spend (same question, asked as a number in the product). */
const countBucket = (n: number) => (n <= 0 ? '0' : n <= 2 ? '1_2' : n <= 5 ? '3_5' : n <= 10 ? '6_10' : '11p');
const spendBucket = (n: number) => (n < 20 ? 'lt20' : n < 50 ? '20_50' : n < 100 ? '50_100' : n <= 200 ? '100_200' : 'gt200');
const money = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? n.toFixed(2) : '');
const MARK: Record<string, string> = { right: '✓', wrong: '✗ not a subscription', wrong_price: '~ wrong price' };

/** The sheet record for one account (column -> value), cleaned by the same rules as the pilot's records. */
/** `subs`: the account's saved list as it is now (subs/{uid}), for mvp_subs*. */
export function mvpRow(user: UserDoc, events: readonly EventDoc[], subs: readonly SubRow[] = []): Record<string, string | number | boolean> {
  const ev = [...events].filter((e) => e.uid === user.uid).sort((a, b) => a.ts - b.ts);
  /** The latest answer of a type (a skip is not an answer). */
  const last = (type: string): EventProps | null => { let p: EventProps | null = null; for (const e of ev) if (e.type === type && e.props.skipped !== true) p = e.props; return p; };
  const latest = (type: string): EventProps | null => [...ev].reverse().find((e) => e.type === type)?.props ?? null;   // skips included
  const rec: Record<string, unknown> = Object.fromEntries(MANAGED.map((k) => [k, '']));
  Object.assign(rec, {
    source: 'mvp',
    // the privacy screen this account sees (as /api/session decides it for accounts from before the variants were stored)
    variant: user.variant ?? pickVariant(Object.fromEntries(VARIANTS.map((v) => [v, 0])) as Parameters<typeof pickVariant>[0], user.uid),
    started_at: new Date(user.createdAt).toISOString(),
    mvp_price_chf: PRICE_CHF[user.arm],
  });
  for (const [type, keys] of Object.entries(COPY)) { const p = last(type); if (p) for (const k of keys) if (k in p) rec[k] = p[k]; }
  for (const [type, map] of Object.entries(RENAME)) { if (type === 'privacy_review') continue; const p = last(type); if (p) for (const [k, col] of Object.entries(map)) if (k in p) rec[col] = p[k]; }   // privacy_review: below
  // t1_bank: the bank of the user's own statement, from the latest results answer about one (answers about the made-up sample statement do not count;
  // the page no longer asks it there since Dec 2026)
  const bank = [...ev].reverse().find((e) => e.type === 'm_results' && e.props.sample !== true && typeof e.props.statement_bank === 'string');
  if (bank) rec.t1_bank = bank.props.statement_bank as string;
  // the pilot's unwanted_charge: the habits card's surprise charge (same options), or the sign-up's answer for the accounts that gave one there
  const hab = last('habits');
  if (hab && typeof hab.surprise === 'string') rec.unwanted_charge = hab.surprise;
  const guess = last('guess');
  if (guess && typeof guess.guess_count === 'number') rec.subs_count = countBucket(guess.guess_count);
  if (guess && typeof guess.guess_chf === 'number') rec.subs_spend = spendBucket(guess.guess_chf);

  // the privacy review (only on the opt-in "remove my details first" way): the last time it was shown, continued or stopped
  const review = latest('privacy_review');
  if (review && typeof review.sample === 'boolean') rec.t1_choice = review.sample ? 'sample' : 'own';
  // The privacy screen's details (t1_rows_read, t1_redacted, t1_name_in_text, ..., t1_privacy) describe the screen the privacy questions were answered on
  // (they are asked once, on the first screen: the A/B compares those answers with what that screen showed), so they match l_priv_* and trust_device.
  // That is the last screen marked asked: true (it showed the questions; Dec 2026), or for older events the screen closest in time to the answers; without
  // answers, the first screen of an own statement, else the first screen (before Dec 2026: the latest screen).
  const screens = ev.filter((e) => e.type === 'privacy_review');
  const answeredAt = ev.find((e) => e.type === 'm_privacy' && e.props.skipped !== true)?.ts;
  const asked = screens.filter((e) => e.props.asked === true);
  const rated = answeredAt == null || !screens.length ? screens.find((e) => e.props.sample === false) ?? screens[0]
    : asked.length ? asked[asked.length - 1]
    : screens.reduce((a, b) => (Math.abs(b.ts - answeredAt) < Math.abs(a.ts - answeredAt) ? b : a));
  if (rated) {
    for (const [k, col] of Object.entries(RENAME.privacy_review!)) if (k in rated.props) rec[col] = rated.props[k];
    rec.t1_privacy = rated.props.stopped === true ? 'stopped' : 'continued';
  }
  // every privacy screen in order (Dec 2026), so a second or third statement is in the sheet too: "own csv 721 rows: name 39, iban 16 (continued)"
  rec.mvp_reviews = screens.map(({ props: p }) => {
    const what = [p.sample === true ? 'sample' : p.sample === false ? 'own' : 'statement', typeof p.kind === 'string' ? p.kind : '', typeof p.rows_read === 'number' ? p.rows_read + ' rows' : ''].filter(Boolean).join(' ');
    const removed = typeof p.redacted === 'string' ? ': ' + (p.redacted || 'nothing removed') : '';
    return what + removed + ' (' + (p.stopped === true ? 'stopped' : 'continued') + ')';
  }).join('; ');
  rec.mvp_reviews_own = screens.filter((e) => e.props.sample === false).length;
  // own statement or the sample, from every read of either way (x-statement, recorded with statement_read since Dec 2026): own as soon as one own
  // statement was read, as the pilot's t1_choice (the study's main measure: did they trust Subzero with their real statement?)
  const isSample = (p: EventProps) => p.statement != null ? p.statement === 'sample' : p.sample === true, isOwn = (p: EventProps) => p.statement != null ? p.statement === 'own' : p.sample === false;   // x-statement, or x-sample (a boolean) from the page's other mark
  const own = ev.filter((e) => e.type === 'statement_read' && isOwn(e.props)).length, sample = ev.filter((e) => e.type === 'statement_read' && isSample(e.props)).length;
  rec.mvp_own_reads = own; rec.mvp_sample_reads = sample;
  if (own || ev.some((e) => e.type === 'privacy_review' && e.props.sample === false && e.props.stopped !== true)) rec.t1_choice = 'own';
  else if (sample && !rec.t1_choice) rec.t1_choice = 'sample';

  // results: latest verdict per subscription, close to the pilot's subs_found ("Name 12.90 ✓"; the product has no rhythm here)
  const verdicts = new Map<string, EventProps>();
  for (const e of ev) if (e.type === 'sub_verdict' && typeof e.props.service === 'string') verdicts.set(e.props.service, e.props);
  if (verdicts.size) rec.subs_found = [...verdicts.entries()].map(([name, p]) => [name, money(p.amount_chf), MARK[String(p.verdict)] ?? String(p.verdict)].filter(Boolean).join(' ')).join('; ');

  // the saved list as it is now (Dec 2026): every statement read, the sample and the rows added by hand, which the results questions (asked once, after
  // the first read: subs_found) do not cover. Where each row came from, and whether it was marked cancelled (and charged again after that).
  const where = (s: SubRow) => (s.manual ? 'added by hand' : s.sample ? 'sample' : 'statement') + (s.cancelled ? (s.stillCharged ? ', cancelled, still charged' : ', cancelled') : '');
  rec.mvp_subs = subs.map((s) => `${s.name} ${money(s.amount)} ${s.currency || 'CHF'}/${s.cycle} (${where(s)})`).join('; ');
  rec.mvp_subs_count = subs.length;
  rec.mvp_subs_manual = subs.filter((s) => s.manual).length;

  const cancel = latest('m_cancel');   // a skipped cancel moment still says which one and how
  if (cancel) {
    if (typeof cancel.service === 'string') rec.t3_service = cancel.service;
    if (typeof cancel.via === 'string') rec.t3_method = cancel.via;
    if (typeof cancel.outcome === 'string') { rec.mvp_cancel_outcome = cancel.outcome; rec.t3_completed = cancel.outcome === 'cancelled'; }
  }

  const price = last('m_price') ?? latest('m_price');   // decision and paid are on skips too
  if (price && typeof price.decision === 'string') rec.mvp_decision = price.decision;
  // accounts from before the merge answered the older price survey (after paying) instead: same two prices
  const old = last('survey');
  if (old && !last('m_price')) {
    if (typeof old.bargain_chf === 'number') rec.price_bargain = old.bargain_chf;
    if (typeof old.too_expensive_chf === 'number') rec.price_too_much = old.too_expensive_chf;
  }
  rec.mvp_paid = user.adFree || price?.paid === true || old?.paid === true || ev.some((e) => e.type === 'checkout_completed');

  const reads = ev.filter((e) => e.type === 'statement_read');
  rec.mvp_reads = reads.length;
  if (reads.length) rec.t1_read_ok = true;
  // failed reads (recorded since Dec 2026): as the pilot's t1_attempts / t1_read_ok / t1_error, so the Summary's "files Subzero can read" counts the product too
  const failed = ev.filter((e) => e.type === 'statement_failed');
  rec.mvp_read_errors = failed.length;
  rec.t1_attempts = reads.length + failed.length;
  if (failed.length) { rec.t1_error = String(failed[failed.length - 1]!.props.error ?? ''); if (!reads.length) rec.t1_read_ok = false; }
  const mode = reads.length ? reads[reads.length - 1]!.props.anon_mode : undefined;
  if (mode === 'raw' || mode === 'clean') rec.mvp_anon_mode = mode;
  // what reading costs: seconds of the last read, the model's cost of all reads in US$ (recorded since Dec 2026)
  if (reads.length && typeof reads[reads.length - 1]!.props.seconds === 'number') rec.mvp_read_seconds = reads[reads.length - 1]!.props.seconds;
  const costs = reads.map((e) => e.props.cost_usd).filter((c): c is number => typeof c === 'number');
  if (costs.length) rec.mvp_ai_cost_usd = Math.round(costs.reduce((a, b) => a + b, 0) * 1e4) / 1e4;

  // pricing behaviour: how often the ad-free offer was seen, clicked and taken to checkout (the price group is mvp_price_chf; paid is mvp_paid)
  const n = (type: string) => ev.filter((e) => e.type === type).length;
  Object.assign(rec, { mvp_ads_started: n('ad_started'), mvp_ads_finished: n('ad_finished'), mvp_offers_shown: n('offer_shown'), mvp_offer_clicks: n('offer_clicked'),
    mvp_checkouts_started: n('checkout_started'), mvp_checkouts_cancelled: n('checkout_cancelled') });

  // the cancel agent: runs (one agent_run event when a run ends, keyed by the run's id), finished ones, how the last one ended, minutes and model cost
  const runs = new Map<string, EventProps>();
  for (const e of ev) if (e.type === 'agent_run') runs.set(String(e.props.run ?? e.ts), e.props);
  const list = [...runs.values()];
  rec.mvp_agent_runs = list.length;
  if (list.length) {
    const sum = (k: string) => Math.round(list.reduce((a, p) => a + (typeof p[k] === 'number' ? p[k] as number : 0), 0) * 1e4) / 1e4;
    Object.assign(rec, { mvp_agent_finished: list.filter((p) => p.status === 'finished').length, mvp_agent_last: String(list[list.length - 1]!.status ?? ''), mvp_agent_minutes: sum('minutes') });
    if (list.some((p) => typeof p.cost_usd === 'number')) rec.mvp_agent_cost_usd = sum('cost_usd');
  }

  const final = last('m_final');
  rec.finished = typeof user.finalAt === 'number' || !!final;
  if (final && typeof final.forced === 'boolean') rec.mvp_final_forced = final.forced;

  // where they came from (?ref=... in the link) and the kind of screen, as the pilot recorded them: from the first visit (first touch)
  const visit = ev.find((e) => e.type === 'visit');
  if (visit) { if (typeof visit.props.ref === 'string') rec.ref = visit.props.ref; if (typeof visit.props.device === 'string') rec.device = visit.props.device; }
  if (reads.length && typeof reads[reads.length - 1]!.props.files === 'number') rec.t1_files = reads[reads.length - 1]!.props.files;

  // time per step, from the times of the account's own events (the pilot timed its tasks on the page):
  //   t1 = starting the upload (the guess, asked first) -> the first statement read (the ad and the AI reading included)
  //   t2 = the first read -> the results answered or skipped;  t3 = Cancel pressed -> the cancel questions answered or skipped
  //   minutes_total = account created -> final feedback answered
  const secs = (a?: number, b?: number) => (a != null && b != null && b >= a ? Math.round((b - a) / 1000) : '');
  const first = (type: string, from = -Infinity) => ev.find((e) => e.type === type && e.ts >= from)?.ts;
  const read1 = first('statement_read');
  rec.t1_seconds = secs(first('guess'), read1);
  rec.t2_seconds = read1 == null ? '' : secs(read1, first('m_results', read1));
  const cancel1 = first('m_cancel');
  const opened = cancel1 == null ? undefined : [...ev].reverse().find((e) => e.type === 'cancel_confirm_opened' && e.ts <= cancel1)?.ts;
  rec.t3_seconds = secs(opened, cancel1);
  const finalTs = typeof user.finalAt === 'number' ? user.finalAt : ev.find((e) => e.type === 'm_final' && e.props.skipped !== true)?.ts;
  if (finalTs != null && finalTs >= user.createdAt) rec.minutes_total = Math.round((finalTs - user.createdAt) / 6000) / 10;

  // the e-mail (accounts that signed up under the text that says so, and made-up /testing accounts), and whether it may be used: the sign-up box (user.contactOk) or follow-up /
  // launch in the final feedback (latest answer)
  // accounts of the account-less test (Dec 2026) gave their address at the end of the questions (contactEmail): kept, whatever the box next to it said
  if (user.contactEmail) rec.email = user.contactEmail;
  else if (user.emailInSheet === true || rec.ref === 'testing') rec.email = user.email;
  rec.mvp_contact_ok = user.contactOk === true || final?.followup_ok === true || final?.launch_ok === true;

  rec.mvp_skipped = MOMENT_TYPE.filter(([, type]) => ev.some((e) => e.type === type && e.props.skipped === true) && !last(type)).map(([id]) => id).join(', ');
  return cleanRecord(rec);
}

/** The full write: the row plus the server time (the pilot's rows carry it too). */
export const sheetRecord = (user: UserDoc, events: readonly EventDoc[], now: Date, subs: readonly SubRow[] = []) => ({ ...mvpRow(user, events, subs), updated_at: now.toISOString() });

/** At most this many sheet writes per account a minute (one per answer is a few a minute); more are left to the next write or the sync script. */
const PER_MINUTE = 20;
const recent = new Map<string, number[]>();
/** Per account on this server instance: the write in flight, and whether another answer came in meanwhile (then it runs once more, from fresh events). */
const inflight = new Map<string, { again: boolean; done: Promise<boolean> }>();

async function writeOnce(sheet: StudyStore, store: Store, uid: string, now: () => number, log: (m: string) => void): Promise<boolean> {
  const t = now(), list = (recent.get(uid) ?? []).filter((x) => t - x < 60_000);
  if (list.length >= PER_MINUTE) { recent.set(uid, list); log('sheet copy skipped: too many writes for one account this minute'); return false; }
  list.push(t); recent.set(uid, list);
  try {
    const user = await store.getUser(uid);
    if (!user) return false;
    await sheet.upsert(sheetId(uid), sheetRecord(user, await store.userEvents(uid), new Date(t), await store.getSubs(uid)));
    return true;
  } catch (e) {
    log('sheet copy failed: ' + String((e as Error)?.message ?? e).slice(0, 200));   // no answers or ids in the log
    return false;
  }
}

/** Tests only: forget the per-account limits and writes in flight. */
export const resetSheetCopy = () => { recent.clear(); inflight.clear(); };

/**
 * Writes this account's row. Never throws: the answer is already in Firestore, and a lost copy is repaired by the next write or the sync script.
 * Writes for one account never overlap on an instance (so an older snapshot cannot land after a newer one there); a burst becomes at most two writes.
 */
export function mirrorToSheet(sheet: StudyStore | null | undefined, store: Store, uid: string, now: () => number = Date.now, log: (m: string) => void = (m) => console.error(m)): Promise<boolean> {
  if (!sheet) return Promise.resolve(false);
  const cur = inflight.get(uid);
  if (cur) { cur.again = true; return cur.done; }
  const entry = { again: false, done: Promise.resolve(false) };
  entry.done = (async () => {
    let ok = false;
    try { do { entry.again = false; ok = await writeOnce(sheet, store, uid, now, log); } while (entry.again); }
    finally { inflight.delete(uid); }
    return ok;
  })();
  inflight.set(uid, entry);
  return entry.done;
}
