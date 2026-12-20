const tentativeOpeningEnds = Date.parse("2027-01-02T00:00:00-05:00");

// Keep private preview checkout available for no-charge QA. Once the public
// site actually switches to Live, stop showing the notice immediately.
export function publicCheckoutNotice(mode, { environment = process.env.VERCEL_ENV, now = Date.now() } = {}) {
  if (environment !== "production" || mode === "live") return "";
  const date = now < tentativeOpeningEnds
    ? " We’re aiming for January 1, 2027, but the opening date isn’t confirmed."
    : " The opening date hasn’t been confirmed.";
  return "Online ordering is still being tested and isn’t open yet." + date + " Please don’t enter card details.";
}
