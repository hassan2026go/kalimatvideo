/* kalimat push gateway — Cloudflare Worker (ملف واحد بلا اعتماديات).
   يراقب المرحّلات كل دقيقة (Cron) ويرسل Web Push «بلا محتوى» للمشتركين عند وصول رسالة/تفاعل/متابعة/تعليق لهم.
   الربط المطلوب (Bindings): قاعدة بيانات D1 باسم DB.  متغير اختياري: RELAYS = wss://a,wss://b  (افتراضياً 3 مرحّلات عامة)
   الخصوصية: يعرف الخادم المفاتيح العامة المشتركة فقط، ولا يرى نص أي رسالة ولا مرسلها (الأغلفة مشفّرة). */

const TAG = "kalimat-app";
const DEFAULT_RELAYS = ["wss://relay.damus.io", "wss://nos.lol", "wss://relay.primal.net"];
const PUSH_HOSTS = [/(^|\.)googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/, /(^|\.)push\.apple\.com$/];
const MAX_SUBS = 2000, MAX_PER_PK = 5, AUTH_WINDOW = 300;
const HEX64 = /^[0-9a-f]{64}$/;

/* ---------------- BIP-340 (Schnorr / secp256k1) — تحقق فقط ---------------- */
const P = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2Fn;
const N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141n;
const GX = 0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798n;
const GY = 0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8n;
const mod = (a, m = P) => { const r = a % m; return r >= 0n ? r : r + m; };
function inv(a, m = P) {
  let [lo, hi, x0, x1] = [mod(a, m), m, 1n, 0n];
  while (lo > 1n) { const q = hi / lo; [hi, lo] = [lo, hi - q * lo]; [x1, x0] = [x0, x1 - q * x0]; }
  return mod(x0, m);
}
function pw(b, e, m = P) { let r = 1n; b = mod(b, m); while (e > 0n) { if (e & 1n) r = r * b % m; b = b * b % m; e >>= 1n; } return r; }
// نقاط جاكوبية [X,Y,Z] ؛ اللانهاية = null
function dbl(p) {
  if (!p) return null;
  const [X, Y, Z] = p; if (Y === 0n) return null;
  const A = X * X % P, B = Y * Y % P, C = B * B % P;
  const D = 2n * ((X + B) * (X + B) - A - C) % P;
  const E = 3n * A % P, F = E * E % P;
  const X3 = mod(F - 2n * D), Y3 = mod(E * (D - X3) - 8n * C), Z3 = 2n * Y * Z % P;
  return [X3, Y3, Z3];
}
function add(p, q) {
  if (!p) return q; if (!q) return p;
  const [X1, Y1, Z1] = p, [X2, Y2, Z2] = q;
  const Z1Z1 = Z1 * Z1 % P, Z2Z2 = Z2 * Z2 % P;
  const U1 = X1 * Z2Z2 % P, U2 = X2 * Z1Z1 % P;
  const S1 = Y1 * Z2 % P * Z2Z2 % P, S2 = Y2 * Z1 % P * Z1Z1 % P;
  const H = mod(U2 - U1), r = mod(S2 - S1);
  if (H === 0n) return r === 0n ? dbl(p) : null;
  const HH = H * H % P, HHH = H * HH % P, V = U1 * HH % P;
  const X3 = mod(r * r - HHH - 2n * V), Y3 = mod(r * (V - X3) - S1 * HHH), Z3 = H * Z1 % P * Z2 % P;
  return [X3, Y3, Z3];
}
function toAffine(p) { if (!p) return null; const zi = inv(p[2]); const zi2 = zi * zi % P; return [p[0] * zi2 % P, p[1] * zi2 % P * zi % P]; }
// a*G + b*Q بخدعة Shamir (حلقة واحدة)
function mulAdd(a, G, b, Q) {
  const GQ = add(G, Q); let R = null;
  const n = Math.max(a.toString(2).length, b.toString(2).length);
  for (let i = n - 1; i >= 0; i--) {
    R = dbl(R);
    const ba = (a >> BigInt(i)) & 1n, bb = (b >> BigInt(i)) & 1n;
    if (ba && bb) R = add(R, GQ); else if (ba) R = add(R, G); else if (bb) R = add(R, Q);
  }
  return R;
}
const b2i = (u8) => BigInt("0x" + [...u8].map((x) => x.toString(16).padStart(2, "0")).join("") || "0");
const hex2u8 = (h) => { const a = new Uint8Array(h.length / 2); for (let i = 0; i < a.length; i++) a[i] = parseInt(h.substr(i * 2, 2), 16); return a; };
const u82hex = (u) => [...u].map((x) => x.toString(16).padStart(2, "0")).join("");
async function sha256(...parts) {
  let len = 0; parts.forEach((p) => (len += p.length));
  const all = new Uint8Array(len); let o = 0; parts.forEach((p) => { all.set(p, o); o += p.length; });
  return new Uint8Array(await crypto.subtle.digest("SHA-256", all));
}
async function schnorrVerify(sigHex, msgHex, pubHex) {
  try {
    if (!/^[0-9a-f]{128}$/.test(sigHex) || !HEX64.test(msgHex) || !HEX64.test(pubHex)) return false;
    const x = BigInt("0x" + pubHex); if (x >= P) return false;
    const y2 = mod(x * x * x + 7n); let y = pw(y2, (P + 1n) / 4n); if (mod(y * y) !== y2) return false;
    if (y & 1n) y = P - y;
    const r = BigInt("0x" + sigHex.slice(0, 64)), s = BigInt("0x" + sigHex.slice(64));
    if (r >= P || s >= N) return false;
    const tag = await sha256(new TextEncoder().encode("BIP0340/challenge"));
    const e = mod(b2i(await sha256(tag, tag, hex2u8(sigHex.slice(0, 64)), hex2u8(pubHex), hex2u8(msgHex))), N);
    const R = toAffine(mulAdd(s, [GX, GY, 1n], mod(N - e, N), [x, y, 1n]));
    return !!R && (R[1] & 1n) === 0n && R[0] === r;
  } catch (e) { return false; }
}
async function verifyNostrEvent(ev) {
  if (!ev || typeof ev !== "object" || !HEX64.test(ev.pubkey || "") || !Array.isArray(ev.tags) || typeof ev.content !== "string") return false;
  const ser = JSON.stringify([0, ev.pubkey, ev.created_at, ev.kind, ev.tags, ev.content]);
  const id = u82hex(await sha256(new TextEncoder().encode(ser)));
  if (id !== ev.id) return false;
  return schnorrVerify(ev.sig, ev.id, ev.pubkey);
}

