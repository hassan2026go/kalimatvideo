/* kalimat service worker
   - تخزين مؤقت للقشرة (يعمل دون اتصال)
   - تنقّل: الشبكة أولاً ثم النسخة المخزنة | ملفات التطبيق: تحديث أثناء العرض (stale-while-revalidate)
   - إشعارات خلفية دورية (Periodic Background Sync) على أندرويد للتطبيق المثبّت */
const V = "kalimat-v30";
const SHELL = [
  "./", "./index.html", "./manifest.webmanifest",
  "./css/app.css", "./img/logo.jpg", "./img/bg.jpg",
  "./js/loader.js", "./js/config.js", "./js/vault.js", "./js/embeds.js", "./js/voice.js", "./js/boost.js", "./js/studio.js", "./js/creator.js", "./js/main.js", "./js/moderation.js", "./js/interop.js", "./js/chat.js", "./js/extras.js", "./js/back.js", "./js/offline.js", "./js/links.js",
  "./icon-192.png", "./icon-512.png", "./icon-maskable-512.png",
  "./vendor/nostr.bundle.js", "./vendor/hls.min.js"
];
const IMG = "kalimat-img", IMG_MAX = 200;
const CFG_URL = "./__kx_cfg";
const TAG = "kalimat-app";

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(V)
      // addAll يفشل كله إن غاب ملف (مثل vendor قبل النشر)، لذلك نضيف كل ملف على حدة
      .then((c) => Promise.all(SHELL.map((u) => c.add(u).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((k) => Promise.all(k.filter((x) => x !== V && x !== IMG).map((x) => caches.delete(x))))
      .then(() => self.clients.claim())
  );
});

async function imgFetch(r) {
  const c = await caches.open(IMG);
  const hit = await c.match(r.url);
  if (hit) return hit;
  try {
    const res = await fetch(new Request(r.url, { mode: "cors", credentials: "omit" }));   // CORS كي لا تُحسب الاستجابة "معتمة" وتستهلك حصة كبيرة
    if (res.ok && res.status === 200) {
      const cp = res.clone();
      c.put(r.url, cp).then(() => c.keys()).then((k) => { if (k.length > IMG_MAX) return Promise.all(k.slice(0, k.length - IMG_MAX).map((x) => c.delete(x))); }).catch(() => {});
    }
    return res;
  } catch (err) {
    try { return await fetch(r); } catch (e2) { return Response.error(); }
  }
}

self.addEventListener("fetch", (e) => {
  const r = e.request;
  if (r.method !== "GET") return;
  const u = new URL(r.url);
  if (u.origin !== location.origin) {                 // صور خارجية (Blossom/avatars): نحفظها لتظهر دون اتصال
    if (r.destination === "image" && u.protocol === "https:") e.respondWith(imgFetch(r));
    return;
  }
  if (r.headers.has("range")) return;                 // لا نعترض طلبات الفيديو الجزئية
  if (u.pathname.endsWith("/__kx_cfg")) return;

  if (r.mode === "navigate") {
    e.respondWith(
      fetch(r).then((res) => {
        if (res.ok) { const cp = res.clone(); caches.open(V).then((c) => c.put("./index.html", cp)).catch(() => {}); }
        return res;
      }).catch(() => caches.match("./index.html"))
    );
    return;
  }
  // ملفات التطبيق: أعطِ المخزن فوراً وحدّثه في الخلفية. لا نرجع index.html بديلاً عن ملف مفقود.
  e.respondWith(
    caches.match(r).then((hit) => {
      const net = fetch(r).then((res) => {
        if (res.ok && res.status === 200) { const cp = res.clone(); caches.open(V).then((c) => c.put(r, cp)).catch(() => {}); }
        return res;
      }).catch(() => hit || Response.error());
      return hit || net;
    })
  );
});

