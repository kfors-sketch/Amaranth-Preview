// /api/admin/debug-router.js
import { kv, kvGetSafe, REQ_OK, REQ_ERR } from "./core.js";
import { verifyOrderHash } from "./order-hash.js";
import { authorizeDebugRoute } from "./debug-auth.js";

import {
  handleSmoketest,
  handleLastMail,
  handleTokenTest,
  handleStripeTest,
  handleResendTest,
  handleSchedulerDiagnostic,
  handleOrdersHealth,
  handleItemcfgHealth,
  handleSchedulerDryRun,
  handleChairPreview,
  handleOrderPreview,
  handleWebhookPreview,
} from "../../admin/debug.js";

export async function handleDebugRoute(req, res, ctx = {}) {
  const {
    url,
    type,
    requestId = "",
    requireAdminAuth,
    errResponse,
  } = ctx;

  if (req.method !== "GET") return false;

  const debugAuth = await authorizeDebugRoute({ type, requireAdminAuth, req, res });
  if (!debugAuth.handled) return false;
  if (!debugAuth.authorized) return true;

  if (type === "smoketest") {
    const out = await handleSmoketest();
    return REQ_OK(res, { requestId, ...out });
  }

  if (type === "lastmail") {
    const out = await handleLastMail();
    return REQ_OK(res, { requestId, ...out });
  }

  if (type === "debug_mail_recent") {
    const limitRaw = url.searchParams.get("limit") || "20";
    let limit = Number(limitRaw);
    if (!Number.isFinite(limit)) limit = 20;
    limit = Math.max(1, Math.min(200, Math.floor(limit)));

    let logs = [];
    try {
      logs = await kv.lrange("mail:logs", 0, limit - 1);
    } catch (e) {
      return errResponse(res, 500, "debug-mail-recent-failed", req, e);
    }

    return REQ_OK(res, { requestId, ok: true, limit, logs });
  }

  if (type === "debug_order_hash") {
    const orderId = String(url.searchParams.get("oid") || "").trim();
    if (!orderId) return REQ_ERR(res, 400, "missing-order-id", { requestId });
    const order = await kvGetSafe(`order:${orderId}`, null);
    if (!order) return REQ_ERR(res, 404, "order-not-found", { requestId });
    const verdict = verifyOrderHash(order);
    return REQ_OK(res, {
      requestId, orderId, verified: verdict.ok,
      reason: verdict.ok ? null : verdict.reason || "hash-mismatch",
    });
  }

  if (type === "admin_log_tail") {
    const limit = Math.max(1, Math.min(100, parseInt(url.searchParams.get("limit") || "20", 10) || 20));
    try {
      const logs = await kv.lrange("admin:order_patches", 0, limit - 1);
      return REQ_OK(res, { requestId, ok: true, scope: "court-corrections", logs: logs || [] });
    } catch (err) {
      return errResponse(res, 500, "court-correction-log-unavailable", req, err);
    }
  }

  if (type === "debug_token") {
    const out = await handleTokenTest(req);
    return REQ_OK(res, { requestId, ...out });
  }

  if (type === "debug_stripe") {
    const out = await handleStripeTest();
    return REQ_OK(res, { requestId, ...out });
  }

  if (type === "debug_resend") {
    const out = await handleResendTest(req, url);
    return REQ_OK(res, { requestId, ...out });
  }

  if (type === "debug_scheduler") {
    const out = await handleSchedulerDiagnostic();
    return REQ_OK(res, { requestId, ...out });
  }

  if (type === "debug_orders_health") {
    const out = await handleOrdersHealth();
    return REQ_OK(res, { requestId, ...out });
  }

  if (type === "debug_itemcfg_health") {
    const out = await handleItemcfgHealth();
    return REQ_OK(res, { requestId, ...out });
  }

  if (type === "debug_scheduler_dry_run") {
    const out = await handleSchedulerDryRun();
    return REQ_OK(res, { requestId, ...out });
  }

  if (type === "debug_chair_preview") {
    const id = url.searchParams.get("id") || "";
    const scope = url.searchParams.get("scope") || "full";
    const out = await handleChairPreview({ id, scope });
    return REQ_OK(res, { requestId, ...out });
  }

  if (type === "debug_order_preview") {
    const id = url.searchParams.get("id") || "";
    const out = await handleOrderPreview(id);
    return REQ_OK(res, { requestId, ...out });
  }

  if (type === "debug_webhook_preview") {
    const sessionId =
      url.searchParams.get("session_id") ||
      url.searchParams.get("sessionId") ||
      "";
    const out = await handleWebhookPreview(sessionId);
    return REQ_OK(res, { requestId, ...out });
  }

  return false;
}
