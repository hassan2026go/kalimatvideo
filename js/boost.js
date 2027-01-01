/* boost.js — تحسينات المشاهدة: خلاصة «لك» ذكية محلية، «غير مهتم»، تحميل الفيديو التالي مسبقاً،
   سرعة التشغيل، التشغيل التلقائي للتالي، وانتهاء المنشورات المؤقتة.
   كل شيء اختياري ومحمي بـ try/catch: أي خلل هنا لا يُعطّل التطبيق الأساسي. التفضيلات والاهتمامات تبقى على الجهاز فقط. */
(function () {
  "use strict";
  var K = { aff: "kx-aff", ni: "kx-ni", smart: "kx-smart", auto: "kx-autonext", rate: "kx-rate" };
  function jget(k, d) { try { var v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } }
  function jset(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function safe(fn) { return function () { try { return fn.apply(this, arguments); } catch (e) { if (window.console) console.warn("kxBoost", e); } }; }

  var pref = { smart: jget(K.smart, 1) !== 0, auto: jget(K.auto, 0) === 1, rate: Number(jget(K.rate, 1)) || 1 };
  var aff = jget(K.aff, { a: {}, t: {} }); if (!aff || typeof aff !== "object") aff = { a: {}, t: {} }; aff.a = aff.a || {}; aff.t = aff.t || {};
  var niIds = new Set(jget(K.ni, []));
  window.kxNI = niIds;
  var info = new Map();          // id -> { id, pk, tags, kind, t }

  /* ---------- الاهتمامات ---------- */
  function clamp(x) { return Math.max(-3, Math.min(10, x)); }
  function bump(map, key, d) { if (key) map[key] = clamp((map[key] || 0) + d); }
  function trimMap(map, max) {
    var ks = Object.keys(map); if (ks.length <= max) return;
    ks.sort(function (a, b) { return Math.abs(map[b]) - Math.abs(map[a]); }).slice(max).forEach(function (k) { delete map[k]; });
  }
  var saveT = 0;
  function save() { clearTimeout(saveT); saveT = setTimeout(function () { trimMap(aff.a, 300); trimMap(aff.t, 300); jset(K.aff, aff); }, 2000); }
  function signal(id, w) {
    var i = info.get(id); if (!i) return;
    bump(aff.a, i.pk, w); i.tags.forEach(function (t) { bump(aff.t, t, w * 0.6); });
    save();
  }

  /* ---------- الترتيب ---------- */
  function hashJit(id) { return (parseInt(String(id).slice(0, 4), 16) || 0) / 65535 * 0.15; }
  function score(card, now) {
    var i = info.get(card.dataset.id); if (!i) return 0;
    var age = Math.max(0, now - Number(card.dataset.t || i.t || now));
    var s = Math.exp(-age / (36 * 3600)) * 1.2;
    s += 0.35 * (aff.a[i.pk] || 0);
    var ts = 0; i.tags.forEach(function (t) { ts += aff.t[t] || 0; }); s += 0.15 * Math.max(-3, Math.min(6, ts));
    try { if (typeof follows !== "undefined" && follows.has(i.pk)) s += 0.6; } catch (e) {}
    try { if (typeof cnt !== "undefined" && cnt[i.id]) s += Math.log(1 + (cnt[i.id].l || 0) + 2 * (cnt[i.id].c || 0)) / 3; } catch (e) {}
    if (i.kind === 22 || i.kind === 21) s += 0.1;
    return s + hashJit(i.id);
  }
  var rerank = safe(function () {
    if (!pref.smart) return;
    if (typeof curTag !== "undefined" && curTag) return;
    if (typeof tab !== "undefined" && tab !== "all") return;
    var feed = document.getElementById("feed"); if (!feed) return;
    var cards = Array.prototype.filter.call(feed.children, function (c) { return c.classList && c.classList.contains("card"); });
    if (cards.length < 8) return;
    var top = feed.scrollTop, h = feed.clientHeight || 1, cur = 0;
    for (var k = 0; k < cards.length; k++) { if (cards[k].offsetTop + cards[k].offsetHeight * 0.5 > top + h * 0.3) { cur = k; break; } cur = k; }
    var movable = cards.slice(cur + 3);
    if (movable.length < 4) return;
    var now = Math.floor(Date.now() / 1000);
    var scored = movable.map(function (c) { return { c: c, s: score(c, now) }; }).sort(function (a, b) { return b.s - a.s; });
    if (scored.every(function (x, n) { return x.c === movable[n]; })) return;
    var ref = movable[movable.length - 1].nextSibling, frag = document.createDocumentFragment();
    scored.forEach(function (x) { frag.appendChild(x.c); });
    feed.insertBefore(frag, ref);
  });
  var rerankT = 0;
  function scheduleRerank(ms) { clearTimeout(rerankT); rerankT = setTimeout(rerank, ms || 2500); }

  /* ---------- تتبّع المشاهدة ---------- */
  var dwell = new Map();
  function nextCard(c) { var n = c.nextElementSibling; while (n && (!n.classList.contains("card") || n.style.display === "none")) n = n.nextElementSibling; return n; }
  var preloadNext = safe(function (c) {
    var n = nextCard(c); if (!n) return;
    var v = n.querySelector("video");
    if (v && typeof window.load === "function") { v.preload = "auto"; window.load(v); }
  });
  var judge = safe(function (card, sec) {
    var i = info.get(card.dataset.id); if (!i) return;
    var v = card.querySelector("video"), dur = v && isFinite(v.duration) ? v.duration : 0;
    if (v) { if (sec >= Math.min(8, dur ? dur * 0.6 : 8)) signal(i.id, 1); else if (sec < 1.3) signal(i.id, -0.3); }
    else if (sec >= 4) signal(i.id, 0.5);
  });
  var io = ("IntersectionObserver" in window) ? new IntersectionObserver(function (es) {
    es.forEach(function (e) {
      var c = e.target;
      if (e.intersectionRatio >= 0.65) { if (!dwell.has(c)) { dwell.set(c, Date.now()); preloadNext(c); } }
      else if (dwell.has(c)) { var sec = (Date.now() - dwell.get(c)) / 1000; dwell.delete(c); judge(c, sec); }
    });
  }, { threshold: [0, 0.65] }) : null;

  /* يُستدعى من addCard */
  window.kxOnCard = safe(function (ev, card) {
    var tags = [];
    ev.tags.forEach(function (t) { if (t[0] === "t" && t[1]) { var h = String(t[1]).toLowerCase(); if (h !== "kalimat-app" && h !== "kalimat" && h.length <= 30 && tags.length < 6) tags.push(h); } });
    info.set(ev.id, { id: ev.id, pk: ev.pubkey, tags: tags, kind: ev.kind, t: ev.created_at });
    if (info.size > 1500) { var first = info.keys().next().value; info.delete(first); }
    var ex = ev.tags.filter(function (t) { return t[0] === "expiration"; })[0];
    if (ex && Number(ex[1]) > 0) card.dataset.exp = ex[1];
    if (io) io.observe(card);
    scheduleRerank(3000);
  });

  /* تفاعلات المستخدم تُحسب إشارات اهتمام (إعجاب/تعليق/إعادة نشر) */
  var _pub = window.publish;
  if (typeof _pub === "function") {
    window.publish = function (ev) {
      try {
        if (ev && typeof pk !== "undefined" && ev.pubkey === pk) {
          var e = (ev.tags || []).filter(function (t) { return t[0] === "e"; })[0];
          if (e) { if (ev.kind === 7) signal(e[1], 3); else if (ev.kind === 6 || ev.kind === 16) signal(e[1], 4); else if (ev.kind === 1 || ev.kind === 1111) signal(e[1], 2); }
        }
      } catch (x) {}
      return _pub.apply(this, arguments);
    };
  }
  var feedEl = document.getElementById("feed");
  if (feedEl) { var st = 0; feedEl.addEventListener("scroll", function () { clearTimeout(st); st = setTimeout(function () { scheduleRerank(300); }, 1400); }, { passive: true }); }

  /* ---------- «غير مهتم» ---------- */
  var notInterested = safe(function (ev) {
    var id = ev.id; niIds.add(id); jset(K.ni, Array.from(niIds).slice(-500));
    signal(id, -2);
    var i = info.get(id);
    if (i) { bump(aff.a, i.pk, -1); i.tags.forEach(function (t) { bump(aff.t, t, -0.8); }); save(); }
    var c = document.querySelector('.card[data-id="' + id + '"]');
    if (c) { if (io) io.unobserve(c); dwell.delete(c); c.remove(); }
    if (typeof toast === "function") toast("حسناً، سنقلّل ما يشبه هذا المنشور");
  });
  var _pm = window.postMenu;
  if (typeof _pm === "function") {
    window.postMenu = function (ev) {
      var r = _pm.apply(this, arguments);
      try {
        var box = document.getElementById("ab");
        if (box && ev.pubkey !== (typeof pk !== "undefined" ? pk : "")) {
          var b = document.createElement("button"); b.className = "b g"; b.textContent = "🙈 غير مهتم بهذا النوع";
          b.onclick = function () { var d = document.getElementById("dAct"); if (d && d.open) d.close(); notInterested(ev); };
          box.append(b);
        }
      } catch (e) {}
      return r;
    };
  }

  /* ---------- سرعة التشغيل والتالي تلقائياً ---------- */
  var RATES = [1, 1.5, 2, 0.75];
  function applyRate(v) { try { v.playbackRate = pref.rate; } catch (e) {} }
  var addSpeed = safe(function (vc) {
    if (vc.querySelector(".kx-speed")) return;
    var b = document.createElement("button"); b.type = "button"; b.className = "kx-speed"; b.setAttribute("aria-label", "سرعة التشغيل");
    var paint = function () { b.textContent = pref.rate + "×"; };
    paint();
    b.onclick = function () {
      var n = (RATES.indexOf(pref.rate) + 1) % RATES.length; pref.rate = RATES[n]; jset(K.rate, pref.rate);
      document.querySelectorAll("#feed video").forEach(applyRate); document.querySelectorAll(".kx-speed").forEach(function (x) { x.textContent = pref.rate + "×"; });
    };
    vc.append(b);
  });
  if (feedEl && "MutationObserver" in window) {
    new MutationObserver(function (ms) {
      ms.forEach(function (m) { m.addedNodes.forEach(function (n) { if (n.nodeType === 1) { var vcs = n.classList && n.classList.contains("vcontrols") ? [n] : Array.prototype.slice.call(n.querySelectorAll ? n.querySelectorAll(".vcontrols") : []); vcs.forEach(addSpeed); } }); });
    }).observe(feedEl, { childList: true, subtree: true });
    document.querySelectorAll(".vcontrols").forEach(addSpeed);
  }
  document.addEventListener("play", function (e) {
    var v = e.target; if (!v || v.tagName !== "VIDEO") return;
    applyRate(v); if (pref.auto && v.closest && v.closest("#feed")) v.loop = false;
  }, true);
  document.addEventListener("ended", safe(function (e) {
    var v = e.target; if (!v || v.tagName !== "VIDEO" || !pref.auto) return;
    var c = v.closest && v.closest(".card"); if (!c) return;
    var n = nextCard(c);
    if (n) n.scrollIntoView({ behavior: "smooth" }); else { v.currentTime = 0; v.play().catch(function () {}); }
  }), true);

  /* ---------- انتهاء المنشورات المؤقتة ---------- */
  setInterval(safe(function () {
    var now = Math.floor(Date.now() / 1000);
    document.querySelectorAll(".card[data-exp]").forEach(function (c) { if (Number(c.dataset.exp) <= now) { if (io) io.unobserve(c); c.remove(); } });
  }), 60000);

  /* ---------- واجهة للتفضيلات ---------- */
  window.kxBoost = {
    pref: pref,
    set: function (k, v) {
      if (k === "smart") { pref.smart = !!v; jset(K.smart, v ? 1 : 0); if (v) scheduleRerank(300); }
      else if (k === "auto") { pref.auto = !!v; jset(K.auto, v ? 1 : 0); document.querySelectorAll("#feed video").forEach(function (x) { x.loop = !v; }); }
      else if (k === "rate") { pref.rate = Number(v) || 1; jset(K.rate, pref.rate); document.querySelectorAll("#feed video").forEach(applyRate); document.querySelectorAll(".kx-speed").forEach(function (x) { x.textContent = pref.rate + "×"; }); }
    },
    resetInterests: function () { aff = { a: {}, t: {} }; niIds.clear(); jset(K.aff, aff); jset(K.ni, []); },
    _score: score, _signal: signal, _info: info, _aff: function () { return aff; }, _rerank: rerank
  };
})();
