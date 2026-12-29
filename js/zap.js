/* zap.js — الإكراميات ⚡ (NIP-57 / LNURL-pay).
   الدفع يتم في محفظة Lightning الخاصة بالمستخدم (WebLN إن وُجد، وإلا رابط lightning: يفتح تطبيق المحفظة).
   لا يمر مال ولا مفاتيح عبر كلمات. المجاميع المعروضة تُحسب من إيصالات zap موقَّعة ويُتحقق منها (توقيع مزوّد LNURL والمبلغ). */
(function () {
  "use strict";
  var HEX = /^[0-9a-f]{64}$/;
  var CH = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
  var AMOUNTS = [21, 100, 500, 1000, 5000];

  /* ---------- bech32 (لترميز رابط LNURL) ---------- */
  function polymod(v) {
    var G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3], c = 1;
    for (var i = 0; i < v.length; i++) {
      var b = c >>> 25; c = ((c & 0x1ffffff) << 5) ^ v[i];
      for (var j = 0; j < 5; j++) if ((b >>> j) & 1) c ^= G[j];
    }
    return c >>> 0;
  }
  function hrpExpand(h) { var r = [], i; for (i = 0; i < h.length; i++) r.push(h.charCodeAt(i) >> 5); r.push(0); for (i = 0; i < h.length; i++) r.push(h.charCodeAt(i) & 31); return r; }
  function toWords(bytes) {
    var acc = 0, bits = 0, out = [];
    for (var i = 0; i < bytes.length; i++) { acc = (acc << 8) | bytes[i]; bits += 8; while (bits >= 5) { bits -= 5; out.push((acc >> bits) & 31); } acc &= (1 << bits) - 1; }
    if (bits) out.push((acc << (5 - bits)) & 31);
    return out;
  }
  function bech32(hrp, words) {
    var mod = polymod(hrpExpand(hrp).concat(words, [0, 0, 0, 0, 0, 0])) ^ 1, s = hrp + "1";
    words.forEach(function (w) { s += CH[w]; });
    for (var i = 0; i < 6; i++) s += CH[(mod >>> (5 * (5 - i))) & 31];
    return s;
  }
  function lnurlEncode(url) { return bech32("lnurl", toWords(new TextEncoder().encode(url))); }

  /* مبلغ فاتورة BOLT11 بالساتوشي (0 إن لم يُحدَّد/غير صالح) */
  function bolt11Sats(pr) {
    var m = /^ln(?:bc|tb|bcrt)(\d+)([munp])?1/i.exec(String(pr || ""));
    if (!m) return 0;
    var n = Number(m[1]), mult = { m: 1e8, u: 1e5, n: 1e2, p: 0.1 }[(m[2] || "").toLowerCase()] || 1e11;
    var msat = n * mult;
    return Number.isFinite(msat) ? Math.floor(msat / 1000) : 0;
  }
  function fmt(n) { return n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M" : n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, "") + "k" : String(n); }

  /* ---------- LNURL ---------- */
  var infoCache = new Map();
  function profileOf(p) {
    return new Promise(function (res) {
      if (profiles[p]) return res(profiles[p]);
      wantProfile(p);
      var n = 0, t = setInterval(function () { if (profiles[p] || ++n > 10) { clearInterval(t); res(profiles[p] || null); } }, 300);
    });
  }
  function lnurlInfo(p) {
    var c = infoCache.get(p);
    if (c && Date.now() - c.t < 600000) return c.p;
    var pr = profileOf(p).then(function (d) {
      var a = String((d && d.lud16) || "").trim();
      if (!/^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(a)) throw new Error("no-lud16");
      var parts = a.split("@"), url = "https://" + parts[1].toLowerCase() + "/.well-known/lnurlp/" + encodeURIComponent(parts[0]);
      return fetch(url, { headers: { accept: "application/json" } }).then(function (r) { return r.json(); }).then(function (j) {
        if (!j || j.status === "ERROR" || !j.callback || !/^https:\/\//.test(j.callback)) throw new Error("bad-lnurl");
        if (!j.allowsNostr || !HEX.test(j.nostrPubkey || "")) throw new Error("no-nostr");
        return { callback: j.callback, min: Number(j.minSendable) || 1000, max: Number(j.maxSendable) || 1e12, nostrPubkey: j.nostrPubkey, commentAllowed: Number(j.commentAllowed) || 0, lnurl: lnurlEncode(url), addr: a };
      });
    });
    infoCache.set(p, { t: Date.now(), p: pr });
    pr.catch(function () { infoCache.delete(p); });
    return pr;
  }
  function errText(e) {
    var m = e && e.message;
    return m === "no-lud16" ? "لم يضف هذا الحساب عنوان Lightning في ملفه بعد." :
      m === "no-nostr" ? "محفظة هذا الحساب لا تدعم إيصالات نوستر (zap)." :
      m === "bad-lnurl" ? "عنوان Lightning لهذا الحساب غير صالح." :
      "تعذّر الاتصال بمحفظة الكاتب (قد يمنع خادمها الطلب من المتصفح).";
  }

  /* ---------- المجاميع من الإيصالات ---------- */
  var watched = new Map();      // eventId -> author pubkey
  var totals = new Map();       // eventId -> sats
  var counted = new Set(), seenRcpt = new Set(), labels = new Map(), timer = 0;
  function paint(id) { (labels.get(id) || []).forEach(function (s) { s.textContent = fmt(totals.get(id) || 0); }); }
  function onReceipt(e) {
    if (!e || e.kind !== 9735 || seenRcpt.has(e.id)) return;
    seenRcpt.add(e.id);
    var tg = function (n) { var t = e.tags.filter(function (x) { return x[0] === n; })[0]; return t && t[1]; };
    var eid = tg("e"), rcp = tg("p"), bolt = tg("bolt11"), desc = tg("description");
    if (!eid || !watched.has(eid) || watched.get(eid) !== rcp || !bolt || !desc) return;
    var zr; try { zr = JSON.parse(desc); } catch (x) { return; }
    if (!zr || zr.kind !== 9734 || !NT.verifyEvent(zr)) return;
    var ze = zr.tags.filter(function (t) { return t[0] === "e"; })[0], zp = zr.tags.filter(function (t) { return t[0] === "p"; })[0];
    if (!ze || !zp || ze[1] !== eid || zp[1] !== rcp) return;
    var sats = bolt11Sats(bolt); if (!sats) return;
    var am = zr.tags.filter(function (t) { return t[0] === "amount"; })[0];
    if (am && Math.floor(Number(am[1]) / 1000) !== sats) return;
    lnurlInfo(rcp).then(function (info) {
      if (e.pubkey !== info.nostrPubkey || counted.has(e.id)) return;
      counted.add(e.id);
      totals.set(eid, (totals.get(eid) || 0) + sats); paint(eid);
    }).catch(function () {});
  }
  function schedule() {
    if (timer) return;
    timer = setTimeout(function () {
      timer = 0;
      var ids = Array.from(watched.keys()).slice(-150);
      if (ids.length) sub("kx-zr", [{ kinds: [9735], "#e": ids, limit: 500 }], onReceipt);
    }, 700);
  }

  /* ---------- الواجهة ---------- */
  function button(ev) {
    var small = el("small", { className: "zc", textContent: "0" });
    var b = el("button", { className: "ib zap-action", ariaLabel: "إرسال إكرامية" }, el("span", { className: "ic", textContent: "⚡" }), small);
    b.onclick = function () { openZap({ pubkey: ev.pubkey, ev: ev }); };
    watched.set(ev.id, ev.pubkey);
    if (!labels.has(ev.id)) labels.set(ev.id, []);
    labels.get(ev.id).push(small); paint(ev.id); schedule();
    return b;
  }

  function openZap(t) {
    if (typeof ok === "function" && !ok()) return;
    if (t.pubkey === pk) { toast("لا يمكنك إرسال إكرامية لنفسك"); return; }
    var old = document.getElementById("kxZap"); if (old) old.remove();
    var d = el("dialog", { id: "kxZap" });
    var msg = el("p", { className: "w", textContent: "جارٍ التحقق من محفظة الكاتب…" });
    var amtRow = el("div", { className: "kz-amts" }), custom = el("input", { type: "number", min: "1", inputMode: "numeric", placeholder: "مبلغ آخر بالساتوشي" });
    var note = el("input", { type: "text", maxLength: 100, placeholder: "رسالة مع الإكرامية (اختياري)" });
    var out = el("div", { className: "kz-out" });
    var go = el("button", { className: "b", type: "button", textContent: "⚡ إنشاء فاتورة الدفع", disabled: true });
    var close = el("button", { className: "b g", type: "button", textContent: "إغلاق", onclick: function () { d.close(); d.remove(); } });
    var sel = 100, info = null;
    AMOUNTS.forEach(function (a) {
      var b = el("button", { type: "button", className: "kz-a" + (a === sel ? " on" : ""), textContent: String(a) });
      b.onclick = function () { sel = a; custom.value = ""; Array.prototype.forEach.call(amtRow.children, function (x) { x.classList.toggle("on", x === b); }); };
      amtRow.append(b);
    });
    custom.oninput = function () { if (custom.value) { sel = Number(custom.value); Array.prototype.forEach.call(amtRow.children, function (x) { x.classList.remove("on"); }); } };
    d.append(el("h2", { textContent: "⚡ إكرامية إلى " + nmOf(t.pubkey) }), msg, amtRow, custom, note, go, out, close);
    document.body.append(d); d.showModal();
    lnurlInfo(t.pubkey).then(function (i) {
      info = i; msg.textContent = "اختر المبلغ بالساتوشي (" + i.addr + ")."; go.disabled = false;
      if (!i.commentAllowed) note.hidden = true; else note.maxLength = Math.min(100, i.commentAllowed);
    }).catch(function (e) { msg.textContent = errText(e); });

    go.onclick = async function () {
      var sats = Math.floor(Number(sel));
      if (!info || !(sats >= 1)) { toast("اختر مبلغاً صحيحاً"); return; }
      var msat = sats * 1000;
      if (msat < info.min || msat > info.max) { msg.textContent = "المبلغ يجب أن يكون بين " + Math.ceil(info.min / 1000) + " و" + Math.floor(info.max / 1000) + " ساتوشي."; return; }
      go.disabled = true; out.replaceChildren(); msg.textContent = "جارٍ إنشاء الفاتورة…";
      try {
        var tags = [["relays"].concat(RELAYS.slice(0, 4)), ["amount", String(msat)], ["lnurl", info.lnurl], ["p", t.pubkey]];
        if (t.ev) { tags.push(["e", t.ev.id]); tags.push(["k", String(t.ev.kind)]); }
        var zr = await sign({ kind: 9734, created_at: now(), content: note.hidden ? "" : note.value.trim(), tags: tags });
        var cb = info.callback + (info.callback.indexOf("?") >= 0 ? "&" : "?") + "amount=" + msat + "&nostr=" + encodeURIComponent(JSON.stringify(zr)) + "&lnurl=" + info.lnurl;
        var j = await (await fetch(cb, { headers: { accept: "application/json" } })).json();
        if (!j || !j.pr || j.status === "ERROR") throw new Error(j && j.reason || "فشل إنشاء الفاتورة");
        if (bolt11Sats(j.pr) !== sats) throw new Error("مبلغ الفاتورة لا يطابق المطلوب؛ أُلغيت العملية لحمايتك");
        msg.textContent = "الفاتورة جاهزة (" + sats + " ساتوشي).";
        var open = el("a", { className: "b", href: "lightning:" + j.pr, textContent: "فتح محفظة Lightning للدفع" });
        var cp = el("button", { className: "b g", type: "button", textContent: "نسخ الفاتورة", onclick: function () { navigator.clipboard.writeText(j.pr).then(function () { toast("تم نسخ الفاتورة"); }); } });
        out.append(open, cp, el("p", { className: "w", textContent: "بعد الدفع يظهر المجموع على المنشور خلال لحظات." }));
        if (window.webln) { try { await window.webln.enable(); await window.webln.sendPayment(j.pr); msg.textContent = "تم الدفع ✓ شكراً لدعمك"; out.replaceChildren(); } catch (e) {} }
      } catch (e) { msg.textContent = (e && e.message) || "تعذّر إنشاء الفاتورة"; }
      go.disabled = false;
    };
  }

  window.kxZap = { button: button, open: openZap, bolt11Sats: bolt11Sats, lnurlEncode: lnurlEncode, fmt: fmt, _onReceipt: onReceipt };
})();
