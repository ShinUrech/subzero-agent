/**
 * Encrypted storage for saved login sessions (cookies), never passwords.
 * AES-256-GCM, key derived from SESSION_PASSPHRASE with scrypt. Files live in ./sessions (git-ignored).
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Service } from './types.js';

const DIR = process.env.SESSIONS_DIR ?? join(process.cwd(), 'sessions');

function key(passphrase: string, salt: Buffer): Buffer {
  return scryptSync(passphrase, salt, 32);
}

export function encryptJson(data: unknown, passphrase: string): Buffer {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(passphrase, salt), iv);
  const enc = Buffer.concat([c.update(JSON.stringify(data), 'utf8'), c.final()]);
  return Buffer.concat([salt, iv, c.getAuthTag(), enc]);
}

export function decryptJson<T>(blob: Buffer, passphrase: string): T {
  const salt = blob.subarray(0, 16);
  const iv = blob.subarray(16, 28);
  const tag = blob.subarray(28, 44);
  const enc = blob.subarray(44);
  const d = createDecipheriv('aes-256-gcm', key(passphrase, salt), iv);
  d.setAuthTag(tag);
  return JSON.parse(Buffer.concat([d.update(enc), d.final()]).toString('utf8')) as T;
}

function passphrase(): string {
  const p = process.env.SESSION_PASSPHRASE;
  if (!p || p.length < 12) throw new Error('Set SESSION_PASSPHRASE (at least 12 characters) to use saved sessions.');
  return p;
}

const file = (service: Service, owner: string) => join(DIR, `${service}.${owner.replace(/[^a-z0-9_-]/gi, '')}.session.enc`);

export function saveSession(service: Service, owner: string, storageState: unknown): string {
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  const f = file(service, owner);
  writeFileSync(f, encryptJson(storageState, passphrase()), { mode: 0o600 });
  return f;
}

export function loadSession(service: Service, owner: string): unknown {
  const f = file(service, owner);
  if (!existsSync(f)) throw new Error(`No saved session for ${service}/${owner}. Run: npm run cli session:capture ${service} --owner ${owner}`);
  return decryptJson(readFileSync(f), passphrase());
}

/** Delete every saved session. Run at the end of the experiment. */
export function wipeSessions(): void {
  rmSync(DIR, { recursive: true, force: true });
}
