/* voice.js — تسجيل صوتي (منشورات وتعليقات) وتشغيله.
   الرسالة الصوتية حدث نوستر عادي (kind 1): المحتوى رابط الملف، وفي وسم imeta نوع audio/* والمدة؛
   فتعرضها كلمات كمشغّل، وتعرضها تطبيقات نوستر الأخرى كرابط/مشغّل صوتي. */
(function () {
  "use strict";
  var MIMES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];

  function pickMime() {
    if (!window.MediaRecorder) return "";
    for (var i = 0; i < MIMES.length; i++) { try { if (MediaRecorder.isTypeSupported(MIMES[i])) return MIMES[i]; } catch (e) {} }
    return "";
  }
  function extOf(m) { return /mp4/.test(m) ? "m4a" : /ogg/.test(m) ? "ogg" : "webm"; }
  function fmt(s) { s = Math.max(0, Math.round(s || 0)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function say(m) { if (typeof toast === "function") toast(m); }

  /* يستخرج الرابط والمدة من وسم imeta الصوتي، أو null */
  function audioOf(ev) {
    if (!ev || !ev.tags || (ev.kind !== 1 && ev.kind !== 1111)) return null;
    for (var i = 0; i < ev.tags.length; i++) {
      var t = ev.tags[i];
      if (t[0] !== "imeta") continue;
      var f = {};
      t.slice(1).forEach(function (x) { var k = x.indexOf(" "); if (k > 0) f[x.slice(0, k)] = x.slice(k + 1); });
      if (/^audio\//i.test(f.m || "") && /^https:\/\/[^\s]+$/.test(f.url || "")) {
        if (window.kxLinks && !kxLinks.check(f.url).ok) return null;
        return { url: f.url, dur: Number(f.duration) || 0 };
      }
    }
    return null;
  }

  /* مشغّل صوتي صغير */
  function player(url, dur) {
    var w = el("div", "kx-voice");
    w.append(el("span", "kx-vh", "🎙️ رسالة صوتية" + (dur ? " · " + fmt(dur) : "")));
    var a = document.createElement("audio");
    a.controls = true; a.preload = "none"; a.src = url;
    a.addEventListener("error", function () { w.replaceChildren(el("span", "kx-er", "تعذّر تشغيل الرسالة الصوتية")); });
    w.append(a);
    ["click", "dblclick"].forEach(function (t) { w.addEventListener(t, function (e) { e.stopPropagation(); }); });
    return w;
  }
  /* تشغيل واحد في كل مرة */
  document.addEventListener("play", function (e) {
    document.querySelectorAll("audio,video").forEach(function (m) { if (m !== e.target) { try { m.pause(); } catch (x) {} } });
  }, true);

  /* نافذة التسجيل: تُرجع {blob, mime, ext, duration} أو null عند الإلغاء */
  function record(opts) {
    opts = opts || {};
    var max = opts.max || 300, sendLabel = opts.sendLabel || "إرسال";
    return new Promise(function (resolve) {
      var mime = pickMime();
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
        say("متصفحك لا يدعم التسجيل الصوتي"); return resolve(null);
      }
      var dlg = el("dialog", "kx-rec");
      var h = el("h2", null, opts.title || "تسجيل صوتي");
      var time = el("div", "kx-time", "0:00");
      var bars = el("div", "kx-bars"); var barEls = [];
      for (var i = 0; i < 18; i++) { var b = el("i"); barEls.push(b); bars.append(b); }
      var msg = el("p", "kx-msg", "اضغط «ابدأ» وتحدّث بوضوح (الحد الأقصى " + fmt(max) + ")");
      var row = el("div", "kx-row");
      var bStart = el("button", "b", "⏺ ابدأ"), bStop = el("button", "b", "⏹ إيقاف"), bRe = el("button", "b g", "↺ إعادة"), bSend = el("button", "b", "✓ " + sendLabel), bCancel = el("button", "b g", "إلغاء");
      [bStart, bStop, bRe, bSend, bCancel].forEach(function (x) { x.type = "button"; });
      var prev = null, done = false;
      var stream = null, rec = null, chunks = [], t0 = 0, tick = 0, raf = 0, ac = null, result = null, objUrl = "";

      function ui(state) {
        bStart.hidden = state !== "idle"; bStop.hidden = state !== "rec";
        bRe.hidden = bSend.hidden = state !== "prev"; bars.hidden = state === "prev"; time.hidden = false;
        if (prev) { prev.remove(); prev = null; }
      }
      function stopAudio() {
        clearInterval(tick); cancelAnimationFrame(raf);
        if (stream) stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} });
        if (ac) { try { ac.close(); } catch (e) {} ac = null; }
        stream = null;
      }
      function finish(v) {
        if (done) return; done = true; stopAudio();
        if (objUrl) { try { URL.revokeObjectURL(objUrl); } catch (e) {} }
        try { dlg.close(); } catch (e) {} dlg.remove(); resolve(v);
      }
      function levels(an) {
        var data = new Uint8Array(an.frequencyBinCount);
        (function loop() {
          an.getByteFrequencyData(data);
          for (var k = 0; k < barEls.length; k++) { var v = data[k + 1] || 0; barEls[k].style.height = (8 + v / 255 * 44) + "px"; }
          raf = requestAnimationFrame(loop);
        })();
      }
      async function start() {
        try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
        catch (e) { msg.textContent = "تعذّر الوصول إلى الميكروفون. اسمح به من إعدادات المتصفح ثم أعد المحاولة."; return; }
        try { rec = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 48000 } : undefined); }
        catch (e) { stopAudio(); msg.textContent = "تعذّر بدء التسجيل على هذا الجهاز."; return; }
        chunks = [];
        rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
        rec.onstop = function () {
          var dur = (Date.now() - t0) / 1000; stopAudio();
          if (dur < 1 || !chunks.length) { msg.textContent = "التسجيل قصير جداً. أعد المحاولة."; ui("idle"); time.textContent = "0:00"; return; }
          var type = ((rec.mimeType || mime || "audio/webm").split(";")[0]) || "audio/webm";
          var blob = new Blob(chunks, { type: type });
          result = { blob: blob, mime: type, ext: extOf(type), duration: dur };
          objUrl = URL.createObjectURL(blob);
          ui("prev"); time.textContent = fmt(dur);
          prev = document.createElement("audio"); prev.controls = true; prev.src = objUrl; prev.className = "kx-prev";
          row.before(prev); msg.textContent = "استمع للتسجيل ثم اختر.";
        };
        try { ac = new (window.AudioContext || window.webkitAudioContext)(); var an = ac.createAnalyser(); an.fftSize = 64; ac.createMediaStreamSource(stream).connect(an); levels(an); } catch (e) {}
        rec.start(250); t0 = Date.now(); ui("rec"); msg.textContent = "جارٍ التسجيل…";
        tick = setInterval(function () {
          var s = (Date.now() - t0) / 1000; time.textContent = fmt(s);
          if (s >= max) { try { rec.stop(); } catch (e) {} }
        }, 200);
      }
      bStart.onclick = start;
      bStop.onclick = function () { try { rec.stop(); } catch (e) {} };
      bRe.onclick = function () { result = null; if (objUrl) { URL.revokeObjectURL(objUrl); objUrl = ""; } ui("idle"); time.textContent = "0:00"; msg.textContent = "اضغط «ابدأ» للتسجيل من جديد"; };
      bSend.onclick = function () { finish(result); };
      bCancel.onclick = function () { finish(null); };
      dlg.addEventListener("cancel", function (e) { e.preventDefault(); finish(null); });
      row.append(bStart, bStop, bRe, bSend, bCancel);
      dlg.append(h, time, bars, msg, row);
      document.body.append(dlg); ui("idle"); dlg.showModal();
    });
  }

  window.kxVoice = { record: record, player: player, audioOf: audioOf, pickMime: pickMime, fmt: fmt };
})();
