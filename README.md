# Subzero

Subzero is a free web app, with no ads and no payments, that finds the subscriptions hiding in a bank statement, keeps the list, helps cancel them and can remind the user before a renewal. It is part of the CS-500 AI Product Management project (EPFL, Group 11). The live site is `/` (the app), `/docs` (the project page), `/privacy`, `/contact` and `/install`.

## What the product does
- **Reads a statement**: CSV, text, PDF (also scanned) or photo, Excel, camt XML. By default "Remove my personal details on my device first" is ticked: the browser redacts the statement (`public/redactor.js`, `docs/REDACTOR.md`), shows what was removed and checks the exact text once more before anything is sent. Unticked, the file is sent as it is, cut down on the server (`src/audit.ts`) and not stored. An AI model from Anthropic names the subscriptions. At most 10 statements per account per day.
- **Keeps the list** (names, prices, cycle; never the statement) in Firestore, per account. Rows can be added by hand and marked cancelled.
- **Helps cancel**: a checklist with the service's cancel page (`public/cancel-pages.json`), or "Cancel it for me": a cloud browser (Kernel or Browserbase) where the user logs in and an AI agent clicks, asking before every click that is not plain navigation (`docs/HOSTED.md`).
- **Renewal reminders**: a Renewals list and a calendar file made on the device; optional e-mails before a renewal (daily cron, Resend, one-click unsubscribe), which work only when `RESEND_API_KEY`, `REMINDER_FROM`, `CRON_SECRET` and `SITE_URL` are set.
- **Accounts and guests**: e-mail and password (Firebase), or "Try without an account" (a Firebase anonymous session). "Delete my data" sends a deletion request; the team deletes by hand within 30 days. Nothing is ever deleted automatically.
- **Installable**: a web app manifest, icons and a minimal service worker (it caches the app files and shows an offline page; it never touches `/api/*`); install guide at `/install`.

## Repository
| Where | What |
|---|---|
| `public/` | the static site (no build step except content-hash stamping): `index.html` + `app.js` (the app), `privacy.html`, `contact.html`, `install.html`, `docs.html`, `redact-lab.html` (a test page for the redactor), styles, `sw.js` |
| `api/` | the six Vercel functions: `agent`, `audit`, `config`, `contact`, `session`, `subs` |
| `src/experiment/` | endpoint logic and the Firestore store (the folder keeps its old name), `src/hosted/` the statement reader and the cancel agent runs, `src/agent/` the agent's tools and gate, `src/reminders.ts` the reminder rules |
| `scripts/` | team tools (below) |
| `tests/` | unit tests and browser tests (`vitest`, Playwright with Chrome) |
| `docs/` | `HOSTED.md` (setup, environment variables, operations), `REDACTOR.md`, `ANONYMIZER.md`, `DEPLOY.md`, and the notes of the local demo |

## Run, test, deploy
```bash
npm install
npm run typecheck                    # tsc --noEmit
npm test                             # vitest run: unit tests and the Chrome UI tests (BROWSER_CHANNEL, default "chrome")
npx vitest run tests/privacy-pages-ui.test.ts   # one file
npm run test:emulator                # the Firestore store against the local emulator (Firebase CLI + Java)
```
The site is static files plus functions, deployed on Vercel from git: a push to `main` is a production deploy (previews are behind Vercel login). Setup of Firebase, the model, Vercel and the optional agent and reminders, and every environment variable: `docs/HOSTED.md` (section "Environment variables"). `.env.example` lists the variables for local use.

## Team scripts (by hand; all but the first two need `FIREBASE_SERVICE_ACCOUNT`)
| Command | Does |
|---|---|
| `npm run redact -- <file>` | redacts a statement on this computer like the browser does |
| `node --import tsx scripts/render-icons.mts` | renders the app icons (`public/icons/*.png`) from their SVGs |
| `npm run inbox` | read-only: contact messages and pending deletion requests |
| `npm run export:data -- <outdir>` | read-only local JSONL dump of all collections (personal data) |
| `npm run delete:account -- <e-mail or uid> [--yes]` | deletes one person's data (`--pending` lists requests, `--request <id>` works from one); dry run unless `--yes`; procedure in `docs/HOSTED.md` |
| `npm run wipe:experiment` | the manual bulk wipe of ALL accounts and data; never run automatically; dry run unless `--yes`; ask the owner first |

## Docs
`docs/HOSTED.md` (the hosted site), `docs/REDACTOR.md` and `docs/ANONYMIZER.md` (on-device removal of personal details), `docs/DEPLOY.md` (caching and the local demo's VM deploy), `docs/PLAN.md`, `docs/DEMO.md`, `docs/DATA-INGESTION.md` (project notes).

---

# The local CS-500 demo (feasibility of the cancel agent)

The repository started as a local MVP to test the **technical feasibility** and **operating cost** of an agent that logs in to a subscription service and walks through its cancellation, stopping before the final confirm click so the account owner approves. That code (`src/cli.ts`, `src/server.ts`, `src/product.ts`, `src/runner.ts`, `src/db.ts`, `src/flows/`, `web/`, `Dockerfile`) is separate from the hosted site above and is described below.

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
