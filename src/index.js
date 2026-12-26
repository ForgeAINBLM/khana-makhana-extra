// Khana Makhana: the same server runs behind the shop, the admin app and the partner site, and all three share one D1 database.
// SITE in wrangler.jsonc says which of the three this copy is: shop, admin or partners.
// Shoppers' names, phones and addresses are never sent here: the shop passes them only in the WhatsApp message the buyer sends.

import { GATEWAYS, gateway } from "./pay.js";

const te = new TextEncoder();
const HOUR = 3600e3, SESSION = 12 * HOUR;
const APPS = "office/main/apps"; // the admin panel's list of partner sign-ups is the partner site's own list

class Bad extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }
const bad = (m, s = 400, c = "invalid_argument") => { throw new Bad(s, c, m); };
const json = (d, status = 200, h = {}) => new Response(JSON.stringify(d), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", ...h } });
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha = async (s) => hex(await crypto.subtle.digest("SHA-256", te.encode(s)));
const same = async (a, b) => { const [x, y] = await Promise.all([sha(String(a)), sha(String(b))]); let d = 0; for (let i = 0; i < 64; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i); return d === 0; };
const b64d = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)), b64e = (b) => btoa(String.fromCharCode(...new Uint8Array(b)));
async function hmac(key, msg) { const k = await crypto.subtle.importKey("raw", te.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]); return hex(await crypto.subtle.sign("HMAC", k, te.encode(msg))); }
const isObj = (o) => !!o && typeof o === "object" && !Array.isArray(o);
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const str = (v, n) => String(v ?? "").trim().slice(0, n);

const metaGet = async (env, k) => (await env.DB.prepare("SELECT v FROM meta WHERE k=?").bind(k).first())?.v ?? null;
const bump = (env) => env.DB.prepare("UPDATE meta SET v=CAST(v AS INTEGER)+1 WHERE k='rev'");
const getDoc = async (env, c, i) => { const r = await env.DB.prepare("SELECT data FROM docs WHERE coll=? AND id=?").bind(c, i).first(); return r ? JSON.parse(r.data) : null; };
const putStmt = (env, c, i, d) => env.DB.prepare("INSERT INTO docs (coll,id,data) VALUES (?,?,?) ON CONFLICT(coll,id) DO UPDATE SET data=excluded.data").bind(c, i, JSON.stringify(d));
const putDoc = (env, c, i, d) => env.DB.batch([putStmt(env, c, i, d), bump(env)]);

/* ---------- who is asking ---------- */
const cookies = (req) => Object.fromEntries((req.headers.get("cookie") || "").split(/;\s*/).map((p) => { const i = p.indexOf("="); return [p.slice(0, i), p.slice(i + 1)]; }));
const cookie = (url, n, v, age) => `${n}=${v}; Path=/; Max-Age=${age}; HttpOnly; SameSite=Lax${url.protocol === "https:" ? "; Secure" : ""}`;
// The cookie is a random secret; everyone else only ever sees the id made from it.
const whoIs = async (req) => { const c = cookies(req).km_id; return c && /^[0-9a-f]{64}$/.test(c) ? "v" + (await sha("km:" + c)).slice(0, 31) : null; };
async function signKey(env) {
  let k = await metaGet(env, "sign_key");
  if (!k) { await env.DB.prepare("INSERT OR IGNORE INTO meta (k,v) VALUES ('sign_key',?)").bind(hex(crypto.getRandomValues(new Uint8Array(32)))).run(); k = await metaGet(env, "sign_key"); }
  return k + "|" + (env.ADMIN_PASSWORD || (await metaGet(env, "admin_pw")) || ""); // a new password ends old logins
}
async function isAdmin(req, env) { if (env.SITE === "shop") return false; // nobody is ever admin on the public shop itself
  const [exp, sig] = (cookies(req).km_admin || "").split("."); return !!sig && Number(exp) > Date.now() && same(sig, await hmac(await signKey(env), "admin." + exp)); }
