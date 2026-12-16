import { describe, expect, it } from 'vitest';
import { makeVerifier } from '../src/backend/deps.js';
import { authenticate } from '../src/backend/handlers.js';

// A deleted account's login token stays valid for up to an hour unless the revocation check is on. Without it an open tab re-creates the account's record after "npm run delete:account".
describe('makeVerifier', () => {
  it('asks Firebase to check revocation and maps the token to uid, e-mail and confirmation', async () => {
    const calls: Array<[string, boolean | undefined]> = [];
    const v = makeVerifier({ async verifyIdToken(t, c) { calls.push([t, c]); return { uid: 'u1', email: 'a@b.ch', email_verified: true }; } });
    expect(await v('tok')).toEqual({ uid: 'u1', email: 'a@b.ch', emailVerified: true });
    expect(calls).toEqual([['tok', true]]);
  });
  it('a guest (no e-mail) gets an empty e-mail and is not confirmed', async () => {
    const v = makeVerifier({ async verifyIdToken() { return { uid: 'g1' }; } });
    expect(await v('t')).toEqual({ uid: 'g1', email: '', emailVerified: false });
  });
  it('a deleted or revoked account is refused: the verifier throws and authenticate() gives null (401)', async () => {
    const v = makeVerifier({ async verifyIdToken(_t, check) { if (check) throw Object.assign(new Error('There is no user record'), { code: 'auth/user-not-found' }); return { uid: 'gone' }; } });
    await expect(v('tok')).rejects.toThrow();
    expect(await authenticate(new Request('https://x.test/api/session', { headers: { authorization: 'Bearer tok' } }), v)).toBeNull();
  });
});
