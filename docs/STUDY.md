# Pilot study: do people trust Subzero with their real statement, and does it work on it?

Written before the first participant. Thresholds below are fixed; change them only before sharing the link, never after looking at answers.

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
| **Guardrails** | The statement never leaves the device unredacted (only the redacted statement, shown to the participant first, and only to the AI if switched on; the server redacts it once more). The typed name is never stored or sent. We store no transaction rows, only counts, choices, timings and subscription names/prices. Nothing is cancelled (simulation, said on every screen). Participants can stop at any time and ask for deletion (a short code on the last page). Stop the study if any personal data shows up in the sheet. |
| **Window** | 4 to 11 December 2026 or 40 participants, whichever comes first; results on 12 December for Demo Day (17 December). No early stop because a number looks good. |

## What we will change in the MVP for each outcome (decided now)
| Finding | Change |
|---|---|
| H1 success | Keep upload as the main path. Put the effort into H2/H3 fixes. |
| H1 failure, reasons mostly `privacy` | Trust work first: offline mode, publish the anonymizer code, show the review by default. Re-test. |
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
- Test + questions (preferred): `https://<site>/pilot?ref=dp` (`ref` is free text that shows where people came from: `dp` design partners, `class`, `friends`, `linkedin` …).
- Questions only: `https://<site>/survey?ref=…`. People who have not tried Subzero are sent to the test or the app first.
- The app on its own: `https://<site>/preview` (runs in the browser, test account shown on the page).

## Setting up the Google Sheet (what only you can do, about 10 minutes)
1. Create a Google Sheet (any name, e.g. "Subzero pilot"). Share it with the team.
2. In the sheet: **Extensions → Apps Script**. Replace the code in `Code.gs` with `scripts/google-sheets/Code.gs`. Add a file **Metrics** (`+` → Script) and paste `scripts/study/metrics.cjs` into it. Save.
   To copy a file to the clipboard on Windows: `Get-Content scripts\google-sheets\Code.gs -Raw -Encoding UTF8 | Set-Clipboard` (both files are plain ASCII, but keep `-Encoding UTF8`: without it Windows PowerShell 5.1 reads files as Windows-1252).
3. Choose the function **setup** in the toolbar and press **Run**. Allow the permissions (it only touches this sheet). Open **Execution log** and copy the printed **SECRET**.
4. **Deploy → New deployment → Web app**. Execute as: **Me**. Who has access: **Anyone**. Deploy and copy the **Web app URL** (`https://script.google.com/macros/s/…/exec`).
5. In Vercel (Project → Settings → Environment Variables) add `SHEETS_WEBHOOK_URL` = that URL and `SHEETS_SECRET` = the secret. Redeploy. For a local run against the sheet, put the same two lines in `.env`.
6. Check: open `/pilot`, start, answer the first page. A row appears in the `responses` tab within a few seconds; the `Summary` tab fills in.
"Anyone" means anyone who knows the URL can *call* it, but it rejects every request without the secret, and only our server knows both. Browsers never see either.

Optional: AI naming in task 2. With `ANTHROPIC_API_KEY` (or the EPFL `AI_*` variables) set, task 2 sends the redacted statement to the model (the consent text then says so); without it, rules in the browser name the subscriptions. `STUDY_AI=off` forces the rules. Set a monthly spend cap on the key. The engine used is stored per participant (`t2_engine`), so the two are never mixed up in the results.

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