async function passOk(env, email, pw) {
  const e = await same(email.trim().toLowerCase(), (env.ADMIN_EMAIL || (await metaGet(env, "admin_email")) || "").trim().toLowerCase());
  if (env.ADMIN_PASSWORD) return (await same(pw, env.ADMIN_PASSWORD)) && e;
  const raw = await metaGet(env, "admin_pw"); if (!raw) return false;
  const c = JSON.parse(raw), k = await crypto.subtle.importKey("raw", te.encode(pw), "PBKDF2", false, ["deriveBits"]);
  return (await same(b64e(await crypto.subtle.deriveBits({ name: "PBKDF2", salt: b64d(c.salt), iterations: c.iter, hash: "SHA-256" }, k, 256)), c.hash)) && e;
}
async function start(env, url) { const exp = Date.now() + SESSION; return json({ ok: true }, 200, { "set-cookie": cookie(url, "km_admin", exp + "." + (await hmac(await signKey(env), "admin." + exp)), SESSION / 1000) }); }
async function limit(req, env, what, max, ms) {
  const now = Date.now(), k = what + ":" + (await hmac(await signKey(env), req.headers.get("cf-connecting-ip") || "local")).slice(0, 24);
  const r = await env.DB.prepare("INSERT INTO hits (k,n,until) VALUES (?1,1,?2) ON CONFLICT(k) DO UPDATE SET n=CASE WHEN until<?3 THEN 1 ELSE n+1 END, until=CASE WHEN until<?3 THEN ?2 ELSE until END RETURNING n").bind(k, now + ms, now).first();
  if (Math.random() < 0.02) await env.DB.prepare("DELETE FROM hits WHERE until<?").bind(now).run();
  if (r.n > max) bad("Too many tries. Wait a while and try again.", 429, "rate_limited");
}

/* ---------- reading ---------- */
const PUBLIC = new Set(["products", "settings", "shown", "often", "combos"]);
function split(path) {
  if (typeof path !== "string" || path.length > 300 || !/^[\w.:@+~-]+(\/[\w.:@+~-]+)*$/.test(path)) bad("Bad path");
  if (path === APPS || path.startsWith(APPS + "/")) path = "applications" + path.slice(APPS.length);
  const a = path.split("/");
  return a.length % 2 ? { coll: path } : { coll: a.slice(0, -1).join("/"), id: a.at(-1) };
}
async function read(req, env, me, boss, q) {
  const { coll, id } = split(q.p), open = boss || PUBLIC.has(coll);
  // A shopper can look up one coupon by its exact code, never the list.
  if (id && coll === "coupons" && !boss) { await limit(req, env, "coupon", 40, HOUR); return { d: await getDoc(env, coll, id) }; }
  if (id) { if (!open && !(["orders", "reviews", "applications"].includes(coll) && id === me)) return { e: "denied" }; return { d: await getDoc(env, coll, id) }; }
  let rows;
  if (open) rows = (await env.DB.prepare(q.by === "at" ? "SELECT id,data FROM docs WHERE coll=? ORDER BY json_extract(data,'$.at') DESC LIMIT ?" : "SELECT id,data FROM docs WHERE coll=? LIMIT ?").bind(coll, Math.min(num(q.n) || 5000, 5000)).all()).results;
  else if (coll === "status" || coll === "got" || coll === "payments") { // visitors see progress only for their own orders and sign-ups
    if (!me) return { d: [] };
    const ids = [`app-${me}-sourcers`, `app-${me}-regulars`, ...Object.keys((await getDoc(env, "orders", me))?.orders || {})].slice(-90);
    if (coll === "got") { const a = (await getDoc(env, "applications", me)) || {}; return { d: Object.keys(a).map((c) => ({ id: me + "-" + c, d: { for: a[c].at } })) }; }
    rows = (await env.DB.prepare(`SELECT id,data FROM docs WHERE coll=? AND id IN (${ids.map(() => "?").join(",")})`).bind(coll, ...ids).all()).results;
  } else return { e: "denied" };
  if (coll === "got") { const l = (await env.DB.prepare("SELECT id,data FROM docs WHERE coll='applications'").all()).results; return { d: l.flatMap((r) => { const a = JSON.parse(r.data); return Object.keys(a).map((c) => ({ id: r.id + "-" + c, d: { for: a[c].at } })); }) }; }
  return { d: rows.map((r) => ({ id: r.id, d: JSON.parse(r.data) })) };
}

