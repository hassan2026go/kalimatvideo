/* interop.js — التوافق مع نوستر وتطبيقات مثل Amethyst (نشر وعرض وراسلة).
   - ينشر قائمة مرحّلاتك (kind 10002) ومرحّلات رسائلك (kind 10050) إن لم تكن موجودة، ولا يستبدل ما أنشأته في تطبيق آخر.
   - يرسل الرسائل المشفّرة (NIP-17) إلى مرحّلات استلام المرسَل إليه الفعلية لا إلى مرحّلاتك فقط.
   - يدعم مصادقة المرحّلات NIP-42 (كثير من المرحّلات تشترطها لقراءة الرسائل الخاصة).
   - ينشر الملف الشخصي وقوائم المرحّلات على خوادم الفهرسة كي تجدك التطبيقات الأخرى. */
(function () {
  "use strict";
  var INDEXERS = ["wss://purplepag.es", "wss://relay.damus.io", "wss://nos.lol"];
  var META = [0, 10002, 10050];            // تُرسل أيضاً إلى خوادم الفهرسة (kind 3 مستثناة عمداً كي لا تُستبدل قائمة متابعاتك)
  var WSS = /^wss:\/\/[a-z0-9.-]+(:\d{1,5})?(\/[^\s]*)?$/i;
  var PRIVATE = /^wss:\/\/(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[)/i;
  var extra = new Set();                    // مرحّلات إضافية نقرأ منها (مرحّلات رسائلك المنشورة سابقاً)
  var outbox = [];                          // مرحّلات النشر في قائمتك 10002 غير الموجودة في الإعدادات
  var cache = {};                           // مرحّلات استلام الآخرين
  var doneFor = null;

  function norm(u) { return String(u || "").trim().replace(/\/+$/, ""); }
  function okUrl(u) { u = norm(u); return u.length < 200 && WSS.test(u) && !PRIVATE.test(u); }
  function uniq(a) { var s = {}; return a.filter(function (x) { x = norm(x); if (s[x]) return false; return (s[x] = 1); }); }

  /* استعلام سريع من عدة مرحّلات بوصلات مؤقتة */
  function query(urls, filter, ms) {
    return new Promise(function (res) {
      var list = uniq(urls).filter(okUrl).slice(0, 8), out = [], seen = {}, left = list.length, ws = [], over = false;
      if (!list.length) return res(out);
      var id = "q" + Math.random().toString(36).slice(2, 8);
      function fin() { if (over) return; over = true; clearTimeout(t); ws.forEach(function (w) { try { w.close(); } catch (e) {} }); res(out); }
      var t = setTimeout(fin, ms || 3000);
      list.forEach(function (u) {
        var w, d1 = false;
        function one() { if (d1) return; d1 = true; if (--left <= 0) fin(); }
        try { w = new WebSocket(norm(u)); } catch (e) { return one(); }
        ws.push(w);
        w.onopen = function () { w.send(JSON.stringify(["REQ", id, filter])); };
        w.onmessage = function (m) {
          try {
            var d = JSON.parse(m.data);
            if (d[0] === "EVENT" && d[1] === id && d[2] && !seen[d[2].id] && goodEvent(d[2])) { seen[d[2].id] = 1; out.push(d[2]); }
            else if (d[0] === "EOSE" && d[1] === id) one();
          } catch (e) {}
        };
        w.onerror = w.onclose = one;
      });
    });
  }

  /* نشر حدث إلى مرحّلات محددة (يستعمل الاتصال المفتوح إن وُجد وإلا اتصالاً مؤقتاً) */
  function publishTo(ev, urls) {
    var m = JSON.stringify(["EVENT", ev]);
    uniq(urls || []).filter(okUrl).slice(0, 8).forEach(function (u) {
      u = norm(u);
      var live = socks.find(function (w) { return w.readyState === 1 && norm(w.url) === u; });
      if (live) { live.send(m); return; }
      var w; try { w = new WebSocket(u); } catch (e) { return; }
      var to = setTimeout(function () { try { w.close(); } catch (e) {} }, 6000);
      w.onopen = function () { w.send(m); };
      w.onmessage = function (x) { try { var d = JSON.parse(x.data); if (d[0] === "OK") { clearTimeout(to); w.close(); } } catch (e) {} };
      w.onerror = function () { clearTimeout(to); };
    });
  }

  function relaysOf(e, tagName, want) {
    return uniq(e.tags.filter(function (t) {
      if (t[0] !== tagName || !okUrl(t[1])) return false;
      return !want || !t[2] || t[2] === want;
    }).map(function (t) { return t[1]; }));
  }

  /* مرحّلات استلام الرسائل لمجموعة من المفاتيح: 10050 أولاً ثم قراءة 10002 */
  function dmRelaysFor(pks) {
    var t0 = Date.now(), need = pks.filter(function (p) { return !cache[p] || t0 - cache[p].t > 600000; });
    var done = need.length ? query(INDEXERS.concat(RELAYS), { kinds: [10050, 10002], authors: need }, 2500) : Promise.resolve([]);
    return done.then(function (evs) {
      need.forEach(function (p) {
        var mine = evs.filter(function (e) { return e.pubkey === p; });
        var a = mine.filter(function (e) { return e.kind === 10050; }).sort(function (x, y) { return y.created_at - x.created_at; })[0];
        var b = mine.filter(function (e) { return e.kind === 10002; }).sort(function (x, y) { return y.created_at - x.created_at; })[0];
        var urls = a ? relaysOf(a, "relay") : (b ? relaysOf(b, "r", "read") : []);
        cache[p] = { t: t0, urls: urls.slice(0, 4) };
      });
      var map = {}; pks.forEach(function (p) { map[p] = (cache[p] && cache[p].urls) || []; });
      return map;
    });
  }

  function sendWraps(wraps) {
    wraps.forEach(function (w) { publish(w); });      // مرحّلاتك أولاً (احتياط فوري)
    var to = function (w) { var t = w.tags.find(function (x) { return x[0] === "p"; }); return t && t[1]; };
    var pks = uniq(wraps.map(to).filter(Boolean));
    return dmRelaysFor(pks).then(function (map) {
      wraps.forEach(function (w) { var p = to(w); if (p && map[p] && map[p].length) publishTo(w, map[p]); });
    }).catch(function () {});
  }

  /* مصادقة NIP-42 */
  function auth(w, challenge) {
    if (!sk || !pk || !challenge) return;
    sign({ kind: 22242, created_at: now(), content: "", tags: [["relay", norm(w.url)], ["challenge", String(challenge)]] }).then(function (ev) {
      if (w.readyState !== 1) return;
      w.send(JSON.stringify(["AUTH", ev]));
      setTimeout(function () { if (w.readyState === 1) Object.keys(subs).forEach(function (k) { w.send(subs[k]); }); }, 700);
    }).catch(function () {});
  }

  /* مرة لكل حساب: انشر القوائم إن لم توجد، واقرأ مرحّلات رسائلك المنشورة سابقاً */
  function ensureLists() {
    var me = pk;
    query(INDEXERS.concat(RELAYS), { kinds: [10002, 10050], authors: [me] }, 3500).then(function (evs) {
      if (pk !== me) return;
      var best = {};
      evs.forEach(function (e) { if (!best[e.kind] || e.created_at > best[e.kind].created_at) best[e.kind] = e; });
      var mine = uniq(RELAYS).filter(okUrl).map(norm);
      if (best[10002]) {
        var wr = relaysOf(best[10002], "r", "write").map(norm);
        outbox = wr.filter(function (u) { return !mine.includes(u); }).slice(0, 4);
      } else if (mine.length) {
        sign({ kind: 10002, created_at: now(), content: "", tags: mine.map(function (u) { return ["r", u]; }) }).then(publish).catch(function () {});
      }
      if (!sk) return;                      // الرسائل المشفّرة تتطلب مفتاحاً خاصاً في هذه النسخة
      if (best[10050]) {
        relaysOf(best[10050], "relay").map(norm).slice(0, 4).forEach(function (u) {
          if (mine.includes(u) || extra.has(u)) return;
          extra.add(u); open1(u);
        });
      } else if (mine.length) {
        sign({ kind: 10050, created_at: now(), content: "", tags: mine.map(function (u) { return ["relay", u]; }) }).then(publish).catch(function () {});
      }
    });
  }

  /* يُستدعى من publish() في main.js */
  /* منشور عام جذري (لا رد ولا تعليق): نص kind 1 بلا وسم e، أو صورة 20، أو فيديو 21/22 */
  function isPublicPost(ev) {
    if (ev.kind === 20 || ev.kind === 21 || ev.kind === 22) return true;
    return ev.kind === 1 && !ev.tags.some(function (t) { return t[0] === "e"; });
  }
  function broadcastList() {
    if (Array.isArray(window.kxBroadcast)) return window.kxBroadcast;      // ينشرها المشرف من لوحة الإشراف
    var c = (window.KALIMAT_CONFIG || {}).BROADCAST_RELAYS;
    return Array.isArray(c) ? c : [];
  }

  function bridgeUrl() {
    var u = (window.KALIMAT_CONFIG || {}).BRIDGE_URL;
    return /^https:\/\/[^\s]+$/.test(u || "") ? u.replace(/\/+$/, "") : "";
  }
  /* يرسل المنشور العام إلى الجسر؛ عند تعذّر الاتصال (شبكة/5xx) نعود للبثّ من التطبيق */
  function toBridge(ev) {
    var b = bridgeUrl();
    if (!b || !ev.tags.some(function (t) { return t[0] === "t" && t[1] === TAG; })) return false;
    fetch(b + "/publish", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ event: ev }), keepalive: true })
      .then(function (r) { if (r.status >= 500) throw 0; })
      .catch(function () { publishTo(ev, broadcastList()); });
    return true;
  }

  function onPublish(ev) {
    if (!ev || ev.kind === 1059) return;
    if (META.includes(ev.kind)) publishTo(ev, INDEXERS);
    if (ev.pubkey === pk && outbox.length) publishTo(ev, outbox);
    /* بثّ المنشورات العامة والملف الشخصي إلى مرحّلات أكثر ليصل لأكبر عدد من التغذيات العامة */
    if (ev.pubkey === pk && (ev.kind === 0 || isPublicPost(ev))) {
      if (!(isPublicPost(ev) && toBridge(ev))) publishTo(ev, broadcastList());
    }
  }

  setInterval(function () {
    if (pk && doneFor !== pk) { doneFor = pk; ensureLists(); }
    if (!pk) doneFor = null;
  }, 2500);

  window.kxInterop = { INDEXERS: INDEXERS, extra: extra, query: query, publishTo: publishTo, sendWraps: sendWraps, auth: auth, onPublish: onPublish };
})();
