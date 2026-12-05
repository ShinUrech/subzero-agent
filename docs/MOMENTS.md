# Feedback moments: the contract

Test users test the full product and answer the pilot questions at the right moments. Every question is optional, every moment has a Skip, and a moment that was answered or skipped is remembered per account and never comes back. Wording, options and ids come from `public/study-questions.json` (reuse the ids; the likert scale is `likert` there). All answers go to Firebase through the normal event system (`POST /api/event`); when the sheet variables are set, the server also copies each account's answers to one row of the pilot's Google Sheet (`src/experiment/sheet-row.ts`, `docs/STUDY.md`). The page never talks to the sheet. Nothing from a bank statement is sent by the moments themselves (the statement goes to our server only through the upload, see "Upload paths" below): only choices, numbers, subscription names, prices and cycles.

Since Dec 2026 the product is the study (the pilot `/pilot` is no longer developed), so the pilot's questions the product did not ask are asked at their moment: `comfort_pre` and `unwanted_charge` at sign-up, `seq_list`, `comfort_post` and `statement_bank` in the results moment, `seq_cancel` in the cancel moment, and `sample_reason` in the new `sample` moment. Their wording is in `public/study-questions.json` under `product.questions` (not shown in `/survey`); the sheet copy puts them in the pilot's columns (`t2_seq`, `t3_seq`, `t1_bank`, `t1_sample_reason`; event keys may not hold a digit). The pilot's `trust_device` is the privacy moment's `l_priv_trust` (same question; the sheet fills both).

