/**
 * Owner-approval gate for the generic ("any service") agent. Default-deny: a click needs the account owner's approval on the
 * dashboard unless its name is on this short list of purely navigational / dismissive buttons. Names such as "Cancel
 * subscription", "Continue to cancel", "Confirm", "Yes" or "Finish" are NOT on it, so the click that completes a cancellation can
 * never be made without a human saying yes. Heuristic on names (sites differ), so the allow-list is kept deliberately short.
 */
const NAVIGATION = /^(skip|back|close|dismiss|not now|no,? thanks|maybe later|learn more|more|menu|home|help|support|account|my account|account settings|settings|profile|billing|billing (&|and) payments?|payments?|membership|manage (membership|subscription|plan|account)|subscriptions?|plans?|my plans?|overview|details|see details|show more)$/i;

export function needsOwnerApproval(name: string): boolean {
  const n = name.trim().replace(/\s+/g, ' ');
  return n === '' || !NAVIGATION.test(n);
}

/**
 * Choosing an option (a radio button, a checkbox or a dropdown option, e.g. a reason in a cancel survey) always needs the account
 * owner's yes. No option counts as navigation: which option is "plain" cannot be told from its label (a survey reason, "Turn off
 * auto-renew" or "I agree to lose my data" all look alike), so in doubt the owner is asked.
 */
export function choiceNeedsOwnerApproval(_label: string, _option = ''): boolean {
  return true;
}
