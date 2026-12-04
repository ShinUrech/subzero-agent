# Hosted Subzero on Vercel: accounts, simulated ads, price test, "do you really want to cancel?"

Runs entirely on Vercel + Firebase + Stripe test mode. No browser, no agent, no server of ours, no laptop. The local demo (`src/server.ts`, `web/`) is separate.
Rules of the pricing experiment: `docs/EXPERIMENT.md`.

## What a participant does
1. Creates an account (email + password, consent box). Gets one of three prices, for life.
2. Drops one or several bank CSVs (up to 5 files, 1 MB each, 3 MB together; other months, accounts or banks), or enters subscriptions by hand. By default the files are sent as they are (a PDF as rows of text); the box "Remove my personal details on my device first" removes personal details in the browser first. The server strips the files separately and merges them before looking for repeats, overlapping exports are counted once, and a statement added later is merged into the existing list. A 15 s simulated ad plays while the statement is read; only subscription names and prices are stored (the statement is not).
3. Cancel -> "Do you really want to cancel X?" -> ad -> checklist with the service's account page. "I cancelled it" is self-reported.
4. Every ad shows "Remove ads for CHF X a month" -> straight to Stripe Checkout (TEST card 4242 4242 4242 4242, hinted on Stripe's page) -> ads off. The optional price questions come after the offer is decided, whether the account pays or not (`docs/MOMENTS.md`, section 6).

## Setup checklist (what only you can do)
1. **Firebase**: create a project; Authentication -> Email/Password on; Firestore database in an EU or Swiss region; Firestore rules: `allow read, write: if false;` (all access is server-side).
   Project settings -> Web API key = `FIREBASE_WEB_API_KEY`. Service accounts -> generate a key; paste the JSON as one line into `FIREBASE_SERVICE_ACCOUNT` (never commit it).
2. **Stripe (test mode)**: `STRIPE_SECRET_KEY=sk_test_... npm run stripe:setup` creates the product and three CHF monthly prices and prints `STRIPE_PRICE_P290`, `_P390`, `_P590`.
   Add a webhook endpoint `https://<your-site>/api/stripe-webhook` for the event `checkout.session.completed`; its signing secret is `STRIPE_WEBHOOK_SECRET`.
   Live keys are refused unless `ALLOW_LIVE_PAYMENTS=yes`.
3. **Model** (one of): `ANTHROPIC_API_KEY` (optional `AUDIT_MODEL`), or EPFL RCP: `AI_BASE_URL=https://inference-rcp.epfl.ch/v1`, `AI_MODEL=<id from the Model Hub>`, `AI_API_KEY`.
4. **Vercel**: `npm i -g vercel@latest && vercel login && vercel` (project root = this repo root), then add the variables above plus `ADMIN_CODE` (opens `/results`) and optionally `SITE_URL`; `vercel --prod`.
5. Edit `public/ads.json` to change the ad clips (YouTube id and start second). Check each clip allows embedding.

| Variable | Used for |
|---|---|
| FIREBASE_WEB_API_KEY, FIREBASE_SERVICE_ACCOUNT | login and the database |
| STRIPE_SECRET_KEY, STRIPE_PRICE_P290/P390/P590, STRIPE_WEBHOOK_SECRET | test checkout and "ads off" |
| ANTHROPIC_API_KEY or AI_BASE_URL + AI_MODEL + AI_API_KEY | reading the statement |
| ADMIN_CODE | the team results page |

## Safety of the public endpoints
- Every API call needs a valid Firebase login token. Statement reading is capped at 10 per account per day. Events are limited to a list of known types with small flat values; the stored list keeps names, prices and cycle only (`cleanSubs`).
- Still to do before sharing widely: a spend cap on the model key, and optionally a Vercel Firewall rule on `/api/audit`.

## Status
Tested with stand-ins: all endpoint logic (balanced groups, login checks, events, saved list, daily cap, checkout request, webhook signature, results and intervals) and the page in a real browser with mocked Firebase, Stripe and YouTube.
**Not tested:** a deploy on Vercel; real Firebase (login, Firestore, `src/experiment/firestore-store.ts`, `deps.ts`); real Stripe Checkout and the webhook; a live model call. The first end-to-end check with real keys is the next step.
