/* loader.js — يحمّل المكتبات الخارجية بالترتيب ثم ملفات التطبيق.
   المكتبات تُخدَّم من vendor/ إن وُجدت (يملؤها سكربت النشر)، وإلا تُجلب من CDN بإصدار ثابت. */
(function () {
  "use strict";
  var LIBS = [
    { local: "vendor/nostr.bundle.js", cdn: "https://cdn.jsdelivr.net/npm/nostr-tools@2.10.4/lib/nostr.bundle.js", ok: function () { return !!window.NostrTools; }, required: true },
    { local: "vendor/hls.min.js", cdn: "https://cdnjs.cloudflare.com/ajax/libs/hls.js/1.5.13/hls.min.js", ok: function () { return !!window.Hls; }, required: false }
  ];
  var APP = ["js/config.js", "js/offline.js", "js/links.js", "js/embeds.js", "js/voice.js", "js/vault.js", "js/main.js", "js/moderation.js", "js/interop.js", "js/chat.js", "js/extras.js", "js/back.js"];
  /* وحدات اختيارية: فشل أي منها لا يمنع التطبيق؛ أضف ?safe=1 إلى الرابط لتعطيلها كلها */
  var OPTIONAL = ["js/boost.js", "js/studio.js", "js/creator.js"];

  function load(src) {
    return new Promise(function (res, rej) {
      var s = document.createElement("script");
      s.src = src; s.async = false;
      s.onload = res;
      s.onerror = function () { rej(new Error("load failed: " + src)); };
      document.head.appendChild(s);
    });
  }
  function lib(l) {
    return load(l.local).catch(function () {}).then(function () {
      if (l.ok()) return;
      return load(l.cdn).catch(function () {});
    }).then(function () {
      if (!l.ok() && l.required) throw new Error("missing " + l.local);
    });
  }
  function fail(e) {
    var box = document.getElementById("empty");
    if (box) box.textContent = "تعذّر تحميل المكتبات الأساسية. تحقق من الاتصال ثم أعد المحاولة.";
    if (window.console) console.error(e);
  }
  LIBS.reduce(function (p, l) { return p.then(function () { return lib(l); }); }, Promise.resolve())
    .then(function () { return APP.reduce(function (p, f) { return p.then(function () { return load(f); }); }, Promise.resolve()); })
    .then(function () {
      if (/[?&]safe=1/.test(location.search)) return;
      return OPTIONAL.reduce(function (p, f) { return p.then(function () { return load(f).catch(function (e) { if (window.console) console.warn(e); }); }); }, Promise.resolve());
    })
    .catch(fail);
})();
