# Pilot study: do people trust Subzero with their real statement, and does it work on it?

Written before the first participant. Thresholds below are fixed; change them only before sharing the link, never after looking at answers.

> **Status (Dec 2026): `/pilot` is no longer used as a separate study.** Its questions run inside the product (the merged flow below), and the product's opt-in "Remove my personal details on my device first" now works like the pilot's task 1 (the redactor, `docs/REDACTOR.md`). The `/pilot` page and its code stay in the repo, but its link is no longer shared; the hypotheses below are read from the product's rows (`source = mvp` in the sheet, and Firestore).

## Where this comes from
- A3–A5 gave value and pricing evidence (10.6% priced sign-up, n = 47; 70.6% chose free with ads, n = 17). A6 put **user trust** and **real-world reliability** under "unproven" and set the next action: *validate the actual MVP and proposed pricing with a broader audience*.
- Subzero only works if people hand over a bank statement. If they will not, nothing else matters (most consequential if wrong). If they will, the next question is whether the AI finds the right subscriptions on **real** statements, which nobody has tested yet (we only had our own sample files).
- New since A6: the statement is redacted **on the device** (`public/redactor.js`, see `docs/REDACTOR.md`): the participant types their name first, then the holder's name, address, IBAN, account, card, phone and tax numbers are replaced by tags and the rest of the statement is kept as it is. That redacted statement is what the AI reads. (Until Dec 2026: `public/anonymizer.js`, which kept only the regular payments; it still finds subscriptions on the device when the AI is off.) This study tests whether that is enough.

## Build-to-Learn card
| | |
|---|---|
| **Learning question** | Will people in our target group run Subzero on their **own** bank statement once it is anonymized on their device, and does Subzero then find their subscriptions correctly? |
| **Hypotheses** | H1 trust: at least half of participants use their own statement. H2 feasibility: the anonymizer reads at least 80% of real files. H3 AI quality: on real statements, at least 80% of what Subzero lists are real subscriptions (precision) and it finds at least 70% of them (recall). H4 value: at least half pick "cancel it for me" over a checklist. |
| **Primary risk** | Adoption/trust: people will not share a statement, so the product cannot start. |
| **Artifact / test** | `/pilot`: a 10-minute guided run of the real MVP flow, then the questionnaire. Task 1 add a statement (own or sample), with an A/B privacy screen. Task 2 mark each found subscription right/wrong and name what was missed. Task 3 cancel one (simulated agent that asks before the final click, or a checklist; card order random). |
| **Participants / context** | Our 4 design partners, the 23 people who left an e-mail in earlier tests, classmates and friends. Their own device, no account, no code. Target: 30 who reach task 1. |
| **Primary metric** | Share of people who reached task 1 and ran Subzero on their own statement through the privacy screen (`t1_choice = own`, `t1_read_ok`, `t1_privacy = continued`), with a 95% Wilson range. |
| **Success / failure / inconclusive** | H1 success ≥ 50%, failure < 25%, else inconclusive. H2 success ≥ 80% read. H3 success precision ≥ 80% **and** recall ≥ 70%. H4 success ≥ 50%. Any hypothesis with fewer than 15 people is inconclusive. |
| **Guardrails** | In this stand-alone pilot (`/pilot`) the statement never leaves the device unredacted (only the redacted statement, shown to the participant first, and only to the AI if switched on; the server redacts it once more; the typed name is never stored or sent). In the merged product (`/`) this is not the default: by default the file is sent to our server over HTTPS as it is. Only if the user ticks "Remove my personal details on my device first" does the product do what the pilot did: the user types their name (never sent or stored), the statement is redacted on the device, the user sees what was removed and can stop, and only the redacted statement is sent, redacted once more on the server and read by the AI (see `docs/MOMENTS.md`, "Upload paths"). We store no transaction rows, only counts, choices, timings, subscription names/prices and a few short free-text answers (see the merged flow below). Nothing is cancelled (simulation, said on every screen). Participants can stop at any time and ask for deletion (a short code on the last page). Stop the study if any personal data shows up in the sheet. |
| **Window** | 4 to 11 December 2026 or 40 participants, whichever comes first; results on 12 December for Demo Day (17 December). No early stop because a number looks good. |