/* ---------- إعداد الإشعارات: الصفحة ترسل المفتاح العام والمرحّلات ---------- */
self.addEventListener("message", (e) => {
  const m = e.data;
  if (!m || m.type !== "kx-cfg") return;
  const cfg = {
    pk: /^[0-9a-f]{64}$/.test(m.pk || "") ? m.pk : null,
    relays: (Array.isArray(m.relays) ? m.relays : []).filter((x) => /^wss:\/\//.test(x)).slice(0, 3),
    since: Number.isFinite(m.since) ? m.since : Math.floor(Date.now() / 1000)
  };
  e.waitUntil(caches.open(V).then((c) => c.put(CFG_URL, new Response(JSON.stringify(cfg)))));
});

async function readCfg() {
  try { const c = await caches.open(V); const r = await c.match(CFG_URL); return r ? await r.json() : null; } catch (e) { return null; }
}
async function writeCfg(cfg) {
  try { const c = await caches.open(V); await c.put(CFG_URL, new Response(JSON.stringify(cfg))); } catch (e) {}
}

/* يسأل المرحّلات عن أحداث جديدة موجَّهة لك. لا نفكّ أي تشفير هنا ولا نحتاج مفتاحك الخاص. */
function poll(cfg) {
  return new Promise((resolve) => {
    const ids = new Set();
    let pending = cfg.relays.length, finished = false;
    const socks = [];
    const done = () => { if (finished) return; finished = true; socks.forEach((s) => { try { s.close(); } catch (e) {} }); resolve(ids.size); };
    if (!pending) return resolve(0);
    const timer = setTimeout(done, 9000);
    cfg.relays.forEach((url, i) => {
      let ws;
      try { ws = new WebSocket(url); } catch (e) { if (--pending === 0) { clearTimeout(timer); done(); } return; }
      socks.push(ws);
      const sid = "kxsw" + i;
      ws.onopen = () => ws.send(JSON.stringify(["REQ", sid,
        { kinds: [7, 1, 6, 16], "#p": [cfg.pk], "#t": [TAG], since: cfg.since, limit: 50 },
        { kinds: [3], "#p": [cfg.pk], since: cfg.since, limit: 50 }]));
      ws.onmessage = (m) => {
        try {
          const d = JSON.parse(m.data);
          if (d[0] === "EVENT") {
            const ev = d[2];
            if (ev && ev.pubkey !== cfg.pk && !(ev.kind === 1 && !(ev.tags || []).some((t) => t[0] === "e"))) ids.add(ev.id);
          } else if (d[0] === "EOSE") { if (--pending === 0) { clearTimeout(timer); done(); } }
        } catch (e) {}
      };
      ws.onerror = () => { if (--pending === 0) { clearTimeout(timer); done(); } };
    });
  });
}

async function checkNotes() {
  const cfg = await readCfg();
  if (!cfg || !cfg.pk || !cfg.relays.length) return;
  // إن كانت الصفحة مفتوحة وظاهرة فهي تتولى الإشعار
  const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  if (wins.some((w) => w.visibilityState === "visible")) return;
  const n = await poll(cfg);
  cfg.since = Math.floor(Date.now() / 1000);
  await writeCfg(cfg);
  if (n > 0 && self.Notification && Notification.permission === "granted") {
    await self.registration.showNotification("kalimat", {
      body: n === 1 ? "لديك إشعار جديد" : "لديك " + n + " إشعارات جديدة",
      icon: "./icon-192.png", badge: "./icon-192.png",
      tag: "kx-notes", renotify: true, lang: "ar", dir: "rtl", data: { url: "./" }
    });
  }
}

self.addEventListener("periodicsync", (e) => { if (e.tag === "kx-notes") e.waitUntil(checkNotes()); });

/* Web Push بلا حمولة: الخادم لا يعرف المحتوى، فنعرض إشعاراً عاماً (إلا إن كان التطبيق ظاهراً أمام المستخدم) */
self.addEventListener("push", (e) => {
  e.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (list.some((c) => c.visibilityState === "visible")) return;
    await self.registration.showNotification("kalimat", {
      body: "لديك إشعار جديد", icon: "./icon-192.png", badge: "./icon-192.png",
      tag: "kx-push", renotify: true, lang: "ar", dir: "rtl", data: { url: "./" }
    });
  })());
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || "./";
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) { if ("focus" in c) return c.focus(); }
      return self.clients.openWindow(url);
    })
  );
});
