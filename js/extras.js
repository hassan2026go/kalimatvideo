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
  /* مرحّلات البثّ الإضافية التي ينشرها المشرف؛ null = لم تُنشر بعد فتُستعمل قائمة js/config.js */
  const cleanBc = (a) => (Array.isArray(a) ? a : []).filter((u) => typeof u === "string" && /^wss:\/\/[^\s]+$/.test(u) && u.length < 200).slice(0, 10);
  window.kxBroadcast = null;
  try { const b = JSON.parse(localStorage.getItem("kx-bc") || "null"); if (Array.isArray(b)) window.kxBroadcast = cleanBc(b); } catch (e) {}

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
      clearTimeout(C.timer); ringStop();
      await C.pc.setRemoteDescription({ type: "answer", sdp: m.s });
    } else if (m.t === "busy") { C.busy = true; toast("الطرف الآخر مشغول"); endCall(false); }
    else if (m.t === "end") { C.remoteEnded = true; toast("أُنهيت المكالمة"); endCall(false); }
  }

  function newPc() {
    const pc = new RTCPeerConnection({ iceServers: ICE });
    pc.ontrack = (e) => { $q("#kRemote").srcObject = e.streams[0]; };
    pc.onconnectionstatechange = () => {
      if (!C || C.pc !== pc) return;
      if (pc.connectionState === "connected") { C.connected = true; C.t0 = Date.now(); ringStop(); startTimer(); describeRoute(pc); }
      if (pc.connectionState === "failed") { C.failed = true; toast("تعذّر الاتصال المباشر بين الطرفين"); endCall(true); }
    };
    return pc;
  }
  /* يبيّن هل المكالمة مباشرة أم عبر خادم TURN (للتأكد أن الخادم الوسيط يعمل فعلاً) */
  async function describeRoute(pc) {
    try {
      const st = await pc.getStats();
      let pair = null, locals = {};
      st.forEach((r) => { if (r.type === "local-candidate") locals[r.id] = r; });
      st.forEach((r) => { if (r.type === "candidate-pair" && (r.selected || (r.nominated && r.state === "succeeded"))) pair = r; });
      const lc = pair && locals[pair.localCandidateId];
      if (!lc || !C || C.pc !== pc) return;
      if (C && C.pc === pc) C.route = lc.candidateType === "relay" ? "TURN" : "مباشر";
    } catch (e) {}
  }
  /* اختبار خوادم الاتصال: يجمع المرشحين ويخبرك هل STUN وTURN يعملان بالبيانات المدخلة */
  function testIce(servers) {
    return new Promise((resolve) => {
      const found = { host: 0, srflx: 0, relay: 0 }, errs = [];
      let pc;
      try { pc = new RTCPeerConnection({ iceServers: servers }); } catch (e) { return resolve({ found, errs: [String(e && e.message || e)] }); }
      let done = false;
      const fin = () => { if (done) return; done = true; try { pc.close(); } catch (e) {} resolve({ found, errs }); };
      pc.createDataChannel("t");
      pc.onicecandidate = (e) => {
        if (!e.candidate) return fin();
        const m = / typ (host|srflx|relay)/.exec(e.candidate.candidate);
        if (m) found[m[1]]++;
      };
      pc.onicecandidateerror = (e) => { errs.push((e.url || "?") + " → " + (e.errorCode || "") + " " + (e.errorText || "")); };
      pc.createOffer().then((o) => pc.setLocalDescription(o)).catch((e) => { errs.push(String(e && e.message || e)); fin(); });
      setTimeout(fin, 9000);
    });
  }
  function waitIce(pc) {
    return new Promise((res) => {
      if (pc.iceGatheringState === "complete") return res();
      const done = () => { if (pc.iceGatheringState === "complete") { pc.removeEventListener("icegatheringstatechange", done); res(); } };
      pc.addEventListener("icegatheringstatechange", done);
      setTimeout(res, 5000);
    });
  }
  let facing = "user";
  const getMedia = (video) => navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true },
    video: video ? { facingMode: "user", width: { ideal: 640 } } : false
  });
  const topOn = (b) => { b.classList.add("on"); try { if (b.showPopover && !b.matches(":popover-open")) b.showPopover(); } catch (e) {} };
  const topOff = (b) => { b.classList.remove("on"); try { if (b.hidePopover && b.matches(":popover-open")) b.hidePopover(); } catch (e) {} };
  const mmss = (s) => { s = Math.max(0, Math.round(s)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };
  const avOf = (p) => { const d = (typeof profiles !== "undefined" && profiles[p]) || {}; return (typeof okp === "function" && okp(d.picture)) ? d.picture : LOGO; };

  /* نغمة الرنين والاهتزاز (قد يمنعها المتصفح قبل أول تفاعل) */
  let ringCtx = null, ringIv = 0;
  function ringStop() {
    clearInterval(ringIv); ringIv = 0;
    if (ringCtx) { try { ringCtx.close(); } catch (e) {} ringCtx = null; }
    try { if (navigator.vibrate) navigator.vibrate(0); } catch (e) {}
  }
  function ringStart(kind) {
    ringStop();
    try { ringCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return; }
    const beep = () => {
      try {
        const o = ringCtx.createOscillator(), g = ringCtx.createGain();
        o.type = "sine"; o.frequency.value = kind === "in" ? 523 : 425; g.gain.value = 0.07;
        o.connect(g); g.connect(ringCtx.destination); o.start(); o.stop(ringCtx.currentTime + 0.35);
        if (kind === "in" && navigator.vibrate) navigator.vibrate([300, 150, 300]);
      } catch (e) {}
    };
    beep(); ringIv = setInterval(beep, kind === "in" ? 1800 : 3000);
  }

  let tickIv = 0;
  function startTimer() {
    clearInterval(tickIv);
    const f = () => { if (C && C.t0) setStatus(mmss((Date.now() - C.t0) / 1000)); };
    f(); tickIv = setInterval(f, 1000);
  }

  async function startCall(peer, video) {
    video = video !== false;
    if (!sk) return toast("المكالمات تتطلب تسجيل الدخول بمفتاح خاص");
    if (C) return toast("لديك مكالمة جارية");
    let stream;
    try { stream = await getMedia(video); } catch { return toast("امنح المتصفح إذن " + (video ? "الكاميرا والميكروفون" : "الميكروفون")); }
    C = { id: rid(), peer, role: "caller", stream, video };
    C.pc = newPc();
    stream.getTracks().forEach((t) => C.pc.addTrack(t, stream));
    showCallUI("جارٍ الاتصال…");
    ringStart("out");
    try {
      await C.pc.setLocalDescription(await C.pc.createOffer());
      await waitIce(C.pc);
      sendSig(peer, { c: C.id, t: "offer", s: C.pc.localDescription.sdp, v: video ? 1 : 0 });
    } catch (e) {
      toast("تعذّر بدء المكالمة: " + ((e && e.message) || e), 6000);
      if (C) C.failed = true;
      return endCall(false);
    }
    C.timer = setTimeout(() => { if (C && !C.connected) { C.timedOut = true; toast("لم يُجب الطرف الآخر"); endCall(true); } }, 45000);
  }

  function onOffer(from, m) {
    /* تجاهل المحظورين وعروض SDP الضخمة أو غير النصية (حماية من الإزعاج والإغراق) */
    if (typeof isBlocked === "function" ? isBlocked(from) : (typeof blocked !== "undefined" && blocked.has(from))) return;
    if (typeof m.s !== "string" || m.s.length > 20000) return;
    if (C) { try { sendSig(from, { c: m.c, t: "busy" }); } catch (e) {} return; }
    C = { id: m.c, peer: from, role: "callee", offerSdp: m.s, video: m.v !== 0 };
    showIncoming(from, C.video);
    ringStart("in");
    ringTimer = setTimeout(() => { if (C && C.role === "callee" && !C.accepted) { C.timedOut = true; endCall(true); } }, 45000);
  }

  async function acceptCall() {
    if (!C || C.role !== "callee") return;
    clearTimeout(ringTimer); ringStop();
    C.accepted = true;
    hideIncoming();
    try { C.stream = await getMedia(C.video); }
    catch { toast("امنح المتصفح الإذن اللازم للمكالمة"); try { sendSig(C.peer, { c: C.id, t: "end" }); } catch (e) {} if (C) C.failed = true; return endCall(false); }
    showCallUI("جارٍ الاتصال…");
    C.pc = newPc();
    C.stream.getTracks().forEach((t) => C.pc.addTrack(t, C.stream));
    try {
      await C.pc.setRemoteDescription({ type: "offer", sdp: C.offerSdp });
      await C.pc.setLocalDescription(await C.pc.createAnswer());
      await waitIce(C.pc);
      sendSig(C.peer, { c: C.id, t: "answer", s: C.pc.localDescription.sdp });
    } catch (e) { toast("تعذّر قبول المكالمة"); if (C) C.failed = true; endCall(true); }
  }

  function declineCall() {
    if (!C) return;
    C.declined = true;
    hideIncoming();
    try { sendSig(C.peer, { c: C.id, t: "end" }); } catch (e) {}
    endCall(false);
  }

  function logCall(c) {
    if (!window.kxCallLog || !c.peer) return;
    const dur = c.t0 ? Math.round((Date.now() - c.t0) / 1000) : 0;
    let status;
    if (c.connected) status = "ended";
    else if (c.role === "caller") status = c.busy ? "busy" : c.remoteEnded ? "declined" : c.timedOut ? "noanswer" : c.failed ? "failed" : "canceled";
    else status = c.accepted ? "failed" : c.declined ? "declined" : "missed";
    kxCallLog.add({ id: c.id, peer: c.peer, video: c.video !== false, dir: c.role === "caller" ? "out" : "in", status: status, t: Math.floor(Date.now() / 1000), dur: dur });
    if (status === "missed") toast("مكالمة فائتة من " + nmOf(c.peer), 5000);
  }

  function endCall(notify) {
    if (!C) return;
    const c = C;
    C = null;
    clearTimeout(ringTimer); clearTimeout(c.timer); clearInterval(tickIv); ringStop();
    if (notify && c.peer) { try { sendSig(c.peer, { c: c.id, t: "end" }); } catch (e) {} }
    try { c.stream && c.stream.getTracks().forEach((t) => t.stop()); } catch (e) {}
    try { c.pc && c.pc.close(); } catch (e) {}
    hideCallUI(); hideIncoming();
    try { logCall(c); } catch (e) {}
  }

  async function flipCam() {
    if (!C || !C.stream || !C.video || !C.pc) return;
    facing = facing === "user" ? "environment" : "user";
    try {
      const ns = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 640 } } });
      const nt = ns.getVideoTracks()[0];
      const sender = C.pc.getSenders().find((s) => s.track && s.track.kind === "video");
      if (sender) await sender.replaceTrack(nt);
      C.stream.getVideoTracks().forEach((t) => { t.stop(); C.stream.removeTrack(t); });
      C.stream.addTrack(nt);
      $q("#kLocal").srcObject = C.stream;
    } catch (e) { toast("تعذّر تبديل الكاميرا"); }
  }

  function buildCallUI() {
    if ($q("#kCall")) return;
    const box = document.createElement("div");
    box.id = "kCall"; box.setAttribute("popover", "manual");
    box.innerHTML =
      '<video id="kRemote" autoplay playsinline></video>' +
      '<div id="kAudioBg"><img id="kAv" alt=""><h2 id="kName"></h2></div>' +
      '<video id="kLocal" autoplay muted playsinline></video>' +
      '<div id="kStatus"></div>' +
      '<div class="kctl"><button id="kMic" type="button" aria-label="كتم الميكروفون">🎤</button>' +
      '<button id="kCam" type="button" aria-label="إيقاف الكاميرا">📷</button>' +
      '<button id="kFlip" type="button" aria-label="تبديل الكاميرا">🔄</button>' +
      '<button id="kEnd" type="button" class="end" aria-label="إنهاء المكالمة">✖</button></div>';
    document.body.append(box);
    $q("#kEnd").onclick = () => endCall(true);
    $q("#kMic").onclick = (e) => {
      if (!C || !C.stream) return;
      let on = true; C.stream.getAudioTracks().forEach((t) => { t.enabled = !t.enabled; on = t.enabled; });
      e.currentTarget.textContent = on ? "🎤" : "🔇"; e.currentTarget.classList.toggle("off", !on);
    };
    $q("#kCam").onclick = (e) => {
      if (!C || !C.stream) return;
      let on = true; C.stream.getVideoTracks().forEach((t) => { t.enabled = !t.enabled; on = t.enabled; });
      e.currentTarget.textContent = on ? "📷" : "🚫"; e.currentTarget.classList.toggle("off", !on);
    };
    $q("#kFlip").onclick = flipCam;

    const inc = document.createElement("div");
    inc.id = "kIn"; inc.setAttribute("popover", "manual");
    inc.innerHTML =
      '<div class="kinbox"><img id="kInAv" alt=""><h2 id="kInName"></h2><p id="kInText"></p>' +
      '<div class="row"><button id="kAcc" type="button" style="background:#16a34a">قبول</button>' +
      '<button id="kDec" type="button" style="background:#e0245e">رفض</button></div></div>';
    document.body.append(inc);
    $q("#kAcc").onclick = acceptCall;
    $q("#kDec").onclick = declineCall;
  }
  function setStatus(t) { const s = $q("#kStatus"); if (s) s.textContent = t; }
  function showCallUI(t) {
    buildCallUI();
    const box = $q("#kCall");
    box.classList.toggle("audio", !(C && C.video));
    $q("#kName").textContent = C ? nmOf(C.peer) : "";
    $q("#kAv").src = C ? avOf(C.peer) : "";
    ["#kMic", "#kCam"].forEach((id) => { const b = $q(id); b.classList.remove("off"); b.textContent = id === "#kMic" ? "🎤" : "📷"; });
    topOn(box);
    setStatus(t);
    if (C && C.stream) $q("#kLocal").srcObject = C.stream;
    const r = $q("#kRemote");
    if (r.play) r.play().catch(() => {});
  }
  function hideCallUI() {
    const box = $q("#kCall");
    if (!box) return;
    topOff(box);
    $q("#kRemote").srcObject = null;
    $q("#kLocal").srcObject = null;
  }
  function showIncoming(from, video) {
    buildCallUI();
    $q("#kInName").textContent = nmOf(from);
    $q("#kInAv").src = avOf(from);
    $q("#kInText").textContent = video ? "📹 مكالمة فيديو واردة…" : "📞 مكالمة صوتية واردة…";
    topOn($q("#kIn"));
  }
  function hideIncoming() { const i = $q("#kIn"); if (i) topOff(i); }

  window.kxCall = { start: startCall, end: () => endCall(true) };

  // أزرار المكالمة في ملف الشخص الآخر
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
    [["📞 مكالمة صوتية", false], ["📹 مكالمة فيديو", true]].forEach(([t, v]) => {
      const b = document.createElement("button");
      b.className = "kcall-btn";
      b.textContent = t;
      b.onclick = () => startCall(p, v);
      pa.append(b);
    });
  }

  
