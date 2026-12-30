/* back.js — زر الرجوع في أندرويد: يغلق أعلى نافذة مفتوحة، ثم الصفحة الداخلية، وفي الرئيسية يطلب ضغطتين للخروج.
   نحتفظ بإدخال واحد في سجل المتصفح فوق الإدخال الأساسي ونعيد دفعه بعد كل رجوع. */
(function () {
  "use strict";
  var stack = [];            // ترتيب فتح النوافذ (الأحدث في النهاية)
  var armed = 0;             // وقت أول ضغطة رجوع في الرئيسية
  var started = false;

  function top() { try { return history.state && history.state.kx === "top"; } catch (e) { return false; } }
  function ensureTop() {
    try {
      if (!started) { history.replaceState({ kx: "base" }, ""); started = true; }
      if (!top()) history.pushState({ kx: "top" }, "");
    } catch (e) {}
  }

  // تتبّع النوافذ المفتوحة بترتيب فتحها
  new MutationObserver(function (list) {
    list.forEach(function (m) {
      var d = m.target;
      if (!d || d.tagName !== "DIALOG") return;
      var i = stack.indexOf(d);
      if (d.open && i < 0) stack.push(d);
      else if (!d.open && i > -1) stack.splice(i, 1);
    });
  }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open"] });

  // أول لمسة ثم كل لمسة: تأكد من وجود إدخال "top" (المتصفح يتجاهل الإدخالات المضافة دون تفاعل المستخدم)
  document.addEventListener("pointerdown", ensureTop, true);

  window.addEventListener("popstate", function () {
    var open = stack.filter(function (d) { return d.isConnected && d.open; });
    if (open.length) {
      var topD = open[open.length - 1];
      if (topD.id === "msgr" && window.kxChat && window.kxChat.back && window.kxChat.back()) { ensureTop(); return; }   // داخل الرسائل: ارجع خطوة
      topD.close(); ensureTop(); return;
    }
    var pg = document.getElementById("pg");
    if (pg && !pg.hidden && typeof closePage === "function") { closePage(); ensureTop(); return; }
    var now = Date.now();
    if (now - armed < 2000) { armed = 0; history.back(); return; }   // ضغطة ثانية: اخرج
    armed = now;
    if (typeof toast === "function") toast("اضغط رجوع مرة أخرى للخروج");
    ensureTop();
  });
})();
