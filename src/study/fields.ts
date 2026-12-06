/**
 * Every column the pilot study and the questionnaire may store, in sheet order. Anything else a browser sends is dropped.
 * No statement content is ever a field: only counts, choices, timings and the names of subscriptions found.
 */
import questions from '../../public/study-questions.json' with { type: 'json' };

export type Kind = 'str' | 'num' | 'bool';
export interface Field { key: string; kind: Kind; max?: number; note: string }

const f = (key: string, kind: Kind, note: string, max?: number): Field => ({ key, kind, note, ...(max ? { max } : {}) });

/** Session and test behaviour. */
const PILOT: Field[] = [
  f('source', 'str', 'pilot = 10-minute test + questions; survey = questions only; mvp = an account in the product (its answers to the questions asked inside the product)', 10),
  f('ref', 'str', 'where the link came from (?ref=… in the link, e.g. dp for design partners; product: the first visit of the account)', 20),
  f('variant', 'str', 'privacy screen shown: review (what was removed + the exact redacted statement on request) or summary (what was removed only); random 50/50', 10),
  f('started_at', 'str', 'browser time the session started (ISO)', 30),
  f('last_step', 'str', 'furthest step reached', 20),
  f('finished', 'bool', 'reached the thank-you page'),
  f('back_count', 'num', 'how often they went back a page (Back button or the browser\'s back)'),
  f('minutes_total', 'num', 'minutes from start to finish (product: account created -> final feedback answered)'),
  f('device', 'str', 'mobile or desktop (screen up to 700px wide = mobile; product: the first visit)', 10),
  f('tried_before', 'str', 'survey only: had they used Subzero before answering', 20),
  // warm-up
  f('comfort_pre', 'num', '1-5 before seeing Subzero: how comfortable uploading a bank statement to a new app (product: sign-up questions)'),
  // task 1: add your statement
  f('t1_choice', 'str', 'own = their real statement, sample = the sample statement (product: own once any own statement was read)', 10),
  f('t1_sample_reason', 'str', 'why the sample (privacy, no_file, effort, format, other) (product: asked when the sample is first picked)', 20),
  f('t1_bank', 'str', 'which bank the statement came from (product: results questions)', 20),
  f('t1_kind', 'str', 'csv, pdf, scan (PDF read with OCR), image (photo, OCR), text; several joined with +', 10),
  f('t1_files', 'num', 'number of files (product: of the last statement read)'),
  f('t1_read_ok', 'bool', 'the file(s) could be read and redacted'),
  f('t1_error', 'str', 'error shown when it could not (no file names)', 160),
  f('t1_attempts', 'num', 'files tried before one was read (product: every statement read tried, failed or not)'),
  f('t1_ms', 'num', 'time reading and redacting took (incl. OCR), milliseconds'),
  f('t1_rows_read', 'num', 'rows in the statement'),
  f('t1_rows_sent', 'num', 'rows that would leave the device (the whole redacted statement since the redactor; before: regular payments only)'),
  f('t1_series', 'num', 'regular payments found by the rules on the device'),
  f('t1_unticked', 'num', 'regular payments the participant unticked (older version of the privacy screen only)'),
  f('t1_redacted', 'str', 'what the redactor replaced, counts per kind (e.g. name 3, iban 2): never the values', 120),
  f('t1_holder_auto', 'bool', 'the redactor found the holder name by itself (label or address), not only from the typed name (product: opt-in way, last privacy screen)'),
  f('t1_name_in_text', 'bool', 'the name the participant typed appears in the statement (the name itself is never stored)'),
  f('t1_ocr', 'bool', 'read with text recognition (scan or photo)'),
  f('t1_opened_rows', 'bool', 'opened "show exactly what will be sent"'),
  f('t1_privacy', 'str', 'continued or stopped on the privacy screen', 10),
  f('t1_seconds', 'num', 'seconds on task 1 (product: upload started -> first statement read, the ad and the AI reading included)'),
  f('trust_device', 'num', '1-5 after the privacy screen: own statement = my private details stayed on my device; sample = I would trust it with my own statement (split them by t1_choice); product: l_priv_trust of the privacy questions, asked only when personal details are removed on the device'),
  f('comfort_post', 'num', '1-5 after the privacy screen: comfortable using my real statement with Subzero (product: results questions, after the list)'),
  // task 2: check the list
  f('t2_engine', 'str', 'who named the subscriptions: ai or local (rules in the browser)', 10),
  f('t2_found', 'num', 'subscriptions Subzero listed'),
  f('t2_correct', 'num', 'marked "yes, I pay this"'),
  f('t2_not_sub', 'num', 'marked "not a subscription"'),
  f('t2_wrong_price', 'num', 'marked "price or rhythm is wrong"'),
  f('t2_missed', 'num', 'subscriptions in the statement that Subzero missed'),
  f('t2_missed_names', 'str', 'names of the missed ones, as typed', 200),
  f('subs_found', 'str', 'what Subzero listed: name price/cycle [✓ correct | ✗ not a subscription | ~ wrong price]', 600),
  f('t2_seconds', 'num', 'seconds on task 2 (product: first statement read -> results questions answered or skipped)'),
  f('t2_seq', 'num', '1-7 single ease question for task 2 (product: getting the list, results questions)'),
  // task 3: cancel one
  f('t3_service', 'str', 'which subscription they chose to cancel', 60),
  f('t3_agent_first', 'bool', 'the "cancel it for me" card was shown on the left (random 50/50)'),
  f('t3_method', 'str', 'agent (Subzero does it, asks before the last click) or checklist (link + steps)', 10),
  f('t3_approved', 'str', 'agent only: yes/no at the final-click question', 5),
  f('t3_completed', 'bool', 'reached the end of the cancellation (simulated)'),
  f('t3_seconds', 'num', 'seconds on task 3 (product: Cancel pressed -> cancel questions answered or skipped)'),
  f('t3_seq', 'num', '1-7 single ease question for task 3 (product: cancelling, cancel questions)'),
];

