/**
 * Creates the "Subzero ad-free" product and its three monthly CHF prices in your Stripe TEST account, then prints the lines to put into
 * Vercel's environment variables. Refuses anything but a test key. Safe to run twice (prices are found by their lookup key).
 *   STRIPE_SECRET_KEY=sk_test_... npm run stripe:setup
 */
const key = process.env.STRIPE_SECRET_KEY ?? '';
if (!key.startsWith('sk_test_')) { console.error('Set STRIPE_SECRET_KEY to a TEST key (sk_test_...). Live keys are refused on purpose.'); process.exit(1); }
const call = async (path: string, form: Record<string, string>) => {
  const r = await fetch(`https://api.stripe.com/v1/${path}`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) });
  const j = await r.json() as { id?: string; error?: { message?: string } };
  if (!r.ok || !j.id) throw new Error(`${path}: ${j.error?.message ?? r.status}`);
  return j.id;
};
const product = await call('products', { name: 'Subzero ad-free (experiment)' });
const prices = { P290: 290, P390: 390, P590: 590 };
for (const [name, cents] of Object.entries(prices)) {
  const id = await call('prices', { product, currency: 'chf', unit_amount: String(cents), 'recurring[interval]': 'month', lookup_key: `subzero_${name.toLowerCase()}`, transfer_lookup_key: 'true' });
  console.log(`STRIPE_PRICE_${name}=${id}`);
}
console.log('\nAlso set STRIPE_SECRET_KEY (the same test key) and STRIPE_WEBHOOK_SECRET (from the webhook endpoint you add in the Stripe dashboard).');
