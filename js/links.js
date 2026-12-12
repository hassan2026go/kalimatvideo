/* links.js — قبول أي رابط https عدا الخبيث/المشبوه.
   لا يمكن لتطبيق بلا خادم أن يضمن سلامة كل رابط، لذلك نحجب أنماط الإساءة الشائعة ونتيح للمشرف قائمة نطاقات محظورة.
   كل رابط يُفحص عند النشر وعند العرض (لأن منشورات الآخرين قد تحوي أي شيء). */
(function(){
  "use strict";
  /* مختصِرات الروابط تخفي الوجهة (وسيلة تصيّد شائعة) + مواقع تتبّع عنوان IP */
  var BUILTIN=["bit.ly","tinyurl.com","t.co","is.gd","cutt.ly","shorturl.at","rb.gy","ow.ly","buff.ly","goo.gl","tiny.cc","rebrand.ly","s.id","v.gd","t.ly",
    "grabify.link","iplogger.org","iplogger.com","2no.co","yip.su","blasze.com","leancoding.co","stopify.co","freegeoip.app","ps3cfw.com","gyazo.nl"];
  var BADEXT=/\.(apk|xapk|apks|exe|msi|bat|cmd|scr|com|pif|jar|dmg|pkg|sh|vbs|ps1|hta|lnk|iso|dll|reg|wsf)(?:[?#]|$)/i;
  var extra=[];
  try{var s=JSON.parse(localStorage.getItem("kx-blockdom")||"[]");if(Array.isArray(s))extra=s}catch(_){}
  function setBlocked(list){
    extra=(Array.isArray(list)?list:[]).map(function(x){return String(x).trim().toLowerCase().replace(/^https?:\/\//,"").replace(/\/.*$/,"")}).filter(function(x){return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(x)}).slice(0,500);
    try{localStorage.setItem("kx-blockdom",JSON.stringify(extra))}catch(_){}
  }
  function listed(host,list){return list.some(function(d){return host===d||host.endsWith("."+d)})}
  function check(u){
    var x;
    try{x=new URL(String(u).trim())}catch(_){return {ok:false,reason:"رابط غير صالح"}}
    if(x.protocol!=="https:")return {ok:false,reason:"يجب أن يبدأ الرابط بـ https"};
    if(x.username||x.password)return {ok:false,reason:"رابط يحوي اسم مستخدم/كلمة مرور (أسلوب تصيّد)"};
    var h=x.hostname.toLowerCase().replace(/\.$/,"");
    if(!h||h.indexOf(".")<0||h==="localhost"||/\.(local|internal|lan|home|corp|onion)$/.test(h))return {ok:false,reason:"عنوان غير عام"};
    if(/^\d{1,3}(\.\d{1,3}){3}$/.test(h)||h.indexOf(":")>=0||/^\[/.test(h)||/^\d+$/.test(h.replace(/\./g,"")))return {ok:false,reason:"رابط بعنوان IP مباشر"};
    if(x.port&&x.port!=="443")return {ok:false,reason:"منفذ غير معتاد"};
    if(/(^|\.)xn--/.test(h))return {ok:false,reason:"نطاق بأحرف مموّهة (احتمال انتحال)"};
    if(listed(h,BUILTIN))return {ok:false,reason:"مختصِر روابط أو متتبّع IP — الوجهة مخفية"};
    if(listed(h,extra))return {ok:false,reason:"نطاق حظره المشرف"};
    if(BADEXT.test(x.pathname+x.search))return {ok:false,reason:"ملف تنفيذي/تثبيت قد يكون ضاراً"};
    if(u.length>2000)return {ok:false,reason:"رابط طويل جداً"};
    return {ok:true,host:h.replace(/^www\./,""),url:x.href};
  }
  function urls(text){return (String(text||"").match(/https?:\/\/[^\s<>"'،؛]+/g)||[]).map(function(s){return s.replace(/[).,;:!؟]+$/,"")})}
  /* شريحة رابط آمنة: لا تفتح إلا بعد تأكيد، وبـ noopener */
  function chip(u){
    var c=check(u),a=document.createElement("a");a.className="lk-chip";
    if(!c.ok){a.className+=" bad";a.textContent="⛔ رابط محجوب: "+c.reason;a.removeAttribute("href");return a}
    a.href=c.url;a.target="_blank";a.rel="noopener noreferrer nofollow ugc";a.textContent="🔗 "+c.host+" ↗";a.title=c.url;
    a.addEventListener("click",function(e){
      e.preventDefault();e.stopPropagation();
      if(confirm("ستفتح رابطاً خارجياً خارج kalimat:\n"+c.host+"\n\nلا تُدخل كلمات سر أو مفاتيحك فيه. المتابعة؟"))window.open(c.url,"_blank","noopener,noreferrer");
    });
    return a;
  }
  /* اكتشاف نوع رابط بلا امتداد: صورة؟ فيديو؟ وإلا رابط عادي */
  function probe(u,ms){
    ms=ms||7000;
    return new Promise(function(res){
      var done=false,fin=function(v){if(!done){done=true;res(v)}};
      var im=new Image();im.referrerPolicy="no-referrer";
      im.onload=function(){fin("image")};
      im.onerror=function(){
        var v=document.createElement("video");v.preload="metadata";v.muted=true;
        v.onloadedmetadata=function(){fin(v.videoWidth?"video":"audio");v.removeAttribute("src");v.load()};
        v.onerror=function(){fin("link")};v.src=u;
      };
      im.src=u;setTimeout(function(){fin("link")},ms);
    });
  }
  window.kxLinks={check:check,urls:urls,chip:chip,probe:probe,setBlocked:setBlocked,builtin:BUILTIN};
})();