/* ---------------- قاعدة البيانات ---------------- */
let schemaReady = false;
async function ensureSchema(env) {
  if (schemaReady) return;
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS subs (endpoint TEXT PRIMARY KEY, pk TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created INTEGER NOT NULL, fails INTEGER NOT NULL DEFAULT 0, seeded INTEGER NOT NULL DEFAULT 0)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS subs_pk ON subs(pk)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS seen (id TEXT NOT NULL, pk TEXT NOT NULL, t INTEGER NOT NULL, PRIMARY KEY (id, pk))")
  ]);
  schemaReady = true;
}
async function getMeta(env, k) { const r = await env.DB.prepare("SELECT v FROM meta WHERE k=?").bind(k).first(); return r ? r.v : null; }
async function setMeta(env, k, v) { await env.DB.prepare("INSERT INTO meta (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").bind(k, v).run(); }

/* ---------------- مفاتيح VAPID (تُولَّد مرة وتُحفظ) ---------------- */
const b64u = (u8) => btoa(String.fromCharCode(...u8)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s) => { s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; const r = atob(s); return Uint8Array.from(r, (c) => c.charCodeAt(0)); };
async function vapid(env) {
  let jwk = await getMeta(env, "vapid_jwk"), pub = await getMeta(env, "vapid_pub");
  if (!jwk || !pub) {
    const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    jwk = JSON.stringify(await crypto.subtle.exportKey("jwk", kp.privateKey));
    pub = b64u(new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey)));
    await setMeta(env, "vapid_jwk", jwk); await setMeta(env, "vapid_pub", pub);
  }
  const key = await crypto.subtle.importKey("jwk", JSON.parse(jwk), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  return { key, pub };
}
async function vapidHeader(env, endpoint) {
  const { key, pub } = await vapid(env);
  const enc = (o) => b64u(new TextEncoder().encode(JSON.stringify(o)));
  const head = enc({ typ: "JWT", alg: "ES256" });
  const body = enc({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: "mailto:admin@kalimat.invalid" });
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(head + "." + body)));
  return "vapid t=" + head + "." + body + "." + b64u(sig) + ", k=" + pub;
}

