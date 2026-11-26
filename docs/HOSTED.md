# Hosted Subzero (Vercel): statement reader + "do you really want to cancel?" + checklist

No browser, no agent, no server of ours: this version runs entirely on Vercel and does not depend on any laptop.
The local demo (`src/server.ts`, `web/`) is separate and unchanged.

## What it does
1. The user drops a bank CSV, or types subscriptions by hand.
2. `POST /api/audit` (`api/audit.ts`) strips the statement (only date, description and amount of repeating spending, `minimizeCsv`), asks a model
   for the subscriptions and returns them. Links come from `public/cancel-pages.json`, never from the model.
3. Cancel -> pop-up "Do you really want to cancel X?" -> checklist with the service's account/cancel page, or the right advice for phone,
   in-person and mail services -> "I cancelled it". Subzero does not cancel anything itself.

## Deploy (not done yet: needs your Vercel login)
Project root = this repo root (`vercel.json` serves `public/` and the function `api/audit.ts`; `.vercelignore` keeps `.env`, `sessions/` and local files out).
```
npm i -g vercel@latest        # the CLI here is old
vercel login && vercel        # first deploy, accept the defaults
vercel env add ACCESS_CODE    # a code you give to classmates (recommended, see below)
vercel env add ANTHROPIC_API_KEY   # option 1: Claude API
# or option 2, EPFL RCP AIaaS (OpenAI-compatible, no tool calling needed for this version):
#   AI_BASE_URL=https://inference-rcp.epfl.ch/v1   AI_MODEL=<a model id from the RCP Model Hub>   AI_API_KEY=<your RCP key>
vercel --prod
```
Optional: `AUDIT_MODEL` (default `claude-sonnet-5-5`; `claude-haiku-5-5` is about 15x cheaper).

## Safety of a public endpoint that spends money
- `ACCESS_CODE`: without it anyone with the link can use up the key. With it, the page asks for the code.
- Set a monthly spend cap on the Claude key (Console) or use the free RCP key.
- There is no per-IP rate limit in the function (serverless instances do not share memory). Add a Vercel Firewall rate-limit rule on `/api/audit`,
  or a small database counter, before sharing the link widely.
- The CSV is never stored or logged by us; it goes to the model provider you configure.

## Status
Tested: the function (stripping, access code, bad input, links from our data, model errors hidden) with a stand-in model, and the page in a real
browser with a mocked reader. **Not tested:** a deploy on Vercel, and a live call to either model backend (no keys yet). The cancel-page addresses
were checked for a response, not for being the right page; `HBO Max` and `The Washington Post` have none (the page offers a search link).
`public/cancel-pages.json` is our own list of addresses and one-line hints; nothing is copied from the skill's guide.
