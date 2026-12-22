/* identity.js — ينشر الملف الشخصي (kind 0) وهوية التطبيق NIP-89 (kind 31990) للحساب الرسمي لكلمات. */
(function () {
  "use strict";
  var $ = function (i) { return document.getElementById(i); };
  var out = $("out");

  function load(src) {
    return new Promise(function (res, rej) { var s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  }
  function ready() {
    if (window.NostrTools) return Promise.resolve();
    return load("../vendor/nostr.bundle.js").catch(function () {}).then(function () {
      return window.NostrTools ? null : load("https://cdn.jsdelivr.net/npm/nostr-tools@2.10.4/lib/nostr.bundle.js");
    });
  }
  function line(cls, text) { var p = document.createElement("p"); if (cls) p.className = cls; p.textContent = text; out.append(p); }
  function pre(text) { var p = document.createElement("pre"); p.textContent = text; out.append(p); }

  function send(url, ev) {
    return new Promise(function (res) {
      var w, t;
      try { w = new WebSocket(url); } catch (e) { return res("فشل الاتصال"); }
      t = setTimeout(function () { try { w.close(); } catch (e) {} res("انتهت المهلة"); }, 7000);
      w.onopen = function () { w.send(JSON.stringify(["EVENT", ev])); };
      w.onmessage = function (m) { try { var d = JSON.parse(m.data); if (d[0] === "OK" && d[1] === ev.id) { clearTimeout(t); w.close(); res(d[2] ? "تم" : "رُفض: " + (d[3] || "")); } } catch (e) {} };
      w.onerror = function () { clearTimeout(t); res("فشل الاتصال"); };
    });
  }

  $("go").onclick = function () {
    out.replaceChildren();
    ready().then(function () {
      var NT = window.NostrTools, key;
      if (!NT) return line("er", "تعذّر تحميل مكتبة نوستر.");
      var bot = $("bot").checked, raw = $("nsec").value.trim(), generated = false;
      if (bot && !raw) { key = NT.generateSecretKey(); generated = true; }
      else { try { var d = NT.nip19.decode(raw); if (d.type !== "nsec") throw 0; key = d.data; } catch (e) { return line("er", "المفتاح الخاص غير صالح."); } }
      $("nsec").value = "";
      var pub = NT.getPublicKey(key), site = $("site").value.trim().replace(/\/?$/, "/");
      var pic = $("pic").value.trim(), nip05 = $("n5").value.trim() + "@" + $("dom").value.trim();
      var relays = $("rl").value.split(/\s+/).filter(function (u) { return /^wss:\/\/[^\s]+$/.test(u); });
      if (!/^https:\/\//.test(site)) return line("er", "رابط الموقع يجب أن يبدأ بـ https://");
      var meta = { name: $("name").value.trim(), display_name: $("name").value.trim(), about: $("about").value.trim(), website: site };
      if (!bot) meta.nip05 = nip05;
      if (/^https:\/\//.test(pic)) meta.picture = pic;
      var web = function (path, type) { return ["web", site + path + "<bech32>", type]; };
      var now = Math.floor(Date.now() / 1000);
      var e0 = NT.finalizeEvent({ kind: 0, created_at: now, tags: [], content: JSON.stringify(meta) }, key);
      var e1 = NT.finalizeEvent({ kind: 31990, created_at: now, content: JSON.stringify({ name: meta.name, about: meta.about, picture: meta.picture, website: site }),
        tags: [["d", "kalimat"], ["k", "1"], ["k", "20"], ["k", "22"], web("#post=", "nevent"), web("#post=", "note"), web("#u=", "npub"), web("#u=", "nprofile")] }, key);
      line("", "جارٍ النشر إلى " + relays.length + " مرحّلات…");
      return Promise.all(relays.map(function (u) {
        return Promise.all([send(u, e0), bot ? Promise.resolve("—") : send(u, e1)]).then(function (r) { return u + " — الملف: " + r[0] + (bot ? "" : " | الهوية: " + r[1]); });
      })).then(function (rs) {
        rs.forEach(function (x) { line(/تم.*تم/.test(x) || (bot && /الملف: تم/.test(x)) ? "ok" : "", x); });
        line("ok", (bot ? "حساب الإعادة: " : "الحساب الرسمي: ") + NT.nip19.npubEncode(pub));
        if (bot) {
          var hex = Array.prototype.map.call(key, function (b) { return b.toString(16).padStart(2, "0"); }).join("");
          if (generated) { line("er", "احفظ هذين السطرين الآن في مكان آمن؛ لن يظهرا مرة أخرى:"); pre("nsec: " + NT.nip19.nsecEncode(key)); }
          line("", "ضع هذا السطر كسرّ (Secret) باسم BOT_SK في Cloudflare Worker ثم احذف هذه الصفحة من الشاشة:");
          pre(hex);
          return;
        }
        line("", "1) ضع هذا السطر في js/config.js داخل HANDLER_ADDR:");
        pre('HANDLER_ADDR: "31990:' + pub + ':kalimat"');
        line("", "2) ضع هذا المحتوى في الملف  .well-known/nostr.json  على جذر النطاق " + $("dom").value.trim() + " (انظر nip05-site/README.md):");
        var names = {}; names[$("n5").value.trim()] = pub;
        var rel = {}; rel[pub] = relays.filter(function (u) { return u.indexOf("purplepag") < 0; }).slice(0, 3);
        pre(JSON.stringify({ names: names, relays: rel }, null, 2));
      });
    });
  };
})();
