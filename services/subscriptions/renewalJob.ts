import { calculatePrice } from "../pricing/calculatePrice.ts";

export interface Subscription {
  id: string;
  plan: string;
  interval: "monthly" | "yearly";
  unitPrice: number;
  currency: string;
}

export interface Renewal {
  subscriptionId: string;
  plan: string;
  finalPrice: number;
  currency: string;
  taxAmount: number;
}

/** Run the monthly renewal job: every monthly subscription gets a renewal quote. */
export function runMonthlyRenewals(subscriptions: Subscription[]): Renewal[] {
  return subscriptions
    .filter((subscription) => subscription.interval === "monthly")
    .map((subscription) => {
      const breakdown = calculatePrice({
        price: subscription.unitPrice,
        currency: subscription.currency,
        coupon: null,
        applyTax: true
      });
      return {
        subscriptionId: subscription.id,
        plan: subscription.plan,
        finalPrice: breakdown.total,
        currency: breakdown.currency,
        taxAmount: breakdown.taxAmount
      };
    });
}
