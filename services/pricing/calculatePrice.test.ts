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
  assert.equal(result.taxAmount, 160);
  assert.equal(result.total, 1759);
  assert.equal(result.finalPrice, 1759);
});
