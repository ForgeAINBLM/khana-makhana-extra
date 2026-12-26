// Payment gateways. A gateway switches on by itself once its keys are saved as Secrets on the shop's Worker in Cloudflare:
//   Razorpay: RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET
//   PhonePe:  PHONEPE_CLIENT_ID, PHONEPE_CLIENT_SECRET, PHONEPE_CLIENT_VERSION, PHONEPE_WEBHOOK_USER, PHONEPE_WEBHOOK_PASS
//             (add PHONEPE_TEST with the value 1 while using test keys)
// With both saved, set PAY_WITH to "phonepe" to use PhonePe. To add another gateway, copy one block below and keep its four functions:
//   ready(env)  are its keys saved?          start(env, o)  begin a payment of o.paise for o.ref; return what the page needs
//   status(env, p, body)  ask the gateway itself: "Paid", "Waiting" or "Failed"
//   hook(req, env, raw)   check a message really came from the gateway; return { ref } of the payment to look up again
const te = new TextEncoder();
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha = async (s) => hex(await crypto.subtle.digest("SHA-256", te.encode(s)));
const sign = async (key, msg) => { const k = await crypto.subtle.importKey("raw", te.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]); return hex(await crypto.subtle.sign("HMAC", k, te.encode(msg))); };
const same = async (a, b) => (await sha("c" + a)) === (await sha("c" + b)); // compares fixed-length digests, so timing says nothing
async function ask(url, init) {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(15000) }), j = await r.json().catch(() => ({}));
  if (!r.ok) { console.error("gateway", r.status, j?.error?.code || j?.code || ""); throw new Error("gateway"); }
  return j;
}

const razorpay = {
  ready: (env) => !!(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET),
  call: (env, path, body) => ask((env.RAZORPAY_API || "https://api.razorpay.com") + "/v1" + path, { method: body ? "POST" : "GET", headers: { authorization: "Basic " + btoa(env.RAZORPAY_KEY_ID + ":" + env.RAZORPAY_KEY_SECRET), "content-type": "application/json" }, body: body && JSON.stringify(body) }),
  async start(env, o) {
    const j = await this.call(env, "/orders", { amount: o.paise, currency: "INR", receipt: o.id });
    return { ref: j.id, page: { key: env.RAZORPAY_KEY_ID, order_id: j.id, amount: o.paise, currency: "INR", name: o.shop, description: "Order " + o.id } };
  },
  async status(env, p, body) {
    let j = await this.call(env, "/orders/" + encodeURIComponent(p.ref));
    const id = String(body?.razorpay_payment_id || "");
    if (j.status !== "paid" && /^pay_\w+$/.test(id) && (await same(body.razorpay_signature, await sign(env.RAZORPAY_KEY_SECRET, p.ref + "|" + id)))) {
      // Approved by the bank but not collected yet: collect it, then look again.
      try { await this.call(env, `/payments/${id}/capture`, { amount: p.paise, currency: "INR" }); } catch { /* already collected */ }
      j = await this.call(env, "/orders/" + encodeURIComponent(p.ref));
    }
    return j.status === "paid" && j.amount === p.paise && j.currency === "INR" ? "Paid" : "Waiting";
  },
  async hook(req, env, raw) {
    if (!env.RAZORPAY_WEBHOOK_SECRET || !(await same(req.headers.get("x-razorpay-signature"), await sign(env.RAZORPAY_WEBHOOK_SECRET, raw)))) return null;
    const p = JSON.parse(raw).payload || {}; return { ref: p.order?.entity?.id || p.payment?.entity?.order_id || "" };
  },
};

let token = null;
const phonepe = {
  ready: (env) => !!(env.PHONEPE_CLIENT_ID && env.PHONEPE_CLIENT_SECRET),
  base: (env, auth) => env.PHONEPE_API || (env.PHONEPE_TEST ? "https://api-preprod.phonepe.com/apis/pg-sandbox" : "https://api.phonepe.com/apis/" + (auth ? "identity-manager" : "pg")),
  async head(env) {
    if (!token || token.id !== env.PHONEPE_CLIENT_ID || token.until < Date.now() / 1000 + 60) {
      const j = await ask(this.base(env, true) + "/v1/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: env.PHONEPE_CLIENT_ID, client_version: env.PHONEPE_CLIENT_VERSION || "1", client_secret: env.PHONEPE_CLIENT_SECRET, grant_type: "client_credentials" }) });
      token = { id: env.PHONEPE_CLIENT_ID, v: j.access_token, until: Number(j.expires_at) || 0 };
    }
    return { "content-type": "application/json", authorization: "O-Bearer " + token.v };
  },
  async start(env, o) {
    const j = await ask(this.base(env) + "/checkout/v2/pay", { method: "POST", headers: await this.head(env), body: JSON.stringify({ merchantOrderId: o.ref, amount: o.paise, expireAfter: 1200, paymentFlow: { type: "PG_CHECKOUT", merchantUrls: { redirectUrl: o.back } } }) });
    return { ref: o.ref, page: { url: j.redirectUrl } };
  },
  async status(env, p) {
    const j = await ask(`${this.base(env)}/checkout/v2/order/${encodeURIComponent(p.ref)}/status`, { headers: await this.head(env) });
    return j.state === "COMPLETED" && j.amount === p.paise ? "Paid" : j.state === "FAILED" ? "Failed" : "Waiting";
  },
  async hook(req, env, raw) {
    if (!env.PHONEPE_WEBHOOK_USER || !env.PHONEPE_WEBHOOK_PASS || !(await same((req.headers.get("authorization") || "").replace(/^SHA256\s+/i, "").toLowerCase(), await sha(env.PHONEPE_WEBHOOK_USER + ":" + env.PHONEPE_WEBHOOK_PASS)))) return null;
    return { ref: JSON.parse(raw).payload?.merchantOrderId || "" };
  },
};

export const GATEWAYS = { razorpay, phonepe };
export const gateway = (env) => { const w = String(env.PAY_WITH || "").toLowerCase(); return GATEWAYS[w]?.ready(env) ? w : Object.keys(GATEWAYS).find((k) => GATEWAYS[k].ready(env)) || ""; };