/* ---------- what visitors may send ---------- */
async function saveOrders(req, env, me, boss, body) {
  const doc = (await getDoc(env, "orders", me)) || { orders: {} }, fresh = Object.values(isObj(body.orders) ? body.orders : {}).filter((o) => isObj(o) && !Object.hasOwn(doc.orders, o.id));
  if (fresh.length !== 1) bad("Send one new order");
  if (Object.keys(doc.orders).length >= 300) bad("Too many orders");
  await limit(req, env, "order", 15, HOUR);
  const o = fresh[0], set = (await getDoc(env, "settings", "shop")) || {};
  if (!/^M[A-Z0-9]{4,9}$/.test(o.id)) bad("Bad order number");
  if ((set.soon !== false && !boss) || set.closed) bad("The shop is not taking orders right now", 409, "changed");
  if (!Array.isArray(o.items) || !o.items.length || o.items.length > 60) bad("No items");
  const items = [], seen = new Set(), want = {}, left = {}; let sum = 0;
  for (const i of o.items) {
    if (i?.combo) { // a box the buyer filled: every pack must be one the owner allows, and in stock
      const c = await getDoc(env, "combos", String(i.combo)), n = num(i.qty), P = Array.isArray(i.picks) ? i.picks.map(String) : [];
      if (!c || c.show === false || !Number.isInteger(n) || n < 1 || n > 50 || P.length !== num(c.n) || P.length > 20) bad("A combo in the cart is no longer available", 409, "changed");
      const names = {};
      for (const k of P) {
        const [a, b] = k.split("~"), p = await getDoc(env, "products", a), s = p?.packs?.find((x) => x.id === b);
        if (!s || p.show === false || !(c.picks || []).includes(k)) bad("A combo in the cart is no longer available", 409, "changed");
        want[k] = (want[k] || 0) + n; left[k] = num(s.stock); const nm = `${p.name} ${num(s.g) >= 1000 ? num(s.g) / 1000 + " kg" : num(s.g) + " g"}`; names[nm] = (names[nm] || 0) + 1;
      }
      items.push({ combo: String(i.combo), name: c.name, g: 0, price: num(c.price), qty: n, picks: P, has: Object.entries(names).map(([k, v]) => `${v} × ${k}`).join(", ") }); sum += n * num(c.price); continue;
    }
    const p = await getDoc(env, "products", String(i?.pid)), s = p?.packs?.find((x) => x.id === i.pk), n = num(i.qty), k = i?.pid + "~" + i?.pk;
    if (!s || p.show === false || !Number.isInteger(n) || n < 1 || n > num(s.stock) || seen.has(k)) bad("Something in the cart is no longer available", 409, "changed");
    seen.add(k); want[k] = (want[k] || 0) + n; left[k] = num(s.stock); items.push({ pid: String(i.pid), pk: s.id, name: p.name, g: num(s.g), price: num(s.price), qty: n }); sum += n * num(s.price);
  }
  if (Object.keys(want).some((k) => want[k] > left[k])) bad("Something in the cart is no longer available", 409, "changed");
  let off = 0, code = "";
  if (o.code) {
    code = String(o.code); const c = /^[A-Z0-9]{3,20}$/.test(code) ? await getDoc(env, "coupons", code) : null, today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    if (!c || c.on === false || (c.last && c.last < today) || sum < num(c.min)) bad("That coupon no longer applies", 409, "changed");
    off = Math.min(sum, c.type === "₹ off" ? num(c.val) : Math.round((sum * Math.min(100, num(c.val))) / 100));
  }
  const gfee = o.gift === true ? num(set.giftFee) : 0, free = num(set.freeAbove), fee = free && sum >= free ? 0 : num(set.fee), total = sum - off + fee + gfee;
  const pay = ["Cash on delivery", "UPI on delivery", ...(gateway(env) ? ["Pay online now"] : set.upi || set.payLink ? ["Pay now by UPI"] : [])].find((x) => x === o.pay);
  if (!pay) bad("That way of paying is not available now", 409, "changed");
  if (sum < num(set.minOrder) || Math.abs(total - num(o.total)) > 0.005) bad("Prices have changed", 409, "changed");
  try { await env.DB.prepare("INSERT INTO order_ids (id) VALUES (?)").bind(o.id).run(); } catch { bad("Please try again", 409, "changed"); }
  // Only these fields are kept, so a buyer's personal details can't end up here.
  doc.orders[o.id] = { id: o.id, at: new Date().toISOString(), pay, items, fee, ...(off && { off, code }), ...(o.gift === true && { gift: true, gfee }), total };
  await putDoc(env, "orders", me, doc);
}
const SURVEY = ["taste", "fresh", "pack", "again", "next"];
async function saveReview(req, env, me, body) {
  await limit(req, env, "review", 20, HOUR);
  const doc = (await getDoc(env, "reviews", me)) || { r: {} }, orders = (await getDoc(env, "orders", me))?.orders || {}, L = Object.entries(isObj(body.r) ? body.r : {}).slice(0, 5);
  for (const [id, x] of L) {
    if (!Object.hasOwn(orders, id) || (await getDoc(env, "status", id))?.s !== "Delivered") bad("Only delivered orders can be reviewed", 403, "denied");
    const stars = num(x?.stars), text = str(x?.text, 1000), name = str(x?.name, 80);
    if (![1, 2, 3, 4, 5].includes(stars) || !text || !name) bad("Fill in the review");
    const mine = new Set(orders[id].items.flatMap((i) => (i.picks ? i.picks.map((k) => k.split("~")[0]) : [i.pid])));
    const each = Object.fromEntries(Object.entries(isObj(x.each) ? x.each : {}).filter(([k, v]) => mine.has(k) && [1, 2, 3, 4, 5].includes(v)));
    doc.r[id] = { stars, text, name, each, survey: Object.fromEntries(SURVEY.map((k) => [k, str(x.survey?.[k], 300)])), at: new Date().toISOString() };
  }
  if (L.length) await putDoc(env, "reviews", me, doc);
}
const WHO = "name,biz,phone,wa,email,call,address,city,", IN = WHO + "district,state,pin,gst,fssai,", OUT = WHO + "country,region,post,reg,", BUY = "kind,every,want,notes";
const FORM = { sourcers: [IN + "kind,grades,rate,cap,notes", OUT + "kind,grades,usd,cap,moq,port,lic,notes"], regulars: [IN + BUY, OUT + BUY] };
const USUAL = ["7", "14", "m", "1", "3"], isOften = (k) => { const m = /^(?:([1-9]\d{0,2})|m([2-9]|1[0-2])?|d([0-6])|x([2-6])w|x([2-9]|1\d|2\d)m)$/.exec(k); return !!m && !(m[1] > 366); };
async function saveApplication(req, env, me, body) {
  await limit(req, env, "apply", 12, HOUR);
  const doc = (await getDoc(env, "applications", me)) || {}, more = []; let n = 0;
  for (const c of Object.keys(FORM)) {
    const a = body[c]; if (!isObj(a) || a.at === doc[c]?.at) continue;
    const out = { at: str(a.at, 40) }, away = a.abroad === true; if (away) out.abroad = true;
    if (Number.isNaN(Date.parse(out.at))) bad("Bad date");
    for (const k of FORM[c][+away].split(",")) { const v = ["rate", "cap", "usd", "moq"].includes(k) ? num(a[k]) : str(a[k], 1000); if (v === "") bad("Every box must be filled in"); out[k] = v; }
    if (out.every) { // a schedule nobody used before joins the partner site's list; other wording is only seen by the owner
      out.every = out.every.slice(0, 60); if (isOften(out.every) && !USUAL.includes(out.every)) more.push(putStmt(env, "often", out.every, { k: [out.every] }));
    }
    doc[c] = out; n++;
  }
  if (n) await env.DB.batch([putStmt(env, "applications", me, doc), ...more, bump(env)]);
}

