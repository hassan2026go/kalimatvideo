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
    if (delCut[info.key] && r.created_at <= delCut[info.key]) return;      // محادثة حذفتَها من هذا الجهاز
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
    render();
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
    startedFor = pk; loading = true; loadLocalState();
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
    delCut = {}; hidSet = new Set(); replyTo = null; updateBadge();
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

  /* ---------- الواجهة: شاشة مراسلة كاملة ---------- */
  var dlg = document.getElementById("msgr");
  var hdEl = el("div", { className: "mhd" }), bodyEl = el("div", { className: "mbody" }), ftEl = el("div", { className: "mft" });
  dlg.append(hdEl, bodyEl, ftEl);
  var tab = "chats", searchOpen = false, qFilter = "", newMulti = false, newQuery = "", footerKey = "";
  var inputEl = null, replyBarEl = null, listBox = null, menuEl = null, lastRoomKey = "";
  var pending = new Set(), newTitle = "", draftText = "";
  var EMOJIS = ["❤️", "👍", "😂", "😮", "😢", "🙏"];
  var STATUS = { ended: "انتهت", missed: "فائتة", declined: "مرفوضة", noanswer: "لم يُجَب", canceled: "أُلغيت", busy: "مشغول", failed: "تعذّر الاتصال" };

  function names(ro) { return ro.members.filter(function (m) { return m !== pk; }).map(nmOf); }
  function titleOf(ro) {
    if (ro.title) return ro.title;
    var n = names(ro);
    return n.length > 3 ? n.slice(0, 3).join("، ") + " +" + (n.length - 3) : n.join("، ");
  }
  function isGroup(ro) { return ro.members.length > 2; }
  function lastT(ro) { var a = ro.msgs[ro.msgs.length - 1], b = ro.local[ro.local.length - 1]; return Math.max(a ? a.created_at : 0, b ? b.created_at : 0); }
  function peerOf(ro) { return isGroup(ro) ? null : ro.members.filter(function (m) { return m !== pk; })[0]; }

  /* ---------- أدوات العرض ---------- */
  function avUrl(p) { var d = profiles[p] || {}; return okp(d.picture) ? d.picture : LOGO; }
  function avatarOfPk(p) { var i = el("img", { className: "mav", alt: "", src: avUrl(p) }); i.loading = "lazy"; i.referrerPolicy = "no-referrer"; return i; }
  function avatarOfRoom(ro) { return isGroup(ro) ? el("div", { className: "mav grp", textContent: "👥" }) : avatarOfPk(peerOf(ro)); }
  function sameDay(a, b) { return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }
  function hhmm(ts) { try { return new Date(ts * 1000).toLocaleTimeString("ar", { hour: "2-digit", minute: "2-digit" }); } catch (e) { return ""; } }
  function dayLabel(ts) {
    var d = new Date(ts * 1000), n = new Date();
    if (sameDay(d, n)) return "اليوم";
    if (sameDay(d, new Date(n.getTime() - 864e5))) return "أمس";
    try { return d.toLocaleDateString("ar", d.getFullYear() === n.getFullYear() ? { day: "numeric", month: "long" } : { day: "numeric", month: "long", year: "numeric" }); } catch (e) { return ""; }
  }
  function shortTime(ts) {
    var d = new Date(ts * 1000), n = new Date();
    if (sameDay(d, n)) return hhmm(ts);
    if (sameDay(d, new Date(n.getTime() - 864e5))) return "أمس";
    try { return d.toLocaleDateString("ar", { day: "numeric", month: "numeric" }); } catch (e) { return ""; }
  }
  function fmtDur(s) { s = Math.max(0, Math.round(s || 0)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); }
  function hbtn(txt, label, fn, cls) { return el("button", { type: "button", className: "mhb" + (cls ? " " + cls : ""), textContent: txt, ariaLabel: label, onclick: fn }); }
  function emptyState(icon, text, btnText, fn) {
    var box = el("div", { className: "mempty" }, el("div", { className: "mei", textContent: icon }), el("p", { textContent: text }));
    if (btnText) box.append(el("button", { className: "b", type: "button", textContent: btnText, onclick: fn }));
    return box;
  }

  /* ---------- غير المقروء ---------- */
  function unreadCount(ro) {
    var rd = readMap()[ro.key] || 0, n = 0;
    (ro.msgs || []).forEach(function (m) { if ((m.kind || 14) !== 7 && m.pubkey !== pk && m.created_at > rd && !hidSet.has(m.id)) n++; });
    return n;
  }
  function totalUnread() { var n = 0; rooms.forEach(function (ro) { n += unreadCount(ro); }); return n; }
  function updateBadge() {
    var b = document.getElementById("tMb"); if (!b) return;
    var n = sk && pk ? totalUnread() : 0;
    b.textContent = n > 99 ? "99+" : String(n); b.hidden = !n;
  }

  /* ---------- حذف محلي ---------- */
  var delCut = {}, hidSet = new Set();
  function loadLocalState() {
    try { delCut = JSON.parse(localStorage.getItem("kx-dmdel-" + pk.slice(0, 12)) || "{}"); } catch (e) { delCut = {}; }
    try { hidSet = new Set(JSON.parse(localStorage.getItem("kx-dmhide-" + pk.slice(0, 12)) || "[]")); } catch (e) { hidSet = new Set(); }
  }
  function hideMsg(id) {
    hidSet.add(id);
    try { localStorage.setItem("kx-dmhide-" + pk.slice(0, 12), JSON.stringify(Array.from(hidSet).slice(-3000))); } catch (e) {}
    render();
  }
  function deleteRoom(ro) {
    var ids = (ro.msgs || []).map(function (x) { return x.id; });
    delCut[ro.key] = Math.floor(Date.now() / 1000) + 300;
    try { localStorage.setItem("kx-dmdel-" + pk.slice(0, 12), JSON.stringify(delCut)); } catch (e) {}
    tx("m", "readwrite", function (s) { ids.forEach(function (id) { s.delete(pk + ":" + id); }); }).catch(function () {});
    rooms.delete(ro.key); cur = null; view = "list"; render();
  }

  /* ---------- سجل المكالمات (يكتبه extras.js) ---------- */
  var callLog = {
    key: function () { return "kx-calls-" + (pk || "").slice(0, 12); },
    all: function () { try { return JSON.parse(localStorage.getItem(this.key()) || "[]"); } catch (e) { return []; } },
    add: function (c) {
      if (!pk || !c || !HEX.test(c.peer || "")) return;
      var a = this.all().filter(function (x) { return x.id !== c.id; });
      a.push(c); a.sort(function (x, y) { return y.t - x.t; });
      try { localStorage.setItem(this.key(), JSON.stringify(a.slice(0, 100))); } catch (e) {}
      render();
    },
    list: function (peer) { var a = this.all(); return peer ? a.filter(function (x) { return x.peer === peer; }) : a; }
  };
  window.kxCallLog = callLog;
  function callBy(peer, video) {
    if (!window.kxCall) { toast("المكالمات غير متاحة"); return; }
    kxCall.start(peer, video);
  }

  /* ---------- الإطار العام ---------- */
  function render() {
    updateBadge();
    if (!dlg.open) return;
    closeMenu();
    if (!sk) {
      hdEl.replaceChildren(hbtn("✕", "إغلاق", function () { dlg.close(); }), el("h1", { textContent: "الرسائل" }));
      ftEl.replaceChildren(); ftEl.hidden = true;
      bodyEl.replaceChildren(emptyState("🔒", "الرسائل المشفّرة تتطلب الدخول بمفتاح خاص (لا عبر محفظة خارجية) في هذه النسخة."));
      return;
    }
    if (view === "new") return renderNew();
    if (view === "room") return renderRoomView();
    renderList();
  }
  function back() {
    if (!dlg.open) return false;
    if (view === "room" || view === "new") { view = "list"; cur = null; replyTo = null; render(); return true; }
    return false;
  }

  /* ---------- قائمة المحادثات والمكالمات ---------- */
  function renderList() {
    hdEl.replaceChildren(hbtn("✕", "إغلاق", function () { dlg.close(); }), el("h1", { textContent: "الرسائل" }), el("span", { className: "msp" }),
      hbtn("🔍", "بحث", function () { searchOpen = !searchOpen; qFilter = ""; render(); }),
      hbtn("＋", "محادثة جديدة", function () { view = "new"; newMulti = false; newQuery = ""; pending.clear(); render(); }));
    ftEl.replaceChildren(); ftEl.hidden = true; footerKey = ""; replyBarEl = null; inputEl = null;
    bodyEl.replaceChildren();
    var tabs = el("div", { className: "mtabs" });
    [["chats", "المحادثات"], ["calls", "المكالمات"]].forEach(function (t) {
      tabs.append(el("button", { type: "button", className: tab === t[0] ? "on" : "", textContent: t[1], onclick: function () { tab = t[0]; render(); } }));
    });
    bodyEl.append(tabs);
    if (tab === "calls") return renderCalls();
    if (searchOpen) {
      var si = el("input", { className: "msearch", placeholder: "ابحث في المحادثات", value: qFilter });
      si.oninput = function () { qFilter = si.value; drawChats(); };
      bodyEl.append(si); setTimeout(function () { si.focus(); }, 50);
    }
    listBox = el("div", { className: "mlist" }); bodyEl.append(listBox); drawChats();
  }
  function chatRow(ro) {
    var last = lastMsg(ro), n = unreadCount(ro);
    var mid = el("div", { className: "mmid" }, el("b", { textContent: titleOf(ro) }),
      el("small", { textContent: (last && last.pubkey === pk ? "أنت: " : "") + (last ? preview(last) : "") }));
    var end = el("div", { className: "mend" }, el("small", { textContent: last ? shortTime(last.created_at) : "" }));
    if (n) end.append(el("span", { className: "mbadge", textContent: n > 99 ? "99+" : String(n) }));
    return el("button", { type: "button", className: "mrow" + (n ? " unread" : ""), onclick: function () { openRoom(ro.key); } }, avatarOfRoom(ro), mid, end);
  }
  function drawChats() {
    if (!listBox) return;
    listBox.replaceChildren();
    var q = qFilter.trim().toLowerCase();
    var list = Array.from(rooms.values()).filter(function (r) { return lastMsg(r); });
    if (q) list = list.filter(function (r) { var l = lastMsg(r); return titleOf(r).toLowerCase().indexOf(q) >= 0 || (l && preview(l).toLowerCase().indexOf(q) >= 0); });
    list.sort(function (a, b) { return lastT(b) - lastT(a); });
    if (!list.length) {
      listBox.append(q ? emptyState("🔎", "لا نتائج مطابقة") : emptyState("💬", "لا محادثات بعد. ابدأ محادثة مع أحد متابَعيك.", "＋ ابدأ محادثة", function () { view = "new"; newMulti = false; newQuery = ""; pending.clear(); render(); }));
      return;
    }
    list.forEach(function (ro) { listBox.append(chatRow(ro)); });
  }
  function renderCalls() {
    var box = el("div", { className: "mlist" }); bodyEl.append(box);
    var list = callLog.list();
    if (!list.length) { box.append(emptyState("📞", "لا مكالمات بعد. ابدأ مكالمة من داخل أي محادثة.")); return; }
    list.forEach(function (c) {
      var miss = c.status === "missed";
      var line = (c.dir === "out" ? "↗ " : "↙ ") + (c.video ? "📹 " : "📞 ") + (STATUS[c.status] || "") + (c.dur ? " · " + fmtDur(c.dur) : "");
      box.append(el("div", { className: "mrow", onclick: function () { startWith(c.peer); } }, avatarOfPk(c.peer),
        el("div", { className: "mmid" }, el("b", { className: miss ? "miss" : "", textContent: nmOf(c.peer) }), el("small", { className: miss ? "miss" : "", textContent: line })),
        el("div", { className: "mend" }, el("small", { textContent: shortTime(c.t) }),
          el("div", { className: "mcb" }, hbtn("📞", "اتصال صوتي", function (e) { e.stopPropagation(); callBy(c.peer, false); }), hbtn("📹", "اتصال فيديو", function (e) { e.stopPropagation(); callBy(c.peer, true); })))));
    });
  }

  /* ---------- محادثة جديدة / مجموعة ---------- */
  function contactsList() {
    var set = new Set(Array.from(follows).filter(function (x) { return HEX.test(x); }));
    rooms.forEach(function (ro) { ro.members.forEach(function (m) { set.add(m); }); });
    set.delete(pk);
    return Array.from(set).filter(function (x) { return !isBlocked(x); }).sort(function (a, b) { return nmOf(a).localeCompare(nmOf(b), "ar"); });
  }
  function decodeContact(v) {
    try {
      if (/^npub1/.test(v)) return NT.nip19.decode(v).data;
      if (/^nprofile1/.test(v)) return NT.nip19.decode(v).data.pubkey;
    } catch (e) {}
    return HEX.test(v) ? v : "";
  }
  function startWith(p) {
    if (!HEX.test(p) || p === pk) return;
    var members = [p, pk].sort(), key = members.join(","), ro = rooms.get(key);
    cur = ro ? key : { draft: true, members: members, title: "", msgs: [], local: [] };
    view = "room"; if (ro) markRead(key);
    render();
  }
  function renderNew() {
    hdEl.replaceChildren(hbtn("→", "رجوع", back), el("h1", { textContent: newMulti ? "مجموعة جديدة" : "محادثة جديدة" }), el("span", { className: "msp" }));
    ftEl.replaceChildren(); ftEl.hidden = true; footerKey = ""; replyBarEl = null; inputEl = null;
    bodyEl.replaceChildren();
    var si = el("input", { className: "msearch", placeholder: "ابحث بالاسم أو الصق npub", value: newQuery });
    var mode = el("button", { type: "button", className: "b g", textContent: newMulti ? "✕ إلغاء وضع المجموعة" : "👥 مجموعة جديدة", onclick: function () { newMulti = !newMulti; pending.clear(); render(); } });
    bodyEl.append(si, mode);
    if (newMulti) {
      var ti = el("input", { className: "msearch", placeholder: "اسم المجموعة (اختياري)", maxLength: 60, value: newTitle });
      ti.oninput = function () { newTitle = ti.value; };
      bodyEl.append(ti, el("p", { className: "w", textContent: "اختر حتى " + (MAX_NEW - 1) + " عضواً. كل رسالة تُشفَّر وتُرسل لكل عضو على حدة." }));
    }
    var box = el("div", { className: "mlist" }); bodyEl.append(box);
    function draw() {
      box.replaceChildren();
      var q = newQuery.trim(), ql = q.toLowerCase(), direct = q ? decodeContact(q) : "";
      if (direct && direct !== pk) {
        wantProfile(direct);
        box.append(el("button", { type: "button", className: "mrow", onclick: function () { if (newMulti) { pending.add(direct); newQuery = ""; render(); } else startWith(direct); } },
          avatarOfPk(direct), el("div", { className: "mmid" }, el("b", { textContent: nmOf(direct) }), el("small", { textContent: "فتح محادثة بهذا المعرّف" }))));
      }
      var list = contactsList().filter(function (x) { return !ql || nmOf(x).toLowerCase().indexOf(ql) >= 0; });
      if (!list.length && !direct) box.append(emptyState("👥", q ? "لا نتائج. الصق npub لبدء محادثة مع أي شخص." : "تابع بعض المستخدمين أولاً، أو الصق npub للمراسلة."));
      list.forEach(function (m) {
        var on = pending.has(m);
        box.append(el("button", { type: "button", className: "mrow", onclick: function () {
          if (!newMulti) return startWith(m);
          if (pending.has(m)) pending.delete(m);
          else if (pending.size >= MAX_NEW - 1) { toast("الحد الأقصى " + (MAX_NEW - 1) + " عضواً"); return; }
          else pending.add(m);
          render();
        } }, avatarOfPk(m), el("div", { className: "mmid" }, el("b", { textContent: nmOf(m) })), el("div", { className: "mend" }, el("span", { className: "mck", textContent: newMulti ? (on ? "☑" : "☐") : "" }))));
      });
    }
    si.oninput = function () { newQuery = si.value; draw(); };
    draw();
    if (newMulti) {
      ftEl.hidden = false;
      ftEl.replaceChildren(el("button", { type: "button", className: "b", textContent: "إنشاء المجموعة (" + (pending.size + 1) + " أعضاء)", onclick: function () {
        if (!pending.size) { toast("اختر عضواً واحداً على الأقل"); return; }
        var members = Array.from(pending).concat([pk]).sort(), key = members.join(","), existing = rooms.get(key);
        if (pending.size === 1 && existing) { cur = key; view = "room"; newTitle = ""; render(); return; }
        cur = existing ? key : { draft: true, members: members, title: newTitle.trim(), msgs: [], local: [] };
        if (existing && newTitle.trim()) existing.title = newTitle.trim();
        newTitle = ""; view = "room"; render();
      } }));
    }
  }

  /* ---------- شاشة المحادثة ---------- */
  function openRoom(key) { cur = key; view = "room"; markRead(key); render(); }
  function closeMenu() { if (menuEl) { menuEl.remove(); menuEl = null; } }
  function toggleMenu(ro) {
    if (menuEl) return closeMenu();
    menuEl = el("div", { className: "mmenu" });
    var peer = peerOf(ro), item = function (t, fn) { return el("button", { type: "button", textContent: t, onclick: function () { closeMenu(); fn(); } }); };
    if (peer) menuEl.append(item("👤 عرض الملف الشخصي", function () { if (typeof openProf === "function") openProf(peer); }));
    else menuEl.append(item("👥 الأعضاء: " + names(ro).join("، "), function () {}));
    if (ro.key && rooms.has(ro.key)) menuEl.append(item("🗑️ حذف المحادثة من هذا الجهاز", function () { if (confirm("حذف هذه المحادثة من جهازك؟ (لا تُحذف عند الطرف الآخر)")) deleteRoom(ro); }));
    dlg.append(menuEl);
  }
  function callPill(c) {
    var miss = c.status === "missed";
    return el("div", { className: "mcall" + (miss ? " miss" : ""), textContent: (c.dir === "out" ? "↗ " : "↙ ") + (c.video ? "📹 مكالمة فيديو" : "📞 مكالمة صوتية") + " — " + (STATUS[c.status] || "") + (c.dur ? " · " + fmtDur(c.dur) : "") + "  " + hhmm(c.t) });
  }
  function renderRoomView() {
    var ro = curRoom();
    if (!ro) { view = "list"; return render(); }
    var peer = peerOf(ro), key = ro.members.slice().sort().join(",");
    hdEl.replaceChildren(hbtn("→", "رجوع", back),
      el("div", { className: "mhp", onclick: function () { if (peer && typeof openProf === "function") openProf(peer); } }, avatarOfRoom(ro),
        el("div", { className: "mht" }, el("b", { textContent: (isGroup(ro) ? "" : "") + titleOf(ro) }), el("small", { textContent: isGroup(ro) ? ro.members.length + " أعضاء" : "محادثة مشفّرة 🔒" }))),
      ...(peer ? [hbtn("📞", "مكالمة صوتية", function () { callBy(peer, false); }), hbtn("📹", "مكالمة فيديو", function () { callBy(peer, true); })] : []),
      hbtn("⋮", "المزيد", function () { toggleMenu(ro); }));
    var near = lastRoomKey !== key || (bodyEl.scrollHeight - bodyEl.scrollTop - bodyEl.clientHeight < 140);
    lastRoomKey = key;
    bodyEl.replaceChildren();
    var all = (ro.msgs || []).concat(ro.local || []).filter(function (m) { return !hidSet.has(m.id); });
    var byId = {}, rx = {};
    all.forEach(function (r) { byId[r.id] = r; });
    all.forEach(function (r) {
      if ((r.kind || 14) !== 7) return;
      var t = lastE(r); if (!t) return;
      (rx[t] = rx[t] || []);
      var em = r.content || "👍";
      if (!rx[t].some(function (x) { return x.from === r.pubkey && x.em === em; })) rx[t].push({ from: r.pubkey, em: em });
    });
    var items = [];
    all.forEach(function (r) { if ((r.kind || 14) !== 7) items.push({ t: r.created_at, m: r }); });
    if (peer) callLog.list(peer).forEach(function (c) { items.push({ t: c.t, c: c }); });
    items.sort(function (a, b) { return a.t - b.t; });
    if (!items.length) bodyEl.append(emptyState("🔒", "محادثة مشفّرة من طرف إلى طرف. اكتب أول رسالة."));
    var day = "";
    items.forEach(function (it) {
      var dl = dayLabel(it.t);
      if (dl !== day) { day = dl; bodyEl.append(el("div", { className: "msep", textContent: dl })); }
      bodyEl.append(it.c ? callPill(it.c) : msgEl(it.m, ro, byId, rx));
    });
    ensureFooter(ro);
    if (near) bodyEl.scrollTop = bodyEl.scrollHeight;
    markReadIfOpen(ro);
  }
  function markReadIfOpen(ro) { if (ro.key && rooms.has(ro.key) && !document.hidden) { var rd = readMap()[ro.key] || 0, l = lastMsg(ro); if (l && l.created_at > rd) { markRead(ro.key); updateBadge(); } } }
  function msgEl(r, ro, byId, rx) {
    var k = r.kind || 14, me = r.pubkey === pk;
    var w = el("div", { className: "dmw" + (me ? " me" : "") }), p = el("div", { className: "cm" + (me ? " me" : "") });
    if (isGroup(ro) && !me) { var sn = el("span", { className: "snd", textContent: nmOf(r.pubkey) }); sn.style.color = "hsl(" + (parseInt(r.pubkey.slice(0, 4), 16) % 360) + " 70% 72%)"; p.append(sn); }
    var rp = replyOf(r);
    if (rp && byId[rp]) p.append(el("div", { className: "dmq", textContent: "↩ " + nmOf(byId[rp].pubkey) + ": " + preview(byId[rp]) }));
    if (k === 15) p.append(fileEl(r));
    else {
      p.append(el("div", { className: "mtx", textContent: r.content }));
      if (window.kxLinks) kxLinks.urls(r.content).slice(0, 2).forEach(function (u) { p.append(kxLinks.chip(u)); });
    }
    p.append(el("span", { className: "mt", textContent: hhmm(r.created_at) + (me ? (r.local ? " ⏳" : " ✓") : "") }));
    w.append(p);
    var rs = rx[r.id];
    if (rs && rs.length) {
      var cnt = {}; rs.forEach(function (x) { cnt[x.em] = (cnt[x.em] || 0) + 1; });
      w.append(el("div", { className: "dmrx", textContent: Object.keys(cnt).map(function (e) { return e + (cnt[e] > 1 ? " " + cnt[e] : ""); }).join("  ") }));
    }
    if (!r.local) {
      var act = el("div", { className: "dmact", hidden: true });
      act.append(el("button", { type: "button", textContent: "↩ رد", onclick: function (e) { e.stopPropagation(); replyTo = { id: r.id, name: me ? "نفسك" : nmOf(r.pubkey), snip: preview(r) }; showReply(); if (inputEl) inputEl.focus(); act.hidden = true; } }));
      EMOJIS.forEach(function (em) { act.append(el("button", { type: "button", textContent: em, onclick: function (e) { e.stopPropagation(); act.hidden = true; try { react(ro, r, em); } catch (x) { toast("تعذّر إرسال التفاعل"); } } })); });
      if (k === 14) act.append(el("button", { type: "button", textContent: "📋 نسخ", onclick: function (e) { e.stopPropagation(); act.hidden = true; navigator.clipboard.writeText(r.content).then(function () { toast("تم النسخ"); }).catch(function () {}); } }));
      act.append(el("button", { type: "button", textContent: "🗑 حذف لدي", onclick: function (e) { e.stopPropagation(); hideMsg(r.id); } }));
      w.append(act);
      p.onclick = function () { act.hidden = !act.hidden; };
    }
    return w;
  }

  /* ---------- شريط الكتابة ---------- */
  function showReply() {
    if (!replyBarEl) return;
    replyBarEl.replaceChildren();
    if (!replyTo || view !== "room") { replyBarEl.hidden = true; return; }
    replyBarEl.hidden = false;
    replyBarEl.append(el("span", { textContent: "↩ رد على " + replyTo.name + ": " + replyTo.snip }), el("button", { type: "button", textContent: "✕", ariaLabel: "إلغاء الرد", onclick: function () { replyTo = null; showReply(); } }));
  }
  function ensureFooter(ro) {
    var key = ro.members.slice().sort().join(",");
    ftEl.hidden = false;
    if (footerKey === key && inputEl && ftEl.contains(inputEl)) { showReply(); return; }
    footerKey = key; ftEl.replaceChildren();
    replyBarEl = el("div", { className: "mreply", hidden: true });
    var attach = el("div", { className: "mattach", hidden: true });
    var fGal = el("input", { type: "file", accept: "image/*", hidden: true }), fCam = el("input", { type: "file", accept: "image/*", hidden: true });
    fCam.setAttribute("capture", "environment");
    var onFile = async function () {
      var f = this.files[0]; this.value = ""; attach.hidden = true;
      if (!f || !/^image\//.test(f.type)) { if (f) toast("اختر صورة"); return; }
      toast("جارٍ تشفير الصورة وإرسالها…");
      try { await sendFile(await shrinkPhoto(f), "image/jpeg"); } catch (e) { toast((e && e.message) || "تعذّر إرسال الصورة"); }
    };
    fGal.onchange = onFile; fCam.onchange = onFile;
    attach.append(
      el("button", { type: "button", textContent: "🖼️ صورة من المعرض", onclick: function () { fGal.click(); } }),
      el("button", { type: "button", textContent: "📸 التقاط صورة", onclick: function () { fCam.click(); } }), fGal, fCam);
    inputEl = el("textarea", { className: "minput", rows: 1, placeholder: "اكتب رسالة", maxLength: 5000 });
    var main = el("button", { type: "button", className: "msend", textContent: "🎙️", ariaLabel: "تسجيل صوتي" });
    var upd = function () {
      var has = !!inputEl.value.trim();
      main.textContent = has ? "➤" : "🎙️"; main.ariaLabel = has ? "إرسال" : "تسجيل صوتي";
      inputEl.style.height = "auto"; inputEl.style.height = Math.min(120, inputEl.scrollHeight) + "px";
    };
    var doSend = function () {
      var t = inputEl.value.trim(); if (!t) return;
      try { send(t); inputEl.value = ""; upd(); } catch (e) { toast("تعذّر الإرسال"); }
    };
    var doVoice = async function () {
      var r = await kxVoice.record({ max: 120, title: "رسالة صوتية", sendLabel: "إرسال" });
      if (!r) return;
      toast("جارٍ تشفير الرسالة الصوتية وإرسالها…");
      try { await sendFile(r.blob, r.mime); } catch (e) { toast((e && e.message) || "تعذّر إرسال التسجيل"); }
    };
    inputEl.oninput = upd;
    inputEl.onkeydown = function (e) { if (e.key === "Enter" && !e.shiftKey && !/Android|iPhone|iPad|Mobi/i.test(navigator.userAgent)) { e.preventDefault(); doSend(); } };
    main.onclick = function () { if (inputEl.value.trim()) doSend(); else doVoice(); };
    var plus = el("button", { type: "button", className: "mplus", textContent: "＋", ariaLabel: "إرفاق", onclick: function () { attach.hidden = !attach.hidden; } });
    ftEl.append(replyBarEl, attach, el("div", { className: "mrow2" }, plus, inputEl, main));
    if (draftText) { inputEl.value = draftText; draftText = ""; upd(); }
    showReply();
  }

  /* ---------- الفتح من الخارج ---------- */
  function open(peer, draft) {
    draftText = typeof draft === "string" ? draft : "";
    footerKey = "";
    if (!sk) { view = "list"; if (!dlg.open) dlg.showModal(); render(); return; }
    if (peer && HEX.test(peer)) {
      var members = [peer, pk].sort(), key = members.join(","), ro = rooms.get(key);
      cur = ro ? key : { draft: true, members: members, title: "", msgs: [], local: [] };
      view = "room"; if (ro) markRead(key);
    } else { cur = null; view = "list"; }
    if (!dlg.open) dlg.showModal();
    render();
  }
  dlg.addEventListener("close", function () { closeMenu(); updateBadge(); });
  document.addEventListener("visibilitychange", function () { if (!document.hidden && dlg.open && view === "room") render(); });

  /* زر الرسائل في الشريط العلوي مع عدّاد غير المقروء */
  (function () {
    var top = document.getElementById("top"), ts = document.getElementById("tS");
    if (!top || !ts || document.getElementById("tM")) return;
    var col = el("div", { className: "tcol" });
    top.insertBefore(col, ts);
    var tm = el("button", { id: "tM", type: "button", className: "ts", ariaLabel: "الرسائل" });
    tm.innerHTML = '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m3.5 7 8.5 6 8.5-6"/></svg>';
    tm.append(el("span", { id: "tMb", className: "tbadge", hidden: true }));
    tm.onclick = function () { if (typeof ok === "function" && !ok()) return; open(null); };
    col.append(tm, ts);
  })();

  window.kxChat = { add: function (r) { add(r, false); }, start: start, open: open, back: back, reset: reset, _rooms: rooms, _unwrap: unwrap };
  if (typeof pk !== "undefined" && pk && sk) start();
})();