interface Q { id: string; type: string; max?: number; text?: string }
const questionText = (id: string) => (questions as { sections: { questions: Q[] }[] }).sections.flatMap((x) => x.questions).find((q) => q.id === id)?.text ?? id;
const QUESTIONS: Field[] = (questions as { sections: { questions: Q[] }[] }).sections.flatMap((s) => s.questions).map((q) =>
  q.type === 'likert' || q.type === 'nps' || q.type === 'number' ? f(q.id, 'num', 'questionnaire')
    : q.type === 'check' ? f(q.id, 'bool', 'questionnaire')
      : f(q.id, 'str', 'questionnaire', q.type === 'text' ? (q.max ?? 200) : q.type === 'email' ? 120 : 200));

/**
 * Only on rows from the product (source = mvp, one row per account, written by the server from the account's events: src/experiment/sheet-row.ts).
 * The product also fills the pilot's own columns wherever the meaning is the same (one column per question for both): variant, started_at, finished,
 * t1_* of the privacy review (t1_choice also from the latest statement read: own or the sample), t2_*, subs_found, t3_service/method/completed, every questionnaire id it asks, subs_count/subs_spend (from the guess,
 * in the same option ids) and cancel_time (from the habits card, same question and option ids).
 * Added after the questionnaire, so the sheet (which appends new columns at the end) keeps every older column where it was.
 */
