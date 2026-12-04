/**
 * A bank statement redacted on the user's device (public/redactor.js: the holder's name, address, IBAN, account and card numbers ...
 * replaced by tags such as [NAME]). Shared by the pilot (/api/study action 'detect') and the product's opt-in path (/api/audit with
 * `statement`). The server runs the same redactor over it once more (without the name the user typed, which never leaves the device).
 * Vercel: every function that imports this needs `includeFiles: public/redactor.js` (vercel.json).
 */
export const MIN_STATEMENT = 20, MAX_STATEMENT = 150_000;   // characters

type Redactor = { redact(i: { text: string }): { text: string } };
let redactor: Redactor | null = null;
/**
 * A statement redacted on the device: the redactor runs over it once more here (patterns with check digits, labels, the address
 * block), in case the browser missed something or was bypassed. Too short, too long or not text: refused.
 */
export async function checkRedacted(statement: unknown): Promise<string | null> {
  if (typeof statement !== 'string' || statement.trim().length < MIN_STATEMENT || statement.length > MAX_STATEMENT) return null;
  if (!redactor) {
    // @ts-expect-error plain browser script without types: it sets globalThis.SZRedact
    await import('../../public/redactor.js');
    redactor = (globalThis as unknown as { SZRedact: Redactor }).SZRedact;
  }
  return redactor.redact({ text: breakLongRuns(statement.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')) }).text;
}

/**
 * A few of the redactor's patterns take time that grows with the square of a run without a break: the e-mail pattern over letters, digits, dots and dashes
 * with no "@" (150,000 of them took 11 s), the masked-card pattern over "*", "X" or "•", and a run of spaces. A statement never has such runs, but anyone
 * logged in could send one. So they are broken up first: a space after every 256 characters of such a run, and a run of spaces (not line breaks) made one
 * space. Nothing a pattern looks for is that long (an e-mail address has at most 254 characters, an IBAN 34), so what is found stays the same.
 */
export const breakLongRuns = (text: string): string => text
  .replace(/[^\S\n]{256,}/g, ' ')
  .replace(/[\w.+-]{256}(?=[\w.+-])/g, '$& ')
  .replace(/[Xx*•]{256}(?=[Xx*•])/g, '$& ');

/** Put before the statement in the model's user message. */
export const STATEMENT_NOTE = 'Here is the bank statement. On the user\'s device the account holder\'s personal data was replaced by tags such as [NAME], [ADDRESS], [IBAN], [ACCOUNT NO], [CARD NO]; ignore the tags. Rows and columns are otherwise as the bank wrote them (PDF pages as lines, cells separated by " | ").';
