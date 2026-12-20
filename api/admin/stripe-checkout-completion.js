// Fulfill paid sessions and completed $0 Checkout sessions. Stripe can omit a
// PaymentIntent for a no-cost order, but an unsettled payment must not fulfill.
export function isFulfillableGrandCourtCheckout(session) {
  if (session?.mode !== "payment") return false;
  return session.payment_status === "paid" ||
    (session.payment_status === "no_payment_required" &&
      session.status === "complete" && session.amount_total === 0);
}
