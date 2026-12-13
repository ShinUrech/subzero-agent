# Subzero agent

MVP to test the **technical feasibility** and **operating cost** of an agent that logs in to a subscription service and walks through its cancellation, stopping before the final confirm click so the account owner approves.

Part of the CS-500 AI Product Management project (Group 11). The fake-door site and pricing test live in a separate project; this repository only holds the agent.

## Pilot study and on-device anonymizer (December 2026)
- **Statement upload in the product (`/`)**: with "Remove my personal details on my device first" unticked, the file the user chooses is sent as it is to our server over HTTPS; the server does not store it and passes only the date, a cleaned description and the amount of repeating payments to the AI model (`src/audit.ts`). That box is ticked by default (beta, may miss some; Dec 2026): then `public/anonymizer.js` (CSV and PDF) removes personal details in the browser and `public/privacy.js` shows a review screen before anything is sent. What is removed, the layouts studied and the accuracy: `docs/ANONYMIZER.md`.
- **Pilot test + questionnaire** for design partners and anyone with the link (no account, no code): `/pilot` (10 minutes, 3 tasks, then questions), `/survey` (questions only). Answers go to a Google Sheet with a live Summary tab. Plan, thresholds and setup: `docs/STUDY.md`.
- Run locally: `npm run dev` then http://localhost:8790/pilot (also `/survey`, `/preview`, `/study-results`).
- **Renewal reminders** (free): a Renewals list and a calendar file (made on the device) for everyone, and, for accounts that switch it on, an e-mail before a subscription renews (daily cron, Resend, one-click unsubscribe). The e-mail part works only when `RESEND_API_KEY`, `REMINDER_FROM`, `CRON_SECRET` and `SITE_URL` are set; see docs/HOSTED.md.
- **Installable web app**: `public/manifest.webmanifest` + icons in `public/icons/` (SVG sources; PNGs from `node --import tsx scripts/render-icons.mts`), `public/sw.js` (only an offline page for page loads; never caches app code, never touches `/api/*`, POSTs or other sites; not registered on localhost), `public/pwa.js` ("Install Subzero" where the browser offers it, the same for every price group). Install guide for iPhone, iPad and Android browsers: `/install`.

## Scope (agreed)
- Services: Netflix, Spotify, Disney+, GitHub
- Scripted flow per service, with an AI fallback (page text first, screenshots only if that fails)
- Stack: TypeScript, Node, Playwright, SQLite
- Two modes: *experiment* (owners' saved session files, repeated dry runs) and *product* (one-time web form, password held in memory only)
- Feasibility: a service "works" if 4 of 5 dry runs reach the confirm step; MVP succeeds if at least 2 of 4 services work and still work after 7 days. A login code typed by the owner counts as a handoff, reported separately.
- Cost: log tokens per run and report the cost; no pass/fail line.

## Rules
- Only the owners' own accounts, with their written consent; capped logins per day; no scaling.
- Never commit credentials, session files or run artifacts (see `.gitignore`).
- Services' terms of service forbid automated access; this is reported as a finding.

## Quick start
```bash
npm install
cp .env.example .env            # then fill in SESSION_PASSPHRASE (and AI_* if you have model access)
npm test                        # 15 tests: confirm guard, vault, runner against a mock site
npm run cli -- session:capture github --owner <name>   # log in by hand once; saves the session, not the password
npm run cli -- dryrun github --owner <name> --n 5 --host laptop [--assist] [--ai] [--plan pro|copilot]
npm run cli -- report
npm run cli -- wipe             # delete saved sessions at the end of the experiment
```
`dryrun` only ever walks to the confirm step. It cannot press it: the click lives in `src/guard.ts` and needs an owner-approval token that dry runs never get. As a second layer, once the confirm step is reached the browser aborts every request that could change data (counted as `blocked_writes`).

## Product mode (web form)
```bash
TESTER_PASSCODE=<something long> npm run serve     # http://127.0.0.1:8787 (put HTTPS in front of it, see docs/DEPLOY.md)
```
Demo with a visible browser: see docs/DEMO.md.

Flow: consent and authorization notice -> login form -> placeholder ad (15 s minimum, enforced by the server) -> Subzero logs in and walks to the confirm step -> the owner sees what the page says and approves or stops. A login code is requested from the owner when the service asks for one. The password is held in memory for that one run, then dropped; a test checks it never reaches the database. Only invited testers (passcode), one run at a time.

## Status
| Part | State |
|---|---|
| Runner, run log (SQLite), report, blockers (captcha / login code / re-ask password / expired session) | Built and tested against a mock site |
| Confirm guard + write-blocking safety net | Built and tested |
| Encrypted session vault | Built and tested |
| AI fallback (text only, OpenAI-compatible, tokens and cost logged) | Built, tested with a fake model; not tried against a real model |
| Product mode: server, tester web page, placeholder ad, login code, approval step | Built; 8 integration tests against the mock site |
| Netflix flow | **Path observed live (2026-11-09)** on a German account: `/cancelplan` goes straight to the final page; final button is `data-uia="action-finish-cancellation"` (language independent). Stopped there, nothing cancelled. Code not yet dry-run end to end. |
| Password logins (product mode) | Written from guesses, **unverified**. |
| Spotify flow | **Path observed live (2026-11-05)** up to the confirmation page, then stopped. **Finding: Spotify's login cannot be automated** (reCAPTCHA blocks automated browsers; saved sessions are rejected). A human must log in. |
| GitHub Pro flow | **Path observed live (2026-11-05)**: Edit > Downgrade to Free > "I understand. Continue with downgrade." (final). Copilot path is docs-only. Code not yet dry-run end to end. |
| Disney+ flow | **Dry-run end to end (2026-11-11)**: reaches the pause-offer page and stops before the last button, 5.9 s, no AI. Earlier the same day it failed twice because Disney renamed that button ("Cancel Subscription" -> "Continue to Cancel" in 6 days). |
| Docker image | Draft, never built |
