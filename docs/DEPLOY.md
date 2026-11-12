# Deploying product mode on the EPFL VM (draft, untested)

Needs: Linux, Docker, outbound HTTPS, one inbound HTTPS port. Ask IT for a DNS name or use the VM's address.

1. Copy `.env.example` to `.env`; set `TESTER_PASSCODE`, `SESSION_PASSPHRASE`, `HOST_LABEL=epfl`, and `AI_*` once model access exists. Never commit `.env`.
2. Build and run (check the base image tag in the Dockerfile first):
   `docker build -t subzero-agent .` then
   `docker run -d --restart unless-stopped --env-file .env -p 127.0.0.1:8787:8787 -v subzero-data:/app/data subzero-agent`
3. Put HTTPS in front with a reverse proxy, for example Caddy: `your-host.example { reverse_proxy 127.0.0.1:8787 }`.
   Never expose port 8787 over plain HTTP: the form carries passwords.
4. Dry-run protocol on the VM: `docker exec -it <container> npx tsx src/cli.ts dryrun github --owner <name> --host epfl --n 5`
   (log in first with `session:capture` on a machine with a screen, then copy the encrypted session file in, or capture it over a remote display).
5. At the end of the experiment: `npx tsx src/cli.ts wipe`, delete the Docker volume, and delete `.env`.

Checks before testers use it: HTTPS works, wrong passcode is refused, the ad screen waits 15 s, and a run on your own throwaway account stops at the confirm step.

## Hosted statement reader (the subscription-audit skill through the Claude API)

The dashboard's "Add your bank statement" step can run without Claude Code. The server sends the skill's own files
(`SKILL.md` + `references/common-services.md`) as a cached system prompt, plus the statement, to the Messages API and gets
schema-constrained JSON back. Only the analysis runs this way; cancelling stays on our guarded flows on the VM.

| Env | Meaning |
|---|---|
| `AUDIT_BACKEND=api` | Use the Messages API (needs `ANTHROPIC_API_KEY`, set in the environment only). Default is the local `claude` command (demo). |
| `SKILL_DIR` | Folder of the skill (default `~/.claude/skills/subscription-audit`) containing `SKILL.md` and `references/common-services.md`. On the VM, copy that folder from the dev machine. The skill is third-party and has no licence file, so it is not copied into this repo; credit its author in the report. |
| `AUDIT_MODEL` | Default `claude-sonnet-5-5`; try `claude-haiku-5-5` and compare the lists. |
| `AUDIT_PUBLIC=1` | Let other computers upload (hosted site). Limits: `AUDIT_PER_IP_HOUR` (5), `AUDIT_PER_DAY` (200). Also set a monthly spend cap on the API key in the Console. |

Privacy (`minimizeCsv` in `src/audit.ts`, applied to both backends): only a date, a scrubbed description and the amount leave the
server. Other columns (IBAN, account, balance, names, references) are dropped; only spending that repeats (same merchant
twice or more) is kept, so one-off payments, transfers, standing orders and incoming money (salary) are removed; IBANs, card
digits, e-mails and phone/reference numbers are cut from descriptions. If the date/description/amount columns are not found
it refuses and sends nothing. Limits: a monthly payment to a named person (rent) keeps its description, and a yearly charge
that appears only once in the file is dropped (a 12+ month export with two yearly charges is fine). The temp file is deleted
right after. The UI says what is removed.
Not yet run against the live API (no key on the dev machine): do the sample-statement comparison from the plan first.

## Agent without Claude Code (`AGENT_MODE=api`) and what a user costs

Three ways to run the cancellation agent (`AGENT_MODE`):
| Mode | Who drives the browser | Needs |
|---|---|---|
| `session` (the class demo) | the Claude Code session that watches `npm run wait` and launches the agent | a Claude Code session |
| `spawn` (default when `claude` exists) | the server starts `claude -p` | Claude Code installed and logged in on the server |
| `api` | the server itself, a Claude API tool loop (`src/agent/api-agent.ts`) | `ANTHROPIC_API_KEY` only (`AGENT_API_MODEL`, default `claude-sonnet-5-5`; try `claude-haiku-5-5`) |

All three use the same guarded actions (`src/agent/actions.ts`): no click on a stop page; for any-service runs, no risky click without the owner's yes.
Status of `api`: unit-tested with a scripted stand-in for the API, plus one integration test in a real browser; **never run against the live API** (no key yet).

### Cost per user (estimates unless marked measured)
Measured sizes: audit prompt (skill + instructions) about 2.3k tokens; a 10-month real statement after stripping about 3.6k tokens; agent tools + prompt about 0.5k tokens.

| Step | Measured with Claude Code (`claude -p`) | Estimated on the API, Sonnet 5.5 ($2 / $10 per MTok) | Haiku 5.5 ($0.10 / $0.50) |
|---|---|---|---|
| Read the statement (once) | US$0.12 (sample), US$0.18 (real statement) | about US$0.03 to 0.06 | about US$0.002 |
| One guarded cancellation walk (about 5 turns) | US$0.06 to 0.08, 41k to 76k tokens | about US$0.03 | about US$0.002 |
| One supervised any-service run (about 8 to 12 turns, login waits) | not measured | about US$0.08 to 0.12 | about US$0.006 |
| Scripted flow (no AI) | US$0 | US$0 | US$0 |

A user who reads one statement and cancels three subscriptions: about US$0.13 (Sonnet, guarded walks), about US$0.01 (Haiku), about US$0.04 or less with scripted flows. The API figures assume about 500 tokens per page listing, about 300 output tokens per turn (low effort) and no prompt caching: they need one live run to confirm. The "free with ads" model only works if an ad (order of magnitude US$0.01, an assumption, not measured) covers this: scripted flows or Haiku first, the Sonnet agent as fallback.