/* ---------- writing ---------- */
const merge = (a, b) => { const o = { ...(isObj(a) ? a : {}) }; for (const k of Object.keys(b)) if (k !== "__proto__") o[k] = isObj(b[k]) ? merge(o[k], b[k]) : b[k]; return o; };
async function write(req, env, me, boss, b) {
  const { coll, id } = split(b.p); if (!id) bad("Bad path");
  if (b.op !== "delete" && !isObj(b.d)) bad("Bad data");
  if (id === me && b.op !== "delete") {
    if (coll === "orders") return saveOrders(req, env, me, boss, b.d);
    if (coll === "applications") return saveApplication(req, env, me, b.d);
    if (coll === "reviews" && !(boss && b.op === "set")) return saveReview(req, env, me, b.d);
  }
  if (coll === "often" && id === me) return; // already remembered when the form was saved
  if (!boss) bad("Not allowed", 403, "denied");
  if (b.op === "delete") return env.DB.batch([env.DB.prepare("DELETE FROM docs WHERE coll=? AND id=?").bind(coll, id), bump(env)]);
  let d = b.d;
  if (b.op === "update") { const old = await getDoc(env, coll, id); if (!old) bad("That record is gone", 404, "not_found"); d = merge(old, d); }
  if (JSON.stringify(d).length > 400000) bad("Too large", 413);
  const todo = [putStmt(env, coll, id, d)];
  // The partner site always wears the shop's background and festival decorations.
  if (coll === "settings" && (id === "shop" || id === "site") && (d.look || d.fest)) { const o = id === "shop" ? "site" : "shop"; todo.push(putStmt(env, "settings", o, { ...((await getDoc(env, "settings", o)) || {}), ...(d.look && { look: d.look }), ...(d.fest && { fest: d.fest }) })); }
  await env.DB.batch([...todo, bump(env)]);
}

