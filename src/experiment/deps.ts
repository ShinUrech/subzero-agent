/**
 * Production wiring: Firebase Admin (verifies login tokens, stores data in Firestore). Needs, as Vercel environment variables:
 *   FIREBASE_SERVICE_ACCOUNT  the service-account JSON (one line)      FIREBASE_WEB_API_KEY  the project's public web API key
 * The first call builds the connection; later calls on a warm instance reuse it. Not tested against a real project.
 */
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { FirestoreStore } from './firestore-store.js';
import type { Deps, Verifier } from './handlers.js';

let cached: Deps | null = null;
export function getDeps(env: NodeJS.ProcessEnv = process.env): Deps {
  if (cached) return cached;
  const raw = env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT is not set');
  const app = getApps()[0] ?? initializeApp({ credential: cert(JSON.parse(raw)) });
  const verify: Verifier = async (token) => {
    const d = await getAuth(app).verifyIdToken(token);
    return { uid: d.uid, email: d.email ?? '' };
  };
  cached = { store: new FirestoreStore(getFirestore(app)), verify, now: () => Date.now(), env: env as Deps['env'], fetch };
  return cached;
}

/** Wraps a handler so a missing or broken Firebase set-up answers with a clear 503 instead of a crash. */
export const withDeps = (fn: (request: Request, d: Deps) => Promise<Response>) => async (request: Request): Promise<Response> => {
  let d: Deps;
  try { d = getDeps(); } catch { return Response.json({ error: 'The site is not set up yet.' }, { status: 503 }); }
  return fn(request, d);
};
