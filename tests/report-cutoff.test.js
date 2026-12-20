import test from "node:test";
import assert from "node:assert/strict";
import { collectAttendeesFromOrders } from "../api/admin/order-utils.js";
import { orderReportTimestamp, closingReportPlan, closingReportAcknowledgement } from "../api/admin/report-cutoff.js";

const cutoff = Date.parse("2026-12-21T00:00:00Z");
const line = {itemId:"qa-banquet",itemName:"QA Banquet",category:"banquet",qty:1,meta:{attendeeName:"QA Guest"}};
const order = (id, confirmedAt, created = cutoff - 60000) => ({id, created, confirmedAt, lines:[line]});

test("confirmation windows include their start, exclude their end, and preserve the original order date for manual queries", () => {
  const orders = [order("before",cutoff - 1),order("at",cutoff),order("after",cutoff + 1)];
  const rows = (startMs, endMs, confirmedWindow) => collectAttendeesFromOrders(orders,{startMs,endMs,confirmedWindow});
  assert.deepEqual(rows(cutoff-86400000,cutoff,true).map(r=>r.id),["before"]);
  assert.deepEqual(rows(cutoff,cutoff+86400000,true).map(r=>r.id),["at","after"]);
  assert.equal(rows(cutoff,cutoff+86400000,true)[0].date,new Date(cutoff).toISOString());
  assert.deepEqual(rows(cutoff-86400000,cutoff,false).map(r=>r.id),["before","at","after"]);
  assert.equal(orderReportTimestamp({created:new Date(cutoff).toISOString()}),cutoff);
});

test("closing supplements include newly confirmed orders only, including delays lasting more than a day", () => {
  const before=order("before",cutoff-1);
  const after=order("after",cutoff+3*86400000);
  const first=closingReportPlan([before],null,null);
  assert.equal(first.supplemental,false);
  const saved=closingReportAcknowledgement(first.state,["before"]);
  const addendum=closingReportPlan([before,after],saved,null);
  assert.equal(addendum.supplemental,true);
  assert.deepEqual(addendum.orders.map(o=>o.id),["after"]);
  const complete=closingReportAcknowledgement(saved,["after","after"]);
  assert.deepEqual(complete.coveredOrderIds,["before","after"]);
  assert.deepEqual(closingReportPlan([before,after],complete,null).orders,[]);
});

test("a legacy closing marker keeps earlier orders from being resent without dropping a later confirmation", () => {
  const earlier=order("earlier",cutoff-1);
  const later=order("later",cutoff+1);
  const legacy=closingReportPlan([earlier,later],null,new Date(cutoff).toISOString());
  assert.equal(legacy.supplemental,true);
  assert.deepEqual(legacy.orders.map(o=>o.id),["later"]);
});
