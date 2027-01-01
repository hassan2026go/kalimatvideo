/* creator.js — لوحة المبدع، إشعارات الإنجاز، تفضيلات المشاهدة، وتذكير وقت الاستخدام الاختياري.
   الإحصاءات تُحسب على جهازك من المرحّلات؛ لا شيء يُرسل إلى أي خادم. اختياري ومحمي. */
(function () {
  "use strict";
  var TH = [10, 25, 50, 100, 250, 500, 1000, 5000];
  function jget(k, d) { try { var v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } }
  function jset(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function say(m) { if (typeof toast === "function") toast(m); }
  function me() { return typeof pk !== "undefined" ? pk : ""; }

  /* ---------- جمع الإحصاءات ---------- */
  function collect(done) {
    var P = me(); if (!P) return done(null);
    var posts = new Map(), likes = new Map(), comms = new Map(), fol = new Set(), timer = 0, askT = 0;
    function fire() { timer = 0; done({ posts: posts, likes: likes, comms: comms, fol: fol }); }
    function sched() { clearTimeout(timer); timer = setTimeout(fire, 1100); }
    function ask() {
      clearTimeout(askT);
      askT = setTimeout(function () {
        var ids = Array.from(posts.keys()).slice(0, 100); if (!ids.length) return;
        sub("kx-cr2", [{ kinds: [7], "#e": ids, limit: 1000 }], function (e) {
          var t = e.tags.filter(function (x) { return x[0] === "e"; })[0];
          if (!t || !posts.has(t[1]) || e.content === "-" || e.pubkey === P) return;
          var s = likes.get(t[1]) || new Set(); s.add(e.pubkey); likes.set(t[1], s); sched();
        });
        sub("kx-cr3", [{ kinds: [1], "#e": ids, limit: 1000 }, { kinds: [1111], "#E": ids, limit: 1000 }], function (e) {
          var t = e.kind === 1111 ? e.tags.filter(function (x) { return x[0] === "E"; })[0] : (e.tags.filter(function (x) { return x[0] === "e" && x[3] === "root"; })[0] || e.tags.filter(function (x) { return x[0] === "e"; })[0]);
          if (!t || !posts.has(t[1]) || e.pubkey === P) return;
          try { if (typeof okA === "function" && !okA(e)) return; } catch (x) {}
          var s = comms.get(t[1]) || new Set(); s.add(e.id); comms.set(t[1], s); sched();
        });
      }, 700);
    }
    sub("kx-cr1", [{ kinds: [1, 20, 21, 22], authors: [P], "#t": [TAG], limit: 100 }], function (e) {
      if (e.kind === 1 && e.tags.some(function (t) { return t[0] === "e"; })) return;
      if (posts.has(e.id)) return; posts.set(e.id, e); sched(); ask();
    });
    sub("kx-cr4", [{ kinds: [3], "#p": [P], limit: 500 }], function (e) { fol.add(e.pubkey); sched(); });
    sched();
  }
  function n(map, id) { var s = map.get(id); return s ? s.size : 0; }

  /* ---------- إشعارات الإنجاز ---------- */
  function injectNotes() {
    try {
      if (typeof notes === "undefined") return;
      var list = jget("kx-ms", []), del = typeof delNotesSet === "function" ? delNotesSet() : new Set(), added = false;
      list.forEach(function (m) {
        if (del.has(m.id) || notes.some(function (x) { return x.id === m.id; })) return;
        notes.push({ id: m.id, kind: 9999, pubkey: me(), created_at: m.t, tags: [["e", m.post]], content: "🎉 وصل منشورك إلى " + m.n + " إعجاباً" });
        added = true;
      });
      if (added) { if (typeof updateNoteDot === "function") updateNoteDot(); if (document.querySelector(".nl") && typeof renderNotes === "function") renderNotes(); }
    } catch (e) {}
  }
  function checkMilestones(d) {
    if (!d) return;
    var last = jget("kx-ms-last", {}), list = jget("kx-ms", []), changed = false, now = Math.floor(Date.now() / 1000);
    d.posts.forEach(function (ev, id) {
      var c = n(d.likes, id), best = 0;
      TH.forEach(function (t) { if (c >= t) best = t; });
      if (best > (last[id] || 0)) {
        if (last[id] !== undefined || best >= 10) list.push({ id: "ms:" + id.slice(0, 16) + ":" + best, post: id, n: best, t: now });
        last[id] = best; changed = true;
      }
    });
    if (changed) { jset("kx-ms-last", last); jset("kx-ms", list.slice(-100)); }
    injectNotes();
  }
  var started = false;
  function runScan() { try { collect(checkMilestones); } catch (e) {} }
  setInterval(function () {
    if (started || !me()) return;
    started = true; injectNotes(); setTimeout(runScan, 8000); setInterval(runScan, 600000);
  }, 5000);

  /* ---------- لوحة المبدع ---------- */
  function openDashboard() {
    if (typeof ok === "function" && !ok()) return;
    var stat = el("div", "kx-stats"), top = el("div", "kx-toplist");
    stat.append(el("p", "w", "جارٍ جمع الإحصاءات من المرحّلات…"));
    page("لوحة المبدع", [el("p", "w", "إحصاءات آخر 100 منشور لك في كلمات. تُحسب على جهازك."), stat, el("h3", "mt", "أفضل منشوراتك"), top]);
    collect(function (d) {
      if (!d) return;
      var tl = 0, tc = 0; d.posts.forEach(function (_, id) { tl += n(d.likes, id); tc += n(d.comms, id); });
      stat.replaceChildren();
      [["المنشورات", d.posts.size], ["الإعجابات", tl], ["التعليقات", tc], ["المتابِعون" + (d.fol.size >= 500 ? " ≥" : ""), d.fol.size], ["متوسط الإعجاب", d.posts.size ? (tl / d.posts.size).toFixed(1) : "0"]].forEach(function (c) {
        var b = el("div", "kx-stat"); b.append(el("b", null, String(c[1])), el("small", null, c[0])); stat.append(b);
      });
      var arr = Array.from(d.posts.values()).sort(function (a, b) { return (n(d.likes, b.id) + 2 * n(d.comms, b.id)) - (n(d.likes, a.id) + 2 * n(d.comms, a.id)); }).slice(0, 6);
      top.replaceChildren();
      if (!arr.length) top.append(el("p", "w", "لا منشورات بعد. انشر أول مقطع لك!"));
      arr.forEach(function (ev) {
        var m = typeof media === "function" ? media(ev) : [null, "t"];
        var th = m && m[0] && m[1] === "i" && /^https:\/\//.test(m[0]) ? (function () { var i = el("img"); i.src = m[0]; i.alt = ""; i.loading = "lazy"; return i; })() : el("div", "tt", (ev.content || "").replace(/https?:\/\/\S+/g, "").trim().slice(0, 70) || (m && m[0] ? "🎬 فيديو" : "🎙️"));
        var tile = el("div", "tile"); tile.onclick = function () { showEv(ev, null); };
        tile.append(th, el("b", null, "♥ " + n(d.likes, ev.id) + "   ✎ " + n(d.comms, ev.id)));
        top.append(tile);
      });
      checkMilestones(d);
    });
  }

  /* ---------- تفضيلات المشاهدة ---------- */
  function row(label, ctrl) { var r = el("label", "kx-prow"); r.append(el("span", null, label), ctrl); return r; }
  function openPrefs() {
    var B = window.kxBoost, nodes = [];
    function cb(checked, fn) { var i = el("input"); i.type = "checkbox"; i.checked = !!checked; i.onchange = function () { fn(i.checked); }; return i; }
    function sel(opts, cur, fn) { var s = el("select"); opts.forEach(function (o) { var op = el("option", null, o[1]); op.value = String(o[0]); if (String(o[0]) === String(cur)) op.selected = true; s.append(op); }); s.onchange = function () { fn(s.value); }; return s; }
    if (B) {
      nodes.push(row("خلاصة «لك» الذكية (ترتيب حسب اهتمامك)", cb(B.pref.smart, function (v) { B.set("smart", v); })));
      nodes.push(row("تشغيل المقطع التالي تلقائياً بعد انتهاء الحالي", cb(B.pref.auto, function (v) { B.set("auto", v); })));
      nodes.push(row("سرعة التشغيل", sel([[0.75, "0.75×"], [1, "1×"], [1.5, "1.5×"], [2, "2×"]], B.pref.rate, function (v) { B.set("rate", v); })));
    }
    nodes.push(row("تذكير بوقت الاستخدام", sel([[0, "إيقاف"], [15, "كل 15 دقيقة"], [30, "كل 30 دقيقة"], [45, "كل 45 دقيقة"], [60, "كل ساعة"]], jget("kx-wb", 0), function (v) { jset("kx-wb", Number(v)); say(Number(v) ? "سنذكّرك كل " + v + " دقيقة" : "أُوقف التذكير"); })));
    if (B) {
      var rs = el("button", "b g", "↺ إعادة ضبط اهتماماتي"); rs.type = "button";
      rs.onclick = function () { if (confirm("مسح ما تعلّمه التطبيق عن اهتماماتك من هذا الجهاز؟")) { B.resetInterests(); say("تمت إعادة الضبط"); } };
      nodes.push(rs);
    }
    nodes.push(el("p", "w", "اهتماماتك تُحسب وتُحفظ على هاتفك فقط، ولا تُرسل لأي جهة."));
    page("تفضيلات المشاهدة", nodes);
  }

  /* ---------- تذكير وقت الاستخدام ---------- */
  var sec = Number(sessionStorage.getItem("kx-wb-sec")) || 0;
  setInterval(function () {
    var wb = Number(jget("kx-wb", 0)) || 0;
    if (!wb || document.hidden) return;
    sec += 15; try { sessionStorage.setItem("kx-wb-sec", String(sec)); } catch (e) {}
    if (sec >= wb * 60) {
      sec = 0; try { sessionStorage.setItem("kx-wb-sec", "0"); } catch (e) {}
      var d = el("dialog"); d.append(el("h3", null, "⏰ وقت استراحة؟"), el("p", null, "مضى نحو " + wb + " دقيقة منذ آخر تذكير. ما رأيك باستراحة قصيرة لعينيك؟"));
      var a = el("button", "b", "سأستريح"), b = el("button", "b g", "متابعة"); a.type = b.type = "button";
      a.onclick = function () { document.querySelectorAll("#feed video").forEach(function (v) { v.pause(); }); d.close(); d.remove(); };
      b.onclick = function () { d.close(); d.remove(); };
      d.append(a, b); document.body.append(d); d.showModal();
    }
  }, 15000);

  /* ---------- أزرار صفحة «حسابي» ---------- */
  var _page = window.page;
  if (typeof _page === "function") {
    window.page = function (title, nodes) {
      var r = _page.apply(this, arguments);
      try {
        if (title === "حسابي" && me()) {
          var box = el("div", "kx-acts");
          [["🎬 استوديو الفيديو", function () { if (window.kxStudio) { closePage(); kxStudio.openForPost({}); } }], ["📊 لوحة المبدع", openDashboard], ["⚙️ تفضيلات المشاهدة", openPrefs]].forEach(function (x) {
            var b = el("button", "b g", x[0]); b.type = "button"; b.onclick = x[1]; box.append(b);
          });
          document.getElementById("pg").append(box);
        }
      } catch (e) {}
      return r;
    };
  }
  window.kxCreator = { collect: collect, openDashboard: openDashboard, openPrefs: openPrefs, _check: checkMilestones, _inject: injectNotes, TH: TH };
})();
