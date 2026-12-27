import type { Destination } from './config.js';

export interface Tokens {
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
}
export interface Charge {
  amount: number;
  currency: string;
}
export const emptyTokens: Tokens = {
  input: null,
  output: null,
  cacheRead: null,
  cacheWrite: null,
};
export const count = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
export function reportedCost(value: unknown): Charge | undefined {
  if (
    !value ||
    typeof value !== 'object' ||
    !('amount_millionths' in value) ||
    !('currency' in value)
  )
    return;
  const amount = count(value.amount_millionths);
  if (
    amount === null ||
    typeof value.currency !== 'string' ||
    !/^[A-Z]{3}$/.test(value.currency)
  )
    return;
  return { amount, currency: value.currency };
}
// USD per million tokens; counters are disjoint after protocol normalization.
const rates: Record<string, readonly [number, number, number, number]> = {
  'claude-haiku-4-5-20251001': [1, 5, 0.1, 1.25],
  'claude-sonnet-4-6': [3, 15, 0.3, 3.75],
};
/** Who bills a call: nobody, a subscription allowance or an API provider. */
export type Payer =
  'local' | 'subscription' | Pick<Destination, 'protocol' | 'baseAddress'>;
export function cost(
  payer: Payer,
  model: string,
  tokens: Tokens,
  reported?: Charge,
  listPriceEligible = false,
) {
  if (payer === 'local')
    return { costKind: 'local-zero' as const, amount: 0, currency: null };
  if (payer !== 'subscription' && reported)
    return { costKind: 'reported' as const, ...reported };
  const row = (
    payer === 'subscription'
      ? listPriceEligible
      : payer.protocol === 'anthropic-messages' &&
        payer.baseAddress === 'https://api.anthropic.com'
  )
    ? rates[model]
    : undefined;
  const { input, output, cacheRead, cacheWrite } = tokens;
  if (
    row &&
    input !== null &&
    output !== null &&
    cacheRead !== null &&
    cacheWrite !== null
  ) {
    const amount = Math.round(
      input * row[0] +
        output * row[1] +
        cacheRead * row[2] +
        cacheWrite * row[3],
    );
    if (Number.isSafeInteger(amount))
      return { costKind: 'estimate' as const, amount, currency: 'USD' };
  }
  return { costKind: 'unknown' as const, amount: null, currency: null };
}
