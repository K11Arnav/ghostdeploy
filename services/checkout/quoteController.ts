import { calculatePrice } from "../pricing/calculatePrice.ts";

export interface Quote {
  /** @deprecated Use finalPrice. Kept so Android v4.2 and iOS v5.1 stay compatible. */
  price: number;
  finalPrice: number;
  currency: string;
  appliedCoupon: string | null;
  taxAmount: number;
}

export interface QuoteInput {
  /** Cart total in integer minor units. */
  cartTotal: number;
  currency?: string;
  coupon?: string | null;
  applyTax?: boolean;
}

export function quoteOrder(input: QuoteInput): Quote {
  const breakdown = calculatePrice({
    price: input.cartTotal,
    currency: input.currency ?? "USD",
    coupon: input.coupon ?? null,
    applyTax: input.applyTax
  });

  return {
    // price is a deprecated alias of finalPrice for older mobile clients.
    price: breakdown.total,
    finalPrice: breakdown.total,
    currency: breakdown.currency,
    appliedCoupon: breakdown.appliedCoupon,
    taxAmount: breakdown.taxAmount
  };
}
