/* kalimat bridge — Cloudflare Worker (ملف واحد بلا اعتماديات).
   1) POST /publish {event}: يتحقق من توقيع منشور عام ثم يبثّه إلى مرحّلات كثيرة (تلقائياً من كل مستخدم، بلا أي خطوة يدوية).
   2) اختيارياً: حساب «كلمات» للإعادة يعيد نشره (repost) بعد فلاتر وحدود، فيصل لكل متابعي ذلك الحساب.
   الربط (Bindings): قاعدة D1 باسم DB.
   الأسرار/المتغيرات (كلها اختيارية):
     BOT_SK  (Secret)  المفتاح الخاص hex لحساب الإعادة — خصّص حساباً مستقلاً ولا تستعمل حساب الهوية.
     REPOST            "off" لإيقاف الإعادة مع بقاء البثّ.
     RELAYS_OUT        مرحّلات البثّ: wss://a,wss://b  (افتراضياً قائمة عامة).
     BLOCKED_PKS       مفاتيح hex ممنوعة (فاصلة بينها): لا تُبثّ ولا تُعاد.
     REPOST_PER_HOUR   حد الإعادة الكلي بالساعة (30)،  REPOST_PER_AUTHOR_DAY  حد الكاتب باليوم (4). */

const TAG = "kalimat-app";
const DEFAULT_OUT = ["wss://relay.damus.io", "wss://nos.lol", "wss://relay.primal.net", "wss://relay.nostr.band", "wss://offchain.pub", "wss://relay.snort.social", "wss://nostr.mom", "wss://purplerelay.com"];
const PROFILE_RELAYS = ["wss://relay.damus.io", "wss://relay.primal.net", "wss://nos.lol"];
const POST_KINDS = [1, 20, 21, 22];
const HEX64 = /^[0-9a-f]{64}$/;
const WINDOW_PAST = 600, WINDOW_FUTURE = 120;
const MAX_PER_HOUR = 20, MAX_PER_DAY = 100;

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


/* توقيع BIP-340 (للحساب الرسمي فقط). aux اختياري لأغراض الاختبار */
let keyCache = { sk: null };
function keyInfo(secHex) {              // يُحسب مرة لكل نسخة تشغيل (توفير زمن المعالج)
  if (keyCache.sk === secHex) return keyCache;
  const d0 = BigInt("0x" + secHex);
  if (d0 <= 0n || d0 >= N) throw new Error("bad key");
  const Pt = toAffine(mulAdd(d0, [GX, GY, 1n], 0n, [GX, GY, 1n]));
  const pubHex = Pt[0].toString(16).padStart(64, "0");
  keyCache = { sk: secHex, d: (Pt[1] & 1n) ? N - d0 : d0, px: hex2u8(pubHex), pubHex };
  return keyCache;
}
async function schnorrSign(msgHex, secHex, auxU8) {
  const { d, px } = keyInfo(secHex);
  const enc = new TextEncoder();
  const tagged = async (name, ...parts) => { const t = await sha256(enc.encode(name)); return sha256(t, t, ...parts); };
  const aux = auxU8 || crypto.getRandomValues(new Uint8Array(32));
  const t = hex2u8((d ^ b2i(await tagged("BIP0340/aux", aux))).toString(16).padStart(64, "0"));
  const msg = hex2u8(msgHex);
  const k0 = mod(b2i(await tagged("BIP0340/nonce", t, px, msg)), N);
  if (k0 === 0n) throw new Error("bad nonce");
  const R = toAffine(mulAdd(k0, [GX, GY, 1n], 0n, [GX, GY, 1n]));
  const k = (R[1] & 1n) ? N - k0 : k0;
  const rx = hex2u8(R[0].toString(16).padStart(64, "0"));
  const e = mod(b2i(await tagged("BIP0340/challenge", rx, px, msg)), N);
  const s = mod(k + e * d, N);
  return u82hex(rx) + s.toString(16).padStart(64, "0");
}
function pubOf(secHex) { return keyInfo(secHex).pubHex; }
async function signEvent(secHex, ev) {
  ev.pubkey = pubOf(secHex);
  ev.id = u82hex(await sha256(new TextEncoder().encode(JSON.stringify([0, ev.pubkey, ev.created_at, ev.kind, ev.tags, ev.content]))));
  ev.sig = await schnorrSign(ev.id, secHex);
  return ev;
}

