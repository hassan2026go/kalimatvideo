/* vault.js — خزنة المفتاح الخاص.
   يُشفَّر المفتاح بكلمة مرور (PBKDF2-SHA256 + AES-256-GCM عبر WebCrypto) ولا يُحفظ نصاً صريحاً أبداً.
   التخزين: localStorage["kv1"] = {v, pub, salt, iv, ct, it}  — pub هو المفتاح العام (hex) لعرض الهوية قبل فك القفل. */
(function () {
  "use strict";
  var KEY = "kv1";
  var ITER = 600000;
  var enc = new TextEncoder(), dec = new TextDecoder();

  function b64(buf) {
    var a = new Uint8Array(buf), s = "";
    for (var i = 0; i < a.length; i++) s += String.fromCharCode(a[i]);
    return btoa(s);
  }
  function unb64(s) {
    var r = atob(s), a = new Uint8Array(r.length);
    for (var i = 0; i < r.length; i++) a[i] = r.charCodeAt(i);
    return a;
  }
  function hex(u8) { return Array.prototype.map.call(u8, function (x) { return x.toString(16).padStart(2, "0"); }).join(""); }
  function unhex(h) {
    if (typeof h !== "string" || h.length % 2 || /[^0-9a-f]/i.test(h)) throw new Error("bad hex");
    var a = new Uint8Array(h.length / 2);
    for (var i = 0; i < a.length; i++) a[i] = parseInt(h.substr(i * 2, 2), 16);
    return a;
  }
  function store() { try { return window.localStorage; } catch (e) { return null; } }

  async function derive(password, salt, iter) {
    var base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt: salt, iterations: iter, hash: "SHA-256" },
      base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }

  /** sk: Uint8Array(32)، pubHex: المفتاح العام، password: نص */
  async function save(sk, pubHex, password) {
    if (!crypto || !crypto.subtle) throw new Error("المتصفح لا يدعم التشفير المطلوب");
    if (!password || password.length < 8) throw new Error("كلمة المرور يجب ألا تقل عن 8 أحرف");
    var salt = crypto.getRandomValues(new Uint8Array(16));
    var iv = crypto.getRandomValues(new Uint8Array(12));
    var key = await derive(password, salt, ITER);
    // نربط المفتاح العام كبيانات مصادَق عليها حتى لا يمكن استبداله دون كشف
    var ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv, additionalData: enc.encode(pubHex) }, key, sk);
    var st = store();
    if (!st) throw new Error("التخزين المحلي غير متاح");
    st.setItem(KEY, JSON.stringify({ v: 1, pub: pubHex, salt: b64(salt), iv: b64(iv), ct: b64(ct), it: ITER }));
  }

  function meta() {
    var st = store(); if (!st) return null;
    try {
      var o = JSON.parse(st.getItem(KEY) || "null");
      if (o && o.v === 1 && typeof o.pub === "string" && o.ct && o.salt && o.iv) return o;
    } catch (e) {}
    return null;
  }

  /** يُعيد Uint8Array(32) أو يرمي خطأ عند كلمة مرور خاطئة */
  async function unlock(password) {
    var o = meta();
    if (!o) throw new Error("لا توجد خزنة");
    var key = await derive(password, unb64(o.salt), o.it || ITER);
    try {
      var pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(o.iv), additionalData: enc.encode(o.pub) }, key, unb64(o.ct));
      var u = new Uint8Array(pt);
      if (u.length !== 32) throw new Error("bad length");
      return u;
    } catch (e) {
      throw new Error("كلمة المرور غير صحيحة");
    }
  }

  function clear() { var st = store(); if (st) { try { st.removeItem(KEY); } catch (e) {} } }

  /** مفتاح قديم مخزَّن نصاً صريحاً؟ */
  function legacy() { var st = store(); try { return st ? st.getItem("nsec") : null; } catch (e) { return null; } }
  function clearLegacy() { var st = store(); if (st) { try { st.removeItem("nsec"); } catch (e) {} } }

  // جلسة مؤقتة (تنتهي بإغلاق التبويب) لمن لا يريد كلمة مرور
  function sessionSave(sk) { try { sessionStorage.setItem("kvs", hex(sk)); } catch (e) {} }
  function sessionLoad() { try { var h = sessionStorage.getItem("kvs"); return h ? unhex(h) : null; } catch (e) { return null; } }
  function sessionClear() { try { sessionStorage.removeItem("kvs"); } catch (e) {} }

  window.KVault = {
    save: save, meta: meta, unlock: unlock, clear: clear,
    legacy: legacy, clearLegacy: clearLegacy,
    sessionSave: sessionSave, sessionLoad: sessionLoad, sessionClear: sessionClear,
    hex: hex, unhex: unhex
  };
})();
