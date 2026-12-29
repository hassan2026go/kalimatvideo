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
    if (!r || [14, 15, 7].indexOf(r.kind) < 0 || typeof r.content !== "string" || r.content.length > 20000 || !Array.isArray(r.tags)) throw new Error("rumor");
    if (r.pubkey && r.pubkey !== seal.pubkey) throw new Error("spoof");   // انتحال مرسل
    r.pubkey = seal.pubkey;
    r.created_at = Number.isFinite(r.created_at) ? r.created_at : Math.floor(Date.now() / 1000);
    r.id = NT.getEventHash({ kind: r.kind, pubkey: r.pubkey, created_at: r.created_at, tags: r.tags, content: r.content });
    return { id: r.id, kind: r.kind, pubkey: r.pubkey, created_at: r.created_at, tags: r.tags, content: r.content };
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
  function tagv(r, n) { var t = (r.tags || []).filter(function (x) { return x[0] === n; })[0]; return t && t[1]; }
  function lastE(r) { var t = (r.tags || []).filter(function (x) { return x[0] === "e"; }); return t.length ? t[t.length - 1][1] : ""; }
  function replyOf(r) { var t = (r.tags || []).filter(function (x) { return x[0] === "e" && x[3] === "reply"; })[0]; return t && t[1]; }
  function lastMsg(ro) {
    var all = (ro.msgs || []).concat(ro.local || []).filter(function (m) { return (m.kind || 14) !== 7; });
    all.sort(function (a, b) { return a.created_at - b.created_at; });
    return all[all.length - 1];
  }
  function preview(r) {
    if ((r.kind || 14) === 15) { var ft = tagv(r, "file-type") || ""; return /^audio/.test(ft) ? "🎙️ رسالة صوتية" : /^image/.test(ft) ? "🖼️ صورة" : /^video/.test(ft) ? "🎬 فيديو" : "📎 ملف"; }
    return (r.content || "").slice(0, 28);
  }
  function unread(ro) {
    var last = (ro.msgs || []).filter(function (m) { return (m.kind || 14) !== 7; }).slice(-1)[0];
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
    if (r.pubkey === pk) ro.local = ro.local.filter(function (l) { return (l.kind || 14) !== (r.kind || 14) || l.content !== r.content || lastE(l) !== lastE(r) || Math.abs(l.created_at - r.created_at) > 300; });
    info.members.forEach(function (m) { if (m !== pk) wantProfile(m); });
    if (!fromStore) persist(r);
    if (!fromStore && !loading) notify(r, ro);
    if (document.getElementById("dD").open) render();
  }

  function notify(r, ro) {
    try {
      if (r.kind === 7) return;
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
  var replyTo = null, blobCache = new Map();
  function curRoom() { return typeof cur === "string" ? rooms.get(cur) : cur; }
  function hx(u) { return Array.prototype.map.call(u, function (b) { return b.toString(16).padStart(2, "0"); }).join(""); }
  function u8(h) { return Uint8Array.from(h.match(/../g), function (b) { return parseInt(b, 16); }); }
  function dispatch(wraps) { if (window.kxInterop) kxInterop.sendWraps(wraps); else wraps.forEach(publish); }

  /* يبني رسالة (kind 14 نص / 15 ملف مشفّر / 7 تفاعل) ويغلّفها لكل عضو ولنفسك */
  function push(ro, kind, content, extra, blobUrl) {
    var others = ro.members.filter(function (m) { return m !== pk; });
    if (!others.length) return;
    var tags = others.map(function (p) { return ["p", p]; });
    if (ro.title && kind === 14) tags.push(["subject", ro.title]);
    (extra || []).forEach(function (t) { if (!(t[0] === "p" && tags.some(function (x) { return x[0] === "p" && x[1] === t[1]; }))) tags.push(t); });
    var rumor = { kind: kind, created_at: Math.floor(Date.now() / 1000), tags: tags, content: content };
    var wraps;
    if (NT.nip59 && NT.nip59.wrapEvent) wraps = others.concat([pk]).map(function (p) { return NT.nip59.wrapEvent(rumor, sk, p); });
    else if (kind === 14 && !(extra && extra.length)) wraps = NT.nip17.wrapManyEvents(sk, others.concat([pk]).map(function (p) { return { publicKey: p }; }), content, ro.title || undefined);
    else throw new Error("المتصفح لا يدعم هذا النوع من الرسائل");
    dispatch(wraps);
    var key = ro.members.slice().sort().join(","), real = getRoom(key, ro.members.slice().sort());
    if (ro.title && !real.title) real.title = ro.title;
    real.local.push({ id: "l" + Math.random(), kind: kind, pubkey: pk, created_at: rumor.created_at, content: content, tags: tags, local: true, blobUrl: blobUrl || "" });
    cur = key;
    render();
  }
  function send(text) {
    var ro = curRoom();
    if (!ro || !sk || !text) return;
    var extra = replyTo ? [["e", replyTo.id, "", "reply"]] : [];
    push(ro, 14, text, extra);
    replyTo = null; showReply();
  }
  function react(ro, r, em) { push(ro, 7, em, [["e", r.id], ["p", r.pubkey], ["k", String(r.kind || 14)]]); }

  /* ملف مشفَّر (NIP-17 kind 15): AES-GCM ثم رفع النص المشفّر إلى Blossom */
  async function sendFile(blob, mime) {
    var ro = curRoom();
    if (!ro || !sk) return;
    var buf = new Uint8Array(await blob.arrayBuffer());
    if (buf.length > 25 * 1024 * 1024) throw new Error("الملف أكبر من 25 ميغابايت");
    var key = crypto.getRandomValues(new Uint8Array(32)), iv = crypto.getRandomValues(new Uint8Array(12));
    var ck = await crypto.subtle.importKey("raw", key, { name: "AES-GCM" }, false, ["encrypt"]);
    var ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv }, ck, buf));
    var url = await upload(new File([ct], "f.bin", { type: "application/octet-stream" }), { raw: true });
    var xh = hx(new Uint8Array(await crypto.subtle.digest("SHA-256", ct))), oh = hx(new Uint8Array(await crypto.subtle.digest("SHA-256", buf)));
    var extra = [["file-type", mime], ["encryption-algorithm", "aes-gcm"], ["decryption-key", hx(key)], ["decryption-nonce", hx(iv)], ["x", xh], ["ox", oh], ["size", String(ct.length)]];
    if (replyTo) extra.push(["e", replyTo.id, "", "reply"]);
    push(ro, 15, url, extra, URL.createObjectURL(new Blob([buf], { type: mime })));
    replyTo = null; showReply();
  }
  function openFile(r) {
    var url = r.content, key = tagv(r, "decryption-key"), nonce = tagv(r, "decryption-nonce"), alg = tagv(r, "encryption-algorithm"), ft = tagv(r, "file-type"), xh = tagv(r, "x");
    if (!/^https:\/\/[^\s]+$/.test(url) || alg !== "aes-gcm" || !/^[0-9a-f]{64}$/.test(key || "") || !/^[0-9a-f]{24,32}$/.test(nonce || "") || !/^(image|audio|video)\/[a-z0-9.+-]+$/i.test(ft || "")) return Promise.reject(new Error("bad"));
    return fetch(url, { credentials: "omit", referrerPolicy: "no-referrer" }).then(function (res) { if (!res.ok) throw new Error("http"); return res.arrayBuffer(); }).then(function (buf) {
      if (buf.byteLength > 30 * 1024 * 1024) throw new Error("big");
      var chk = xh ? crypto.subtle.digest("SHA-256", buf).then(function (d) { if (hx(new Uint8Array(d)) !== xh.toLowerCase()) throw new Error("hash"); }) : Promise.resolve();
      return chk.then(function () { return crypto.subtle.importKey("raw", u8(key), { name: "AES-GCM" }, false, ["decrypt"]); })
        .then(function (ck) { return crypto.subtle.decrypt({ name: "AES-GCM", iv: u8(nonce) }, ck, buf); });
    }).then(function (pt) { return URL.createObjectURL(new Blob([pt], { type: ft })); });
  }
  function fileEl(r) {
    var wrap = el("div", { className: "dmf" }), ft = tagv(r, "file-type") || "";
    var isA = /^audio\//.test(ft), isI = /^image\//.test(ft), isV = /^video\//.test(ft);
    var show = function (u) {
      var m = document.createElement(isA ? "audio" : isV ? "video" : "img");
      if (isA || isV) { m.controls = true; m.preload = "metadata"; if (isV) m.playsInline = true; } else m.alt = "";
      m.src = u; m.addEventListener("click", function (e) { e.stopPropagation(); }); wrap.replaceChildren(m);
    };
    if (r.blobUrl) { show(r.blobUrl); return wrap; }
    if (blobCache.has(r.id)) { show(blobCache.get(r.id)); return wrap; }
    var b = el("button", { className: "b g", type: "button", textContent: isA ? "🎙️ اضغط للاستماع" : isI ? "🖼️ اضغط لعرض الصورة" : isV ? "🎬 اضغط لتشغيل الفيديو" : "📎 ملف غير مدعوم" });
    if (!(isA || isI || isV)) b.disabled = true;
    b.onclick = function (e) {
      e.stopPropagation(); b.disabled = true; b.textContent = "جارٍ التحميل…";
      openFile(r).then(function (u) { blobCache.set(r.id, u); show(u); }).catch(function () { b.disabled = false; b.textContent = "تعذّر التحميل — اضغط للمحاولة"; });
    };
    wrap.append(b); return wrap;
  }
  function showReply() {
    var dr = $("#dr"); if (!dr) return;
    dr.replaceChildren();
    if (!replyTo || view !== "room") { dr.hidden = true; return; }
    dr.hidden = false;
    dr.append(el("span", { textContent: "↩ رد على " + replyTo.name + ": " + replyTo.snip }), el("button", { type: "button", textContent: "✕", ariaLabel: "إلغاء الرد", onclick: function () { replyTo = null; showReply(); } }));
  }
  /* تصغير الصور وإزالة بياناتها الوصفية قبل إرسالها */
  function shrinkPhoto(file) {
    return createImageBitmap(file).then(function (bmp) {
      var sc = Math.min(1, 1600 / Math.max(bmp.width, bmp.height)), c = document.createElement("canvas");
      c.width = Math.round(bmp.width * sc); c.height = Math.round(bmp.height * sc);
      c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
      if (bmp.close) bmp.close();
      return new Promise(function (res, rej) { c.toBlob(function (b) { b ? res(b) : rej(new Error("toBlob")); }, "image/jpeg", 0.85); });
    });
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
    $("#dtools").hidden = true; $("#dr").hidden = true; if (view !== "room") replyTo = null;
    if (!sk) {
      L.append(el("p", { className: "w", textContent: "الرسائل المشفّرة تتطلب الدخول بمفتاح خاص (لا عبر محفظة خارجية) في هذه النسخة." }));
      inp.hidden = sd.hidden = true; return;
    }
    if (view === "new") return renderNew(L, inp, sd, hd);
    if (view === "room") return renderRoom(L, inp, sd, hd);
    hd.textContent = "الرسائل الخاصة"; inp.hidden = sd.hidden = true;
    L.append(el("button", { className: "b", textContent: "＋ مجموعة جديدة", onclick: function () { view = "new"; pending.clear(); render(); } }));
    var list = Array.from(rooms.values()).filter(function (r) { return lastMsg(r); });
    list.sort(function (a, b) { return lastT(b) - lastT(a); });
    if (!list.length) L.append(el("p", { className: "cm", textContent: "لا رسائل بعد. افتح ملف أي مستخدم واضغط «رسالة خاصة»، أو أنشئ مجموعة." }));
    list.forEach(function (ro) {
      var last = lastMsg(ro);
      L.append(el("button", { className: "b g", textContent: (unread(ro) ? "● " : "") + (isGroup(ro) ? "👥 " : "") + titleOf(ro) + ": " + (last ? preview(last) : ""), onclick: function () { cur = ro.key; view = "room"; markRead(ro.key); render(); } }));
    });
  }
  function lastT(ro) { var a = ro.msgs[ro.msgs.length - 1], b = ro.local[ro.local.length - 1]; return Math.max(a ? a.created_at : 0, b ? b.created_at : 0); }

  var EMOJIS = ["❤️", "👍", "😂", "😮", "😢", "🙏"];
  function renderRoom(L, inp, sd, hd) {
    var ro = curRoom();
    if (!ro) { view = "list"; return render(); }
    hd.textContent = (isGroup(ro) ? "👥 " : "") + titleOf(ro);
    inp.hidden = sd.hidden = false; $("#dtools").hidden = false;
    if (draftText) { inp.value = draftText; draftText = ""; }
    showReply();
    if (isGroup(ro)) L.append(el("small", { className: "w", textContent: "الأعضاء: " + ["أنت"].concat(names(ro)).join("، ") }));
    var all = (ro.msgs || []).concat(ro.local || []).sort(function (a, b) { return a.created_at - b.created_at; });
    var byId = {}, rx = {};
    all.forEach(function (r) { byId[r.id] = r; });
    all.forEach(function (r) {
      if ((r.kind || 14) !== 7) return;
      var t = lastE(r); if (!t) return;
      (rx[t] = rx[t] || []);
      var em = r.content || "👍";
      if (!rx[t].some(function (x) { return x.from === r.pubkey && x.em === em; })) rx[t].push({ from: r.pubkey, em: em });
    });
    all.forEach(function (r) {
      var k = r.kind || 14; if (k === 7) return;
      var me = r.pubkey === pk;
      var w = el("div", { className: "dmw" + (me ? " me" : "") }), p = el("div", { className: "cm" + (me ? " me" : "") });
      if (isGroup(ro) && !me) p.append(el("span", { className: "snd", textContent: nmOf(r.pubkey) }));
      var rp = replyOf(r);
      if (rp && byId[rp]) p.append(el("div", { className: "dmq", textContent: "↩ " + nmOf(byId[rp].pubkey) + ": " + preview(byId[rp]) }));
      if (k === 15) p.append(fileEl(r)); else p.append(document.createTextNode(r.content));
      w.append(p);
      var rs = rx[r.id];
      if (rs && rs.length) {
        var cnt = {}; rs.forEach(function (x) { cnt[x.em] = (cnt[x.em] || 0) + 1; });
        w.append(el("div", { className: "dmrx", textContent: Object.keys(cnt).map(function (e) { return e + (cnt[e] > 1 ? " " + cnt[e] : ""); }).join("  ") }));
      }
      if (!r.local) {
        var act = el("div", { className: "dmact", hidden: true });
        act.append(el("button", { type: "button", textContent: "↩ رد", onclick: function (e) { e.stopPropagation(); replyTo = { id: r.id, name: me ? "نفسك" : nmOf(r.pubkey), snip: preview(r) }; showReply(); $("#di").focus(); act.hidden = true; } }));
        EMOJIS.forEach(function (em) { act.append(el("button", { type: "button", textContent: em, onclick: function (e) { e.stopPropagation(); act.hidden = true; try { react(ro, r, em); } catch (x) { toast("تعذّر إرسال التفاعل"); } } })); });
        w.append(act);
        p.onclick = function () { act.hidden = !act.hidden; };
      }
      L.append(w);
    });
    L.append(el("button", { className: "b g", textContent: "← كل المحادثات", onclick: function () { view = "list"; cur = null; replyTo = null; render(); } }));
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
  $("#dmic").onclick = async function () {
    var ro = curRoom(); if (!ro || !sk) return;
    var r = await kxVoice.record({ max: 120, title: "رسالة صوتية", sendLabel: "إرسال" });
    if (!r) return;
    toast("جارٍ تشفير الرسالة الصوتية وإرسالها…");
    try { await sendFile(r.blob, r.mime); } catch (e) { toast((e && e.message) || "تعذّر إرسال التسجيل"); }
  };
  $("#dpic").onclick = function () { $("#dfile").click(); };
  $("#dfile").onchange = async function () {
    var f = this.files[0]; this.value = "";
    if (!f || !/^image\//.test(f.type)) { if (f) toast("اختر صورة"); return; }
    toast("جارٍ تشفير الصورة وإرسالها…");
    try { await sendFile(await shrinkPhoto(f), "image/jpeg"); } catch (e) { toast((e && e.message) || "تعذّر إرسال الصورة"); }
  };
  $("#di").addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); $("#ds").onclick(); } });

  window.kxChat = { add: function (r) { add(r, false); }, start: start, open: open, reset: reset, _rooms: rooms, _unwrap: unwrap };
  if (typeof pk !== "undefined" && pk && sk) start();
})();