/* ---------- payment before delivery ---------- */
// An order becomes Paid only after this server has asked the gateway itself; the page and the gateway's messages are never taken at their word.
async function settle(env, oid, body) {
  const p = await getDoc(env, "payments", oid); if (!p || p.s === "Paid" || !GATEWAYS[p.via]) return p?.s || "Waiting";
  const s = await GATEWAYS[p.via].status(env, p, body);
  if (s !== p.s) await putDoc(env, "payments", oid, { ...p, s, at: new Date().toISOString() });
  return s;
}
async function payApi(req, env, url, me, b) {
  const id = String(b.id || ""), o = me && /^M[A-Z0-9]{4,9}$/.test(id) ? (await getDoc(env, "orders", me))?.orders?.[id] : null;
  if (!o || o.pay !== "Pay online now") bad("That order can’t be paid online", 404, "not_found");
  await limit(req, env, "pay", 40, HOUR);
  try {
    if (url.pathname === "/api/pay/check") return json({ s: await settle(env, id, b) });
    if ((await getDoc(env, "status", id))?.s === "Cancelled") bad("That order was cancelled", 409);
    const old = await getDoc(env, "payments", id); if (old && (await settle(env, id)) === "Paid") return json({ s: "Paid" });
    const via = gateway(env); if (!via) bad("Online payment is off right now", 409);
    const paise = Math.round(num(o.total) * 100), n = num(old?.n) + 1, shop = (await getDoc(env, "settings", "shop"))?.name || "Khana Makhana";
    const g = await GATEWAYS[via].start(env, { id, ref: `${id}-${n}`, paise, shop, back: url.origin + "/" });
    await env.DB.batch([putStmt(env, "payments", id, { s: "Waiting", via, ref: g.ref, paise, n, at: new Date().toISOString() }), putStmt(env, "payrefs", g.ref, { id }), bump(env)]);
    return json({ via, ...g.page });
  } catch (e) { if (e instanceof Bad) throw e; console.error(e); bad("The payment page didn’t open. Try again.", 502, "unavailable"); }
}
async function payHook(req, env, via) {
  const raw = await req.text(), g = GATEWAYS[via]; let h = null;
  if (g?.ready(env) && raw.length < 200000) try { h = await g.hook(req, env, raw); } catch { h = null; }
  if (!h) return json({ error: "Not allowed" }, 401);
  const x = /^[\w-]{1,80}$/.test(h.ref) ? await getDoc(env, "payrefs", h.ref) : null;
  if (x && (await getDoc(env, "payments", x.id))?.ref === h.ref) await settle(env, x.id);
  return json({ ok: 1 });
}

const kindOf = (u) => (u[0] === 0xff && u[1] === 0xd8 ? "image/jpeg" : u[0] === 0x89 && u[1] === 0x50 ? "image/png" : u[0] === 0x52 && u[8] === 0x57 && u[9] === 0x45 ? "image/webp" : null);

