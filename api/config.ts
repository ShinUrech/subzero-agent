import { agentBy, agentOn } from '../src/hosted/kernel.js';

/** Public settings the page needs before login. The web API key is meant to be public (it only identifies the Firebase project). */
export function GET(): Response {
  // `agent` is true only when the hosted cancel agent has its keys (a Kernel or Browserbase browser + Claude, same test as deps.ts), so the page shows the option only when it can work.
  // `agentBy` names who runs the browser, so the page says the right thing about it.
  return Response.json({ firebaseApiKey: process.env.FIREBASE_WEB_API_KEY ?? null, agent: agentOn(process.env), agentBy: agentBy(process.env) }, { headers: { 'cache-control': 'no-store' } });
}
