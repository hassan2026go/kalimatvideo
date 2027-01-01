/* studio.js — استوديو الفيديو: تصوير داخل التطبيق (عدّ تنازلي، تبديل الكاميرا، فلاتر)،
   «رد بفيديو»، «استخدم هذا الصوت»، وخيار «تختفي بعد 24 ساعة» (NIP-40).
   الناتج ملف يُسلَّم إلى نافذة النشر العادية فيمر بنفس مسار الرفع والنشر. اختياري ومحمي. */
(function () {
  "use strict";
  var MIMES = ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];
  var FILTERS = [["بدون", "none"], ["دافئ", "sepia(.35) saturate(1.3) hue-rotate(-10deg)"], ["بارد", "saturate(1.1) hue-rotate(15deg) brightness(1.05)"], ["أبيض وأسود", "grayscale(1) contrast(1.1)"], ["حيوي", "saturate(1.7) contrast(1.1)"]];
  var MAX_SEC = 60;

  function pickMime() {
    if (!window.MediaRecorder) return "";
    for (var i = 0; i < MIMES.length; i++) { try { if (MediaRecorder.isTypeSupported(MIMES[i])) return MIMES[i]; } catch (e) {} }
    return "";
  }
  function extOf(m) { return /mp4/.test(m) ? "mp4" : "webm"; }
  function fmt(s) { s = Math.max(0, Math.round(s)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function say(m) { if (typeof toast === "function") toast(m); }
  function filterSupported() { try { var c = document.createElement("canvas").getContext("2d"); return !!c && "filter" in c; } catch (e) { return false; } }

  /* ---------- نافذة التصوير: تُرجع {blob,mime,ext,duration} أو null ---------- */
  function record(opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var mime = pickMime();
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) { say("متصفحك لا يدعم التصوير داخل التطبيق"); return resolve(null); }
      var dlg = el("dialog", "ks"), prev = el("video", "ks-prev"), play = el("video", "ks-play");
      prev.muted = true; prev.playsInline = true; prev.autoplay = true; play.playsInline = true; play.controls = true; play.hidden = true;
      var close = el("button", "ks-b", "✕"), flip = el("button", "ks-b", "🔄"), timeEl = el("span", "ks-time", "0:00");
      var top = el("div", "ks-top"); top.append(close, timeEl, flip);
      var count = el("div", "ks-count"); count.hidden = true;
      var fbar = el("div", "ks-filters");
      var rec = el("button", "ks-rec"), useB = el("button", "b", "✓ استخدام"), redo = el("button", "b g", "↺ إعادة");
      var cdBtn = el("button", "ks-b", "⏱ 3"), msg = el("p", "ks-msg", opts.sound ? "الصوت الأصلي سيُشغَّل أثناء التصوير (يُفضَّل سماعة أذن)." : "اضغط الزر الأحمر للتصوير (حتى " + MAX_SEC + " ثانية).");
      var ctl = el("div", "ks-ctl"), rv = el("div", "ks-review"); rv.hidden = true; rv.append(redo, useB);
      [close, flip, rec, useB, redo, cdBtn].forEach(function (b) { b.type = "button"; });
      ctl.append(cdBtn, rec, el("span", "ks-sp"));
      dlg.append(prev, play, top, count, fbar, msg, ctl, rv);

      var stream = null, facing = "user", filterCss = "none", useCount = true, state = "idle", rc = null, chunks = [], t0 = 0, tick = 0, raf = 0;
      var result = null, objUrl = "", canvas = null, ac = null, soundEl = null, soundDest = null, soundOk = false, done = false;

      FILTERS.forEach(function (f, i) {
        var b = el("button", "ks-f" + (i === 0 ? " on" : ""), f[0]); b.type = "button";
        b.onclick = function () { filterCss = f[1]; prev.style.filter = f[1] === "none" ? "" : f[1]; Array.prototype.forEach.call(fbar.children, function (x) { x.classList.toggle("on", x === b); }); if (f[1] !== "none" && !filterSupported()) say("الفلاتر تظهر في المعاينة فقط على هذا المتصفح"); };
        fbar.append(b);
      });

      function stopStream() { if (stream) stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} }); stream = null; }
      function cleanupAll() {
        clearInterval(tick); cancelAnimationFrame(raf); stopStream();
        if (soundEl) { try { soundEl.pause(); } catch (e) {} soundEl = null; }
        if (ac) { try { ac.close(); } catch (e) {} ac = null; }
        if (objUrl) { try { URL.revokeObjectURL(objUrl); } catch (e) {} objUrl = ""; }
      }
      function finish(v) { if (done) return; done = true; cleanupAll(); try { dlg.close(); } catch (e) {} dlg.remove(); resolve(v); }
      function ui(s) {
        state = s;
        ctl.hidden = s === "review"; rv.hidden = s !== "review";
        prev.hidden = s === "review"; play.hidden = s !== "review";
        fbar.hidden = s !== "idle"; flip.hidden = s !== "idle"; cdBtn.hidden = s !== "idle";
        rec.classList.toggle("on", s === "rec");
      }
      async function startCamera() {
        stopStream();
        try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 720 }, height: { ideal: 1280 }, frameRate: { ideal: 30 } }, audio: !soundOk }); }
        catch (e) { msg.textContent = "تعذّر الوصول إلى الكاميرا/الميكروفون. اسمح بهما من إعدادات المتصفح."; return false; }
        prev.srcObject = stream; prev.style.transform = facing === "user" ? "scaleX(-1)" : "";
        try { await prev.play(); } catch (e) {}
        return true;
      }
      async function prepareSound() {
        if (!opts.sound) return;
        await new Promise(function (res) {
          var a = new Audio(); a.crossOrigin = "anonymous"; a.preload = "auto"; var t = setTimeout(function () { res(); }, 6000);
          a.oncanplay = function () { clearTimeout(t); soundEl = a; soundOk = true; res(); };
          a.onerror = function () { clearTimeout(t); res(); };
          a.src = opts.sound.url;
        });
        if (!soundOk) { msg.textContent = "تعذّر استخدام الصوت الأصلي (يمنعه مضيف الملف). سيُسجَّل صوت الميكروفون."; return; }
        try {
          ac = new (window.AudioContext || window.webkitAudioContext)();
          var src = ac.createMediaElementSource(soundEl); soundDest = ac.createMediaStreamDestination();
          src.connect(soundDest); src.connect(ac.destination);
        } catch (e) { soundOk = false; soundEl = null; msg.textContent = "تعذّر مزج الصوت الأصلي. سيُسجَّل صوت الميكروفون."; }
      }
      function buildStream() {
        var vtr, useCanvas = filterCss !== "none" && filterSupported() && prev.videoWidth;
        if (useCanvas) {
          var w = prev.videoWidth, h = prev.videoHeight; canvas = document.createElement("canvas"); canvas.width = w; canvas.height = h;
          var cx = canvas.getContext("2d");
          (function draw() { cx.filter = filterCss; cx.drawImage(prev, 0, 0, w, h); raf = requestAnimationFrame(draw); })();
          vtr = canvas.captureStream(30).getVideoTracks();
        } else vtr = stream.getVideoTracks();
        var atr = soundOk && soundDest ? soundDest.stream.getAudioTracks() : stream.getAudioTracks();
        return new MediaStream(vtr.concat(atr));
      }
      function beginRecording() {
        chunks = [];
        var ms;
        try { ms = buildStream(); rc = new MediaRecorder(ms, mime ? { mimeType: mime, videoBitsPerSecond: 2500000 } : undefined); }
        catch (e) { msg.textContent = "تعذّر بدء التسجيل على هذا الجهاز."; ui("idle"); return; }
        rc.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
        rc.onstop = function () {
          clearInterval(tick); cancelAnimationFrame(raf);
          if (soundEl) { try { soundEl.pause(); } catch (e) {} }
          var dur = (Date.now() - t0) / 1000;
          if (dur < 1 || !chunks.length) { msg.textContent = "المقطع قصير جداً. أعد التصوير."; ui("idle"); timeEl.textContent = "0:00"; return; }
          var type = ((rc.mimeType || mime || "video/webm").split(";")[0]) || "video/webm";
          var blob = new Blob(chunks, { type: type });
          result = { blob: blob, mime: type, ext: extOf(type), duration: dur };
          objUrl = URL.createObjectURL(blob); play.src = objUrl; play.srcObject = null;
          ui("review"); msg.textContent = "شاهد المقطع ثم اختر."; timeEl.textContent = fmt(dur);
          try { play.play(); } catch (e) {}
        };
        var limit = MAX_SEC;
        if (soundOk && soundEl && isFinite(soundEl.duration) && soundEl.duration > 1) limit = Math.min(limit, Math.ceil(soundEl.duration));
        if (soundOk && soundEl) { try { soundEl.currentTime = 0; soundEl.play(); } catch (e) {} }
        rc.start(250); t0 = Date.now(); ui("rec"); msg.textContent = "جارٍ التصوير… اضغط للإيقاف";
        tick = setInterval(function () { var s = (Date.now() - t0) / 1000; timeEl.textContent = fmt(s); if (s >= limit) { try { rc.stop(); } catch (e) {} } }, 200);
      }
      function countdown(n, cb) {
        count.hidden = false; count.textContent = String(n); state = "count";
        var iv = setInterval(function () { n--; if (n <= 0) { clearInterval(iv); count.hidden = true; cb(); } else count.textContent = String(n); }, 1000);
      }
      rec.onclick = function () {
        if (state === "rec") { try { rc.stop(); } catch (e) {} return; }
        if (state !== "idle" || !stream) return;
        if (useCount) countdown(3, beginRecording); else beginRecording();
      };
      cdBtn.onclick = function () { useCount = !useCount; cdBtn.textContent = useCount ? "⏱ 3" : "⏱ 0"; };
      flip.onclick = async function () { facing = facing === "user" ? "environment" : "user"; await startCamera(); };
      redo.onclick = function () { play.pause(); play.removeAttribute("src"); if (objUrl) { URL.revokeObjectURL(objUrl); objUrl = ""; } result = null; ui("idle"); timeEl.textContent = "0:00"; msg.textContent = "اضغط الزر الأحمر للتصوير."; };
      useB.onclick = function () { finish(result); };
      close.onclick = function () { finish(null); };
      dlg.addEventListener("cancel", function (e) { e.preventDefault(); finish(null); });
      document.body.append(dlg); ui("idle"); dlg.showModal();
      (async function () { await prepareSound(); await startCamera(); })();
    });
  }

  /* ---------- تسليم المقطع إلى نافذة النشر ---------- */
  function setCtx(ctx) {
    window.kxPostCtx = ctx || null;
    var box = document.getElementById("kxCtx");
    if (!box) { var anchor = document.getElementById("vrec"); if (!anchor || !anchor.parentNode) return; box = el("div", "kx-ctx"); box.id = "kxCtx"; anchor.parentNode.insertBefore(box, anchor); }
    box.replaceChildren();
    if (!ctx) { box.hidden = true; return; }
    box.hidden = false;
    var t = ctx.replyTo ? "↩ رداً على مقطع " + nmOf(ctx.replyTo.pubkey) : ctx.sound ? "🎵 بالصوت الأصلي من " + nmOf(ctx.sound.pubkey) : "";
    var x = el("button", null, "✕"); x.type = "button"; x.onclick = function () { setCtx(null); };
    box.append(el("span", null, t), x);
  }
  function attach(r, ctx) {
    var post = document.getElementById("dPost");
    var go = function () {
      try {
        var file = new File([r.blob], "clip." + r.ext, { type: r.mime }), dt = new DataTransfer(); dt.items.add(file);
        var inp = document.getElementById("f"); inp.files = dt.files; inp.dispatchEvent(new Event("change", { bubbles: true }));
        var u = document.getElementById("u"); if (u) u.value = "";
      } catch (e) { say("تعذّر إرفاق المقطع"); return; }
      setCtx(ctx || null);
    };
    if (post && post.open) { go(); return; }
    var n = document.getElementById("nPost"); if (n) n.click();
    setTimeout(function () { if (post && post.open) go(); else say("سجّل دخولك أولاً لنشر المقطع"); }, 120);
  }
  async function openForPost(opts) {
    if (typeof ok === "function" && !ok()) return;
    var r = await record(opts || {});
    if (r) attach(r, opts && (opts.replyTo || opts.sound) ? { replyTo: opts.replyTo || null, sound: opts.sound ? { id: opts.sound.id, pubkey: opts.sound.pubkey } : null } : null);
  }

  /* وسوم إضافية تُدمج عند النشر (يستدعيها main.js) */
  window.kxPostTags = function () {
    var t = [], c = window.kxPostCtx, f = document.getElementById("f"), u = document.getElementById("u");
    var hasMedia = (f && f.files && f.files.length) || (u && u.value.trim());
    if (c && hasMedia) {
      if (c.replyTo) t.push(["e", c.replyTo.id, "", "reply"], ["p", c.replyTo.pubkey], ["q", c.replyTo.id]);
      if (c.sound) t.push(["kx-sound", c.sound.id, c.sound.pubkey]);
    }
    var exp = document.getElementById("kxExp");
    if (exp && exp.checked) t.push(["expiration", String(Math.floor(Date.now() / 1000) + 86400)]);
    return t;
  };

  var post = document.getElementById("dPost");
  if (post) {
    var cam = document.getElementById("kxCamBtn");
    if (cam) cam.onclick = function () { openForPost({}); };
    post.addEventListener("close", function () { setCtx(null); var e = document.getElementById("kxExp"); if (e) e.checked = false; });
  }

  /* ---------- أزرار قائمة المنشور + وسم المرجع على البطاقة ---------- */
  var _pm = window.postMenu;
  if (typeof _pm === "function") {
    window.postMenu = function (ev) {
      var r = _pm.apply(this, arguments);
      try {
        var box = document.getElementById("ab");
        if (box && ev.pubkey !== (typeof pk !== "undefined" ? pk : "")) {
          var b1 = el("button", "b g", "🎬 رد بفيديو");
          b1.onclick = function () { var d = document.getElementById("dAct"); if (d && d.open) d.close(); openForPost({ replyTo: { id: ev.id, pubkey: ev.pubkey } }); };
          box.append(b1);
          var m = typeof media === "function" ? media(ev) : null;
          if (m && m[0] && m[1] === "v" && /^https:\/\//.test(m[0]) && !/\.m3u8/i.test(m[0])) {
            var b2 = el("button", "b g", "🎵 استخدم هذا الصوت");
            b2.onclick = function () { var d = document.getElementById("dAct"); if (d && d.open) d.close(); openForPost({ sound: { id: ev.id, pubkey: ev.pubkey, url: m[0] } }); };
            box.append(b2);
          }
        }
      } catch (e) {}
      return r;
    };
  }
  function openRef(id) { if (typeof fetchEv !== "function") return; fetchEv(id, function (x) { if (x) showEv(x, null); else say("تعذّر العثور على المنشور الأصلي"); }); }
  var prevOnCard = window.kxOnCard;
  window.kxOnCard = function (ev, card) {
    try { if (prevOnCard) prevOnCard(ev, card); } catch (e) {}
    try {
      var rf = ev.tags.filter(function (t) { return t[0] === "e" && t[3] === "reply"; })[0], sn = ev.tags.filter(function (t) { return t[0] === "kx-sound"; })[0];
      var label = "", id = "";
      if (sn && /^[0-9a-f]{64}$/.test(sn[1] || "")) { label = "🎵 الصوت الأصلي"; id = sn[1]; }
      else if (rf && /^[0-9a-f]{64}$/.test(rf[1] || "") && (ev.kind === 20 || ev.kind === 21 || ev.kind === 22)) { label = "↩ رد على مقطع"; id = rf[1]; }
      if (label) { var b = el("button", "kx-ref", label); b.type = "button"; b.onclick = function (e) { e.stopPropagation(); openRef(id); }; card.append(b); }
    } catch (e) {}
  };

  window.kxStudio = { record: record, openForPost: openForPost, pickMime: pickMime, _attach: attach, _setCtx: setCtx };
})();
