import test from "node:test";
import assert from "node:assert/strict";
import { publicCheckoutNotice } from "../api/admin/public-checkout-notice.js";
import { handleCheckoutRoute } from "../api/admin/checkout-router.js";

test("the January date is tentative and is omitted after it passes", () => {
  const options={environment:"production",now:Date.parse("2026-12-20T12:00:00Z")};
  for(const mode of ["test","live_test"]) {
    const notice=publicCheckoutNotice(mode,options);
    assert.match(notice,/January 1, 2027/);
    assert.match(notice,/isn’t confirmed/);
    assert.match(notice,/don’t enter card details/);
  }
  const after=publicCheckoutNotice("test",{...options, now:Date.parse("2027-01-02T05:00:00Z")});
  assert.doesNotMatch(after,/January 1/);
  assert.match(after,/isn’t open yet/);
});
test("the notice clears when live and does not affect isolated sandbox testing", () => {
  const now=Date.parse("2026-12-20T12:00:00Z");
  assert.equal(publicCheckoutNotice("live",{environment:"production",now}),"");
  assert.equal(publicCheckoutNotice("test",{environment:"preview",now}),"");
});
test("production test mode rejects checkout before Stripe or the order write path", async () => {
  const prior=process.env.VERCEL_ENV;
  const original=globalThis.fetch;
  process.env.VERCEL_ENV="production";
  globalThis.fetch=async()=>{throw Error("No external services in unit tests");};
  let status,body;
  const res={status(n){status=n;return this;},json(v){body=v;return this;}};
  try {
    await handleCheckoutRoute({headers:{}},res,{action:"create_checkout_session",requestId:"fixture"});
    assert.equal(status,503);
    assert.equal(body.error,"checkout-not-open");
    assert.match(body.message,/isn’t open yet/);
  } finally {
    globalThis.fetch=original;
    if(prior===undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV=prior;
  }
});
