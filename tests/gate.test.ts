import { describe, expect, it } from 'vitest';
import { needsOwnerApproval } from '../src/agent/gate.js';

describe('owner-approval gate', () => {
  it.each([
    'Cancel Subscription', 'Cancel membership', 'Continue to Cancel', 'Finish Cancellation', 'Confirm', 'Confirm cancellation', 'Yes',
    'Yes, cancel', 'End membership', 'Continue', 'Next', 'Submit', 'Unsubscribe', 'Downgrade to Free', 'Kündigung abschließen', 'Résilier', '',
    '  cancel  ', 'Delete account', 'Keep subscription',
  ])('needs the owner for "%s"', (name) => expect(needsOwnerApproval(name)).toBe(true));

  it.each([
    'Account', 'my account', 'Manage membership', 'Manage subscription', 'Settings', 'Billing & payments', 'Close', 'Not now', 'No thanks', 'Back', 'Skip',
  ])('lets plain navigation through: "%s"', (name) => expect(needsOwnerApproval(name)).toBe(false));

  it('is not fooled by a navigation word inside a risky name', () => {
    expect(needsOwnerApproval('Account cancellation')).toBe(true);
    expect(needsOwnerApproval('Close account')).toBe(true);
    expect(needsOwnerApproval('Manage subscription and cancel')).toBe(true);
  });
});
