# Subzero agent: build plan

Status: week 1 started. See the status table in the README.

## 1. What we are learning
Can scripted flows with an AI fallback reliably take a user to the final "confirm cancellation" step on real services, and what does each run cost to operate?

Out of scope for this MVP: detection of subscriptions, real ad network, payments, autonomous final click.

## 2. Decisions already made
| Topic | Decision |
|---|---|
| Services | Netflix, Spotify, Disney+, GitHub |
| Approach | One scripted flow per service; AI fallback when a step fails |
| Final click | Never automatic. The owner confirms. |
| Feasible | A service "works" if 4 of 5 dry runs reach the confirm step. MVP succeeds if at least 2 of 4 work and still work after 7 days. A login code typed by the owner counts as a handoff, reported separately. |
| Cost | Log tokens per run, report CHF at list prices, no pass/fail line |
| Modes | Experiment (owners' saved session files, repeated dry runs). Product (one-time form, password in memory only). |
| Stack | TypeScript, Node, Playwright, SQLite; Docker on an EPFL VM |
| Testers | The group only (at most 5 for product mode) |
| Risk handling | Own accounts only, written consent, capped logins, ToS finding reported openly |

## 3. Architecture
```
web (static pages)  ->  api (Fastify)  ->  runner (Playwright)  ->  service website
                                  \->  SQLite (runs, steps, ai_calls)
                                  \->  ai fallback (OpenAI-compatible client)
```
- `flows/<service>.ts`: `login()`, `goToCancel()`, `reachConfirm()`. Each returns the steps taken, handoffs needed, and where it stopped.
- **Safety guard:** the confirm click lives in one function that refuses to run unless a valid owner-approval token exists. Dry runs never have one. Covered by a test against a local mock page.
- `ai/fallback.ts`: on a failed step, send the goal plus trimmed page text (accessibility snapshot) to the model and retry once with its suggestion. Screenshots only if text fails AND the model supports images. Every call is logged.
- Model client is OpenAI-compatible, so EPFL platform and a commercial API are a config change.
- CLI: `session:capture <service>` (owner logs in by hand, we save only the session), `dryrun <service> --n 5`, `wipe` (delete sessions and artifacts).
- Product mode: pick service -> consent and authorization notice -> login form -> placeholder ad (15-30 s) -> progress (owner types 2FA code live) -> approve screen -> result.

## 4. Run log (one row per run)
`service, mode, host (laptop/epfl/vps), started_at, duration_s, reached_confirm, handoff_types, failure_step, failure_reason (captcha | login_code | reauth_prompt | selector_changed | retention_screen | timeout | other), ai_used, ai_calls, tokens_in, tokens_out, cost_chf_list, script_version`

Cost per cancellation = average of `cost_chf_list` over all runs of that service (scripts cost nothing; AI cost appears only when the fallback fires). Also reported: fallback rate (% of runs using AI).

## 5. Test protocol
- 4 services x 5 dry runs, spread over several days, at most 3 logins per account per day.
- Repeat the same runs from laptop, EPFL VM (and a VPS if cheap) to see if the IP type matters.
- Re-run every working service 7 days later with the same saved session, to measure drift.
- One real cancellation per service, at the very end, only if the owner wants it (Disney+ and GitHub).
- Evidence for the report: run-log export, one screen recording per service stopping at the confirm step, failure-reason histogram, cost table.

## 6. Milestones (about 3 weeks, no hard date)
| Week | Deliverable |
|---|---|
| 1 | Repo skeleton, runner, session capture, run log. GitHub and Netflix flows reach confirm on the laptop. Request the EPFL VM and model access. |
| 2 | Spotify and Disney+ flows (live walkthrough first, since their steps are unverified). AI fallback (text). Docker image on the EPFL VM. **Start the 5-run protocol by the end of the week so the 7-day re-run fits.** |
| 3 | Web UI, API, placeholder ad, approve step. Product-mode tests with the group. 7-day re-run. Analysis and write-up. |

## 7. Risks and handling
| Risk | Handling |
|---|---|
| Service suspends an account (bots are banned in their terms) | Own accounts, consent, login cap, test on the least valuable account first |
| Login codes, CAPTCHA, re-ask for password at the cancel step | Counted as handoffs and logged; this is a finding |
| Saved session rejected from a new location | Compare hosts; log `reauth_prompt` |
| Disney+ flow differs from the 2021 guides | Live walkthrough with your own account before scripting |
| EPFL VM or model access delayed | Start on the laptop; VPS as backup; model client is swappable |
| EPFL model lacks tool calling or image input | Text-only fallback is the default design |
| Credentials leaked | Never in git, logs or screenshots; session files encrypted and wiped at the end |
| Accidental real cancellation | Confirm guard plus test; dry runs have no approval token |

## 8. Still to settle (do not block week 1)
- Model name and prices (after the professor's access arrives)
- EPFL VM size and network rules
- Exact selectors (from live walkthroughs)
- Wording of the authorization notice
- Ad length (15-30 s)