const MVP: Field[] = [
  f('mvp_price_chf', 'num', 'product: the monthly price this account was shown (price group: 2.90, 3.90 or 5.90)'),
  f('mvp_paid', 'bool', 'product: paid to remove the ads (Stripe test checkout completed)'),
  f('mvp_decision', 'str', 'product: what happened at the ad-free offer: paid (confirmed by Stripe), paid_pending (back from checkout, not yet confirmed), checkout_cancelled, checkout_unavailable (the checkout did not open) or ad_continue', 20),
  f('mvp_reads', 'num', 'product: statements read'),
  f('mvp_anon_mode', 'str', 'product: way of the last read: raw (file sent as it is) or clean (personal details removed on the device first)', 10),
  f('mvp_guess_count', 'num', 'product: subscriptions they thought they pay, asked before the statement is read'),
  f('mvp_guess_chf', 'num', 'product: what they thought they pay a month in CHF, asked before the statement is read'),
  f('mvp_found_count', 'num', 'product: subscriptions Subzero found in the read after the guess'),
  f('mvp_found_chf', 'num', 'product: what those cost a month in CHF'),
  f('mvp_unused_count', 'num', 'product habits card: subscriptions ticked as rarely used'),
  f('mvp_unused_chf', 'num', 'product habits card: what those cost a month in CHF'),
  f('mvp_surprise', 'str', 'product habits card: last surprise charge, one they did not expect or no longer wanted (never, month, quarter, year, older); since Dec 2026 also copied to unwanted_charge (same options)', 10),
  f('mvp_surprise_chf', 'num', 'product habits card: amount of that charge in CHF'),
  f('mvp_cancel_outcome', 'str', 'product: cancelled or not_cancelled, for the cancellation asked about', 20),
  f('mvp_final_forced', 'bool', 'product: the final feedback was answered when it had become mandatory'),
  f('mvp_skipped', 'str', 'product: question moments skipped and never answered later (signup, guess, privacy, results, habits, cancel, sample, price, final)', 80),
  // Dec 2026: the product is the study (the pilot is no longer developed). Own or sample for every read, the pricing funnel, and what reading and
  // cancelling cost. The pilot's own questions the product now asks fill the pilot's columns (comfort_pre/post, trust_device, t1_bank, t1_sample_reason,
  // t2_seq, t3_seq, unwanted_charge); t1_choice comes from every read, not only the opt-in privacy screen.
  f('mvp_own_reads', 'num', 'product: reads of the user\'s own statement (from Dec 2026; t1_choice = own as soon as one)'),
  f('mvp_sample_reads', 'num', 'product: reads of the built-in sample statement ("Use a sample statement"), not their own (from Dec 2026; marked by x-sample or x-statement)'),
  f('mvp_read_seconds', 'num', 'product: seconds the last statement read took'),
  f('mvp_ai_cost_usd', 'num', 'product: what the AI model cost for all statement reads of this account, US$ (from Dec 2026)'),
  f('mvp_contact_ok', 'bool', 'product: agreed to be contacted (the box "you may email me": at the end of the questions since Dec 2026, at sign-up before; or a follow-up chat / launch news in the final feedback). The email column: the address typed at the end of the questions (since Dec 2026, no accounts); before, accounts made with the sign-up text that said so, and /testing rows. Only people with this TRUE may be e-mailed'),
  f('mvp_read_errors', 'num', 'product: statement reads that failed (from Dec 2026; the last error is in t1_error, the tries in t1_attempts)'),
  f('mvp_ads_started', 'num', 'product pricing: ads that started playing'),
  f('mvp_ads_finished', 'num', 'product pricing: ads watched to the end'),
  f('mvp_offers_shown', 'num', 'product pricing: times the remove-ads offer was shown (price = mvp_price_chf)'),
  f('mvp_offer_clicks', 'num', 'product pricing: times the offer was clicked'),
  f('mvp_checkouts_started', 'num', 'product pricing: Stripe test checkouts opened (paid one = mvp_paid)'),
  f('mvp_checkouts_cancelled', 'num', 'product pricing: checkouts left without paying'),
  f('mvp_agent_runs', 'num', 'product: "Cancel it for me" agent runs that ended (from Dec 2026)'),
  f('mvp_agent_finished', 'num', 'product: agent runs that went through to the end (status finished)'),
  f('mvp_agent_last', 'str', 'product: how the last agent run ended: finished, declined (said no to a click), stopped or failed', 12),
  f('mvp_agent_minutes', 'num', 'product: minutes of all agent runs together'),
  f('mvp_agent_cost_usd', 'num', 'product: what the AI model cost for all agent runs, US$'),
  f('mvp_subs', 'str', 'product: the saved subscription list as it is now (from Dec 2026): name price currency/cycle (statement | sample | added by hand, cancelled, still charged); every read and every row added by hand, not only the first read (subs_found)', 2000),
  f('mvp_subs_count', 'num', 'product: rows on the saved list now'),
  f('mvp_subs_manual', 'num', 'product: rows on the saved list that were added by hand'),
  f('mvp_reviews', 'str', 'product: every privacy screen (personal details removed on the device first) in order: own or sample, file kind, rows, what was removed, continued or stopped (from Dec 2026; the t1_ columns describe the screen the privacy questions were answered on)', 1000),
  f('mvp_reviews_own', 'num', 'product: privacy screens of own statements (not the sample)'),
];

export const FIELDS: Field[] = [...PILOT, ...QUESTIONS, ...MVP];
/** Sheet columns: id and server time first. */
export const COLUMNS = ['id', 'updated_at', ...FIELDS.map((x) => x.key)];
export const COLUMN_NOTES = ['participant (random, made in the browser)', 'server time of the last save', ...FIELDS.map((x) => (x.note === 'questionnaire' ? 'questionnaire: ' + questionText(x.key) : x.note))];
const BY_KEY = new Map(FIELDS.map((x) => [x.key, x]));

/** A string a spreadsheet would run as a formula (=, +, -, @) gets a leading apostrophe. */
const safe = (s: string) => (/^[=+\-@\t\r]/.test(s) ? "'" + s : s);

/**
 * Browser record -> only known fields, right types, short strings. Unknown keys and bad values are dropped silently.
 * null or '' for a known field means "clear it" (an answer taken back, or a choice changed after going back): it becomes ''.
 */
export function cleanRecord(raw: unknown): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const fd = BY_KEY.get(k);
    if (!fd) continue;
    if (v == null || v === '') { out[k] = ''; continue; }
    if (fd.kind === 'num') { const n = typeof v === 'number' ? v : Number(v); if (Number.isFinite(n) && Math.abs(n) < 1e9) out[k] = Math.round(n * 100) / 100; }
    else if (fd.kind === 'bool') { if (typeof v === 'boolean') out[k] = v; }
    else if (typeof v === 'string' || Array.isArray(v)) {
      const s = (Array.isArray(v) ? v.filter((x) => typeof x === 'string').join(', ') : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, fd.max ?? 200);
      if (k === 'email' && s && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) continue;
      if (s) out[k] = safe(s);
    }
  }
  return out;
}
