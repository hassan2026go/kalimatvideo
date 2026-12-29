/* moderation.js — منطق الإشراف المشترك: قوائم الإخفاء والحظر العام (يوقّعها المشرف)، ما أبلغتُ عنه أنا، وتجميع البلاغات. */
(function () {
  "use strict";
  var HEX64 = /^[0-9a-f]{64}$/;
  var REASONS = [["spam", "إعلان مزعج أو احتيال"], ["profanity", "إساءة أو ألفاظ نابية"], ["nudity", "محتوى جنسي أو عارٍ"], ["illegal", "عنف أو محتوى غير قانوني"], ["impersonation", "انتحال هوية"], ["other", "سبب آخر"]];
  var MAX = 200;                                   // سقف كل قائمة عامة (يحمي حجم حدث الإعدادات)

  function cleanHex(a, max) {
    return (Array.isArray(a) ? a : []).filter(function (x) { return typeof x === "string" && HEX64.test(x); }).slice(0, max || MAX);
  }
  function reasonLabel(t) { for (var i = 0; i < REASONS.length; i++) if (REASONS[i][0] === t) return REASONS[i][1]; return "سبب آخر"; }

  var hidden = new Set(), banned = new Set(), mine = new Set();
  try { var m = JSON.parse(localStorage.getItem("kx-mod") || "null"); if (m) { hidden = new Set(cleanHex(m.h)); banned = new Set(cleanHex(m.b)); } } catch (e) {}
  try { mine = new Set(cleanHex(JSON.parse(localStorage.getItem("kx-mine") || "[]"), 2000)); } catch (e) {}

  /* القوائم العامة من إعدادات المشرف (تُستدعى من applyCfg) */
  function applyLists(c) {
    if (!c) return;
    var changed = false;
    if (Array.isArray(c.hidden)) { hidden = new Set(cleanHex(c.hidden)); changed = true; }
    if (Array.isArray(c.banned)) { banned = new Set(cleanHex(c.banned)); changed = true; }
    if (!changed) return;
    try { localStorage.setItem("kx-mod", JSON.stringify({ h: Array.from(hidden), b: Array.from(banned) })); } catch (e) {}
    enforce();
  }
  function addMine(id) {
    if (!HEX64.test(id)) return;
    mine.add(id);
    try { localStorage.setItem("kx-mine", JSON.stringify(Array.from(mine).slice(-2000))); } catch (e) {}
  }
  function isHiddenId(id) { return hidden.has(id) || mine.has(id); }
  function isBannedPk(p) { return banned.has(p); }
  function blockedEvent(ev) { return !!ev && (isHiddenId(ev.id) || banned.has(ev.pubkey)); }

  /* يزيل من الشاشة ما صار محجوباً */
  function enforce() {
    if (typeof document === "undefined") return;
    document.querySelectorAll(".card").forEach(function (c) { if (isHiddenId(c.dataset.id) || banned.has(c.dataset.pk)) c.remove(); });
    document.querySelectorAll("[data-cid]").forEach(function (n) { if (isHiddenId(n.dataset.cid)) n.remove(); });
  }

  /* يجمع أحداث kind 1984 حسب الهدف مع عدد المبلِّغين المختلفين وأسبابهم */
  function groupReports(events) {
    var g = new Map();
    (events || []).forEach(function (e) {
      if (!e || e.kind !== 1984 || !Array.isArray(e.tags)) return;
      var et = e.tags.filter(function (t) { return t[0] === "e"; })[0], pt = e.tags.filter(function (t) { return t[0] === "p"; })[0];
      var eid = et && HEX64.test(et[1]) ? et[1] : null, pid = pt && HEX64.test(pt[1]) ? pt[1] : null;
      var key = eid || (pid ? "p:" + pid : null);
      if (!key) return;
      var x = g.get(key);
      if (!x) { x = { key: key, id: eid, author: pid, reporters: new Set(), reasons: {}, notes: [], last: 0 }; g.set(key, x); }
      x.reporters.add(e.pubkey);
      var type = (et && et[2]) || (pt && pt[2]) || "other";
      x.reasons[type] = (x.reasons[type] || 0) + 1;
      if (e.content && e.content.trim() && x.notes.length < 5) x.notes.push(e.content.trim().slice(0, 200));
      if (e.created_at > x.last) x.last = e.created_at;
    });
    return Array.from(g.values()).sort(function (a, b) { return b.reporters.size - a.reporters.size || b.last - a.last; });
  }

  window.kxMod = {
    REASONS: REASONS, MAX: MAX, cleanHex: cleanHex, reasonLabel: reasonLabel, applyLists: applyLists, addMine: addMine, enforce: enforce, groupReports: groupReports,
    hasMine: function (id) { return mine.has(id); }, isHiddenId: isHiddenId, isBannedPk: isBannedPk, blockedEvent: blockedEvent
  };
})();
