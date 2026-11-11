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
