/** Public settings the page needs before login. The web API key is meant to be public (it only identifies the Firebase project). */
export function GET(): Response {
  return Response.json({ firebaseApiKey: process.env.FIREBASE_WEB_API_KEY ?? null }, { headers: { 'cache-control': 'no-store' } });
}
