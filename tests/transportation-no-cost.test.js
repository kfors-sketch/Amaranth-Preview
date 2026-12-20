import test from "node:test";
import assert from "node:assert/strict";
import { calculateProcessingFeeCents, resolveCheckoutLines } from "../api/admin/checkout-pricing.js";
import { isFulfillableGrandCourtCheckout } from "../api/admin/stripe-checkout-completion.js";

const id = "airport-transportation";
const line = { itemId:id, itemType:"addon", unitPrice:27, qty:2, meta:{ category:"transportation", passengerCount:2 } };
const item = { id, type:"transportation", active:true, price:0, priceMode:"free", transportation:{enabled:true} };
const quote = (override) => resolveCheckoutLines({ lines:[line], catalogs:{ addon:[{...item,...override}] } })[0];

test("Free and request-only transportation stays at zero with no processing fee", () => {
  assert.equal(quote({}).unitPrice, 0);
  assert.equal(quote({priceMode:"request"}).unitPrice, 0);
  assert.equal(calculateProcessingFeeCents(0), 0);
});
test("Fixed transportation uses the configured price, and disabled transportation stays unavailable", () => {
  const fixed = quote({priceMode:"fixed",price:15});
  assert.equal(fixed.unitPrice,15);
  assert.equal(fixed.qty*fixed.unitPrice,30);
  assert.throws(() => quote({transportation:{enabled:false}}), /item-unavailable/);
  assert.throws(() => quote({type:"fixed",priceMode:"fixed"}), /invalid-price/);
});
test("Fulfill only paid and explicitly complete no-cost Checkout sessions", () => {
  const zero={mode:"payment",status:"complete",payment_status:"no_payment_required",amount_total:0};
  assert.ok(isFulfillableGrandCourtCheckout(zero));
  assert.ok(isFulfillableGrandCourtCheckout({...zero,payment_status:"paid",amount_total:5000}));
  for (const x of [{status:"open"},{payment_status:"unpaid"},{amount_total:5000},{amount_total:null},{mode:"setup"}]) {
    assert.equal(isFulfillableGrandCourtCheckout({...zero,...x}),false);
  }
});
