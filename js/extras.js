/* kalimat-extras.js — ملف الإضافات الكامل
   يُحمَّل بعد السكربت الرئيسي في index.html.
   - مكالمات فيديو فردية (WebRTC) والرسائل الخاصة (NIP-17) عبر مكتبة داخلية عند الحاجة
   - لوحة إشراف مخفية: خمس ضغطات على شعار kalimat + رمز سري من 4 أرقام، وتعمل للمشرف فقط
   - إعدادات عامة موقّعة من المشرف تصل لجميع المستخدمين تلقائياً (مرحّلات، خوادم اتصال، إعلان)
   - بلاغات المستخدمين، والوضع الفاتح والداكن، وزر تثبيت حقيقي
*/
(function () {
  "use strict";

  /* ============ إعدادات ============ */
  const ADMIN_NPUB = (window.KALIMAT_CONFIG && window.KALIMAT_CONFIG.ADMIN_NPUB) || "";
  const CFG_D = "kalimat-config";
  const PREFIX = "KCALL1:";
  const TWO_DAYS = 2 * 24 * 3600;

  let ADMIN_HEX = null;
  try { ADMIN_HEX = window.NostrTools.nip19.decode(ADMIN_NPUB).data; } catch (e) {}

  let ICE = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }];
  let cfg = { relays: [], stun: [], turn: [], announcement: "", ts: 0 };

  const $q = (s) => document.querySelector(s);
  const rid = () => Math.random().toString(36).slice(2, 12);
  const lines = (t) => t.split("\n").map((x) => x.trim()).filter(Boolean);
  const isAdmin = () => !!(pk && ADMIN_HEX && pk === ADMIN_HEX);

  async function sha(text) {
    const b = new TextEncoder().encode(text);
    const d = await crypto.subtle.digest("SHA-256", b);
    return Array.from(new Uint8Array(d)).map((x) => x.toString(16).padStart(2, "0")).join("");
  }

  /* ============ تطبيق NIP-17 عند غياب المكتبة ============ */
  function polyfillNip17() {
    const T = window.NostrTools;
    if (!T || (T.nip17 && T.nip17.wrapManyEvents)) return;
    const n44 = T.nip44;
    if (!n44) return;
    const convKey = (s, p) => (n44.getConversationKey ? n44.getConversationKey(s, p) : n44.v2.utils.getConversationKey(s, p));
    const enc = (t, k) => (n44.encrypt ? n44.encrypt(t, k) : n44.v2.encrypt(t, k));
    const dec = (t, k) => (n44.decrypt ? n44.decrypt(t, k) : n44.v2.decrypt(t, k));
    const jitter = () => Math.floor(Date.now() / 1000 - Math.random() * TWO_DAYS);
    function rumorOf(senderSk, recipient, content) {
      const r = { kind: 14, created_at: Math.floor(Date.now() / 1000), tags: [["p", recipient]], content, pubkey: T.getPublicKey(senderSk) };
      r.id = T.getEventHash(r);
      return r;
    }
    function wrapFor(senderSk, recipient, rumor) {
      const seal = T.finalizeEvent({ kind: 13, created_at: jitter(), tags: [], content: enc(JSON.stringify(rumor), convKey(senderSk, recipient)) }, senderSk);
      const eph = T.generateSecretKey();
      return T.finalizeEvent({ kind: 1059, created_at: jitter(), tags: [["p", recipient]], content: enc(JSON.stringify(seal), convKey(eph, recipient)) }, eph);
    }
    T.nip17 = {
      wrapManyEvents(senderSk, recipients, message) {
        return recipients.map((r) => wrapFor(senderSk, r.publicKey, rumorOf(senderSk, r.publicKey, message)));
      },
      unwrapEvent(wrap, recvSk) {
        const seal = JSON.parse(dec(wrap.content, convKey(recvSk, wrap.pubkey)));
        if (!T.verifyEvent(seal)) throw new Error("توقيع غير صالح");
        const rumor = JSON.parse(dec(seal.content, convKey(recvSk, seal.pubkey)));
        rumor.pubkey = seal.pubkey;
        return rumor;
      }
    };
  }
  polyfillNip17();

  /* ============ إعدادات الـhead ============ */
  (function headSetup() {
    const vp = document.querySelector('meta[name="viewport"]');
    if (vp) vp.setAttribute("content", "width=device-width,initial-scale=1,viewport-fit=cover");
    const add = (attr, key, content) => {
      if (document.head.querySelector("meta[" + attr + '="' + key + '"]')) return;
      const m = document.createElement("meta");
      m.setAttribute(attr, key);
      m.setAttribute("content", content);
      document.head.append(m);
    };
    add("property", "og:type", "website");
    add("property", "og:title", "kalimat — منصة لامركزية للكلمة والصورة والفيديو");
    add("property", "og:description", "بلا حسابات مركزية ولا إعلانات");
    add("property", "og:image", new URL("icon-512.png", location.href).href);
    add("name", "twitter:card", "summary");
  })();

  /* ============ المكالمات ============ */
  let C = null, ringTimer = null;

  function sendSig(peer, obj) {
    if (!sk) throw new Error("سجّل الدخول بمفتاح خاص");
    NostrTools.nip17.wrapManyEvents(sk, [{ publicKey: peer }, { publicKey: pk }], PREFIX + JSON.stringify(obj)).forEach(window.publish);
  }

  const origDmIn = window.dmIn;
  window.dmIn = function (r) {
    try {
      if (typeof r.content === "string" && r.content.startsWith(PREFIX)) {
        if (r.pubkey === pk) return;
        if (Date.now() / 1000 - r.created_at > 120) return;
        handleSig(r.pubkey, JSON.parse(r.content.slice(PREFIX.length)));
        return;
      }
    } catch (e) { return; }
    return origDmIn && origDmIn.apply(this, arguments);
  };

  async function handleSig(from, m) {
    if (!m || !m.c) return;
    if (m.t === "offer") return onOffer(from, m);
    if (!C || m.c !== C.id || from !== C.peer) return;
    if (m.t === "answer" && C.role === "caller") {
      clearTimeout(C.timer);
      await C.pc.setRemoteDescription({ type: "answer", sdp: m.s });
    } else if (m.t === "busy") { toast("الطرف الآخر مشغول"); endCall(false); }
    else if (m.t === "end") { toast("أُنهيت المكالمة"); endCall(false); }
  }

  function newPc() {
    const pc = new RTCPeerConnection({ iceServers: ICE });
    pc.ontrack = (e) => { $q("#kRemote").srcObject = e.streams[0]; };
    pc.onconnectionstatechange = () => {
      if (!C || C.pc !== pc) return;
      if (pc.connectionState === "connected") { C.connected = true; setStatus("متصل"); }
      if (pc.connectionState === "failed") { toast("تعذّر الاتصال المباشر بين الطرفين"); endCall(true); }
    };
    return pc;
  }
  function waitIce(pc) {
    return new Promise((res) => {
      if (pc.iceGatheringState === "complete") return res();
      const done = () => { if (pc.iceGatheringState === "complete") { pc.removeEventListener("icegatheringstatechange", done); res(); } };
      pc.addEventListener("icegatheringstatechange", done);
      setTimeout(res, 5000);
    });
  }
  const getMedia = () => navigator.mediaDevices.getUserMedia({ audio: true, video: { facingMode: "user", width: { ideal: 640 } } });

  async function startCall(peer) {
    if (!sk) return toast("المكالمات تتطلب تسجيل الدخول بمفتاح خاص");
    if (C) return toast("لديك مكالمة جارية");
    let stream;
    try { stream = await getMedia(); } catch { return toast("امنح إذن الكاميرا والميكروفون للمتصفح"); }
    C = { id: rid(), peer, role: "caller", stream };
    C.pc = newPc();
    stream.getTracks().forEach((t) => C.pc.addTrack(t, stream));
    showCallUI("جارٍ الاتصال…");
    try {
      await C.pc.setLocalDescription(await C.pc.createOffer());
      await waitIce(C.pc);
      sendSig(peer, { c: C.id, t: "offer", s: C.pc.localDescription.sdp });
    } catch (e) {
      toast("تعذّر بدء المكالمة: " + ((e && e.message) || e), 6000);
      return endCall(false);
    }
    C.timer = setTimeout(() => { if (C && !C.connected) { toast("لم يُجب الطرف الآخر"); endCall(true); } }, 45000);
  }

  function onOffer(from, m) {
    /* تجاهل المحظورين وعروض SDP الضخمة أو غير النصية (حماية من الإزعاج والإغراق) */
    if (typeof blocked !== "undefined" && blocked.has(from)) return;
    if (typeof m.s !== "string" || m.s.length > 20000) return;
    if (C) { try { sendSig(from, { c: m.c, t: "busy" }); } catch (e) {} return; }
    C = { id: m.c, peer: from, role: "callee", offerSdp: m.s };
    showIncoming(from);
    ringTimer = setTimeout(() => { if (C && C.role === "callee" && !C.accepted) endCall(true); }, 45000);
  }

  async function acceptCall() {
    if (!C || C.role !== "callee") return;
    clearTimeout(ringTimer);
    C.accepted = true;
    hideIncoming();
    try { C.stream = await getMedia(); }
    catch { toast("امنح إذن الكاميرا والميكروفون"); try { sendSig(C.peer, { c: C.id, t: "end" }); } catch (e) {} return endCall(false); }
    showCallUI("جارٍ الاتصال…");
    C.pc = newPc();
    C.stream.getTracks().forEach((t) => C.pc.addTrack(t, C.stream));
    try {
      await C.pc.setRemoteDescription({ type: "offer", sdp: C.offerSdp });
      await C.pc.setLocalDescription(await C.pc.createAnswer());
      await waitIce(C.pc);
      sendSig(C.peer, { c: C.id, t: "answer", s: C.pc.localDescription.sdp });
    } catch (e) { toast("تعذّر قبول المكالمة"); endCall(true); }
  }

  function declineCall() {
    if (!C) return;
    hideIncoming();
    try { sendSig(C.peer, { c: C.id, t: "end" }); } catch (e) {}
    endCall(false);
  }

  function endCall(notify) {
    if (!C) return;
    const c = C;
    C = null;
    clearTimeout(ringTimer); clearTimeout(c.timer);
    if (notify && c.peer) { try { sendSig(c.peer, { c: c.id, t: "end" }); } catch (e) {} }
    try { c.stream && c.stream.getTracks().forEach((t) => t.stop()); } catch (e) {}
    try { c.pc && c.pc.close(); } catch (e) {}
    hideCallUI();
  }

  const BTN = "border:0;border-radius:50%;width:56px;height:56px;font-size:22px;color:#fff;background:#2b2f36;";
  function buildCallUI() {
    if ($q("#kCall")) return;
    const box = document.createElement("div");
    box.id = "kCall";
    box.style.cssText = "position:fixed;inset:0;z-index:3000;background:#000;display:none;flex-direction:column;";
    box.innerHTML =
      '<video id="kRemote" autoplay playsinline style="flex:1;width:100%;object-fit:cover;background:#000"></video>' +
      '<video id="kLocal" autoplay muted playsinline style="position:absolute;top:14px;inset-inline-end:14px;width:110px;height:150px;object-fit:cover;border-radius:14px;border:2px solid #19bfff;background:#111"></video>' +
      '<div id="kStatus" style="position:absolute;top:18px;inset-inline-start:0;inset-inline-end:0;text-align:center;color:#fff;font-size:15px;text-shadow:0 1px 6px #000"></div>' +
      '<div style="display:flex;justify-content:center;gap:18px;padding:18px calc(10px + env(safe-area-inset-bottom,0px));background:#0008">' +
      '<button id="kMic" style="' + BTN + '" aria-label="كتم الميكروفون">🎤</button>' +
      '<button id="kCam" style="' + BTN + '" aria-label="إيقاف الكاميرا">📷</button>' +
      '<button id="kEnd" style="' + BTN + 'background:#e0245e" aria-label="إنهاء المكالمة">✖</button></div>';
    document.body.append(box);
    $q("#kEnd").onclick = () => endCall(true);
    $q("#kMic").onclick = () => { if (C && C.stream) C.stream.getAudioTracks().forEach((t) => (t.enabled = !t.enabled)); };
    $q("#kCam").onclick = () => { if (C && C.stream) C.stream.getVideoTracks().forEach((t) => (t.enabled = !t.enabled)); };

    const inc = document.createElement("div");
    inc.id = "kIn";
    inc.style.cssText = "position:fixed;inset:0;z-index:3100;background:#000c;display:none;align-items:center;justify-content:center;padding:20px";
    inc.innerHTML =
      '<div style="background:#0c1f2e;color:#fff;border:1px solid #19bfff66;border-radius:20px;padding:24px;text-align:center;width:min(92vw,340px)">' +
      '<div style="font-size:40px">📹</div><p id="kInText" style="margin:12px 0 18px;font-size:16px;line-height:1.6"></p>' +
      '<div style="display:flex;gap:10px">' +
      '<button id="kAcc" style="flex:1;padding:12px;border:0;border-radius:12px;background:#16a34a;color:#fff;font-weight:700">قبول</button>' +
      '<button id="kDec" style="flex:1;padding:12px;border:0;border-radius:12px;background:#e0245e;color:#fff;font-weight:700">رفض</button>' +
      '</div></div>';
    document.body.append(inc);
    $q("#kAcc").onclick = acceptCall;
    $q("#kDec").onclick = declineCall;
  }
  function setStatus(t) { const s = $q("#kStatus"); if (s) s.textContent = t; }
  function showCallUI(t) {
    buildCallUI();
    $q("#kCall").style.display = "flex";
    setStatus(t);
    if (C && C.stream) $q("#kLocal").srcObject = C.stream;
    const r = $q("#kRemote");
    if (r.play) r.play().catch(() => {});
  }
  function hideCallUI() {
    const box = $q("#kCall");
    if (!box) return;
    box.style.display = "none";
    $q("#kRemote").srcObject = null;
    $q("#kLocal").srcObject = null;
  }
  function showIncoming(from) {
    buildCallUI();
    $q("#kInText").textContent = "مكالمة فيديو واردة من " + nmOf(from);
    $q("#kIn").style.display = "flex";
  }
  function hideIncoming() { const i = $q("#kIn"); if (i) i.style.display = "none"; }

  // زر المكالمة في ملف الشخص الآخر
  const origOpenProf = window.openProf;
  window.openProf = function (p) {
    const r = origOpenProf.apply(this, arguments);
    setTimeout(() => addCallButton(p), 0);
    return r;
  };
  function addCallButton(p) {
    if (!p || p === pk) return;
    const pa = document.querySelector("#pg .pa");
    if (!pa || pa.querySelector(".kcall-btn")) return;
    const b = document.createElement("button");
    b.className = "kcall-btn";
    b.textContent = "📹 مكالمة فيديو";
    b.onclick = () => startCall(p);
    pa.append(b);
  }

  /* ============ الإبلاغ عن منشور ============ */
  const origPostMenu = window.postMenu;
  window.postMenu = function (ev) {
    const r = origPostMenu.apply(this, arguments);
    const box = document.getElementById("ab");
    if (box && ev.pubkey !== pk) {
      const b = document.createElement("button");
      b.className = "b dl";
      b.textContent = "🚩 إبلاغ عن المنشور";
      b.onclick = async () => {
        const reason = prompt("سبب الإبلاغ (مثال: محتوى مسيء، احتيال، انتحال هوية):");
        if (!reason || !reason.trim()) return;
        try {
          const e = await sign({ kind: 1984, created_at: now(), content: reason.trim().slice(0, 300), tags: [["p", ev.pubkey], ["e", ev.id, "other"], ["t", TAG]] });
          window.publish(e);
          document.querySelectorAll('.card[data-id="' + ev.id + '"]').forEach((c) => c.remove());
          document.getElementById("dAct").close();
          toast("شكراً، تم إرسال البلاغ");
        } catch (err) { toast("تعذّر إرسال البلاغ"); }
      };
      box.append(b);
    }
    return r;
  };
  const now = () => Math.floor(Date.now() / 1000);
  const TAG_ = () => TAG;

  /* ============ تثبيت التطبيق (زر حقيقي) ============ */
  let deferredInstall = null;
  const isStandalone = () => window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferredInstall = e; });
  window.addEventListener("appinstalled", () => { deferredInstall = null; });

  window.installKalimatApp = async function () {
    if (isStandalone()) { toast("التطبيق مثبّت بالفعل"); return; }
    // نستخدم أي حدث تثبيت التقطه أي جزء من الصفحة
    const p = deferredInstall || (typeof kalimatInstallPrompt !== "undefined" ? kalimatInstallPrompt : null);
    if (p) {
      p.prompt();
      try { await p.userChoice; } catch (e) {}
      deferredInstall = null;
      return;
    }
    const d = document.getElementById("kInstHelp") || document.createElement("dialog");
    d.id = "kInstHelp";
    d.innerHTML =
      "<h2>تثبيت kalimat</h2>" +
      '<p class="w">على أندرويد (Chrome): اضغط النقاط الثلاث ⋮ في أعلى الشاشة، ثم اختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».</p>' +
      '<p class="w">على الآيفون (Safari): اضغط زر المشاركة ⬆️ ثم اختر «إضافة إلى الشاشة الرئيسية».</p>' +
      '<button class="b g" type="button">إغلاق</button>';
    d.querySelector("button").onclick = () => d.close();
    document.body.append(d);
    d.showModal();
  };

  /* ============ الوضع الفاتح والداكن ============ */
  const THEME_CSS = `
  html.kx-light, html.kx-light body { background:#f2f6fb !important; color:#0b1420 !important; }
  html.kx-light #feed { background:#f2f6fb !important; }
  html.kx-light nav { background:#ffffffee !important; border-top-color:#cfe3f1 !important; }
  html.kx-light nav button { color:#56687a !important; }
  html.kx-light nav button.on { color:#0a7fd6 !important; }
  html.kx-light .pg, html.kx-light .pg .ph { background:#f2f6fb !important; }
  html.kx-light .ph h2, html.kx-light .pn, html.kx-light .stats b, html.kx-light .sr span { color:#0b1420 !important; }
  html.kx-light .bio, html.kx-light .hd, html.kx-light .stats span, html.kx-light .nt p, html.kx-light .sr small, html.kx-light .stt { color:#4f6276 !important; }
  html.kx-light .sg, html.kx-light .stats, html.kx-light .pa, html.kx-light .ef, html.kx-light .nl, html.kx-light .people-row { background:#ffffff !important; border-color:#cfe3f1 !important; }
  html.kx-light .si, html.kx-light textarea, html.kx-light input { background:#ffffff !important; color:#0b1420 !important; border-color:#bfd9ea !important; }
  html.kx-light dialog { background:#ffffff !important; color:#0b1420 !important; border-color:#bfd9ea !important; }
  html.kx-light dialog h2, html.kx-light dialog h3 { color:#0b1420 !important; }
  html.kx-light .cm { background:#e8f1f9 !important; color:#0b1420 !important; }
  html.kx-light .sr { color:#0b1420 !important; }
  html.kx-light .ib { text-shadow:0 1px 3px #0003 !important; }
  html.kx-light .pa button { background:#ffffff !important; color:#0b1420 !important; border-color:#bfd9ea !important; }
  html.kx-light #tabs .t, html.kx-light .xt button { color:#4f6276 !important; }
  html.kx-light .xt .on { color:#fff !important; }`;
  (function themeSetup() {
    const s = document.createElement("style");
    s.textContent = THEME_CSS;
    document.head.append(s);
    applyTheme();
  })();
  function currentTheme() { try { return localStorage.getItem("kx-theme") || "dark"; } catch (e) { return "dark"; } }
  function applyTheme() { document.documentElement.classList.toggle("kx-light", currentTheme() === "light"); }
  function toggleTheme() {
    try { localStorage.setItem("kx-theme", currentTheme() === "light" ? "dark" : "light"); } catch (e) {}
    applyTheme();
  }

  /* ============ إضافات صفحة الإعدادات ============ */
  const origOpenSet = window.openSet;
  window.openSet = function () {
    const r = origOpenSet.apply(this, arguments);
    addSettingsExtras();
    return r;
  };
  function addSettingsExtras() {
    const pg = document.getElementById("pg");
    if (!pg || pg.hidden) return;
    const card = document.createElement("div");
    card.className = "sg";
    const head = document.createElement("div");
    head.className = "stt";
    head.textContent = "المظهر والتثبيت";
    const row = (text, small, fn) => {
      const b = document.createElement("button");
      b.className = "sr";
      b.type = "button";
      b.innerHTML = "<span></span><small></small>";
      b.querySelector("span").textContent = text;
      b.querySelector("small").textContent = small;
      b.onclick = fn;
      return b;
    };
    const themeRow = row("الوضع الفاتح", currentTheme() === "light" ? "مفعّل ✓" : "اضغط للتفعيل", () => { toggleTheme(); openSettingsAgain(); });
    const installed = isStandalone();
    const installRow = row("تثبيت التطبيق", installed ? "مثبّت ✓" : "اضغط للتثبيت", () => window.installKalimatApp());
    card.append(head, themeRow, installRow);
    pg.append(card);
  }
  function openSettingsAgain() { if (window.openSet) window.openSet(); }

  /* ============ الإعدادات العامة (تصل لجميع المستخدمين) ============ */
  function parseTurn(list) {
    const stun = [], turn = [];
    list.forEach((line) => {
      if (/^stun:/.test(line)) stun.push(line);
      else if (/^turn:/.test(line)) {
        const [urls, username, credential] = line.split("|");
        if (urls && username && credential) turn.push({ urls, username, credential });
      }
    });
    return { stun, turn };
  }

  function applyCfg(c) {
    if (!c || (c.ts || 0) <= (cfg.ts || 0)) return;
    cfg = c;
    (c.relays || []).slice(0, 8).forEach((u) => {
      if (/^wss:\/\//.test(u) && !RELAYS.includes(u)) { RELAYS.push(u); window.open1(u); }
    });
    const ice = [];
    if (c.stun && c.stun.length) ice.push({ urls: c.stun });
    (c.turn || []).forEach((t) => ice.push({ urls: t.urls, username: t.username, credential: t.credential }));
    ICE = ice.length ? ice : [{ urls: ["stun:stun.l.google.com:19302"] }];
    showAnnouncement(c.announcement || "");
  }

  async function publishCfg(patch) {
    if (!sk) return toast("ادخل بمفتاحك الخاص لتنشر");
    const next = Object.assign({}, cfg, patch);
    const data = { relays: next.relays || [], stun: next.stun || [], turn: next.turn || [], announcement: next.announcement || "" };
    try {
      const ev = await sign({ kind: 30078, created_at: now(), content: JSON.stringify(data), tags: [["d", CFG_D], ["t", TAG]] });
      window.publish(ev);
      applyCfg(Object.assign({}, data, { ts: ev.created_at }));
      toast("✓ تم النشر لجميع المستخدمين");
    } catch (e) { toast("تعذّر النشر: " + ((e && e.message) || e)); }
  }

  function subscribeCfg() {
    if (!ADMIN_HEX) return;
    sub("kx-cfg", [{ kinds: [30078], authors: [ADMIN_HEX], "#d": [CFG_D] }], (e) => {
      /* المرحّل قد يتجاهل الفلتر: لا نقبل إلا حدثاً وقّعه المشرف فعلاً ووسمه d صحيح */
      if (!e || e.kind !== 30078 || e.pubkey !== ADMIN_HEX || !e.tags.some((t) => t[0] === "d" && t[1] === CFG_D)) return;
      try { applyCfg(Object.assign({}, JSON.parse(e.content), { ts: e.created_at })); } catch (err) {}
    });
  }

  function showAnnouncement(text) {
    let bar = document.getElementById("kxAnn");
    if (!text) { if (bar) bar.remove(); return; }
    let dismissed = null;
    try { dismissed = localStorage.getItem("kx-ann-off"); } catch (e) {}
    if (dismissed === text) { if (bar) bar.remove(); return; }
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "kxAnn";
      bar.style.cssText = "position:fixed;top:calc(68px + env(safe-area-inset-top,0px));inset-inline:10px;z-index:50;background:#0c2a40f2;border:1px solid #19bfff88;color:#e9f9ff;border-radius:14px;padding:10px 40px 10px 14px;font-size:13px;line-height:1.6;box-shadow:0 6px 20px #0008";
      document.body.append(bar);
    }
    bar.textContent = "📢 " + text;
    const x = document.createElement("button");
    x.textContent = "✕";
    x.setAttribute("aria-label", "إغلاق الإعلان");
    x.style.cssText = "position:absolute;top:6px;inset-inline-end:8px;background:none;border:0;color:#9fdcff;font-size:16px";
    x.onclick = () => { try { localStorage.setItem("kx-ann-off", text); } catch (e) {} bar.remove(); };
    bar.append(x);
  }

  /* ============ لوحة الإشراف المخفية ============ */
  let taps = [];
  function setupSecretTrigger() {
    const brand = document.getElementById("brand");
    if (!brand) return;
    brand.addEventListener("click", () => {
      if (!isAdmin()) return;               // لا يظهر شيء لغير المشرف
      const t = Date.now();
      taps = taps.filter((x) => t - x < 3000);
      taps.push(t);
      if (taps.length >= 5) { taps = []; askCodeThenOpen(); }
    });
  }

  async function askCodeThenOpen() {
    if (!isAdmin()) return;
    if (!sk) { toast("ادخل بمفتاحك الخاص (nsec) لا عبر محفظة، كي تستطيع نشر الإعدادات"); return; }
    const stored = localStorage.getItem("kx-ah");
    const inp = document.createElement("input");
    inp.type = "password"; inp.inputMode = "numeric"; inp.maxLength = 4; inp.dir = "ltr";
    inp.placeholder = stored ? "الرمز السري (4 أرقام)" : "أنشئ رمزاً من 4 أرقام";
    const msg = document.createElement("p"); msg.className = "w";
    const ok = document.createElement("button"); ok.className = "b"; ok.textContent = stored ? "فتح" : "حفظ الرمز وفتح اللوحة";
    const d = window.vDialog("لوحة الإشراف", inp, ok, msg);
    const go = async () => {
      if (!/^\d{4}$/.test(inp.value)) { msg.textContent = "الرمز 4 أرقام"; return; }
      const h = await sha(inp.value + ADMIN_HEX);
      if (!stored) localStorage.setItem("kx-ah", h);
      else if (stored !== h) { msg.textContent = "رمز خاطئ"; return; }
      d.close(); openAdminPanel();
    };
    ok.onclick = go;
    inp.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
    setTimeout(() => inp.focus(), 50);
  }
  window.kxIsAdmin = isAdmin;
  window.kxAdminEntry = askCodeThenOpen;

  function openAdminPanel() {
    let d = document.getElementById("kxAdm");
    if (!d) { d = document.createElement("dialog"); d.id = "kxAdm"; document.body.append(d); }
    d.replaceChildren();
    d.style.cssText = "width:min(96vw,520px);max-height:90dvh;overflow:auto";

    const h = (t) => { const x = document.createElement("h3"); x.textContent = t; x.style.marginTop = "14px"; return x; };
    const area = (v, rows, ph) => {
      const t = document.createElement("textarea");
      t.value = v; t.rows = rows; t.placeholder = ph || "";
      t.style.cssText = "width:100%;margin:6px 0;box-sizing:border-box;padding:8px;border-radius:10px";
      return t;
    };
    const btn = (t, fn, cls) => { const b = document.createElement("button"); b.className = cls || "b"; b.textContent = t; b.onclick = fn; b.style.marginTop = "6px"; return b; };

    const relaysTa = area((cfg.relays || []).join("\n"), 5, "wss://relay.example.com");
    const iceLines = [].concat(cfg.stun || [], (cfg.turn || []).map((t) => t.urls + "|" + t.username + "|" + t.credential));
    const iceTa = area(iceLines.join("\n"), 4, "stun:host:3478\nturn:host:3478|user|pass");
    const annTa = area(cfg.announcement || "", 3, "اكتب إعلاناً يظهر للجميع، واتركه فارغاً لإخفائه");
    const repBox = document.createElement("div");

    d.append(
      Object.assign(document.createElement("p"), { className: "w", textContent: "هذه اللوحة للمشرف فقط. كل ما تنشره هنا يصل لجميع المستخدمين تلقائياً." }),
      h("المرحّلات (Relays)"), relaysTa,
      btn("نشر المرحّلات للجميع", () => publishCfg({ relays: lines(relaysTa.value).filter((u) => /^wss:\/\//.test(u)) })),
      h("خوادم الاتصال للمكالمات"), iceTa,
      btn("نشر خوادم الاتصال للجميع", () => { const p = parseTurn(lines(iceTa.value)); publishCfg({ stun: p.stun, turn: p.turn }); }),
      h("الإعلان العام"), annTa,
      btn("نشر الإعلان للجميع", () => publishCfg({ announcement: annTa.value.trim() })),
      h("البلاغات"), repBox,
      btn("تحديث البلاغات", () => loadReports(repBox), "b g"),
      h("الأمان"),
      btn("تغيير الرمز السري", async () => {
        const c = prompt("الرمز الجديد (4 أرقام):");
        if (c && /^\d{4}$/.test(c)) { localStorage.setItem("kx-ah", await sha(c + ADMIN_HEX)); toast("تم تغيير الرمز"); }
      }, "b g"),
      btn("إغلاق", () => d.close(), "b g")
    );
    d.showModal();
    loadReports(repBox);
  }

  function loadReports(box) {
    box.replaceChildren();
    const seen = new Set();
    const note = document.createElement("p");
    note.className = "w";
    note.textContent = "جارٍ تحميل البلاغات…";
    box.append(note);
    sub("kx-rep" + Date.now(), [{ kinds: [1984], "#t": [TAG], limit: 200 }], (e) => {
      if (seen.has(e.id)) return;
      seen.add(e.id);
      note.remove();
      const reported = (e.tags.find((t) => t[0] === "e") || [])[1] || "";
      const item = document.createElement("div");
      item.className = "cm";
      item.textContent = "المُبلِّغ: " + nmOf(e.pubkey) + " · المنشور: " + reported.slice(0, 12) + "… · السبب: " + (e.content || "—");
      box.prepend(item);
    });
    setTimeout(() => { if (!seen.size) note.textContent = "لا توجد بلاغات حتى الآن."; }, 4000);
  }

  /* ============ التهيئة ============ */
  function init() {
    setupSecretTrigger();
    subscribeCfg();
    applyTheme();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
