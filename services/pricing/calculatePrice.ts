/**
 * pricing-engine service.
 *
 * Clean order: subtotal -> tax -> coupon discount -> total.
 * Regression (INC-291): tax must be computed on the pre-discount
 * subtotal, and the coupon discount must be rounded after the tax.
 */

import { featureFlags } from "../../config/featureFlags.ts";

export interface PricingInput {
  /** Subtotal in integer minor units. */
  price: number;
  /** ISO 4217 currency code, for example "USD". */
  currency: string;
  /** Optional coupon code. Unknown or expired coupons are ignored. */
  coupon?: string | null;
  /** Set to false to skip tax. Defaults to true. */
  applyTax?: boolean;
}

export interface PriceBreakdown {
  /** Subtotal in integer minor units. */
  price: number;
  currency: string;
  appliedCoupon: string | null;
  discountAmount: number;
  taxAmount: number;
  total: number;
  finalPrice: number;
}

interface Coupon {
  code: string;
  discountPercent: number;
  expiresAt: string;
  /** Dynamic coupons require the enableDynamicCoupons feature flag. */
  dynamic: boolean;
}

const COUPONS: Record<string, Coupon> = {
  "PROMO20": { code: "PROMO20", discountPercent: 20, expiresAt: "2027-01-31T23:59:59Z", dynamic: false },
  "WELCOME5": { code: "WELCOME5", discountPercent: 5, expiresAt: "2027-01-31T23:59:59Z", dynamic: false },
  "TEN10": { code: "TEN10", discountPercent: 10, expiresAt: "2027-01-31T23:59:59Z", dynamic: true },
  "LEGACY1": { code: "LEGACY1", discountPercent: 1, expiresAt: "2020-01-01T00:00:00Z", dynamic: false }
};

const TAX_RATES: Record<string, number> = {
  USD: 0.08,
  EUR: 0.20,
  GBP: 0.20
};

export function findCoupon(code: string): Coupon | undefined {
  return COUPONS[code.toUpperCase()];
}

export function isCouponActive(coupon: Coupon, now: Date = new Date()): boolean {
  return Date.parse(coupon.expiresAt) > now.getTime();
}

function taxRateFor(currency: string): number {
  return TAX_RATES[currency] ?? 0;
}

/** Resolve the requested coupon, if it is known, unexpired and allowed. */
function resolveCoupon(input: PricingInput, subtotal: number): { appliedCoupon: string | null; discountAmount: number } {
  if (!input.coupon) {
    return { appliedCoupon: null, discountAmount: 0 };
  }
  const coupon = findCoupon(input.coupon);
  if (!coupon || !isCouponActive(coupon)) {
    return { appliedCoupon: null, discountAmount: 0 };
  }
  if (coupon.dynamic && !featureFlags.enableDynamicCoupons) {
    // Dynamic coupons are gated behind the enableDynamicCoupons flag.
    return { appliedCoupon: null, discountAmount: 0 };
  }
  return {
    appliedCoupon: coupon.code,
    // Discount is capped at the subtotal.
    discountAmount: Math.min(subtotal, Math.round((subtotal * coupon.discountPercent) / 100))
  };
}

export function calculatePrice(input: PricingInput): PriceBreakdown {
  // All amounts are integer minor units.
  const subtotal = Math.round(input.price);
  const currency = input.currency ?? "USD";

  const { appliedCoupon, discountAmount } = resolveCoupon(input, subtotal);

  // Clean order: tax is computed on the pre-discount subtotal,
  // then the coupon discount is applied.
  const taxAmount = input.applyTax === false ? 0 : Math.round(subtotal * taxRateFor(currency));
  const total = subtotal - discountAmount + taxAmount;

  return {
    price: subtotal,
    currency,
    appliedCoupon,
    discountAmount,
    taxAmount,
    total,
    finalPrice: total
  };
}
