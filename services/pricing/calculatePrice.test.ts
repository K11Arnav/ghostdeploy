import { test } from "node:test";
import assert from "node:assert/strict";
import { calculatePrice } from "./calculatePrice.ts";
import { featureFlags } from "../../config/featureFlags.ts";

test("computes subtotal, tax and total with no coupon", () => {
  const result = calculatePrice({ price: 1999, currency: "USD" });
  assert.equal(result.price, 1999);
  assert.equal(result.currency, "USD");
  assert.equal(result.appliedCoupon, null);
  assert.equal(result.discountAmount, 0);
  assert.equal(result.taxAmount, 160); // round(1999 * 0.08) = round(159.92)
  assert.equal(result.total, 2159);
  assert.equal(result.finalPrice, 2159);
});

test("applies an active coupon discount", () => {
  const result = calculatePrice({ price: 1999, currency: "USD", coupon: "PROMO20" });
  assert.equal(result.appliedCoupon, "PROMO20");
  assert.equal(result.discountAmount, 400); // round(1999 * 0.20) = round(399.8)
  assert.equal(result.taxAmount, 160);
  assert.equal(result.total, 1759);
  assert.equal(result.finalPrice, 1759);
});

test("computes tax before the discount (INC-291 regression)", () => {
  // subtotal 1050, PROMO20 (20%), USD (8%).
  // Clean order: tax = round(1050 * 0.08) = 84, discount = round(1050 * 0.20) = 210.
  const result = calculatePrice({ price: 1050, currency: "USD", coupon: "PROMO20" });
  assert.equal(result.discountAmount, 210);
  assert.equal(result.taxAmount, 84);
  assert.equal(result.total, 924); // 1050 - 210 + 84
  assert.equal(result.finalPrice, 924);
});

test("ignores expired coupons", () => {
  const result = calculatePrice({ price: 1999, currency: "USD", coupon: "LEGACY1" });
  assert.equal(result.appliedCoupon, null);
  assert.equal(result.discountAmount, 0);
  assert.equal(result.total, 2159);
});

test("keeps currency precision in integer minor units", () => {
  const result = calculatePrice({ price: 1999, currency: "EUR" });
  assert.equal(result.currency, "EUR");
  assert.equal(result.taxAmount, 400); // round(1999 * 0.20) = round(399.8)
  assert.equal(result.total, 2399);
  assert.equal(Number.isInteger(result.taxAmount), true);
  assert.equal(Number.isInteger(result.total), true);
});

test("does not apply dynamic coupons when the feature flag is off", () => {
  assert.equal(featureFlags.enableDynamicCoupons, false);
  const result = calculatePrice({ price: 1999, currency: "USD", coupon: "TEN10" });
  assert.equal(result.appliedCoupon, null);
  assert.equal(result.discountAmount, 0);
  assert.equal(result.total, 2159);
});
