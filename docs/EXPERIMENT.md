# Pricing and usage experiment: rules fixed before the first participant

## Question
How many people would pay to remove ads, at three monthly prices? (Interest, measured by a click, not payments.) Plus general usage of the platform.

## Design
- Everyone uses Subzero free, with simulated ads (15 s YouTube clips from `public/ads.json`) before each statement result and each cancel checklist.
- Every ad carries "Remove ads for CHF X a month". The price X is fixed per account: **CHF 2.90, 3.90 or 5.90**, assigned at sign-up to the smallest group so the three stay equal in size (`src/experiment/store.ts`).
- The offer leads straight to Stripe Checkout in TEST mode, as the real product would (Stripe's page shows the test-card hint `4242 4242 4242 4242`). A completed test payment switches ads off for that account. The optional price questions (moment `price`, see `docs/MOMENTS.md` section 6) come after the offer is decided, whether the account pays or not: after a paid checkout, after a cancelled one, or after the ad was continued without the offer.
- Participants: classmates and friends, at most 100 to 150. Sign-up with email and password (Firebase), with a required consent box and an optional "you may email me" box. Accounts were taken out for a test in Dec 2026 (anonymous sessions, the e-mail asked at the end) and are back; the page `/testing` still opens an anonymous test session without an e-mail address (`SZAuth.guest`; the account menu says so).

## What we measure
| Measure | Definition |
|---|---|
| **Primary: interest** | share of accounts that saw the offer and clicked it at least once, per price group, with a 95% Wilson range |
| Reached checkout | share for whom Stripe created a checkout page, which the page then opens (event `checkout_started`, recorded by `/api/checkout`) |
| Paid (test) | share that completed the test payment (artificial: the card is handed out), from Stripe's webhook (event `checkout_completed`); it stays counted when the plan ends later (event `subscription_ended`, shown on its own) |
| Usage | statements read, subscriptions found, added by hand, checklists opened, "I cancelled it" clicks, ads started and finished |
| After the offer decision (optional) | `plan_choice`, `ads_ok`, `ad_format`, `premium_features`, then `price_bargain` and `price_too_much` last (so the price does not anchor the other answers). Asked of payers and non-payers alike (`m_price` carries `decision` and `paid`), so read the price answers by `decision` and `paid`, not as payer-only answers. Accounts from before the merge answered the older three questions (`survey`) after paying only |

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
- Stored per account: email (Firebase), price group, consent timestamp and contact choice, the list of subscription names, prices and cycles, and the event log. **Never** the bank statement, bank names or transactions. With "Remove my personal details on my device first" unticked, the file the user chooses is sent to our server over HTTPS as it is, cut down on the server to date, scrubbed description and amount of repeating payments, and passed to the AI model. With it ticked (the default since Dec 2026), the statement is read in the browser and redacted there (`docs/REDACTOR.md`: the user may type their name, optional since Dec 2026, which never leaves the device and is never stored; without it the redactor looks for the holder by itself and can miss; the holder's name, address, IBAN, account, card, phone and tax numbers and other identifiers are replaced by tags); the user sees what was removed and can stop before anything is sent; then the whole redacted statement is sent, redacted once more on the server and passed whole to the AI model. Neither the file nor the statement text is written anywhere or logged. The privacy screen's event stores counts only (e.g. "name 2, iban 1"), never a removed value.
- Participants are told at sign-up that it is a student experiment, ads are simulated and payments are in test mode. Debrief: **not shown since Dec 2026** (the team's decision: after the final feedback the dialog just closes; the text stays in `public/moments/final.js`, `debrief()`, unused). Before, right after the final feedback was sent, the same dialog showed "About this test": the three price groups (CHF 2.90, 3.90, 5.90; each new account goes to the smallest group) and the account's own price, that everything else was the same, that the ads were clips from open-licence films and payments ran in test mode (no money taken), the two privacy screens on the opt-in path, that some questions asked about features that do not exist yet, and a request not to tell other testers about the price groups. It sends nothing. It showed on its own once (the final feedback is answered once per account) and, afterwards, "About this test" in the account area opened it again; neither exists now. Someone who answers the final feedback early and then keeps using the product knows about the price groups: for the price analysis, consider counting only offer clicks before `finalAt`.
- Consent text at sign-up (`public/app.js`): also says that the e-mail, the subscription list, usage events and answers (free text included) are stored, that answers and a summary of use go to the team's Google Sheet without the e-mail, and that nothing is deleted automatically. `/privacy` (`public/privacy.html`) is the full notice; `/contact` (`public/contact.html`) is a form, no team address is published. Both are linked from the footer of `/`, `/preview`, `/pilot` and `/survey`. Keep `/privacy` true whenever what is stored or sent changes.
- E-mail check: after sign-up the page asks Firebase to send its confirmation e-mail (`SZAuth.verifyEmail`, `accounts:sendOobCode` `VERIFY_EMAIL`). Nothing is blocked. `/api/session` records the token's `email_verified` on the account (`emailVerified`). The account menu says when the address is not confirmed and can send the link again.
- "You may e-mail me about Subzero later": stored as `contactOk` + `contactAt`. `/results` lists, after the team presses "Show contact list", the addresses that opted in, confirmed their address and did not ask for deletion (`contact.list` of `GET /api/results?lists=1`); `contactable` in `GET /api/results` counts the same people (numbers only: `/api/results` holds no e-mail address, uid or message text). The opt-ins that never confirmed their address (every account from before the confirmation e-mail) and did not ask for deletion are listed apart (`contact.unconfirmed` of `/api/results?lists=1`, `confirmed: false`), so the team can decide or ask them to confirm.
- "Delete my data" (account menu) is a request, not a deletion: `POST /api/contact { kind: 'deletion' }` writes `deletionRequests/{uid}` (`uid`, `email`, `at`, one per account) and `users/{uid}.deletionRequestedAt`. `/results` lists the requests (`deletionRequests` of `/api/results?lists=1`); the team deletes by hand (Firebase Authentication user; Firestore `users/{uid}`, `subs/{uid}`, the `events` and `agentRuns` with that uid, `agentDays/{uid}_*`, the `contactMessages` with that uid or account e-mail, `limits/contact-uid-{uid}_*`; the Sheet row `mvp-` + hash of the uid; the Stripe test customer in `users/{uid}.stripeCustomer`, if any), tells the person, and deletes `deletionRequests/{uid}` last (it is what keeps the request on `/results`, which also shows how many contact messages carry that account). Nothing deletes data automatically.
- `/contact` messages: `POST /api/contact { kind: 'message', message, replyTo? }` (login optional; linked to the account when the browser is logged in) writes `contactMessages`. Limits: 5 a day per IP (`limits/contact-ip-<hash>_<day>`: an HMAC of the IP with `IP_KEY_SECRET`, or a plain sha256 without it), 5 a day per account when logged in, and 200 a day for all senders without a login together (`contact-anon`), so they cannot block account holders. `/results` lists every message (`contactMessages` of `/api/results?lists=1`).
- Delete everything 30 days after the experiment closes: `npm run wipe:experiment` (dry run first, then `--yes`).
- Not yet checked: whether EPFL requires an ethics sign-off for a class experiment with real people's emails. Ask the teaching staff.
