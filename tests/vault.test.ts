import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { decryptJson, encryptJson } from '../src/vault.js';

describe('vault', () => {
  it('round-trips and rejects a wrong passphrase', () => {
    const blob = encryptJson({ cookies: [{ name: 'a', value: 'secret' }] }, 'correct horse battery');
    expect(blob.toString('utf8')).not.toContain('secret');
    expect(decryptJson(blob, 'correct horse battery')).toEqual({ cookies: [{ name: 'a', value: 'secret' }] });
    expect(() => decryptJson(blob, 'wrong passphrase!!')).toThrow();
  });

  it('saves a 0600 file, loads it back, and wipe deletes it', async () => {
    process.env.SESSIONS_DIR = join(mkdtempSync(join(tmpdir(), 'sz-')), 'sessions');
    process.env.SESSION_PASSPHRASE = 'a-long-test-passphrase';
    vi.resetModules(); // vault reads SESSIONS_DIR at import time
    const v = await import('../src/vault.js');
    const f = v.saveSession('github', 'shin', { cookies: [], origins: [] });
    expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(v.loadSession('github', 'shin')).toEqual({ cookies: [], origins: [] });
    v.wipeSessions();
    expect(() => v.loadSession('github', 'shin')).toThrow(/No saved session/);
  });
});