/* ---------------- HTTP ---------------- */
const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET,POST,OPTIONS", "access-control-allow-headers": "content-type", "access-control-max-age": "86400" };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", ...CORS } });

async function authorize(body, expectContent) {
  const ev = body && body.event;
  if (!ev || ev.kind !== 22242 || ev.content !== expectContent) return null;
  if (!ev.tags.some((t) => t[0] === "u" && t[1] === (body.endpoint || (body.subscription && body.subscription.endpoint)))) return null;
  if (Math.abs(Math.floor(Date.now() / 1000) - ev.created_at) > AUTH_WINDOW) return null;
  return (await verifyNostrEvent(ev)) ? ev.pubkey : null;
}
function okEndpoint(u) {
  try { const x = new URL(u); return x.protocol === "https:" && u.length < 1000 && PUSH_HOSTS.some((r) => r.test(x.hostname)); } catch (e) { return false; }
}

async function handle(req, env) {
  const url = new URL(req.url);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  await ensureSchema(env);
  if (req.method === "GET" && url.pathname === "/vapid") return json({ key: (await vapid(env)).pub });
  if (req.method === "GET" && url.pathname === "/") return json({ ok: true, service: "kalimat-push" });
  if (req.method !== "POST") return json({ error: "not found" }, 404);
  let body; try { body = await req.json(); } catch (e) { return json({ error: "bad json" }, 400); }

  if (url.pathname === "/subscribe") {
    const sub = body.subscription;
    if (!sub || !okEndpoint(sub.endpoint) || !sub.keys || typeof sub.keys.p256dh !== "string" || typeof sub.keys.auth !== "string") return json({ error: "bad subscription" }, 400);
    const pk = await authorize(body, "subscribe");
    if (!pk) return json({ error: "auth failed" }, 401);
    const total = (await env.DB.prepare("SELECT COUNT(*) AS c FROM subs").first()).c;
    const mine = (await env.DB.prepare("SELECT COUNT(*) AS c FROM subs WHERE pk=?").bind(pk).first()).c;
    const exists = await env.DB.prepare("SELECT 1 AS x FROM subs WHERE endpoint=?").bind(sub.endpoint).first();
    if (!exists && (total >= MAX_SUBS || mine >= MAX_PER_PK)) return json({ error: "limit" }, 429);
    await env.DB.prepare("INSERT INTO subs (endpoint,pk,p256dh,auth,created,fails,seeded) VALUES (?,?,?,?,?,0,0) ON CONFLICT(endpoint) DO UPDATE SET pk=excluded.pk,p256dh=excluded.p256dh,auth=excluded.auth,fails=0")
      .bind(sub.endpoint, pk, sub.keys.p256dh.slice(0, 200), sub.keys.auth.slice(0, 100), Math.floor(Date.now() / 1000)).run();
    return json({ ok: true });
  }
  if (url.pathname === "/unsubscribe") {
    if (typeof body.endpoint !== "string") return json({ error: "bad request" }, 400);
    const pk = await authorize(body, "unsubscribe");
    if (!pk) return json({ error: "auth failed" }, 401);
    await env.DB.prepare("DELETE FROM subs WHERE endpoint=? AND pk=?").bind(body.endpoint, pk).run();
    return json({ ok: true });
  }
  return json({ error: "not found" }, 404);
}

/* ---------------- المراقبة الدورية ---------------- */
function queryRelay(url, filters, timeoutMs) {
  return new Promise(async (resolve) => {
    const events = []; let done = false, ws = null;
    const fin = () => { if (done) return; done = true; try { ws && ws.close(); } catch (e) {} resolve(events); };
    const timer = setTimeout(fin, timeoutMs);
    try {
      const resp = await fetch(url.replace(/^wss:/, "https:").replace(/^ws:/, "http:"), { headers: { Upgrade: "websocket" } });
      ws = resp.webSocket; if (!ws) return fin();
      ws.accept();
      ws.addEventListener("message", (m) => {
        try { const d = JSON.parse(m.data); if (d[0] === "EVENT" && d[2]) events.push(d[2]); else if (d[0] === "EOSE") { clearTimeout(timer); fin(); } } catch (e) {}
      });
      ws.addEventListener("close", () => { clearTimeout(timer); fin(); });
      ws.addEventListener("error", () => { clearTimeout(timer); fin(); });
      ws.send(JSON.stringify(["REQ", "gw", ...filters]));
    } catch (e) { clearTimeout(timer); fin(); }
  });
}