Still not asked, on purpose: `subs_count`, `subs_spend` (the guess asks them as numbers; the sheet turns them into the pilot's options), `cancel_time` (the habits card asks it), `l_accurate` (marking each subscription measures it directly), `email` (the account has one; `followup_ok` is the permission to contact).

## The pieces
| What | Where | Who may edit |
|---|---|---|
| Client kit `SZMoments` (renderer, queue, remembering) | `public/moments.js`, `public/moments.css` | foundation / integration only |
| One file per moment | `public/moments/<id>.js` and `<id>.css` | that moment's owner |
| Hooks (calls to `SZMoments.run/mount`, host elements) | `public/app.js`, `public/privacy.js`, `public/index.html`, `public/preview.html` | foundation / integration only |
| Preview mock of the session and events | `public/preview.js` | foundation / integration only |
| Event allow-list, `cleanProps`, session fields | `src/experiment/handlers.ts`, `moments.ts` | foundation / integration only |
| Final survey date logic | `src/experiment/final-survey.ts` | final owner (pure functions, tested in `tests/moments.test.ts`) |
| Dashboard summaries | `momentsSummary` in `src/experiment/handlers.ts` (returned as `moments` by `GET /api/results`), `public/results.js`, `public/results.html` | dashboard owner |
| Test helper | `tests/helpers/moments.ts` | foundation / integration only |

A moment owner adds tests in new files `tests/moment-<id>-ui.test.ts` (browser) or `-server.test.ts` (they are picked up automatically). Keep CSP in mind: no inline scripts. Vanilla JS/CSS only.

## Using the kit (`SZMoments`)
A moment file registers itself. The generic path needs only the question ids:
```js
// public/moments/cancel.js
SZMoments.register('cancel', {
  event: 'm_cancel',                              // the event type that is sent (must be in the allow-list)
  title: 'About cancelling', intro: 'Four quick questions.',
  questions: ['l_cancel_important', 'l_agent_trust', 'cancel_pref', 'cancel_worry'],   // ids from study-questions.json
  extra: (ctx) => ({ service: ctx.service, via: ctx.via, outcome: ctx.outcome }),      // more props, from what the hook passes
  // optional: send / skip / thanks / note (texts), wide, recordSkip: false, remember: false
});
```
- The hook in the app calls `SZMoments.run('cancel', ctx)` (a dialog) or `SZMoments.mount('privacy', host, ctx)` (an inline strip in an element). Both return a Promise that **always settles** with `{ status, props? }`: `answered`, `skipped`, `done` (asked before), `unavailable` (nothing registered, no questions, questions failed to load, the moment threw) or `dismissed` (inline only: the host left the page without an answer; nothing recorded). A stub with `questions: []` answers `unavailable`.
- Dialogs are queued: one at a time, in the order they were requested. A click outside does not close one, Escape is a Skip.
- Question types rendered: `likert` (1..5, value is a number), `nps` (0..10), `single` (value is the option id), `multi` (option ids joined by `", "`; `max` is honoured; an option `none`/`nothing` is exclusive), `number` (`min`/`max`, `unit`), `text` (`max` characters), `check` (`true` or absent). Unanswered questions are absent from the props. Sending with nothing answered is a skip.
- Skip sends `{ skipped: true, ...extra }` and remembers the moment, unless the def says `recordSkip: false` (the final feedback).
- Custom moments (`run(ctx, host)` instead of `questions`) return `{ status, props }` themselves and must send their own events with `SZMoments.send(type, props)`; use `SZMoments.dialog(node, { wide, onEsc })` to show a dialog (it locks the app dialog and returns a `close()`), `SZMoments.ask(id, def, ctx, host)` to reuse the generic form, `SZMoments.field(q, answers, likert, onBad)` for single widgets, `SZMoments.h` to build DOM, `SZMoments.api(path, method, body)` for the app's API client. The app remembers `answered` and (unless `recordSkip: false`) `skipped` results of a custom run too.
- `ctx` given to a moment is what the hook passes plus `id`, `me` (`{ email, arm, priceChf, adFree, variant, ... }`), `variant` (`'review' | 'summary'`) and `session` (the last session answer). `ctx.force` asks again even if done. `ctx.forced` (used by the final gate) removes Skip and Escape and adds a Log out button that calls `ctx.logout()`.
- Moments that draw into the page itself (a card, a link) subscribe with `SZMoments.onRender(ctx => ...)`; the app calls it after every render with `{ stage, subs, me, currency, money, monthly }` (`stage` is `'list'` while the results list is shown).
- `SZMoments.isDone(id)`, `markDone(id)`, `variant()`, `finalRequired()`, `ready(id)` exist for the rare case they are needed.

### Remembering
Server side first. `POST /api/session` returns `done: [moment ids]`, derived from the account's own events (an event of one of the types in `MOMENT_EVENTS`, see below; a skip counts), so it survives devices and browsers. The kit also keeps a local mirror in `localStorage` under `sz-<moment>-<email>` (`1`), which covers a send that failed and is how it worked before the merge for `guess` and `habits`. A moment that was only dismissed is not remembered. The final feedback is done only when answered (`finalAt` set, or an `m_final` event without `skipped`).

| Moment id | Done when the account has an event of type |
|---|---|
| `signup` | `m_signup` |
| `guess` | `guess` |
| `privacy` | `m_privacy` |
| `results` | `m_results` |
| `habits` (the card inside the results moment) | `habits` |
| `cancel` | `m_cancel` |
| `sample` | `m_sample` |
| `price` | `m_price` or the older `survey` |
| `final` | `m_final` without `skipped: true`, or `finalAt` on the user |

The same table lives in `src/experiment/moments.ts` (`MOMENT_EVENTS`) and in `public/moments.js` (`DONE_EVENT`); `tests/moments.test.ts` fails if they differ. Changing which events finish a moment means changing both (integration step).

## What the server accepts (`cleanProps`, `POST /api/event`)
An event is `{ type, props }`; the request body is at most 4000 characters. The type must be in the allow-list. Props: at most **12**, keys match `^[a-z_]{1,32}$` (letters and underscores only, so no digits in key names), values are string, finite number, boolean or null (nothing nested; a nested value or a bad key rejects the whole event with 400).
- Strings are clipped to **80** characters, except **280** for the free-text keys `comment`, `open_one_thing`, `open_worry`, `missed`, and **200** for the lists `banks`, `tracking`, `ad_format`, `premium_features`, `cancel_worry` (option ids joined by `", "`) and `redacted` (the privacy review's counts per kind, such as `"name 2, iban 1"`).
- Free text (`comment`, `open_one_thing`, `open_worry`, `missed`): anything that looks like an e-mail address, an IBAN or a number of 7 or more digits is replaced by `[removed]` before it is stored (a safety net; the text boxes also ask people not to write personal data).
- Numbers: keys ending `_count` only as whole numbers 0 to 200 (checked first, so `price_wrong_count` is a count); keys ending `_chf` or starting `price_` are kept only from 0 to 1000; keys starting `l_` or `comfort_` only as whole numbers 1 to 5; keys starting `seq_` (Single Ease Question) only as whole numbers 1 to 7; `nps` only as a whole number 0 to 10. A value outside the rule is **dropped** (the event is still stored without it), not clamped. Other numbers pass as they are.
- The server stores `{ uid, arm, type, ts, props }`: the uid and the price group come from the login token, never from the props. `arm` is the price group (`p290|p390|p590`); the privacy screen is `variant` on the user (`review|summary`), returned by the session and sent by the privacy and final moments as a prop where documented.
- New event types: `m_signup`, `m_privacy`, `m_results`, `sub_verdict`, `m_cancel`, `m_price`, `m_final`. Old ones stay: `guess`, `guess_result`, `habits`, `survey`, `privacy_review`, ...
- `m_final` (without `skipped: true`) also calls `store.setFinal(uid, now)` once for the signed-in account (not again if `finalAt` is already set).

## The session answer (`POST /api/session`)
`{ email, arm, priceChf, adFree, variant, done, finalAt, finalRequired, finalForceFrom }`
- `variant`: `'review'` or `'summary'`, assigned once per account at sign-up (balanced, independent of the price group). Accounts from before it existed get a stable one from their id (not stored).
- `done`: moment ids, see above. `finalAt`: ms since 1970 or `null`.
- `finalRequired`: the final feedback is mandatory now: the env var `FINAL_SURVEY_FORCE_FROM` is a valid date that has passed, and the account has not answered. Date-only means the start of that day in Europe/Zurich; a date-time without offset is Zurich time too; with `Z` or `+hh:mm` it is exact; unset, empty or invalid means never. `finalForceFrom`: the instant in ms, or `null`. (`src/experiment/final-survey.ts`: `parseForceFrom`, `isFinalRequired`, default export `finalSurveyConfig(env)`.)

## Hooks and moments

### 1. `signup`
- Hook: `startSession()` in `app.js`, right after the account exists (every login; instant when done): `SZMoments.run('signup')`. Dialog (`#modal`). Queued first, before the final gate.
- Questions: `occupation`, `age`, `country`, `banks`, `tracking`, `unwanted_charge`, `comfort_pre` (scale 1..5, before anything of Subzero is seen; `comfort_post` in the results moment is its pair). Three steps.
- Event `m_signup`: `{ occupation?: option id, age?: option id, country?: option id, banks?: "id, id", tracking?: "id, id", unwanted_charge?: option id, comfort_pre?: 1..5 }` or `{ skipped: true }`.
- Remembered: any `m_signup` event. Owned: `public/moments/signup.js`, `signup.css`, `tests/moment-signup-ui.test.ts`.

### 2. `guess` (implemented, moved from app.js)
- Hook: `askGuess(next)` in `app.js` before the file chooser opens (click or Enter on the drop zone), before dropped files are taken, before the sample statement, and before "Read my statement" (no-op when done): `SZMoments.run('guess')`. Dialog.
- Question text unchanged: how many subscriptions do you think you pay for, and per month in total.
- Event `guess`: `{ guess_count?: 0..200, guess_chf?: 0..1000 }` or `{ skipped: true }`. After the statement is read, if a guess was given, `app.js` sends `guess_result`: `{ found_count, found_chf }` (unchanged; the dashboard compares both).
- Remembered: any `guess` event. Owned: `public/moments/guess.js`, `guess.css`, `tests/moment-guess-ui.test.ts`. The primary button now says "Continue" (the results do not follow at once).

### Upload paths: `anon_mode` (`raw` | `clean`)
- By default a statement is sent as it is (`raw`): the file (a PDF as rows of text) goes to `POST /api/audit` as `{ csvs }` and the server cuts it down (`src/audit.ts`: only date, scrubbed description and amount of repeating payments reach the AI model). Only if the user ticks "Remove my personal details on my device first" (`#f-anon`, beta, unticked by default) does the page take the `clean` way, which works like the pilot's redactor (`docs/REDACTOR.md`, since Dec 2026; before, it sent the older anonymizer's list of regular payments):
  - the name field `#f-name` (label "Your name, as on the account", shown only while the box is ticked) is required for a real file, not for the sample statement; joint names are read as `/pilot` reads them. Without it the upload error area says "Type your name first (it is removed on this device)." and nothing is read or sent. The name stays in memory only: never sent, tracked, stored or logged; cleared once a read used it, when the box is unticked and on logout;
  - the statement is read on the device (`SZPrivacy.checkAny`, `readStatements` / `readSample`, `public/redact-io.js`): CSV/TXT, text PDF, scanned PDF and photos through text recognition (the OCR files in `public/vendor/tesseract` load only on this way). The holder's identifiers are replaced by tags such as `[NAME]`;
  - the privacy review screen (3 below) shows what was removed; on continue the redacted statement goes to `POST /api/audit` as `{ "statement": "<redacted text>" }` (one string, several files joined as `=== statement i of n ===` blocks, at most 150,000 characters; no `csvs` or `spending` with it), with `x-anon-mode: clean`. The server (`src/hosted/redacted.ts`) redacts it once more and the AI model reads it whole (no "which sign is money out?" question on this way). The answer has the same shape as the raw way's: `{ currency, subs, stats: { seconds, files } }`, errors `{ error }`. In `/preview` the mock in `public/preview.js` answers the same body with simple rules instead of a model.
- Own statement or sample: the page sends `x-statement: own|sample` on `/api/audit` (since Dec 2026), recorded as `statement` on `statement_read`, so the sheet knows `t1_choice` on both ways (before, only the opt-in privacy screen said it). The server also records the model's cost of the read (`cost_usd`, from an internal header of the reader that never reaches the page) and, for a read that fails, a `statement_failed` event `{ status, error (the message the user saw, 80), anon_mode?, statement? }` (not for the "which sign is money out?" question). A cancel-agent run that ends adds `agent_run` `{ run (its random id), status: finished|declined|stopped|failed, service, turns_count, minutes, cost_usd? }`. These three are written by the server only (not in the `/api/event` allow-list). The page also sends `visit` `{ ref, device }` once per account in a browser, when the session starts: `ref` is the link's `?ref=` (the pilot's rule: a-z 0-9 - _, at most 20 characters, else `direct`; kept for the tab, so a later sign-up on the same tab still has it), `device` is `mobile` up to 700px wide, else `desktop`. The sheet takes the account's first visit (columns `ref`, `device`). Time per step is not sent: the sheet copy computes `t1_seconds` (the guess -> the first statement read), `t2_seconds` (that read -> the results answer), `t3_seconds` (Cancel pressed -> the cancel answer) and `minutes_total` (account created -> final feedback) from the events' own times.
- The page sends the way as the request header `x-anon-mode: raw|clean` on `/api/audit`; the server records it as `anon_mode` on the `statement_read` event (anything else is not recorded). Events of the clean path carry `anon_mode: 'clean'`: `privacy_review`, `m_privacy`. `m_results` carries the way of the read it is about (`anon_mode: 'raw'|'clean'`, answered only). A `statement_read` or `m_results` without `anon_mode` is from before the choice existed, when every statement was cleaned: the summaries count it as `clean`.
- The `privacy` moment (3 below) exists ONLY on the clean path: there is no review screen on the raw path, so no privacy question is asked there and no replacement question exists. `anon_mode: 'clean'` now means the redacted statement (whole); `clean` reads from before Dec 2026 sent the anonymizer's list of regular payments, so compare `clean` results across that date with care.

### 3. `privacy`
- Hook: `SZPrivacy.redactedPanel(st, { product: true, variant, sample, typed, onExpand, feedback(host) })` in `privacy.js` (the redactor's screen; `.pv` with `data-variant="review|summary"`) creates `<div id="pv-feedback" class="pv-feedback mm-host" data-moment="privacy">` at the end of the review screen in both variants; `app.js` (`readRedacted`) passes `feedback: (host) => SZMoments.mount('privacy', host, { variant, sample })`. The strip is part of the screen, not an extra step. `variant` is the account's privacy screen (`me.variant`, default `review`). Both screens show the same summary: rows read, file kinds, text recognition if used, a warning when the typed name is not in the text, what was removed on the device (per kind, with up to four of the removed values on screen only, never stored) and what is shared; `review` adds "Show exactly what will be sent" (the whole redacted text, tags highlighted), `summary` has nothing more. Buttons: continue (same text as before) and "Stop, send nothing". (Until Dec 2026 the screen was `SZPrivacy.panel`: `review` = summary + tick list + exact rows, `summary` = summary only.)
- Questions: `l_priv_understand`, `l_priv_trust`, `l_priv_see` (likert 1..5).
- Event `m_privacy`: `{ l_priv_understand?: 1..5, l_priv_trust?: 1..5, l_priv_see?: 1..5, variant: 'review'|'summary', anon_mode: 'clean' }` or `{ skipped: true, variant, anon_mode: 'clean' }` (use `extra: (ctx) => ({ variant: ctx.variant, anon_mode: 'clean' })`). The `privacy_review` event carries `variant` too, so its rows can be split by screen without a join; it is in the `/api/event` allow-list (it was missing before the merge, so those events were silently refused). On continue: `{ anon_mode: 'clean', variant, rows_read, rows_sent, kind, sample, opened_rows, redacted, ocr, name_in_text, holder_auto }` (11 props): `rows_sent` = `rows_read` (the whole redacted statement leaves), `kind` = `csv|text|pdf|scan|image` joined by `+`, `opened_rows` = "Show exactly what will be sent" was opened, `redacted` = `SZPrivacy.countsLine(counts)` such as `"name 2, iban 1"` (counts per kind only, never a value; empty when nothing was removed), `ocr` = read with text recognition, `name_in_text` = the typed name occurs in the statement (the name itself is never in any event), `holder_auto` = the redactor found the holder's name by itself (a label or the address block), not only from the typed name (sheet `t1_holder_auto`, since Dec 2026). On stop: `{ anon_mode: 'clean', stopped: true, sample, variant }`. Events from before Dec 2026 carry `series` and `unticked` (the anonymizer's tick list) instead of `redacted`, `ocr` and `name_in_text`. Sheet copy (`src/experiment/sheet-row.ts`): `t1_rows_read`, `t1_rows_sent`, `t1_kind`, `t1_opened_rows`, `t1_redacted`, `t1_ocr`, `t1_name_in_text` (and `t1_series`, `t1_unticked` for the older events), `t1_privacy` = continued|stopped, `t1_choice` = own|sample, from the latest `privacy_review`.
- Remembered: any `m_privacy` event. Leaving the screen without answering records nothing (`dismissed`), so the strip appears again on the next review. Owned: `public/moments/privacy.js`, `privacy.css`, `tests/moment-privacy-ui.test.ts`.

### 4. `results` (and the habits card)
- Hook: end of `readStatement()` in `app.js`, right after the AI results are rendered (and the `guess_result` is sent): `SZMoments.run('results', { subs, stage, me, currency, money, monthly, found, host, refresh })`. `subs` is the live array of the account's subscriptions (`{ name, amount, cycle, lastCharge, cancelled, manual, ... }`), `found` the ones this read returned, `host` the element `#m-results` (a hidden `<section class="mm-host">` under the list, for an inline UI; a dialog works too), `refresh()` re-renders the list. Per-moment queue: results first, then (if the offer in the ad was passed by) price.
- Content: for each found subscription mark right / wrong / wrong price, name missed ones (pilot task 2), then `l_keep_list` (likert). The existing habits card stays and keeps its own flag.
- Event `m_results`: `{ found_count: 0..200, right_count, wrong_count, price_wrong_count, missed_count (all whole 0..200), missed?: "Name, Name" (at most 280 characters), l_keep_list?: 1..5, seq_list?: 1..7, comfort_post?: 1..5, statement_bank?: option id, anon_mode?: 'raw'|'clean' }` or `{ skipped: true }`. The last step asks `seq_list` (how easy getting the list was), `comfort_post` and `statement_bank` (which bank).
- Event `sub_verdict` (one per found subscription the user marked, sent BEFORE `m_results` so the server's copy to the study sheet on `m_results` has every mark): `{ service: name (80), verdict: 'right'|'wrong'|'wrong_price', amount_chf?: 0..1000 }`.
- Habits (done, moved to `results.js`, behaviour unchanged): the card in `#habits` is drawn by `SZMoments.onRender`; event `habits`: `{ unused_count, unused_chf, surprise?: never|month|quarter|year|older, surprise_chf?, cancel_time?: never|lt5m|lt30m|lt2h|gt2h|days }` or `{ skipped: true }`. "Not now" hides the card for the page session only.
- Remembered: `results` by `m_results`, `habits` by `habits`. Owned: `public/moments/results.js`, `results.css`, `tests/moment-results-ui.test.ts`.

### 5. `cancel`
- Hook: `afterCancel(sub, via, outcome)` in `app.js`, when the cancel step ends: checklist "I cancelled it" (`checklist`, `cancelled`) or "Not yet" (`checklist`, `not_cancelled`); agent finished and "Done" (`agent`, `cancelled`); agent stopped or declined, "OK" / "Close" (`agent`, `not_cancelled`): `SZMoments.run('cancel', { service, via, outcome })`. Dialog. Nothing is cancelled by Subzero: the text must never say it was.
- Questions: `l_cancel_important`, `l_agent_trust`, `cancel_pref`, `cancel_worry` (multi, max 2).
- Questions also: `seq_cancel` first (Single Ease Question 1..7 about the cancel step just done; sheet `t3_seq`).
- Event `m_cancel`: `{ seq_cancel?: 1..7, l_cancel_important?, l_agent_trust?: 1..5, cancel_pref?: auto|confirm|guide|self, cancel_worry?: "wrong, stuck" (wrong|password|stuck|offer|nothing), service: name (80), via: 'checklist'|'agent', outcome: 'cancelled'|'not_cancelled' }` or `{ skipped: true, service, via, outcome }`.
- Remembered: any `m_cancel` event. Owned: `public/moments/cancel.js`, `cancel.css`, `tests/moment-cancel-ui.test.ts`.

### 5b. `sample`
- Hook: the "Use a sample statement" link in `app.js`, after the guess: `askSample(next)` = `SZMoments.run('sample')`, then the sample is read whatever the answer. Dialog.
- Question: `sample_reason` (privacy | no_file | effort | format | other), the pilot's "why the sample?". Event `m_sample`: `{ sample_reason?: option id }` or `{ skipped: true }`; sheet `t1_sample_reason`.
- Remembered: any `m_sample` event (asked once per account). Owned: `public/moments/sample.js`.

### 6. `price`
- Hook: after the offer is decided, `SZMoments.run('price', { decision, paid })` in `app.js`: `decision: 'paid'` (back from a paid test checkout, `paid: true`), `'checkout_cancelled'` (left the checkout, `paid: false`), `'ad_continue'` (saw the offer in an ad and went on without it, `paid: false`; run after the results moment). Dialog.
- Questions, in this order: `plan_choice`, `ads_ok`, `ad_format`, `premium_features`, and **last** `price_bargain`, `price_too_much` (never before the decision, to avoid anchoring; nothing about price may show earlier in this moment). The `plan_choice` option `premium_290` must show the account's own price (`ctx.me.priceChf`, not always 2.90) in its label, with the option id unchanged.
- Event `m_price`: `{ plan_choice?: free_ads|premium_290|one_time|none, ads_ok?: 0|1|2|3p|never_ads (string), ad_format?: "video, banner" , premium_features?: "agent, no_ads" (max 3), price_bargain?: 0..1000, price_too_much?: 0..1000, decision: 'paid'|'checkout_cancelled'|'ad_continue', paid: boolean }` or `{ skipped: true, decision, paid }`. Value and checks: `price_bargain` should not exceed `price_too_much`.
- Implemented in `public/moments/price.js`. The old `survey` event (`bargain_chf`, `too_expensive_chf`) is gone from the page; accounts that answered it before the merge still count as done (`survey` is in the table above) and the dashboard no longer reads it for the price table.
- Asked once per account: whichever decision comes first wins. In practice most accounts pass the offer in the ad of their first statement, so the usual `decision` is `ad_continue`, asked right after the results moment; `paid` and `checkout_cancelled` are asked only for accounts that have not answered yet.
- Remembered: `m_price` or `survey`. Owned: `public/moments/price.js`, `price.css`, `tests/moment-price-ui.test.ts`, `tests/moment-price-server.test.ts`.

### 7. `final`
- Hooks in `app.js`: (a) an entry link "Final feedback" in `#acct` (shown while the moment is registered with questions and not done): `SZMoments.run('final', { early: true, logout })`; (b) the gate `checkGate()` in `render()`: while `SZMoments.finalRequired()` (session `finalRequired` and not answered), `SZMoments.run('final', { forced: true, logout })` opens a blocking dialog, no Skip, Escape does nothing, and Log out always works (`ctx.forced` in the generic form does exactly this; a custom run must do the same).
- Questions: `l_easy`, `l_understand`, `l_needs`, `l_again`, `pmf`, `nps`, `data_pref`, `open_one_thing`, `open_worry`, `followup_ok`, `launch_ok`.
- Event `m_final`: `{ l_easy?, l_understand?, l_needs?, l_again?: 1..5, pmf?: very|somewhat|not, nps?: 0..10, data_pref?: statement|bank_link|email|manual|none, open_one_thing?: text (280), open_worry?: text (280), followup_ok?: true, launch_ok?: true }`: 11 properties, one spare (for example `forced: boolean`). `recordSkip: false`: closing the entry early sends nothing and remembers nothing; a stray `{ skipped: true }` is stored but does not finish the moment and does not call `setFinal`. Answering sets `finalAt` on the user and removes the link and the gate.
- Date logic and its tests: `src/experiment/final-survey.ts` (the final owner extends it only if needed). Owned: `public/moments/final.js`, `final.css`, `tests/moment-final-ui.test.ts`, `tests/moment-final-server.test.ts`.

### 8. `dashboard`
- `GET /api/results` (admin) returns `moments: momentsSummary(users, events, forceFromMs)` (in `src/experiment/handlers.ts`, next to the older guess and habits summaries) with the keys `signup`, `privacy`, `results`, `cancel`, `price`, `final`, plus everything it returned before. Summaries are over events by type as in this document: latest answer per account where an account may answer twice, skipped events are not answers (`props.skipped === true`), the price group is `user.arm`, the privacy screen is the `variant` prop of the event (falling back to `user.variant`). Never an email or a uid. Split by `anon_mode`: `privacy.anon` = `{ readers, raw: { reads, people }, clean: { reads, people }, optIn }` from the `statement_read` events (`optIn` = people with at least one clean read / all people who read; someone who used both ways is in both), and `results.byMode.{raw,clean}` = `{ answered, marked, precision, recall }`. The privacy likert (`privacy.byVariant`) only has clean-path answers by construction.
- `final`: an answer counts as forced when the event has `forced: true`; the `forced` prop decides early versus forced (events without it fall back to "came after `FINAL_SURVEY_FORCE_FROM`").
- `/preview-results` shows made-up numbers from the results mock block of `public/preview.js` (`previewMoments()`), in the same shape.
- Owned: `public/results.js`, `public/results.html`, `public/preview-results.html`, the summaries in `handlers.ts`, `tests/moment-dashboard-server.test.ts`, `tests/moment-dashboard-ui.test.ts`. (`src/experiment/moment-stats.ts` and `public/moments/dashboard-preview.js` were removed.)

## Tests
- `tests/merged-flow-ui.test.ts` is the end-to-end check: every moment live, the page talking to the real handlers on a `MemoryStore`, in the order sign-up, about you, guess, privacy strip, results, price, habits, cancel, the offer again, final feedback (early), then the same account after a reload (nothing asked again) and the dashboard summaries. A second test covers the mandatory final feedback after `FINAL_SURVEY_FORCE_FROM` (server clock = a variable of the test, browser clock = the fake clock).
- While a dialog is open the page behind it is `inert` (`app.js`, `show`/`close`), so Tab cannot leave a dialog.
`tests/helpers/moments.ts`:
- `momentsSession(live = [], over = {})`: the moment fields of a mocked session (`variant`, `done`, `finalAt`, `finalRequired`, `finalForceFrom`) with every moment done except those in `live`.
- `openApp({ live: ['price'] })` in `tests/experiment-ui.test.ts` merges it into the mocked `/api/session`; `openApp({ guess: true })` is short for `live: ['guess']`. A test that re-routes `/api/session` must spread `m.session` (`{ email, ...m.session, adFree: true }`).
- `open('/preview', ['guess'])` in `tests/preview-ui.test.ts` pre-marks through `preMarkPreview(page, live)`, which writes the done ids to `localStorage['sz-preview-done']` before any script runs (a QA hook of `preview.js`, merged into the mocked session's `done`).
- A test for one moment leaves it live and registers its questions if the file is still a stub; see `tests/moments-ui.test.ts` for how to drive dialogs, inline strips, the final gate and Log out.
- The preview mock (`public/preview.js`) answers `/api/session` with the same moment fields as the server, records which moments an event finishes, sets `finalAt` on a non-skipped `m_final`, and makes the final feedback mandatory with `?final=forced` in the address.