/* ---------------- قاعدة البيانات ---------------- */
let schemaReady = false;
async function ensureSchema(env) {
  if (schemaReady) return;
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS br_posts (id TEXT PRIMARY KEY, pk TEXT NOT NULL, t INTEGER NOT NULL, rp INTEGER NOT NULL DEFAULT 0)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS br_posts_pk ON br_posts(pk, t)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS br_posts_t ON br_posts(t)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS br_prof (pk TEXT PRIMARY KEY, ok INTEGER NOT NULL, t INTEGER NOT NULL)")
  ]);
  schemaReady = true;
}
const nowSec = () => Math.floor(Date.now() / 1000);
const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET,POST,OPTIONS", "access-control-allow-headers": "content-type", "access-control-max-age": "86400" };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", ...CORS } });
const list = (v) => String(v || "").split(",").map((x) => x.trim()).filter(Boolean);
const okRelay = (u) => /^wss:\/\/[a-z0-9.-]+(:\d{1,5})?(\/\S*)?$/i.test(u) && !/^wss:\/\/(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[)/i.test(u);
const outRelays = (env) => { const l = list(env.RELAYS_OUT).filter(okRelay); return l.length ? l : DEFAULT_OUT; };

/* ---------------- المرحّلات ---------------- */
function queryRelay(url, filters, timeoutMs) {
  return new Promise(async (resolve) => {
    const events = []; let done = false, ws = null;
    const fin = () => { if (done) return; done = true; try { ws && ws.close(); } catch (e) {} resolve(events); };
    const timer = setTimeout(fin, timeoutMs);
    try {
      const resp = await fetch(url.replace(/^wss:/, "https:"), { headers: { Upgrade: "websocket" } });
      ws = resp.webSocket; if (!ws) return fin();
      ws.accept();
      ws.addEventListener("message", (m) => {
        try { const d = JSON.parse(m.data); if (d[0] === "EVENT" && d[2]) events.push(d[2]); else if (d[0] === "EOSE") { clearTimeout(timer); fin(); } } catch (e) {}
      });
      ws.addEventListener("close", () => { clearTimeout(timer); fin(); });
      ws.addEventListener("error", () => { clearTimeout(timer); fin(); });
      ws.send(JSON.stringify(["REQ", "br", ...filters]));
    } catch (e) { clearTimeout(timer); fin(); }
  });
}
function publishRelay(url, ev, timeoutMs = 6000) {
  return new Promise(async (resolve) => {
    let done = false, ws = null;
    const fin = (r) => { if (done) return; done = true; try { ws && ws.close(); } catch (e) {} resolve(r); };
    const timer = setTimeout(() => fin(false), timeoutMs);
    try {
      const resp = await fetch(url.replace(/^wss:/, "https:"), { headers: { Upgrade: "websocket" } });
      ws = resp.webSocket; if (!ws) { clearTimeout(timer); return fin(false); }
      ws.accept();
      ws.addEventListener("message", (m) => { try { const d = JSON.parse(m.data); if (d[0] === "OK" && d[1] === ev.id) { clearTimeout(timer); fin(!!d[2]); } } catch (e) {} });
      ws.addEventListener("close", () => { clearTimeout(timer); fin(false); });
      ws.addEventListener("error", () => { clearTimeout(timer); fin(false); });
      ws.send(JSON.stringify(["EVENT", ev]));
    } catch (e) { clearTimeout(timer); fin(false); }
  });
}
const broadcast = (env, ev) => Promise.all(outRelays(env).map((u) => publishRelay(u, ev)));

/* ---------------- فحص المنشور ---------------- */
function validPost(ev) {
  if (!POST_KINDS.includes(ev.kind)) return "kind";
  if (!Number.isInteger(ev.created_at)) return "time";
  const t = nowSec();
  if (ev.created_at < t - WINDOW_PAST || ev.created_at > t + WINDOW_FUTURE) return "time";
  if (ev.tags.length > 100 || ev.content.length > 6000) return "size";
  if (!ev.tags.every((x) => Array.isArray(x) && x.every((y) => typeof y === "string"))) return "tags";
  if (ev.kind === 1 && ev.tags.some((x) => x[0] === "e")) return "reply";      // الردود لا تُبثّ
  if (!ev.tags.some((x) => x[0] === "t" && x[1] === TAG)) return "tag";
  return null;
}

/* ---------------- الإعادة (repost) بفلاتر ---------------- */
async function profileOk(env, pk) {
  const row = await env.DB.prepare("SELECT ok,t FROM br_prof WHERE pk=?").bind(pk).first();
  if (row && nowSec() - row.t < 86400) return !!row.ok;
  let ok = 0;
  const res = await Promise.all(PROFILE_RELAYS.map((u) => queryRelay(u, [{ kinds: [0], authors: [pk], limit: 1 }], 4000)));
  const best = res.flat().filter((e) => e && e.pubkey === pk && e.kind === 0).sort((a, b) => b.created_at - a.created_at)[0];
  if (best && await verifyNostrEvent(best)) {
    try { const m = JSON.parse(best.content); ok = ((m.name || m.display_name || "").trim() && /^https:\/\//.test(m.picture || "")) ? 1 : 0; } catch (e) {}
  }
  await env.DB.prepare("INSERT INTO br_prof (pk,ok,t) VALUES (?,?,?) ON CONFLICT(pk) DO UPDATE SET ok=excluded.ok,t=excluded.t").bind(pk, ok, nowSec()).run();
  return !!ok;
}
async function maybeRepost(env, ev) {
  if (!env.BOT_SK || !HEX64.test(env.BOT_SK) || env.REPOST === "off") return;
  if (pubOf(env.BOT_SK) === ev.pubkey) return;
  if (ev.kind === 1) {                       // نصوص: فقط ما فيه محتوى حقيقي وقليل الروابط
    const txt = ev.content.trim();
    if (txt.length < 20 || (txt.match(/https?:\/\//g) || []).length > 2) return;
  }
  if ((ev.content.match(/https?:\/\//g) || []).length > 3) return;
  const t = nowSec();
  const perHour = Number(env.REPOST_PER_HOUR) || 30, perAuthor = Number(env.REPOST_PER_AUTHOR_DAY) || 4;
  const g = await env.DB.prepare("SELECT COUNT(*) AS c FROM br_posts WHERE rp=1 AND t>?").bind(t - 3600).first();
  if (g.c >= perHour) return;
  const a = await env.DB.prepare("SELECT COUNT(*) AS c FROM br_posts WHERE rp=1 AND pk=? AND t>?").bind(ev.pubkey, t - 86400).first();
  if (a.c >= perAuthor) return;
  if (!(await profileOk(env, ev.pubkey))) return;
  const rep = await signEvent(env.BOT_SK, {
    kind: ev.kind === 1 ? 6 : 16, created_at: nowSec(), content: JSON.stringify(ev),
    tags: [["e", ev.id, outRelays(env)[0]], ["p", ev.pubkey], ...(ev.kind === 1 ? [] : [["k", String(ev.kind)]])]
  });
  await broadcast(env, rep);
  await env.DB.prepare("UPDATE br_posts SET rp=1 WHERE id=?").bind(ev.id).run();
}
async function process(env, ev) {
  await broadcast(env, ev);
  await maybeRepost(env, ev);
}

/* ---------------- الطلبات ---------------- */
async function handle(req, env, ctx) {
  const url = new URL(req.url);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  await ensureSchema(env);
  if (req.method === "GET" && url.pathname === "/") {
    const bot = env.BOT_SK && HEX64.test(env.BOT_SK) ? pubOf(env.BOT_SK) : null;
    return json({ ok: true, service: "kalimat-bridge", relays: outRelays(env).length, repost: !!bot && env.REPOST !== "off", bot });
  }
  if (req.method !== "POST" || url.pathname !== "/publish") return json({ error: "not found" }, 404);
  let body; try { body = await req.json(); } catch (e) { return json({ error: "bad json" }, 400); }
  const ev = body && body.event;
  if (!ev || typeof ev !== "object" || !HEX64.test(ev.pubkey || "") || !Array.isArray(ev.tags) || typeof ev.content !== "string") return json({ error: "bad event" }, 400);
  if (list(env.BLOCKED_PKS).includes(ev.pubkey)) return json({ error: "blocked" }, 403);
  const why = validPost(ev);
  if (why) return json({ error: "rejected", reason: why }, 422);
  if (!(await verifyNostrEvent(ev))) return json({ error: "bad signature" }, 401);
  const t = nowSec();
  const h = await env.DB.prepare("SELECT COUNT(*) AS c FROM br_posts WHERE pk=? AND t>?").bind(ev.pubkey, t - 3600).first();
  const d = await env.DB.prepare("SELECT COUNT(*) AS c FROM br_posts WHERE pk=? AND t>?").bind(ev.pubkey, t - 86400).first();
  if (h.c >= MAX_PER_HOUR || d.c >= MAX_PER_DAY) return json({ error: "rate limit" }, 429);
  const ins = await env.DB.prepare("INSERT OR IGNORE INTO br_posts (id,pk,t,rp) VALUES (?,?,?,0)").bind(ev.id, ev.pubkey, t).run();
  if (ins.meta && ins.meta.changes === 0) return json({ ok: true, dup: true });
  if (Math.random() < 0.02) ctx.waitUntil(env.DB.prepare("DELETE FROM br_posts WHERE t<?").bind(t - 7 * 86400).run().catch(() => {}));
  ctx.waitUntil(process(env, ev).catch(() => {}));
  return json({ ok: true });
}

export default {
  async fetch(req, env, ctx) { try { return await handle(req, env, ctx); } catch (e) { return json({ error: "server error" }, 500); } }
};