async function sendPush(env, sub) {
  const headers = { Authorization: await vapidHeader(env, sub.endpoint), TTL: "86400", Urgency: "normal", Topic: "kalimat" };
  const r = await fetch(sub.endpoint, { method: "POST", headers });
  return r.status;
}

async function run(env) {
  await ensureSchema(env);
  const now = Math.floor(Date.now() / 1000);
  const subs = (await env.DB.prepare("SELECT endpoint,pk,seeded FROM subs").all()).results || [];
  if (!subs.length) return { subs: 0 };
  const pks = [...new Set(subs.map((s) => s.pk))];
  const relays = (env.RELAYS ? String(env.RELAYS).split(",").map((x) => x.trim()).filter(Boolean) : DEFAULT_RELAYS).slice(0, 3);
  const last = +(await getMeta(env, "last_run")) || now - 120;
  // الأغلفة (1059) تُزاح أوقاتها حتى يومين للخلف (NIP-59)، فنسأل عن آخر يومين ونعتمد على جدول seen لمنع التكرار
  const filters = [];
  for (let i = 0; i < pks.length; i += 20) {
    const chunk = pks.slice(i, i + 20);
    filters.push({ kinds: [1059], "#p": chunk, since: now - 2 * 86400 - 600, limit: 200 });
    filters.push({ kinds: [7, 1, 6, 16], "#p": chunk, "#t": [TAG], since: Math.min(last, now - 120) - 60, limit: 200 });
    filters.push({ kinds: [3], "#p": chunk, since: Math.min(last, now - 120) - 60, limit: 100 });
  }
  const got = await Promise.all(relays.map((r) => queryRelay(r, filters, 8000)));
  const byId = new Map();
  got.flat().forEach((e) => { if (e && typeof e.id === "string" && Array.isArray(e.tags)) byId.set(e.id, e); });

  const seededOf = new Map(); subs.forEach((s) => { if (s.seeded) seededOf.set(s.pk, true); });
  const subscribed = new Set(pks);
  const stmts = [], keys = [];
  for (const e of byId.values()) {
    const targets = new Set(e.tags.filter((t) => t[0] === "p" && subscribed.has(t[1])).map((t) => t[1]));
    for (const pk of targets) {
      if (e.pubkey === pk) continue;
      if (e.kind === 1 && !e.tags.some((t) => t[0] === "e")) continue;          // منشور أعلى المستوى لا يخصه
      stmts.push(env.DB.prepare("INSERT OR IGNORE INTO seen (id,pk,t) VALUES (?,?,?)").bind(e.id, pk, now)); keys.push(pk);
    }
  }
  const notify = new Set();
  for (let i = 0; i < stmts.length; i += 50) {
    const res = await env.DB.batch(stmts.slice(i, i + 50));
    res.forEach((r, j) => { if (r.meta && r.meta.changes === 1 && seededOf.get(keys[i + j])) notify.add(keys[i + j]); });
  }
  // أول تشغيل لمشترك جديد: نسجّل الموجود كمقروء دون إشعار
  await env.DB.prepare("UPDATE subs SET seeded=1 WHERE seeded=0 AND created <= ?").bind(now).run();

  let sent = 0;
  for (const s of subs) {
    if (!notify.has(s.pk)) continue;
    try {
      const st = await sendPush(env, s);
      if (st === 404 || st === 410) await env.DB.prepare("DELETE FROM subs WHERE endpoint=?").bind(s.endpoint).run();
      else if (st >= 400) { await env.DB.prepare("UPDATE subs SET fails=fails+1 WHERE endpoint=?").bind(s.endpoint).run(); }
      else sent++;
    } catch (e) { await env.DB.prepare("UPDATE subs SET fails=fails+1 WHERE endpoint=?").bind(s.endpoint).run(); }
  }
  await env.DB.prepare("DELETE FROM subs WHERE fails>=10").run();
  await env.DB.prepare("DELETE FROM seen WHERE t < ?").bind(now - 4 * 86400).run();
  await setMeta(env, "last_run", String(now));
  return { subs: subs.length, events: byId.size, notified: notify.size, sent };
}

export default {
  async fetch(req, env) { try { return await handle(req, env); } catch (e) { return json({ error: "server error" }, 500); } },
  async scheduled(event, env, ctx) { ctx.waitUntil(run(env).catch(() => {})); }
};
