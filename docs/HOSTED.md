# Hosted Subzero on Vercel: accounts, simulated ads, price test, "do you really want to cancel?"

Runs entirely on Vercel + Firebase + Stripe test mode. No server of ours, no laptop; the optional cancel agent uses a Kernel or Browserbase cloud browser (see "Hosted cancel agent"). The local demo (`src/server.ts`, `web/`) is separate.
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
| KERNEL_API_KEY or BROWSERBASE_API_KEY, + ANTHROPIC_API_KEY (optional BROWSERBASE_PROJECT_ID, AGENT_API_MODEL, AGENT_RUNS_PER_DAY) | the hosted cancel agent |

## Hosted cancel agent ("Cancel it for me")
On only when `ANTHROPIC_API_KEY` and a browser key (`KERNEL_API_KEY` or `BROWSERBASE_API_KEY`) are set (`/api/config` then says `agent: true`); otherwise the page offers the checklist only and `/api/agent` answers 503 `agent_unavailable`. With both browser keys set, Kernel is used (`agentBrowser` in `src/hosted/kernel.ts`).
- `POST /api/agent {action:'start', service, url}` opens a cloud Chrome (Kernel or Browserbase) on the service's page (or a search for "cancel <service> subscription") and returns its live view, which the page shows in a frame. The tester logs in there themselves.
- `go` hands over to the agent; the page then calls `step` repeatedly (each call starts new model turns for about 10 s and then finishes the turn it is in, so a call takes up to about 95 s in the worst case; one step at a time per run). Before any click that is not plain navigation the run waits for the tester (`decision`: yes lets the next step make the click, no ends the run as declined). `stop` ends it. `GET /api/agent?id=` reads it. Code: `src/hosted/agent-run.ts`, API: `handleAgent` in `src/experiment/handlers.ts`.
- The agent can only look, click and wait: it never types, so it never sees or enters a password. Browserbase recording and logging are off; Kernel's replay recording is off (`start_replay: false`). Runs are stored in Firestore (`agentRuns/{id}`); a run can only be read by the account that started it. Each look sends the names of the buttons, links and other controls on the page (and its path) to Anthropic, and the run keeps them in `messages` until it ends. `steps` (page paths and button names, e.g. `Clicked "Cancel membership"`) is kept after the run ends. Run documents are never deleted (the team keeps old data): no Firestore TTL. A run that is never ended (tab closed) keeps its conversation and connect URL until it is next read or a start finds no free browser; the connect URL is useless once Kernel has deleted the browser.
- Limits: `AGENT_RUNS_PER_DAY` runs per account per UTC day (default 3; counted in `agentDays/{uid}_{day}` before the browser opens, so parallel starts cannot pass it); a run ends after 18 minutes (checked at the page's next call, see below) or 30 model turns.
- Variables: `KERNEL_API_KEY` or `BROWSERBASE_API_KEY`, optional `BROWSERBASE_PROJECT_ID` (default: the key's project), `AGENT_API_MODEL` (default `claude-sonnet-5-5`), `AGENT_RUNS_PER_DAY`. `/api/agent` may run 120 s (`vercel.json`; more than 60 s needs Fluid compute, the default for new Vercel projects, or a Pro plan); the CSP allows frames from `*.browserbase.com`, and from `*.onkernel.com` and `*.kernel.sh` (also on port 8443) as Kernel's network page lists (https://www.kernel.sh/docs/info/network-access).
- Browserbase plan: the browser must stay open while the agent disconnects between steps (keepAlive), which needs a paid plan (Developer). The free plan has 1 browser hour a month and 15-minute sessions.
- `/preview` simulates the agent in the browser (`public/preview.js`) with the same protocol: its live view is `/preview-agent`, a fake account page of this site (`vercel.json` lets only this site frame `/preview-agent*`: `frame-ancestors 'self'`; every other path keeps `'none'`), and nothing real is opened, clicked or cancelled; a service with no cancel link, or one cancelled by phone, in person or in varying ways, fails at the first step.
- Kernel plan: the free Developer plan gives $5 of usage credit a month without a card (https://www.kernel.sh/pricing, https://www.kernel.sh/docs/info/pricing) and 5 browsers at once (https://www.kernel.sh/docs/browsers/concurrency-and-limits). A headful browser costs $0.0001333336 per active second (about $0.48 an hour). The browser is created headful at 1280x800 (the same window size as Browserbase) with Kernel's stealth (CAPTCHA solver and default proxy) and `timeout_seconds` = 5 minutes: that timeout only counts time in standby, which starts about 10 s after the last CDP or live view client leaves and costs nothing (https://www.kernel.sh/docs/browsers/standby). The page shows the live view for the whole run, so the browser only idles during the ad before it. A browser in standby still holds one of the 5 concurrent browsers until it is deleted (https://www.kernel.sh/docs/browsers/concurrency-and-limits), which is why the timeout is short.
- The catch: an open live view counts as activity, so the Kernel browser is active and billed for as long as the tester's page shows it. The 18-minute run limit and the release (`DELETE /browsers/{id}`) at every end of a run keep that short. The server checks the limit whenever the run is called (go, step, decision, stop and GET), but neither the login screen nor the approval question calls anything, so the page itself sends `stop` 17 minutes after the start (a timer in `pollAgent`, `public/app.js`), which releases the browser. For a page that does not do that (a broken or hostile client), a start that finds no free browser ends every live run older than 18 minutes, releasing its browser, and tries once more. Once the tab is closed, the browser goes to standby and Kernel deletes it about 5 minutes later; until then it holds one of the 5 concurrent browsers. A tester who stays on the ad for more than 5 minutes gets a deleted browser, and the run then stops with an error at its first step.
- Not tested: a real Kernel or Browserbase browser and a live agent run on Vercel.

## Safety of the public endpoints
- Every API call needs a valid Firebase login token. Statement reading is capped at 10 per account per day. Events are limited to a list of known types with small flat values; the stored list keeps names, prices and cycle only (`cleanSubs`).
- Still to do before sharing widely: a spend cap on the model key, and optionally a Vercel Firewall rule on `/api/audit`.

## Status
Tested with stand-ins: all endpoint logic (balanced groups, login checks, events, saved list, daily cap, checkout request, webhook signature, results and intervals) and the page in a real browser with mocked Firebase, Stripe and YouTube.
**Not tested:** a deploy on Vercel; real Firebase (login, Firestore, `src/experiment/firestore-store.ts`, `deps.ts`); real Stripe Checkout and the webhook; a live model call. The first end-to-end check with real keys is the next step.
