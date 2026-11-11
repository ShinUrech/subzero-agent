/**
 * Waits until the owner clicks Cancel on the dashboard (server in AGENT_MODE=session), then prints what the agent needs
 * as one line of JSON and exits. The Claude session running the demo uses this to know when to launch the agent.
 */
const base = process.env.SZ_URL ?? 'http://127.0.0.1:8787';
const deadline = Date.now() + 60 * 60_000;
while (Date.now() < deadline) {
  try {
    const j = (await (await fetch(`${base}/api/pending`)).json()) as { pending: unknown };
    if (j.pending) {
      console.log(JSON.stringify(j.pending));
      process.exit(0);
    }
  } catch { /* server not up yet */ }
  await new Promise((r) => setTimeout(r, 1000));
}
console.log('NO CLICK within 60 minutes');
process.exit(1);