/* ============ الإبلاغ (منشورات وتعليقات) ============ */
  window.kxReport = function (target) {
    if (typeof ok === "function" && !ok()) return;
    if (!target || target.pubkey === pk) return;
    if (kxMod.hasMine(target.id)) { toast("سبق أن أبلغت عن هذا المحتوى"); return; }
    const old = document.getElementById("kxRep"); if (old) old.remove();
    const d = document.createElement("dialog"); d.id = "kxRep";
    const h3 = document.createElement("h3"); h3.textContent = "🚩 الإبلاغ";
    const hint = document.createElement("p"); hint.className = "w"; hint.textContent = "اختر السبب. سيُخفى المحتوى عنك فوراً ويراجعه المشرف.";
    let sel = "";
    const send = document.createElement("button"); send.className = "b"; send.textContent = "إرسال البلاغ"; send.disabled = true;
    const cancel = document.createElement("button"); cancel.className = "b g"; cancel.textContent = "إلغاء";
    const list = document.createElement("div");
    kxMod.REASONS.forEach(function (r) {
      const lb = document.createElement("label"); lb.style.cssText = "display:flex;gap:10px;align-items:center;padding:8px 0;font-size:15px";
      const rd = document.createElement("input"); rd.type = "radio"; rd.name = "kxr"; rd.value = r[0]; rd.style.cssText = "width:auto;margin:0";
      rd.onchange = () => { sel = r[0]; send.disabled = false; };
      lb.append(rd, document.createTextNode(r[1])); list.append(lb);
    });
    const note = document.createElement("textarea"); note.rows = 3; note.maxLength = 300; note.placeholder = "تفاصيل إضافية (اختياري)";
    note.style.cssText = "width:100%;box-sizing:border-box;margin:8px 0;padding:8px;border-radius:10px";
    const row = document.createElement("div"); row.className = "kr-row"; row.append(send, cancel);
    d.append(h3, hint, list, note, row);
    document.body.append(d);
    cancel.onclick = () => { d.close(); d.remove(); };
    d.addEventListener("close", () => d.remove());
    send.onclick = async () => {
      send.disabled = true;
      try {
        const ev = await sign({ kind: 1984, created_at: now(), content: note.value.trim().slice(0, 300),
          tags: [["e", target.id, sel], ["p", target.pubkey, sel], ["k", String(target.kind)], ["t", TAG]] });
        window.publish(ev);
        kxMod.addMine(target.id); kxMod.enforce();
        d.close(); d.remove();
        const pa = document.getElementById("dAct"); if (pa && pa.open) pa.close();
        toast("شكراً، تم إرسال البلاغ وإخفاء المحتوى عنك");
      } catch (err) { send.disabled = false; toast("تعذّر إرسال البلاغ"); }
    };
    d.showModal();
  };
  const origPostMenu = window.postMenu;
  window.postMenu = function (ev) {
    const r = origPostMenu.apply(this, arguments);
    const box = document.getElementById("ab");
    if (box && ev.pubkey === pk && [1, 20, 21, 22].includes(ev.kind)) {
      const pb = document.createElement("button");
      pb.className = "b g";
      pb.textContent = "📌 تثبيت في ملفي الشخصي";
      pb.onclick = async () => {
        const pa = document.getElementById("dAct"); if (pa && pa.open) pa.close();
        try { const pe = await sign({ kind: 10001, created_at: now(), content: "", tags: [["e", ev.id]] }); window.publish(pe); toast("تم تثبيت المنشور في ملفك الشخصي"); }
        catch (x) { toast("تعذّر التثبيت"); }
      };
      box.append(pb);
    }
    if (box && ev.pubkey !== pk) {
      const b = document.createElement("button");
      b.className = "b dl";
      b.textContent = "🚩 إبلاغ عن المنشور";
      b.onclick = () => { const pa = document.getElementById("dAct"); if (pa && pa.open) pa.close(); window.kxReport(ev); };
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
      else if (/^turns?:/.test(line)) {
        const [urls, username, credential] = line.split("|");
        const list = (urls || "").split(",").map((x) => x.trim()).filter((x) => /^turns?:[^\s|]+$/.test(x));
        if (list.length && username && credential) turn.push({ urls: list.length === 1 ? list[0] : list, username: username.trim(), credential: credential.trim() });
      }
    });
    return { stun, turn };
  }

  /* تنقية خوادم الاتصال القادمة من الإعدادات: شكل صارم وعدد محدود */
  function cleanIce(stun, turn) {
    const ice = [], ok = (u, re) => typeof u === "string" && re.test(u) && u.length < 200;
    const st = (Array.isArray(stun) ? stun : []).filter((u) => ok(u, /^stun:[^\s]+$/)).slice(0, 4);
    if (st.length) ice.push({ urls: st });
    (Array.isArray(turn) ? turn : []).slice(0, 4).forEach((t) => {
      if (!t || typeof t.username !== "string" || typeof t.credential !== "string") return;
      const us = [].concat(t.urls).filter((u) => ok(u, /^turns?:[^\s]+$/)).slice(0, 4);
      if (us.length) ice.push({ urls: us.length === 1 ? us[0] : us, username: t.username.slice(0, 200), credential: t.credential.slice(0, 200) });
    });
    return ice;
  }
  /* آخر إعدادات اتصال معروفة تُحمَّل فوراً حتى تعمل أول مكالمة قبل وصول الإعدادات من المرحّل */
  try {
    const saved = JSON.parse(localStorage.getItem("kx-ice") || "null");
    if (Array.isArray(saved) && saved.length) {
      const stunU = [], turnU = [];
      saved.forEach((x) => { if (x && x.username) turnU.push(x); else if (x) stunU.push(...[].concat(x.urls)); });
      const clean = cleanIce(stunU, turnU);
      if (clean.length) ICE = clean;
    }
  } catch (e) {}
  function applyCfg(c) {
    if (!c || (c.ts || 0) <= (cfg.ts || 0)) return;
    cfg = c;
    if (Array.isArray(c.broadcast)) { window.kxBroadcast = cleanBc(c.broadcast); try { localStorage.setItem("kx-bc", JSON.stringify(window.kxBroadcast)); } catch (e) {} }
    if (window.kxMod) kxMod.applyLists(c);
    (c.relays || []).slice(0, 8).forEach((u) => {
      if (/^wss:\/\//.test(u) && !RELAYS.includes(u)) { RELAYS.push(u); window.open1(u); }
    });
    const ice = cleanIce(c.stun, c.turn);
    ICE = ice.length ? ice : [{ urls: ["stun:stun.l.google.com:19302"] }];
    try { localStorage.setItem("kx-ice", JSON.stringify(ice)); } catch (e) {}
    showAnnouncement(c.announcement || "");
    if (window.kxLinks) window.kxLinks.setBlocked(c.blockedDomains || []);
  }

  async function publishCfg(patch) {
    if (!sk) return toast("ادخل بمفتاحك الخاص لتنشر");
    const next = Object.assign({}, cfg, patch);
    const data = { relays: next.relays || [], stun: next.stun || [], turn: next.turn || [], announcement: next.announcement || "", blockedDomains: next.blockedDomains || [], broadcast: Array.isArray(next.broadcast) ? next.broadcast : undefined, hidden: Array.isArray(next.hidden) ? next.hidden : undefined, banned: Array.isArray(next.banned) ? next.banned : undefined };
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
    const bcDefault = Array.isArray(cfg.broadcast) ? cfg.broadcast : (window.kxBroadcast || ((window.KALIMAT_CONFIG || {}).BROADCAST_RELAYS) || []);
    const bcTa = area(bcDefault.join("\n"), 5, "wss://relay.example.com");
    const relOut = document.createElement("p"); relOut.style.cssText = "white-space:pre-wrap;direction:ltr;text-align:left;font-size:13px";
    const testRelays = (ta) => {
      const urls = lines(ta.value).filter((u) => /^wss:\/\/[^\s]+$/.test(u)).slice(0, 12);
      relOut.textContent = urls.length ? "جارٍ الاختبار (حتى 5 ثوانٍ)…" : "لا توجد مرحّلات صالحة.";
      const res = {};
      const paint = () => { relOut.textContent = urls.map((u) => (res[u] === undefined ? "… " : res[u] ? "✓ " : "✗ ") + u).join("\n"); };
      urls.forEach((u) => {
        let w, done = false;
        const fin = (okk) => { if (done) return; done = true; res[u] = okk; try { w && w.close(); } catch (e) {} paint(); };
        try { w = new WebSocket(u); } catch (e) { return fin(false); }
        w.onopen = () => fin(true); w.onerror = () => fin(false);
        setTimeout(() => fin(false), 5000);
      });
      paint();
    };
    const iceLines = [].concat(cfg.stun || [], (cfg.turn || []).map((t) => [].concat(t.urls).join(",") + "|" + t.username + "|" + t.credential));
    const iceTa = area(iceLines.join("\n"), 4, "stun:host:3478\nturn:host:3478|user|pass");
    const domTa = area((cfg.blockedDomains || []).join("\n"), 4, "example-bad.com\nphishing-site.net");
    const annTa = area(cfg.announcement || "", 3, "اكتب إعلاناً يظهر للجميع، واتركه فارغاً لإخفائه");
    const repBox = document.createElement("div");
    const modBox = document.createElement("div"); renderMod(modBox);
    const testOut = document.createElement("p"); testOut.style.cssText = "white-space:pre-wrap;direction:rtl;font-size:13px";

    d.append(
      Object.assign(document.createElement("p"), { className: "w", textContent: "هذه اللوحة للمشرف فقط. كل ما تنشره هنا يصل لجميع المستخدمين تلقائياً." }),
      h("المرحّلات (Relays)"), relaysTa,
      Object.assign(document.createElement("p"), { className: "w", textContent: "مرحّلات يتصل بها كل مستخدم للقراءة والنشر (حتى 8)." }),
      btn("اختبار هذه المرحّلات", () => testRelays(relaysTa), "b g"),
      btn("نشر المرحّلات للجميع", () => publishCfg({ relays: lines(relaysTa.value).filter((u) => /^wss:\/\//.test(u)) })),
      h("مرحّلات البثّ الإضافية"),
      Object.assign(document.createElement("p"), { className: "w", textContent: "تُرسل إليها المنشورات العامة والملفات الشخصية من كل مستخدم تلقائياً ليراها أكبر عدد في تطبيقات نوستر الأخرى (حتى 10). لا يتصل بها المستخدم للقراءة." }),
      bcTa,
      btn("اختبار هذه المرحّلات", () => testRelays(bcTa), "b g"),
      relOut,
      btn("نشر مرحّلات البثّ للجميع", () => publishCfg({ broadcast: lines(bcTa.value).filter((u) => /^wss:\/\/[^\s]+$/.test(u)).slice(0, 10) })),
      h("خوادم الاتصال للمكالمات"),
      Object.assign(document.createElement("p"), { className: "w", textContent: "سطر لكل خادم. STUN: stun:host:3478 — TURN: turn:host:3478|المستخدم|كلمة_السر (يمكن فصل عدة روابط بفاصلة، ويدعم turns: لمنفذ 443 المشفّر). تنبيه: هذه البيانات تُنشر علناً عبر نوستر فاستخدم حساباً مخصصاً قابلاً لتغيير كلمة سره." }),
      iceTa,
      btn("اختبار الخوادم قبل النشر", async (ev) => {
        const b = ev.currentTarget; b.disabled = true; testOut.textContent = "جارٍ الاختبار (حتى 9 ثوانٍ)…";
        const p = parseTurn(lines(iceTa.value));
        const servers = []; if (p.stun.length) servers.push({ urls: p.stun }); p.turn.forEach((t) => servers.push(t));
        const r = await testIce(servers);
        const parts = ["مرشحو STUN (عنوانك العام): " + r.found.srflx, "مرشحو TURN (relay): " + r.found.relay];
        let verdict = r.found.relay ? "✓ خادم TURN يعمل." : (p.turn.length ? "✗ لم يُنشأ أي مرشح TURN: تحقق من العنوان واسم المستخدم وكلمة السر." : "لم تُدخل خادم TURN.");
        testOut.textContent = verdict + "\n" + parts.join(" · ") + (r.errs.length ? "\nأخطاء: " + r.errs.slice(0, 3).join(" | ") : "");
        b.disabled = false;
      }, "b g"),
      testOut,
      btn("نشر خوادم الاتصال للجميع", () => { const p = parseTurn(lines(iceTa.value)); publishCfg({ stun: p.stun, turn: p.turn }); }),
      h("نطاقات روابط محظورة"),
      Object.assign(document.createElement("p"), { className: "w", textContent: "سطر لكل نطاق. تُحجب روابطه ونطاقاته الفرعية عند النشر والعرض لدى الجميع. المحجوب مسبقاً: مختصِرات الروابط ومتتبّعات IP والملفات التنفيذية وروابط IP." }),
      domTa,
      btn("نشر قائمة الحظر للجميع", () => publishCfg({ blockedDomains: lines(domTa.value).slice(0, 500) })),
      h("الإعلان العام"), annTa,
      btn("نشر الإعلان للجميع", () => publishCfg({ announcement: annTa.value.trim() })),
      h("المحتوى المحجوب للجميع"), modBox,
      h("البلاغات (مجمّعة حسب المحتوى)"), repBox,
      btn("تحديث البلاغات", () => loadReports(repBox), "b g"),
      h("الأمان"),
      btn("تغيير الرمز السري", () => {
        const inp = document.createElement("input"); inp.type = "password"; inp.inputMode = "numeric"; inp.maxLength = 4; inp.dir = "ltr"; inp.placeholder = "الرمز الجديد (4 أرقام)";
        const ok = document.createElement("button"); ok.className = "b"; ok.textContent = "حفظ";
        const dd = window.vDialog("تغيير الرمز السري", inp, ok);
        ok.onclick = async () => { if (/^\d{4}$/.test(inp.value)) { localStorage.setItem("kx-ah", await sha(inp.value + ADMIN_HEX)); dd.close(); toast("تم تغيير الرمز"); } };
      }, "b g"),
      btn("إغلاق", () => d.close(), "b g")
    );
    d.showModal();
    loadReports(repBox);
  }

  const P = (t, cls) => { const p = document.createElement("p"); p.className = cls || "w"; p.textContent = t; return p; };
  const dismissed = () => { try { return new Set(JSON.parse(localStorage.getItem("kx-rep-dis") || "[]")); } catch (e) { return new Set(); } };
  const atLimit = (list) => { if ((list || []).length >= kxMod.MAX) { toast("بلغت الحد الأقصى (" + kxMod.MAX + "). ألغِ بعضها أولاً"); return true; } return false; };
  let modBoxEl = null;

  function renderMod(box) {
    modBoxEl = box;
    box.replaceChildren();
    const hid = cfg.hidden || [], ban = cfg.banned || [];
    box.append(P("منشورات مخفية للجميع: " + hid.length + " · حسابات محظورة للجميع: " + ban.length + " (الحد " + kxMod.MAX + " لكل قائمة)"));
    const row = (label, undo) => {
      const r = document.createElement("div"); r.className = "kmod-row";
      const t = document.createElement("span"); t.textContent = label;
      const b = document.createElement("button"); b.className = "b g"; b.textContent = "إلغاء";
      b.onclick = async () => { b.disabled = true; await undo(); renderMod(box); };
      r.append(t, b); box.append(r);
    };
    ban.forEach((x) => row("🚫 " + nmOf(x) + " (" + x.slice(0, 8) + "…)", () => publishCfg({ banned: ban.filter((y) => y !== x) })));
    hid.forEach((x) => row("🙈 " + x.slice(0, 14) + "…", () => publishCfg({ hidden: hid.filter((y) => y !== x) })));
  }

  function loadReports(box) {
    box.replaceChildren(P("جارٍ تحميل البلاغات…"));
    const evs = new Map(), previews = new Map(), asked = new Set();
    let timer = 0;
    const schedule = () => { if (!timer) timer = setTimeout(render, 350); };
    const fetchPreview = (id) => {
      if (asked.has(id)) return; asked.add(id);
      sub("kx-rp" + id.slice(0, 10), [{ ids: [id] }], (ev) => {
        if (ev && ev.id === id) { previews.set(id, ev); if (typeof wantProfile === "function") wantProfile(ev.pubkey); schedule(); }
      });
    };
    function card(x) {
      const pv = x.id ? previews.get(x.id) : null, author = (pv && pv.pubkey) || x.author;
      const c = document.createElement("div"); c.className = "kmod-card";
      const hd = document.createElement("div"); hd.className = "kmh";
      hd.textContent = "🚩 " + x.reporters.size + " مُبلِّغ · " + Object.keys(x.reasons).map((k) => kxMod.reasonLabel(k) + " ×" + x.reasons[k]).join("، ");
      c.append(hd);
      if (x.id) {
        const pr = document.createElement("div"); pr.className = "kmp";
        if (pv) {
          let mm = null; try { mm = media(pv); } catch (e) {}
          if (mm && mm[0] && mm[1] === "i" && /^https:\/\//.test(mm[0])) { const im = document.createElement("img"); im.src = mm[0]; im.alt = ""; im.loading = "lazy"; im.referrerPolicy = "no-referrer"; pr.append(im); }
          const tx = document.createElement("div");
          const kind = mm && mm[0] ? (mm[1] === "i" ? "🖼️ صورة" : "🎬 فيديو") : (window.kxVoice && kxVoice.audioOf(pv) ? "🎙️ صوت" : "📝 نص");
          tx.textContent = nmOf(pv.pubkey) + " · " + kind + (pv.content ? " — " + pv.content.replace(/https?:\/\/\S+/g, "").trim().slice(0, 140) : "");
          pr.append(tx);
        } else { pr.textContent = "جارٍ جلب المحتوى… (قد لا يتوفر إن حُذف)"; }
        c.append(pr);
      } else { c.append(P("بلاغ عن حساب: " + nmOf(x.author), "kmn")); }
      x.notes.slice(0, 2).forEach((n) => c.append(P("«" + n + "»", "kmn")));
      const bar = document.createElement("div"); bar.className = "kmb";
      const mk = (t, fn, cls) => { const b = document.createElement("button"); b.className = cls || "b"; b.textContent = t; b.onclick = fn; bar.append(b); };
      if (pv) mk("فتح المحتوى", () => { const a = document.getElementById("kxAdm"); if (a) a.close(); showEv(pv, null); }, "b g");
      if (x.id) {
        const isH = (cfg.hidden || []).includes(x.id);
        mk(isH ? "إلغاء الإخفاء" : "إخفاء للجميع", async () => {
          if (!isH && atLimit(cfg.hidden)) return;
          await publishCfg({ hidden: isH ? (cfg.hidden || []).filter((y) => y !== x.id) : (cfg.hidden || []).concat(x.id) });
          if (modBoxEl) renderMod(modBoxEl); render();
        });
      }
      if (author) {
        const isB = (cfg.banned || []).includes(author);
        mk(isB ? "إلغاء حظر الكاتب" : "حظر الكاتب للجميع", async () => {
          if (!isB && atLimit(cfg.banned)) return;
          if (!isB && !confirm("حظر هذا الحساب لجميع مستخدمي كلمات؟")) return;
          await publishCfg({ banned: isB ? (cfg.banned || []).filter((y) => y !== author) : (cfg.banned || []).concat(author) });
          if (modBoxEl) renderMod(modBoxEl); render();
        }, "b dl");
      }
      mk("تجاهل", () => {
        const s = dismissed(); s.add(x.key);
        try { localStorage.setItem("kx-rep-dis", JSON.stringify(Array.from(s).slice(-500))); } catch (e) {}
        render();
      }, "b g");
      c.append(bar);
      return c;
    }
    function render() {
      timer = 0;
      const dis = dismissed();
      const groups = kxMod.groupReports(Array.from(evs.values())).filter((x) => !dis.has(x.key));
      box.replaceChildren();
      if (!groups.length) { box.append(P("لا توجد بلاغات مفتوحة.")); return; }
      groups.slice(0, 30).forEach((x) => { box.append(card(x)); if (x.id) fetchPreview(x.id); });
      if (groups.length > 30) box.append(P("يظهر أكثر 30 محتوى إبلاغاً من أصل " + groups.length + "."));
    }
    sub("kx-rep", [{ kinds: [1984], "#t": [TAG], limit: 300 }], (e) => { if (e && e.kind === 1984 && !evs.has(e.id)) { evs.set(e.id, e); schedule(); } });
    setTimeout(() => { if (!evs.size) box.replaceChildren(P("لا توجد بلاغات حتى الآن.")); }, 4000);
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
