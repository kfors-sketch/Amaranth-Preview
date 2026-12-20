function timestamp(value) {
  if (value == null || value === "") return NaN;
  const number = typeof value === "number" ? value : /^\d+$/.test(String(value)) ? Number(value) : Date.parse(value);
  return Number.isFinite(number) && number > 0 ? number : NaN;
}

// New Stripe orders carry the immutable time at which the order was first saved.
// Manual and older records retain their existing reporting date.
export function orderReportTimestamp(order) {
  const confirmed = timestamp(order?.confirmedAt);
  return Number.isFinite(confirmed) ? confirmed : timestamp(order?.created);
}

export function closingReportPlan(orders, saved, legacySentAt) {
  const state = saved ?? {
    initialSent: Boolean(legacySentAt),
    legacyThrough: timestamp(legacySentAt) || 0,
    coveredOrderIds: [],
  };
  const covered = new Set(state.coveredOrderIds || []);
  const legacyThrough = Number(state.legacyThrough) || 0;
  return {
    state,
    supplemental: Boolean(state.initialSent),
    orders: orders.filter(order => {
      if (!order?.id || order.deleted || covered.has(String(order.id))) return false;
      const confirmed = orderReportTimestamp(order);
      return !legacyThrough || !Number.isFinite(confirmed) || confirmed >= legacyThrough;
    }),
  };
}

export function closingReportAcknowledgement(state, reportedOrderIds) {
  return {
    ...state,
    initialSent: true,
    coveredOrderIds: [...new Set([...(state.coveredOrderIds || []), ...(reportedOrderIds || [])])],
  };
}
