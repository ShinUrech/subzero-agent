# Pricing and usage experiment: rules fixed before the first participant

## Question
How many people would pay to remove ads, at three monthly prices? (Interest, measured by a click, not payments.) Plus general usage of the platform.

## Design
- Everyone uses Subzero free, with simulated ads (15 s YouTube clips from `public/ads.json`) before each statement result and each cancel checklist.
- Every ad carries "Remove ads for CHF X a month". The price X is fixed per account: **CHF 2.90, 3.90 or 5.90**, assigned at sign-up to the smallest group so the three stay equal in size (`src/experiment/store.ts`).
- The offer leads straight to Stripe Checkout in TEST mode, as the real product would (Stripe's page shows the test-card hint `4242 4242 4242 4242`). A completed test payment switches ads off for that account, and only then three optional questions appear.
- Participants: classmates and friends, at most 100 to 150. Sign-up with email and password (Firebase), with a required consent box and an optional "you may email me" box.

## What we measure
| Measure | Definition |
|---|---|
| **Primary: interest** | share of accounts that saw the offer and clicked it at least once, per price group, with a 95% Wilson range |
| Reached checkout | share that opened Stripe's page |
| Paid (test) | share that completed the test payment (artificial: the card is handed out) |
| Usage | statements read, subscriptions found, added by hand, checklists opened, "I cancelled it" clicks, ads started and finished |
| After paying (optional) | how the price felt, what made them pay, one free comment. Only people who paid answer, so it says nothing about people who did not pay |

## Stopping rule and reading the result
- Fixed window: **10 days or 120 accounts, whichever comes first.** No stopping early because a price looks ahead.
- With about 40 accounts per price group, only large gaps are meaningful (roughly 25 percentage points or more). Report the ranges, not a "winner".
- A click is stated interest. It overstates real willingness to pay, and friends and classmates are not the market.
- Results page: `/results` (team code). Raw data: Firestore collection `events`.

## Success threshold (OPEN, decide before sharing the link)
Not set yet. Break-even helper, with assumptions you can change: AI cost per active user per month about CHF 0.12 (Claude Sonnet, estimate; near zero on a free RCP model), simulated-ad value about CHF 0.01 per ad and about 4 ads per user per month (assumption, not measured).
Share of users who must pay for the AI cost to be covered: `c = (cost - ads) / (price - ads)`

| Price | Share needed to cover AI cost | with RCP model (cost near 0) |
|---|---|---|
| CHF 2.90 | about 2.8% | 0% (ads alone cover it) |
| CHF 3.90 | about 2.1% | 0% |
| CHF 5.90 | about 1.4% | 0% |

This covers the AI cost only, not hosting, payment fees (Stripe charges a fee per payment) or acquiring users. Write the number you choose here before the first participant signs up.

## Privacy and ethics
- Stored per account: email (Firebase), price group, consent timestamp and contact choice, the list of subscription names, prices and cycles, and the event log. **Never** the bank statement, bank names or transactions: the statement is stripped, sent to the model, and not kept.
- Participants are told at sign-up that it is a student experiment, ads are simulated and payments are in test mode. A debrief message at the end is still to be written.
- Delete everything 30 days after the experiment closes: `npm run wipe:experiment` (dry run first, then `--yes`).
- Not yet checked: whether EPFL requires an ethics sign-off for a class experiment with real people's emails. Ask the teaching staff.
