/**
 * Cost of AI calls in CHF at *list prices*, even when the EPFL platform is free, so the result
 * does not depend on a free model. Prices are NOT hard-coded: set them from the provider's price page.
 *   PRICE_IN_CHF_PER_M   price per million input tokens
 *   PRICE_OUT_CHF_PER_M  price per million output tokens
 */
export function costChf(tokensIn: number, tokensOut: number): number | null {
  const pin = Number(process.env.PRICE_IN_CHF_PER_M);
  const pout = Number(process.env.PRICE_OUT_CHF_PER_M);
  if (!Number.isFinite(pin) || !Number.isFinite(pout) || process.env.PRICE_IN_CHF_PER_M === undefined) return null;
  return (tokensIn * pin + tokensOut * pout) / 1_000_000;
}
