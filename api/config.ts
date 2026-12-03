/** Public settings the page needs before login. The web API key is meant to be public (it only identifies the Firebase project). */
export function GET(): Response {
  // `agent` is true only when a cancel-agent worker is connected (none yet), so the page shows the option only when it can work.
  return Response.json({ firebaseApiKey: process.env.FIREBASE_WEB_API_KEY ?? null, agent: !!process.env.AGENT_URL }, { headers: { 'cache-control': 'no-store' } });
}
