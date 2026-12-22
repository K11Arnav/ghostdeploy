import { test } from "node:test";
import assert from "node:assert/strict";
import { calculatePrice } from "./calculatePrice.ts";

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
  // INC-291: the discount is rounded first, so tax is charged on the
  // discounted base (1999 - 400 = 1599).
  assert.equal(result.taxAmount, 128); // round(1599 * 0.08) = round(127.92)
  assert.equal(result.total, 1727); // 1599 + 128
  assert.equal(result.finalPrice, 1727);
});

test("applies a dynamic coupon when the feature flag is enabled", () => {
  const result = calculatePrice({ price: 1999, currency: "USD", coupon: "TEN10" });
  assert.equal(result.appliedCoupon, "TEN10");
  assert.equal(result.discountAmount, 200); // round(1999 * 0.10) = round(199.9)
  // INC-291 order: tax is charged on the discounted base (1999 - 200 = 1799).
  assert.equal(result.taxAmount, 144); // round(1799 * 0.08) = round(143.92)
  assert.equal(result.total, 1943); // 1799 + 144
  assert.equal(result.finalPrice, 1943);
});
