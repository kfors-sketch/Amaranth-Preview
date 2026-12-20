import { resend } from "./env.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- Email retry helper (3 attempts, spacing 2s → 5s → 10s) ----
async function sendWithRetry(sendFn, label = "email") {
  const attempts = [0, 2000, 5000, 10000];
  let lastErr = null;

  for (let i = 1; i <= 3; i++) {
    try {
      if (attempts[i] > 0) await sleep(attempts[i]);
      const response = await sendFn();
      // The Resend SDK resolves with {data,error} for HTTP rejections.
      if (response?.error) throw new Error(response.error.message || "email-provider-rejected");
      return { ok: true, attempt: i, result: response?.data ?? response };
    } catch (err) {
      lastErr = err;
      console.error(`Retry ${i} failed for ${label}:`, err);
    }
  }
  return { ok: false, error: lastErr };
}

// ---------------------------------------------------------------------------
// ORDER HASHING (immutable receipt / tamper detection)
// ---------------------------------------------------------------------------


export { sleep, sendWithRetry };
