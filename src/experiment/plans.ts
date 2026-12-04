/** The three "remove ads" monthly prices under test. Each account gets exactly one, for life. */
export const ARMS = ['p290', 'p390', 'p590'] as const;
export type Arm = (typeof ARMS)[number];
export const PRICE_CHF: Record<Arm, number> = { p290: 2.9, p390: 3.9, p590: 5.9 };
export const isArm = (x: unknown): x is Arm => (ARMS as readonly unknown[]).includes(x);

/** The two privacy screens under test (from the pilot): "review" = summary + tick list + exact rows, "summary" = the summary only. One per account, for life. */
export const VARIANTS = ['review', 'summary'] as const;
export type Variant = (typeof VARIANTS)[number];
export const isVariant = (x: unknown): x is Variant => (VARIANTS as readonly unknown[]).includes(x);
