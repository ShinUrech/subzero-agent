# Subzero agent

MVP to test the **technical feasibility** and **operating cost** of an agent that logs in to a subscription service and walks through its cancellation, stopping before the final confirm click so the account owner approves.

Part of the CS-500 AI Product Management project (Group 11). The fake-door site and pricing test live in a separate project; this repository only holds the agent.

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

## Status (week 1)
| Part | State |
|---|---|
| Runner, run log (SQLite), report, blockers (captcha / login code / re-ask password / expired session) | Built and tested against a mock site |
| Confirm guard + write-blocking safety net | Built and tested |
| Encrypted session vault | Built and tested |
| AI fallback (text only, OpenAI-compatible, tokens and cost logged) | Built, tested with a fake model; not tried against a real model |
| GitHub and Netflix flows | Written from help pages, **unverified** against live accounts |
| Spotify, Disney+ flows | Not started (need a live walkthrough first) |
| Web UI, API, placeholder ad, approve step | Not started (week 3) |
| Docker image | Draft, never built |
