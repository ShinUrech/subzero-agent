import { describe, expect, it, vi } from 'vitest';
import { ConfirmRefused, confirmCancellation, issueApproval, verifyApproval } from '../src/guard.js';

const fakeLocator = () => { const click = vi.fn(async () => {}); return { click, loc: { click } as never }; };

describe('approval tokens', () => {
  it('accepts a token for the same run and service', () => {
    expect(verifyApproval(issueApproval(7, 'netflix', 'shin'), 7, 'netflix')).toBe(true);
  });
  it('rejects another run, another service, a tampered or missing token', () => {
    const t = issueApproval(7, 'netflix', 'shin');
    expect(verifyApproval(t, 8, 'netflix')).toBe(false);
    expect(verifyApproval(t, 7, 'github')).toBe(false);
    expect(verifyApproval(t.slice(0, -2) + 'xx', 7, 'netflix')).toBe(false);
    expect(verifyApproval(undefined, 7, 'netflix')).toBe(false);
    expect(verifyApproval('garbage', 7, 'netflix')).toBe(false);
  });
  it('rejects an expired token', () => {
    expect(verifyApproval(issueApproval(1, 'github', 'shin', -1), 1, 'github')).toBe(false);
  });
});

describe('confirmCancellation', () => {
  it('refuses and does NOT click without a valid token', async () => {
    const { click, loc } = fakeLocator();
    await expect(confirmCancellation(loc, undefined, 1, 'netflix')).rejects.toBeInstanceOf(ConfirmRefused);
    await expect(confirmCancellation(loc, issueApproval(2, 'netflix', 'x'), 1, 'netflix')).rejects.toBeInstanceOf(ConfirmRefused);
    expect(click).not.toHaveBeenCalled();
  });
  it('clicks with a valid token', async () => {
    const { click, loc } = fakeLocator();
    await confirmCancellation(loc, issueApproval(1, 'netflix', 'x'), 1, 'netflix');
    expect(click).toHaveBeenCalledOnce();
  });
});