## The merged flow (the pilot questions inside the product)
The pilot above and the product (`/`, accounts via Firebase, simulated ads, three price groups, Stripe test checkout) are being merged, so that a test user tests the full product and answers the pilot questions at the right moment. `/pilot` and `/survey` stay in the repo as they are but are no longer shared; in the merged product **every answer goes to Firebase through the event system** (`POST /api/event`; a copy goes to the pilot's Google Sheet when it is configured, see below), and the team reads it on `/results`. Wording, options and ids come from `public/study-questions.json`; the contract is in `docs/MOMENTS.md`. Sign-up stays first (real friction). Every question is optional, every moment has Skip, and a moment that was answered or skipped never comes back for that account (remembered on the server, so also on another device).

| Moment | When | What is asked (question ids) | Event |
|---|---|---|---|
| signup | right after the account exists | `occupation`, `age`, `country`, `banks`, `tracking`, `unwanted_charge`, `comfort_pre` | `m_signup` |
| guess | before the statement is chosen (file chooser, drop, sample, "Read my statement") | how many subscriptions and how much per month do you think you pay | `guess`, later `guess_result` |
| privacy | on the privacy review screen, right after the on-device read and redaction (a strip on the screen, not an extra step). Only on the opt-in path "Remove my personal details on my device first": by default the statement is sent as it is and there is no review screen, so nothing is asked | `l_priv_understand`, `l_priv_trust`, `l_priv_see`; the screen itself is the A/B arm `review` (what was removed + "Show exactly what will be sent") or `summary` (what was removed only) (`user.variant`) | `m_privacy` with `variant` and `anon_mode: 'clean'`, `privacy_review` with `variant`, `anon_mode` and, on continue, `redacted` (counts only), `ocr`, `name_in_text` |
| results | right after the AI results appear | mark each found subscription right / wrong / wrong price, name missed ones (task 2), `l_keep_list`, then `seq_list` (ease of getting the list, sheet `t2_seq`), `comfort_post`, `statement_bank` (sheet `t1_bank`); the habits card (rarely used and what it costs, surprise charge, time to cancel) | `m_results`, `sub_verdict`, `habits` |
| cancel | after the cancel step (checklist or agent) | `seq_cancel` (ease, sheet `t3_seq`), `l_cancel_important`, `l_agent_trust`, `cancel_pref`, `cancel_worry` | `m_cancel` |
| sample | when the sample statement is first picked | `sample_reason` (sheet `t1_sample_reason`) | `m_sample` |
| price | after the upgrade / ad offer is decided, whether the account pays or not | `plan_choice` (the premium label shows the account's own price), `ads_ok`, `ad_format`, `premium_features`, then `price_bargain` and `price_too_much` LAST (never before the decision, so the price does not anchor the other answers) | `m_price` |
| final | open to everybody from the start ("Final feedback" in the account area); mandatory after `FINAL_SURVEY_FORCE_FROM` | `l_easy`, `l_understand`, `l_needs`, `l_again`, `pmf`, `nps`, `data_pref`, `open_one_thing`, `open_worry`, `followup_ok`, `launch_ok` | `m_final` (`forced` says early or forced) |

- Not asked again because the product already knows: `subs_count`, `subs_spend` (the guess), `cancel_time` (the habits card), `l_accurate` (the marks measure it), `email` (the account has one; `followup_ok` is the permission to contact). The pilot's `trust_device` is the privacy moment's `l_priv_trust` (the sheet fills both). The pilot-only questions added in Dec 2026 have their wording in `public/study-questions.json` under `product.questions`.
- `FINAL_SURVEY_FORCE_FROM` (environment variable): an ISO date or date-time. A date alone means the start of that day in Europe/Zurich; unset or invalid means never forced (we set the date when the test period is decided, not here). From then on, an account that has not answered sees a blocking screen on login and on the dashboard until it answers; Log out always works.
- Dashboard (`/results`, team code): per moment, who answered and who skipped, the privacy screens side by side by `variant`, precision and recall from the marks, the price answers by price group, the final feedback (NPS, product-market fit, early versus forced). Nothing from a statement is stored: only choices, numbers and subscription names, prices and cycles. The merged flow also stores a few short free-text answers (`missed` in the results moment, `open_one_thing` and `open_worry` in the final feedback, `comment`), up to 280 characters each, on events tied to the account (which holds the e-mail). The text boxes say not to write names, e-mail addresses or account numbers, and the server replaces anything that looks like an e-mail address, an IBAN or a long number with `[removed]` before storing it. That is a safety net, not a guarantee, so the dashboard shows these texts only to the team.
- What the stand-alone pilot thresholds mean for the merged data: the hypotheses H1 to H4 above were written for the pilot; they are now read from the product, with users who have an account and see the ads (different audience, different friction). In the product the privacy screen, and so `t1_privacy`, `t1_redacted`, `t1_ocr`, `t1_name_in_text`, exist only for people who tick the opt-in; by default the statement is sent as it is. The few `pilot` rows from before the switch stay in the sheet; compare them with the product's rows with care.

## What we will change in the MVP for each outcome (decided now)
| Finding | Change |
|---|---|
| H1 success | Keep upload as the main path. Put the effort into H2/H3 fixes. |
| H1 failure, reasons mostly `privacy` | Trust work first: offline mode, publish the anonymizer code, make the on-device removal (the redactor) the default (it is opt-in in the product: it was made opt-in when the older anonymizer was judged faulty). Re-test. |
| H1 failure, reasons mostly `no_file` / `effort` / `format` | Lower the effort: better export guides per bank, PDF first, then the bank-connection demo (Enable Banking, `docs/DATA-INGESTION.md`). |
| H2 below 80% | Fix the parser for the banks in `t1_bank` and the errors in `t1_error`, most frequent first. |
| H3 precision below 80% | Look at the ✗ entries in `subs_found`: tighten the model prompt and the non-subscription list (rent, insurance, shops). |
| H3 recall below 70% | Look at `t2_missed_names`: yearly charges (ask for 12 months), price changes, unusual merchant names. |
| H4 success | Keep "cancel it for me" as the premium feature (A6 freemium). Spend on agent reliability. |
| H4 failure | Make the checklist the default for everyone and question the premium feature. Read `cancel_worry` and `cancel_pref`. |
| A/B: summary as good as the full list (continue rate and trust) | Make the simpler screen the default, keep the list one click away. |
| A/B: showing the exact redacted text better, or no difference | Keep it visible (people can check nothing personal is left). |
| Task SEQ below 5.5 | Find the step with the biggest drop in the funnel and fix it first. |
| "Very disappointed" ≥ 40% | Strong product-market-fit signal for Demo Day; below: show the segments where it is highest. |
| Price answers | Compare the median bargain / too-expensive prices and the plan choice with CHF 2.90; check `ads_ok` against our ad plan. |

## What is measured (all in the sheet; codebook in the "Codebook" tab)
- **Behaviour**: own vs sample and why, bank, file type, read errors, rows read vs rows that would leave, what the redactor replaced (`t1_redacted`, counts only), holder found by the rules or only by the typed name (`t1_holder_auto`, `t1_name_in_text`), OCR used, opened the exact text, continued or stopped at the privacy screen, time per task, furthest step (funnel).
- **AI / system quality**: per found subscription ✓ / ✗ / wrong price, missed ones (count and names), which engine named them (`ai` or `local`).
- **Attitudes**: comfort before and after the privacy screen (within person), trust after it, ease per task (SEQ 1–7), the questionnaire (`public/study-questions.json`): about you (segments), ease of use, one-click cancellation, anonymization, price / freemium / ads, product-market fit, NPS, contact.
- **Segments**: students vs working, number of subscriptions, last unwanted charge.

## Links to share (no code, no account)
- The product with the questions inside it: `https://<site>/` (account needed). The demo: `https://<site>/preview` (runs in the browser, test account shown on the page, nothing sent).
- No longer shared: `https://<site>/pilot?ref=…` (the stand-alone pilot, see the status note at the top) and `/survey` (questions only).

## Setting up the Google Sheet (what only you can do, about 10 minutes)
1. Create a Google Sheet (any name, e.g. "Subzero pilot"). Share it with the team.
2. In the sheet: **Extensions → Apps Script**. Replace the code in `Code.gs` with `scripts/google-sheets/Code.gs`. Add a file **Metrics** (`+` → Script) and paste `scripts/study/metrics.cjs` into it. Save.
   To copy a file to the clipboard on Windows: `Get-Content scripts\google-sheets\Code.gs -Raw -Encoding UTF8 | Set-Clipboard` (both files are plain ASCII, but keep `-Encoding UTF8`: without it Windows PowerShell 5.1 reads files as Windows-1252).
3. Choose the function **setup** in the toolbar and press **Run**. Allow the permissions (it only touches this sheet). Open **Execution log** and copy the printed **SECRET**.
4. **Deploy → New deployment → Web app**. Execute as: **Me**. Who has access: **Anyone**. Deploy and copy the **Web app URL** (`https://script.google.com/macros/s/…/exec`).
5. In Vercel (Project → Settings → Environment Variables) add `SHEETS_WEBHOOK_URL` = that URL and `SHEETS_SECRET` = the secret. Redeploy. For a local run against the sheet, put the same two lines in `.env`.
6. Check: open `/pilot`, start, answer the first page. A row appears in the `responses` tab within a few seconds; the `Summary` tab fills in.

**The product's answers go to the same sheet.** With the same two variables set, every answer given inside the product (`/`, the moments in `docs/MOMENTS.md`) is also copied to the `responses` tab: one row per account, `source = mvp`, id `mvp-` + a one-way hash of the account (never the e-mail or the Firebase id). The row is rebuilt from all of the account's events on every answer, statement read and payment, so the latest answer wins and a failed copy is repaired by the next one. Same question, same column: the questionnaire ids the product asks, the privacy review as `t1_*` (rows read and sent, kind, opened the exact text, `t1_redacted` counts only, `t1_ocr`, `t1_name_in_text`, continued or stopped, own or sample), the marking as `t2_*`, the cancel step as `t3_service/t3_method/t3_completed`, the guess as `subs_count`/`subs_spend` (same option ids), the habits card's time to cancel as `cancel_time` (its surprise charge is another question than the pilot's `unwanted_charge`, so it goes to `mvp_surprise`). What the pilot has no column for is in `mvp_*` columns (price group, paid, decision, raw guess numbers, skipped moments). Since Dec 2026 the product is the study, and the `Summary` tab (`scripts/study/metrics.cjs`, pasted as Metrics) counts the product's rows too: H1 to H4, ease, PMF, NPS and the questionnaire from `mvp`, `pilot` and `survey` rows together where they measure the same thing, plus a product funnel, **pricing behaviour by price group** (offer seen, clicked, checkout opened, paid in test mode, and the stated bargain / too-expensive prices per group) and **value and cost** (guess vs found, unused subscriptions, surprise charges, AI cost per read, agent runs, their outcome, minutes and cost). The behaviour columns: `mvp_own_reads`, `mvp_sample_reads`, `mvp_read_errors` (with `t1_attempts`, `t1_read_ok`, `t1_error` as the pilot recorded them), `mvp_read_seconds`, `mvp_ai_cost_usd`, `mvp_ads_started`, `mvp_ads_finished`, `mvp_offers_shown`, `mvp_offer_clicks`, `mvp_checkouts_started`, `mvp_checkouts_cancelled`, `mvp_agent_runs`, `mvp_agent_finished`, `mvp_agent_last`, `mvp_agent_minutes`, `mvp_agent_cost_usd`; `t1_choice` (own or sample) now comes from every read, not only the opt-in privacy screen. Firestore stays the source of truth: `npm run sheet:sync-mvp` (dry run) / `-- --yes` rewrites every product row from it. `Code.gs` needs no change for new columns (it adds them at the end and rewrites the Codebook); a change to `metrics.cjs` must be pasted into the Metrics file again, then **Deploy > Manage deployments > edit (pencil) > Version: New version > Deploy** (the web app runs the deployed version, not the saved code; the URL stays the same). The next answer rebuilds the Summary. Test accounts: `npm run wipe:experiment` empties Firestore but not the sheet; delete the `mvp-` test rows by hand before launch.
"Anyone" means anyone who knows the URL can *call* it, but it rejects every request without the secret, and only our server knows both. Browsers never see either.

Optional (stand-alone pilot only): AI naming in task 2. With `ANTHROPIC_API_KEY` (or the EPFL `AI_*` variables) set, task 2 sends the redacted statement to the model (the consent text then says so); without it, rules in the browser name the subscriptions. `STUDY_AI=off` forces the rules. Set a monthly spend cap on the key. The engine used is stored per participant (`t2_engine`), so the two are never mixed up in the results.

## Running it locally
```
npm install
npm run dev
```
Then open http://localhost:8790/pilot, `/survey`, `/preview` and `/study-results` (the same numbers as the sheet's Summary tab). Without the sheet variables, answers go to `data/study/responses.jsonl` (ignored by git). `npm run study:report` prints the numbers in the terminal; `npm run study:report -- responses.csv` does the same for the sheet's tab downloaded as CSV.
A synthetic statement to try with: http://localhost:8790/samples/demo-statement-ubs.csv (UBS layout, fake name and IBAN, the class fake statement's transactions, transfers to people and card numbers added). Local only; it is not deployed.

## Honest limits
- Friends, classmates and design partners are not the market, and they want to help us (they may share a statement more readily than strangers would).
- With about 15 people per A/B group, only large differences mean anything. Report ranges, not winners.
- Task 3 is a simulation: choosing the agent here is stated preference, not a real cancellation.
- Precision and recall come from the participants' own marks; people forget subscriptions, so recall is an upper bound.
- Ethics: EPFL may require a sign-off for studies with people. Ask the teaching staff before sharing the link beyond the class.
- Delete the sheet 30 days after the course ends.
