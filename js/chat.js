/* chat.js — الرسائل الخاصة والمجموعات المشفّرة (NIP-17 / NIP-59 / NIP-44).
   - الغرفة = مجموعة الأعضاء (مرتّبة) ؛ المحادثة الثنائية غرفة من عضوين.
   - فكّ الغلاف يتحقق من توقيع الختم ومن تطابق مرسل الرسالة مع صاحب الختم (يمنع انتحال المرسل).
   - الرسائل المفكوكة تُحفظ على الجهاز مشفّرة بمفتاح غير قابل للتصدير (IndexedDB) فتبقى بعد إعادة التشغيل. */
(function () {
  "use strict";
  var MAX_NEW = 12;               // أقصى عدد أعضاء عند الإنشاء (كل رسالة = غلاف لكل عضو)
  var MAX_IN = 50;                // أقصى عدد أعضاء مقبول في رسالة واردة
  var HEX = /^[0-9a-f]{64}$/;

  var rooms = new Map();          // key -> {key, members, title, titleAt, msgs[], local[]}
  var cur = null;                 // مفتاح الغرفة المفتوحة، أو {draft:true,...} لغرفة لم ترسل بعد، أو null للقائمة
  var view = "list";              // list | new | room
  var startedFor = null, syncTimer = null, loading = false;

  /* ---------- تخزين محلي مشفّر ---------- */
  var dbp = null;
  function db() {
    if (dbp) return dbp;
    dbp = new Promise(function (res, rej) {
      var r;
      try { r = indexedDB.open("kchat", 1); } catch (e) { return rej(e); }
      r.onupgradeneeded = function () { r.result.createObjectStore("m"); r.result.createObjectStore("k"); };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
    return dbp;
  }
  function tx(store, mode, fn) {
    return db().then(function (d) {
      return new Promise(function (res, rej) {
        var t = d.transaction(store, mode), out = fn(t.objectStore(store));
        t.oncomplete = function () { res(out && out.result); };
        t.onerror = t.onabort = function () { rej(t.error); };
      });
    });
  }
  var keyP = null;
  function boxKey() {
    if (keyP) return keyP;
    keyP = tx("k", "readonly", function (s) { return s.get("dmkey"); }).then(function (k) {
      if (k) return k;
      return crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]).then(function (nk) {
        return tx("k", "readwrite", function (s) { return s.put(nk, "dmkey"); }).then(function () { return nk; });
      });
    });
    return keyP;
  }
  var enc = new TextEncoder(), dec = new TextDecoder();
  function persist(r) {
    boxKey().then(function (k) {
      var iv = crypto.getRandomValues(new Uint8Array(12));
      return crypto.subtle.encrypt({ name: "AES-GCM", iv: iv, additionalData: enc.encode(pk) }, k, enc.encode(JSON.stringify(r)))
        .then(function (ct) { return tx("m", "readwrite", function (s) { return s.put({ iv: iv, ct: ct }, pk + ":" + r.id); }); });
    }).catch(function () {});
  }
  function loadAll() {
    var me = pk;
    return boxKey().then(function (k) {
      return tx("m", "readonly", function (s) { return s.getAll(IDBKeyRange.bound(me + ":", me + ":￿")); }).then(function (rows) {
        return Promise.all((rows || []).map(function (row) {
          return crypto.subtle.decrypt({ name: "AES-GCM", iv: row.iv, additionalData: enc.encode(me) }, k, row.ct)
            .then(function (pt) { return JSON.parse(dec.decode(pt)); }).catch(function () { return null; });
        }));
      });
    }).catch(function () { return []; });
  }
  function wipe(me) {
    return tx("m", "readwrite", function (s) { return s.delete(IDBKeyRange.bound(me + ":", me + ":￿")); }).catch(function () {});
  }

  /* ---------- فك الغلاف بتحقق كامل ---------- */
  function unwrap(wrap) {
    var n44 = NT.nip44;
    if (!n44) throw new Error("no nip44");
    var ck = function (s, p) { return n44.getConversationKey ? n44.getConversationKey(s, p) : n44.v2.utils.getConversationKey(s, p); };
    var de = function (t, k) { return n44.decrypt ? n44.decrypt(t, k) : n44.v2.decrypt(t, k); };
    if (!wrap || wrap.kind !== 1059) throw new Error("kind");
    var seal = JSON.parse(de(wrap.content, ck(sk, wrap.pubkey)));
    if (!seal || seal.kind !== 13 || !HEX.test(seal.pubkey || "") || !NT.verifyEvent(seal)) throw new Error("seal");
    var r = JSON.parse(de(seal.content, ck(sk, seal.pubkey)));
    if (!r || r.kind !== 14 || typeof r.content !== "string" || r.content.length > 20000 || !Array.isArray(r.tags)) throw new Error("rumor");
    if (r.pubkey && r.pubkey !== seal.pubkey) throw new Error("spoof");   // انتحال مرسل
    r.pubkey = seal.pubkey;
    r.created_at = Number.isFinite(r.created_at) ? r.created_at : Math.floor(Date.now() / 1000);
    r.id = NT.getEventHash({ kind: 14, pubkey: r.pubkey, created_at: r.created_at, tags: r.tags, content: r.content });
    return { id: r.id, pubkey: r.pubkey, created_at: r.created_at, tags: r.tags, content: r.content };
  }

  /* ---------- نموذج الغرف ---------- */
  function roomInfo(r) {
    var set = new Set([r.pubkey]);
    r.tags.forEach(function (t) { if (t[0] === "p" && HEX.test(t[1] || "")) set.add(t[1]); });
    if (!set.has(pk) || set.size < 2 || set.size > MAX_IN) return null;
    var members = Array.from(set).sort();
    return { key: members.join(","), members: members };
  }
  function getRoom(key, members) {
    var ro = rooms.get(key);
    if (!ro) { ro = { key: key, members: members, title: "", titleAt: 0, msgs: [], local: [] }; rooms.set(key, ro); }
    return ro;
  }
  function readMap() { try { return JSON.parse(localStorage.getItem("kx-dmread-" + pk.slice(0, 12)) || "{}"); } catch (e) { return {}; } }
  function markRead(key) { try { var m = readMap(); m[key] = Math.floor(Date.now() / 1000); localStorage.setItem("kx-dmread-" + pk.slice(0, 12), JSON.stringify(m)); } catch (e) {} }
  function unread(ro) {
    var last = ro.msgs[ro.msgs.length - 1];
    return !!(last && last.pubkey !== pk && last.created_at > (readMap()[ro.key] || 0));
  }

  function add(r, fromStore) {
    var info = roomInfo(r);
    if (!info) return;
    if (r.pubkey !== pk && blocked.has(r.pubkey)) return;
    var ro = getRoom(info.key, info.members);
    if (ro.msgs.some(function (x) { return x.id === r.id; })) return;
    ro.msgs.push(r);
    ro.msgs.sort(function (a, b) { return a.created_at - b.created_at; });
    // نصدّق العنوان الأحدث فقط
    var st = r.tags.find(function (t) { return t[0] === "subject" && typeof t[1] === "string"; });
    if (st && r.created_at >= ro.titleAt) { ro.title = st[1].slice(0, 60); ro.titleAt = r.created_at; }
    // نزيل الرسالة المحلية المؤقتة المقابلة
    if (r.pubkey === pk) ro.local = ro.local.filter(function (l) { return l.content !== r.content || Math.abs(l.created_at - r.created_at) > 300; });
    info.members.forEach(function (m) { if (m !== pk) wantProfile(m); });
    if (!fromStore) persist(r);
    if (!fromStore && !loading) notify(r, ro);
    if (document.getElementById("dD").open) render();
  }

  function notify(r, ro) {
    try {
      if (r.pubkey === pk || !document.hidden || !("Notification" in window) || Notification.permission !== "granted") return;
      if (r.created_at < NOTE_BOOT - 5) return;
      swReady().then(function (reg) {
        if (reg) reg.showNotification("kalimat", { body: "رسالة جديدة من " + nmOf(r.pubkey), icon: "icon-192.png", badge: "icon-192.png", tag: "kx-dm", renotify: true, lang: "ar", dir: "rtl", data: { url: "./" } });
      });
    } catch (e) {}
  }

  /* ---------- الاشتراك ---------- */
  function start() {
    if (!sk || !pk || startedFor === pk) return;
    startedFor = pk; loading = true;
    var me = pk, syncKey = "kx-dmsync-" + me.slice(0, 12);
    loadAll().then(function (list) {
      if (pk !== me) return;
      list.forEach(function (r) { if (r && r.id && Array.isArray(r.tags)) add(r, true); });
      var saved = +(localStorage.getItem(syncKey) || 0);
      var since = (saved || Math.floor(Date.now() / 1000) - 30 * 86400) - 3 * 86400;   // أغلفة NIP-59 يُزاح وقتها حتى يومين
      sub("dm", [{ kinds: [1059], "#p": [me], since: since }], function (e) {
        try { var r = unwrap(e); (window.dmIn || function (x) { add(x, false); })(r); } catch (err) {}
      });
      setTimeout(function () { loading = false; }, 4000);
      var save = function () { try { localStorage.setItem(syncKey, String(Math.floor(Date.now() / 1000))); } catch (e) {} };
      clearInterval(syncTimer); syncTimer = setInterval(save, 60000);
      setTimeout(save, 15000);
      addEventListener("pagehide", save);
    });
  }
  function reset() {
    var me = pk;
    rooms.clear(); cur = null; view = "list"; startedFor = null; clearInterval(syncTimer);
    if (me) wipe(me);
  }

  /* ---------- الإرسال ---------- */
  function send(text) {
    var ro = typeof cur === "string" ? rooms.get(cur) : cur;
    if (!ro || !sk || !text) return;
    var others = ro.members.filter(function (m) { return m !== pk; });
    if (!others.length) return;
    var recips = others.concat([pk]).map(function (p) { return { publicKey: p }; });
    var wraps = NT.nip17.wrapManyEvents(sk, recips, text, ro.title || undefined);
    if (window.kxInterop) kxInterop.sendWraps(wraps); else wraps.forEach(publish);
    var key = ro.members.slice().sort().join(",");
    var real = getRoom(key, ro.members.slice().sort());
    if (ro.title && !real.title) real.title = ro.title;
    real.local.push({ id: "l" + Math.random(), pubkey: pk, created_at: Math.floor(Date.now() / 1000), content: text, tags: [], local: true });
    cur = key;
    render();
  }

  /* ---------- الواجهة ---------- */
  function names(ro) { return ro.members.filter(function (m) { return m !== pk; }).map(nmOf); }
  function titleOf(ro) {
    if (ro.title) return ro.title;
    var n = names(ro);
    return n.length > 3 ? n.slice(0, 3).join("، ") + " +" + (n.length - 3) : n.join("، ");
  }
  function isGroup(ro) { return ro.members.length > 2; }

  function render() {
    var L = $("#dl"), inp = $("#di"), sd = $("#ds"), hd = $("#dh");
    L.replaceChildren();
    if (!sk) {
      L.append(el("p", { className: "w", textContent: "الرسائل المشفّرة تتطلب الدخول بمفتاح خاص (لا عبر محفظة خارجية) في هذه النسخة." }));
      inp.hidden = sd.hidden = true; return;
    }
    if (view === "new") return renderNew(L, inp, sd, hd);
    if (view === "room") return renderRoom(L, inp, sd, hd);
    hd.textContent = "الرسائل الخاصة"; inp.hidden = sd.hidden = true;
    L.append(el("button", { className: "b", textContent: "＋ مجموعة جديدة", onclick: function () { view = "new"; pending.clear(); render(); } }));
    var list = Array.from(rooms.values()).filter(function (r) { return r.msgs.length || r.local.length; });
    list.sort(function (a, b) { return lastT(b) - lastT(a); });
    if (!list.length) L.append(el("p", { className: "cm", textContent: "لا رسائل بعد. افتح ملف أي مستخدم واضغط «رسالة خاصة»، أو أنشئ مجموعة." }));
    list.forEach(function (ro) {
      var last = ro.msgs[ro.msgs.length - 1] || ro.local[ro.local.length - 1];
      L.append(el("button", { className: "b g", textContent: (unread(ro) ? "● " : "") + (isGroup(ro) ? "👥 " : "") + titleOf(ro) + ": " + (last ? last.content.slice(0, 28) : ""), onclick: function () { cur = ro.key; view = "room"; markRead(ro.key); render(); } }));
    });
  }
  function lastT(ro) { var a = ro.msgs[ro.msgs.length - 1], b = ro.local[ro.local.length - 1]; return Math.max(a ? a.created_at : 0, b ? b.created_at : 0); }

  function renderRoom(L, inp, sd, hd) {
    var ro = typeof cur === "string" ? rooms.get(cur) : cur;
    if (!ro) { view = "list"; return render(); }
    hd.textContent = (isGroup(ro) ? "👥 " : "") + titleOf(ro);
    inp.hidden = sd.hidden = false;
    if (draftText) { inp.value = draftText; draftText = ""; }
    var info = el("small", { className: "w", textContent: isGroup(ro) ? "الأعضاء: " + ["أنت"].concat(names(ro)).join("، ") : "" });
    if (isGroup(ro)) L.append(info);
    var all = (ro.msgs || []).concat(ro.local || []);
    all.forEach(function (r) {
      var me = r.pubkey === pk;
      var p = el("p", { className: "cm" + (me ? " me" : ""), textContent: r.content });
      if (isGroup(ro) && !me) p.prepend(el("span", { className: "snd", textContent: nmOf(r.pubkey) }));
      L.append(p);
    });
    L.append(el("button", { className: "b g", textContent: "← كل المحادثات", onclick: function () { view = "list"; cur = null; render(); } }));
    L.scrollTop = 1e9;
  }

  var pending = new Set();
  function renderNew(L, inp, sd, hd) {
    hd.textContent = "مجموعة جديدة"; inp.hidden = sd.hidden = true;
    var title = el("input", { placeholder: "اسم المجموعة (اختياري)", maxLength: 60 });
    title.value = newTitle;
    title.oninput = function () { newTitle = title.value; };
    var msg = el("p", { className: "w", textContent: "اختر من تتابعهم (حتى " + (MAX_NEW - 1) + " عضواً). كل رسالة تُشفَّر وتُرسل لكل عضو على حدة." });
    L.append(title, msg);
    var cands = Array.from(follows).filter(function (x) { return HEX.test(x) && x !== pk && !blocked.has(x); });
    if (!cands.length) L.append(el("p", { className: "cm", textContent: "تابع بعض المستخدمين أولاً لتضيفهم إلى مجموعة." }));
    cands.sort(function (a, b) { return nmOf(a).localeCompare(nmOf(b), "ar"); }).forEach(function (m) {
      var on = pending.has(m);
      var b = el("button", { className: "b g", textContent: (on ? "☑ " : "☐ ") + nmOf(m) });
      b.onclick = function () {
        if (pending.has(m)) pending.delete(m);
        else if (pending.size >= MAX_NEW - 1) { toast("الحد الأقصى " + (MAX_NEW - 1) + " عضواً"); return; }
        else pending.add(m);
        render();
      };
      L.append(b);
    });
    L.append(el("button", { className: "b", textContent: "إنشاء (" + (pending.size + 1) + " أعضاء)", onclick: function () {
      if (!pending.size) { toast("اختر عضواً واحداً على الأقل"); return; }
      var members = Array.from(pending).concat([pk]).sort();
      var key = members.join(",");
      var existing = rooms.get(key);
      if (pending.size === 1 && existing) { cur = key; view = "room"; newTitle = ""; render(); return; }
      cur = existing ? key : { draft: true, members: members, title: newTitle.trim(), msgs: [], local: [] };
      if (existing && newTitle.trim()) existing.title = newTitle.trim();
      newTitle = ""; view = "room"; render();
    } }), el("button", { className: "b g", textContent: "← رجوع", onclick: function () { view = "list"; render(); } }));
  }
  var newTitle = "";

  var draftText = "";
  function open(peer, draft) {
    draftText = typeof draft === "string" ? draft : "";
    if (!sk) { render(); return; }
    if (peer && HEX.test(peer)) {
      var members = [peer, pk].sort(), key = members.join(",");
      var ro = rooms.get(key);
      cur = ro ? key : { draft: true, members: members, title: "", msgs: [], local: [] };
      view = "room"; if (ro) markRead(key);
    } else { cur = null; view = "list"; }
    render();
    $("#dD").showModal();
  }

  $("#ds").onclick = function () {
    var t = $("#di").value.trim();
    if (!t) return;
    try { send(t); $("#di").value = ""; } catch (e) { toast("تعذّر الإرسال"); }
  };
  $("#di").addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); $("#ds").onclick(); } });

  window.kxChat = { add: function (r) { add(r, false); }, start: start, open: open, reset: reset, _rooms: rooms, _unwrap: unwrap };
  if (typeof pk !== "undefined" && pk && sk) start();
})();
