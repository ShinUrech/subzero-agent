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
In the browser window the audience sees a **red cursor dot** gliding to each button, a **pulse** on every click, and a **banner at the top**
naming the current step; at the end the banner turns amber: "stopped ONE click before cancelling. Waiting for the owner."
The whole run takes about 25 s. Faster or slower: change `DEMO_PACE_MS` (pause around each step) and `BROWSER_SLOWMO_MS` (delay per action).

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
