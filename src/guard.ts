/**
 * The ONLY place that may click a final "confirm cancellation" button.
 *
 * It refuses unless it gets an approval token the account owner caused to be issued for this
 * exact run and service. Dry runs never receive a token, so they cannot cancel anything.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Locator } from 'playwright';
import type { Service } from './types.js';

export class ConfirmRefused extends Error {
  constructor(reason: string) {
    super(`Confirm refused: ${reason}`);
    this.name = 'ConfirmRefused';
  }
}

// Per-process secret by default: tokens never outlive the server that issued them.
const SECRET = process.env.APPROVAL_SECRET ?? randomBytes(32).toString('hex');

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const sign = (payload: string) => createHmac('sha256', SECRET).update(payload).digest();

export function issueApproval(runId: number, service: Service, owner: string, ttlMs = 5 * 60_000): string {
  const payload = b64(JSON.stringify({ runId, service, owner, exp: Date.now() + ttlMs }));
  return `${payload}.${b64(sign(payload))}`;
}

export function verifyApproval(token: string | undefined, runId: number, service: Service): boolean {
  if (!token) return false;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return false;
  const expected = sign(payload);
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
  try {
    const p = JSON.parse(Buffer.from(payload, 'base64url').toString()) as {
      runId: number; service: string; exp: number;
    };
    return p.runId === runId && p.service === service && p.exp > Date.now();
  } catch {
    return false;
  }
}

export async function confirmCancellation(
  confirm: Locator,
  token: string | undefined,
  runId: number,
  service: Service,
): Promise<void> {
  if (!verifyApproval(token, runId, service)) throw new ConfirmRefused('no valid owner approval for this run');
  await confirm.click();
}
