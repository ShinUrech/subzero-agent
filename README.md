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
