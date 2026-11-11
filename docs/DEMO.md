# Live demo: Disney+ cancellation with a visible browser

What the audience sees: the Subzero web page, a short ad, then a real Chrome window where the agent opens Disney+, clicks through the
cancellation pages by itself (slowed down so people can follow), stops before the last button, and asks the owner on the web page.
The owner approves or declines. Rehearsed end to end on 2026-11-11 (declined at the approval screen: nothing cancelled).

## The day before (and again right before going on)
1. **Refresh the Disney+ login.** Saved sessions expire (it expired after the account was reactivated):
   `cd ~/subzero-agent && npm run cli -- session:capture disney --owner shin --auto`   (log in in the window that opens)
2. **Rehearse the safe way:** `npm run cli -- dryrun disney --owner shin --headed --slowmo 700 --pace 1800`  (stops before the last button, cancels nothing).
3. Check the account is active: the subscription page must show a "Cancel Subscription" button.

## Start the demo server
```bash
cd ~/subzero-agent
DEMO_OWNER=shin HEADED=1 BROWSER_SLOWMO_MS=700 DEMO_PACE_MS=1800 TESTER_PASSCODE=<pick one> npm run serve
# open http://127.0.0.1:8787  (local only; do not expose it)
```
On the page: pick Disney+, type any name and the passcode, tick the consent box, press **"Demo: use the saved login (no password)"**.
Watch the 15 s placeholder ad, then the Chrome window opens and the live checklist fills in
(open subscription page, start cancellation, continue past the retention offer, reach confirm step).
The browser window shows only the real Disney+ pages, with a pause around every step (nothing is added to the page). Faster or slower: change `DEMO_PACE_MS` (pause around each step) and `BROWSER_SLOWMO_MS` (delay per action).

## The decision moment (say this out loud)
"The agent has stopped one click before cancelling. It will not press the last button unless I approve it."
- **Safe version (recommended if anything feels off):** press **No, stop**. Nothing is cancelled. The log shows `reached_confirm = 1, confirmed = 0`.
- **Real version:** press **Yes, cancel it**. This presses Disney's last button once. Disney normally keeps access until the end of the billing
  period and the subscription can be restarted from the account page. Two things are unverified: the last button is currently labelled
  "Continue to Cancel" (it was "Cancel Subscription" 6 days earlier) and we do not know if one more page follows it. If the page after the click
  is not Disney's success page, the web page says so ("pressed, but could not see the success page"); keep the browser window in view.

## If something goes wrong on stage
- Login page appears in the browser: the saved session expired. Say so, switch to the recorded run or the `report` output below.
- Disney renamed a button again: the run stops with `selector_changed`. That IS the finding (scripts drift); show `npm run cli -- report`.
- Always have a backup: a screen recording of one full rehearsal, and the results table (`npm run cli -- report`).

## Numbers you can quote (all measured on your own accounts)
- Scripted run to the last step: about 6 s, no AI, no cost.
- AI agent choosing each click from the page's buttons (no script): about 77 s and about 41,000 tokens for 3 steps (includes the agent's own overhead).
- Drift: Disney renamed the final button within 6 days; two scripted runs failed until the flow was updated.
- Spotify's login blocks automated browsers; Netflix and Spotify need a human at the login.
- The AI fallback (repairing a broken step with a model) is built and tested with a fake model only: it needs the EPFL model access.

## After the demo
Delete saved logins: `npm run cli -- wipe`. Stop the server. If a real cancellation was done, check the confirmation email.

## AI-agent version (the one for the class demo)
```bash
cd ~/subzero-agent
DEMO_OWNER=shin HEADED=1 TESTER_PASSCODE=<pick one> npm run serve
# open http://127.0.0.1:8787/dashboard
```
Click **Cancel with Subzero** on Disney+, keep **AI agent (Claude decides every click)** selected, tick consent, Continue.
After the ad, a visible Chrome window opens on your Disney+ account and a real Claude agent (Claude Code, run in the background by the server)
decides each click. Its only tool is `src/agent/browser-tool.ts` (look / click / finish). The tool refuses every click on the service's last pages,
enforced in code, so the final click is only ever made by the server after you press **Yes, cancel it** (guarded by an approval token).
The web page shows the agent's steps with its own one-sentence reasons, then your decision, then what the run cost.

Measured on 2026-11-12 (declined at the approval screen): 5 turns, 76,115 tokens, about US$0.08, about 40 s of agent time, about 55 s from clicking to the approval screen.
- It uses your own Claude Code login and usage. `AI_AGENT=off` disables the AI mode; `AI_AGENT_MODEL=haiku` makes it cheaper and faster (not tested).
- The agent sees only button and link names, never page text or your login.
- If the AI mode misbehaves on stage, pick **Script** in the same dialog: same page, no AI.

## Any service (second half of the subscription skill, supervised)

With the server in session mode and a visible browser (`AGENT_MODE=session HEADED=1 DEMO_OWNER=...`), the Cancel button works for
every row, not only Disney+: it opens the service's cancel page in a fresh Chrome window and an agent (launched by the Claude
session, see `npm run wait`) clicks through it. Safety, all enforced in code (`src/agent/gate.ts`, `src/generic.ts`):
- the agent cannot type, so it never handles credentials: the owner logs in themselves in the window;
- every click whose name is not plainly navigation ("Account", "Manage membership", "Close"...) waits for the owner's "Allow
  this click" on the dashboard; "Cancel subscription", "Confirm", "Finish"... are never clicked without it (default-deny);
- a declined, unanswered (2 min) or unreachable-dashboard click is never made;
- nothing is verified automatically: the owner checks the service and presses "Mark as cancelled".
Limits: the allow-list works on button names, so it is a heuristic; an Allow on the last button really cancels. Use only your own
accounts, and watch the window.
