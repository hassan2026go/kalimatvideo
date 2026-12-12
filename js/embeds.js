/* embeds.js — يحوّل روابط الصوت والفيديو المعروفة إلى بطاقة تشغيل داخل المنشور.
   - ملفات الصوت/الفيديو المباشرة وVocaroo: مشغّل أصلي (<audio>/<video>) بلا إطار خارجي.
   - YouTube وSpotify وSoundCloud وVimeo وغيرها: بطاقة تُحمَّل بعد الضغط فقط (لا اتصال بالموقع قبل ذلك)، داخل iframe معزول.
   - أي رابط آخر يبقى شريحة رابط عادية (kxLinks.chip). كل رابط يمرّ أولاً على kxLinks.check. */
(function () {
  "use strict";
  var AUD = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|weba)(?:[?#]|$)/i;
  var VID = /\.(mp4|m4v|mov|webm|ogv)(?:[?#]|$)/i;
  var SC_RESERVED = ["discover", "stream", "upload", "you", "search", "pages", "charts", "popular", "jobs", "imprint", "mobile", "people", "terms-of-use", "settings", "notifications", "messages", "feed"];

  function enc(s) { return encodeURIComponent(s); }
  function host(x) { return x.hostname.toLowerCase().replace(/^www\./, "").replace(/^m\./, ""); }

  /* يُرجع وصف البطاقة أو null */
  function parse(raw) {
    var x, h, p, m, q;
    try { x = new URL(raw); } catch (e) { return null; }
    if (x.protocol !== "https:") return null;
    h = host(x); p = x.pathname;

    if (AUD.test(p)) return { type: "audio", src: x.href, name: "ملف صوتي", icon: "🎵" };
    if (VID.test(p)) return { type: "video", src: x.href, name: "فيديو", icon: "🎬" };

    if (h === "voca.ro" || h === "vocaroo.com") {
      m = p.match(/^\/(?:embed\/)?([A-Za-z0-9]{6,20})\/?$/);
      if (m && m[1] !== "embed") return { type: "audio", src: "https://media1.vocaroo.com/mp3/" + m[1], name: "Vocaroo", icon: "🎙️" };
      return null;
    }

    if (h === "youtube.com" || h === "music.youtube.com" || h === "youtu.be" || h === "youtube-nocookie.com") {
      var id = "";
      if (h === "youtu.be") id = p.slice(1).split("/")[0];
      else if (/^\/(shorts|embed|live)\//.test(p)) id = p.split("/")[2] || "";
      else if (p === "/watch") id = x.searchParams.get("v") || "";
      if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
      var music = h === "music.youtube.com";
      return { type: "iframe", name: music ? "YouTube Music" : "YouTube", icon: "▶️", ratio: "16/9",
        thumb: "https://i.ytimg.com/vi/" + id + "/hqdefault.jpg",
        src: "https://www.youtube-nocookie.com/embed/" + id + "?rel=0&playsinline=1", autoplay: "&autoplay=1" };
    }

    if (h === "open.spotify.com") {
      m = p.replace(/^\/intl-[a-z-]+/i, "").match(/^\/(track|album|playlist|episode|show|artist)\/([A-Za-z0-9]{22})\/?$/);
      if (!m) return null;
      return { type: "iframe", name: "Spotify", icon: "🎧", height: /^(track|episode)$/.test(m[1]) ? 152 : 352,
        src: "https://open.spotify.com/embed/" + m[1] + "/" + m[2] };
    }

    if (h === "soundcloud.com") {
      m = p.match(/^\/([^/]+)\/([^/]+)/);
      if (!m || SC_RESERVED.indexOf(m[1].toLowerCase()) >= 0) return null;
      return { type: "iframe", name: "SoundCloud", icon: "☁️", height: 166,
        src: "https://w.soundcloud.com/player/?visual=false&show_comments=false&url=" + enc("https://soundcloud.com" + p), autoplay: "&auto_play=true" };
    }

    if (h === "vimeo.com") {
      m = p.match(/^\/(\d{5,12})(?:\/([a-f0-9]{6,20}))?\/?$/);
      if (!m) return null;
      return { type: "iframe", name: "Vimeo", icon: "🎞️", ratio: "16/9",
        src: "https://player.vimeo.com/video/" + m[1] + (m[2] ? "?h=" + m[2] : ""), autoplay: (m[2] ? "&" : "?") + "autoplay=1" };
    }

    if (h === "dailymotion.com" || h === "dai.ly") {
      m = h === "dai.ly" ? p.match(/^\/([A-Za-z0-9]{5,12})\/?$/) : p.match(/^\/video\/([A-Za-z0-9]{5,12})/);
      if (!m) return null;
      return { type: "iframe", name: "Dailymotion", icon: "🎞️", ratio: "16/9",
        src: "https://geo.dailymotion.com/player.html?video=" + m[1], autoplay: "&autoplay=1" };
    }

    if (h === "music.apple.com") {
      if (!/^\/[a-z]{2}\/(album|playlist|song)\//i.test(p)) return null;
      var single = /\/song\//i.test(p) || !!x.searchParams.get("i");
      return { type: "iframe", name: "Apple Music", icon: "🎶", height: single ? 175 : 450,
        src: "https://embed.music.apple.com" + p + (x.searchParams.get("i") ? "?i=" + enc(x.searchParams.get("i")) : "") };
    }

    if (h === "mixcloud.com") {
      m = p.match(/^\/([^/]+)\/([^/]+)\/?$/);
      if (!m || ["discover", "upload", "select", "pro", "about", "categories"].indexOf(m[1].toLowerCase()) >= 0) return null;
      return { type: "iframe", name: "Mixcloud", icon: "🎚️", height: 120,
        src: "https://player-widget.mixcloud.com/widget/iframe/?hide_cover=1&feed=" + enc(p), autoplay: "&autoplay=1" };
    }

    if (h === "deezer.com") {
      m = p.replace(/^\/[a-z]{2}(?=\/)/, "").match(/^\/(track|album|playlist)\/(\d{1,15})\/?$/);
      if (!m) return null;
      return { type: "iframe", name: "Deezer", icon: "🎧", height: m[1] === "track" ? 150 : 300,
        src: "https://widget.deezer.com/widget/dark/" + m[1] + "/" + m[2] };
    }
    return null;
  }

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

  function card(url) {
    if (!window.kxLinks) return null;
    var c = kxLinks.check(url);
    if (!c.ok) return null;
    var d = parse(c.url);
    if (!d) return null;

    var root = el("div", "kx-card");
    var head = el("div", "kx-hd"); head.append(el("span", "kx-ic", d.icon), el("b", null, d.name));
    var body = el("div", "kx-bd");
    var foot = el("div", "kx-ft"); foot.append(kxLinks.chip(c.url));
    root.append(head, body, foot);
    /* لا نسمح للنقر داخل البطاقة بتشغيل إعجاب/إيقاف المنشور */
    ["click", "dblclick"].forEach(function (t) { root.addEventListener(t, function (e) { e.stopPropagation(); }); });

    var stop = function () {};
    function fail() {
      body.replaceChildren(el("p", "kx-er", "تعذّر تشغيل المقطع هنا. افتح الرابط الأصلي من الزر أدناه."));
    }

    if (d.type === "audio" || d.type === "video") {
      var m = el(d.type === "audio" ? "audio" : "video");
      m.controls = true; m.preload = "none"; m.src = d.src;
      if (d.type === "video") { m.playsInline = true; m.className = "kx-vid"; }
      m.addEventListener("error", fail);
      body.append(m);
      stop = function () { try { m.pause(); } catch (e) {} };
    } else {
      var show = function () {
        var f = el("div", "kx-face");
        if (d.thumb) { var im = el("img"); im.src = d.thumb; im.alt = ""; im.loading = "lazy"; im.referrerPolicy = "no-referrer"; f.append(im); }
        var b = el("button", "kx-play", "▶  تشغيل"); b.type = "button"; f.append(b);
        if (d.ratio) f.style.aspectRatio = d.ratio; else f.style.height = (d.height || 152) + "px";
        f.onclick = function (e) {
          e.stopPropagation();
          var fr = el("iframe");
          fr.src = d.src + (d.autoplay || "");
          fr.setAttribute("sandbox", "allow-scripts allow-same-origin allow-presentation allow-popups");
          fr.setAttribute("allow", "autoplay; encrypted-media; fullscreen; picture-in-picture");
          fr.allowFullscreen = true; fr.referrerPolicy = "strict-origin-when-cross-origin";
          fr.title = d.name; fr.className = "kx-fr";
          if (d.ratio) fr.style.aspectRatio = d.ratio; else fr.style.height = (d.height || 152) + "px";
          body.replaceChildren(fr);
        };
        body.replaceChildren(f);
      };
      show();
      stop = show;       /* عند مغادرة المنشور الشاشة نُزيل الإطار ونعود للبطاقة فيتوقف الصوت */
    }

    if ("IntersectionObserver" in window) {
      var io = new IntersectionObserver(function (es) {
        es.forEach(function (en) { if (!en.isIntersecting && en.intersectionRatio === 0) { if (d.type === "iframe") { if (body.querySelector("iframe")) stop(); } else stop(); } });
      }, { threshold: [0] });
      io.observe(root);
    }
    return root;
  }

  window.kxEmbeds = { parse: parse, card: card, match: function (u) { try { var c = kxLinks.check(u); return !!(c.ok && parse(c.url)); } catch (e) { return false; } } };
})();
