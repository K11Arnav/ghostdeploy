import { calculatePrice } from "../pricing/calculatePrice.ts";

export interface Quote {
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
    finalPrice: breakdown.total,
    currency: breakdown.currency,
    appliedCoupon: breakdown.appliedCoupon,
    taxAmount: breakdown.taxAmount
  };
}