async function api(req, env, url) {
  const path = url.pathname, post = req.method === "POST";
  if (path.startsWith("/_blob/")) {
    const r = await env.DB.prepare("SELECT type,data FROM photos WHERE id=?").bind(path.slice(7)).first();
    return r ? new Response(new Uint8Array(r.data), { headers: { "content-type": r.type, "cache-control": "public, max-age=31536000, immutable", "x-content-type-options": "nosniff" } }) : new Response("Not found", { status: 404 });
  }
  if (post && path.startsWith("/api/pay/hook/")) return payHook(req, env, path.slice(14));
  if (post && req.headers.get("origin") && req.headers.get("origin") !== url.origin) bad("Not allowed", 403, "denied");
  if (path === "/api/me") {
    let me = await whoIs(req); const h = {};
    if (!me) { const c = hex(crypto.getRandomValues(new Uint8Array(32))); h["set-cookie"] = cookie(url, "km_id", c, 34560000); me = "v" + (await sha("km:" + c)).slice(0, 31); }
    return json({ id: me, boss: await isAdmin(req, env), pay: gateway(env) }, 200, h);
  }
  if (!post) return json({ error: "Not found" }, 404);
  if (path === "/api/logout") return json({ ok: 1 }, 200, { "set-cookie": cookie(url, "km_admin", "", 0) });
  if (path === "/api/photo") {
    if (!(await isAdmin(req, env))) bad("Not allowed", 403, "denied");
    const buf = await req.arrayBuffer(), type = kindOf(new Uint8Array(buf));
    if (!type) bad("Choose a JPG, PNG or WebP photo."); if (buf.byteLength > 1500000) bad("That photo is too large.", 413);
    const id = crypto.randomUUID(); await env.DB.prepare("INSERT INTO photos (id,type,data) VALUES (?,?,?)").bind(id, type, buf).run(); return json({ id });
  }
  if (!(req.headers.get("content-type") || "").startsWith("application/json")) bad("Bad request");
  const t = await req.text(); if (t.length > 500000) bad("Too large", 413); let b; try { b = JSON.parse(t); } catch { bad("Bad request"); } if (!isObj(b)) bad("Bad request");
  if (path === "/api/login") {
    await limit(req, env, "login", 10, HOUR / 4);
    if (!(await passOk(env, str(b.email, 200), String(b.password ?? "").slice(0, 200)))) return json({ ok: false }, 401);
    // The shop's hidden login hands over to the admin app with a one-minute, single-use pass.
    if (env.SITE === "shop") { const p = Date.now() + 60e3 + "." + hex(crypto.getRandomValues(new Uint8Array(8))); return json({ ok: true, go: env.ADMIN_URL + "/#in=" + p + "." + (await hmac(await signKey(env), "pass." + p)) }); }
    return start(env, url);
  }
  if (path === "/api/pass" && env.SITE === "admin") {
    await limit(req, env, "login", 10, HOUR / 4);
    const [t, n, sig] = str(b.pass, 200).split("."); if (!sig || !(Number(t) > Date.now()) || !(await same(sig, await hmac(await signKey(env), `pass.${t}.${n}`)))) return json({ ok: false }, 401);
    try { await env.DB.prepare("INSERT INTO hits (k,n,until) VALUES (?,1,?)").bind("pass:" + n, Date.now() + HOUR).run(); } catch { return json({ ok: false }, 401); }
    return start(env, url);
  }
  const [me, boss] = await Promise.all([whoIs(req), isAdmin(req, env)]);
  if (path === "/api/sync") {
    const rev = await metaGet(env, "rev"), L = Array.isArray(b.q) ? b.q.slice(0, 40) : [];
    if (b.rev === rev && !!b.boss === boss) return json({ rev, same: 1 });
    return json({ rev, boss, r: await Promise.all(L.map((q) => read(req, env, me, boss, q))) });
  }
  if (path === "/api/pay/start" || path === "/api/pay/check") return payApi(req, env, url, me, b);
  if (path === "/api/write") { if (!me) bad("Reload the page and try again", 403, "denied"); await write(req, env, me, boss, b); return json({ ok: 1 }); }
  return json({ error: "Not found" }, 404);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    try { return await api(req, env, url); }
    catch (e) { if (e instanceof Bad) return json({ code: e.code, error: e.message }, e.status); console.error(e); return json({ code: "unavailable", error: "Something went wrong. Try again." }, 500); }
  },
};
