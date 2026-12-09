/* offline.js — العمل دون اتصال:
   1) حفظ آخر المنشورات والملفات الشخصية في IndexedDB وعرضها فور الفتح (حتى بلا شبكة)
   2) شريط حالة صريح: لا يوجد اتصال بالإنترنت / تعذّر الوصول إلى المرحّلات
   3) إعادة الاتصال بالمرحّلات فور عودة الشبكة
   الصور تُحفظ في sw.js. الأحداث المحفوظة عامة أصلاً (منشورات عامة)، فلا حاجة لتشفيرها. */
(function(){
  "use strict";
  var DB="kcache",MAXEV=160,MAXPROF=300;
  var dbp=null;
  function db(){
    if(dbp)return dbp;
    dbp=new Promise(function(res,rej){
      try{
        var r=indexedDB.open(DB,1);
        r.onupgradeneeded=function(){var d=r.result;d.createObjectStore("ev",{keyPath:"id"});d.createObjectStore("pf",{keyPath:"pubkey"})};
        r.onsuccess=function(){res(r.result)};r.onerror=function(){rej(r.error)};
      }catch(e){rej(e)}
    });
    dbp.catch(function(){});return dbp;
  }
  function tx(store,mode,fn){
    return db().then(function(d){return new Promise(function(res,rej){
      var t=d.transaction(store,mode),s=t.objectStore(store),out=fn(s);
      t.oncomplete=function(){res(out&&out.result!==undefined?out.result:undefined)};t.onerror=t.onabort=function(){rej(t.error)};
    })});
  }
  var pend=[],ppend=[],tm=0;
  function flush(){
    tm=0;var a=pend;pend=[];var p=ppend;ppend=[];
    if(a.length)tx("ev","readwrite",function(s){a.forEach(function(e){s.put(e)})}).then(prune).catch(function(){});
    if(p.length)tx("pf","readwrite",function(s){p.forEach(function(e){s.put(e)})}).catch(function(){});
  }
  function later(){if(!tm)tm=setTimeout(flush,1500)}
  function prune(){
    return db().then(function(d){
      var t=d.transaction("ev","readwrite"),s=t.objectStore("ev"),all=s.getAll();
      all.onsuccess=function(){
        var l=all.result||[];if(l.length<=MAXEV)return;
        l.sort(function(a,b){return a.created_at-b.created_at});
        l.slice(0,l.length-MAXEV).forEach(function(e){s.delete(e.id)});
      };
    }).catch(function(){});
  }
  window.kxCache={
    put:function(ev){if(ev&&ev.id&&ev.sig){pend.push(ev);later()}},
    putProfile:function(ev){if(ev&&ev.pubkey&&ev.sig){ppend.push(ev);later()}}
  };
  /* عرض المحفوظ فور الإقلاع */
  function restore(){
    Promise.all([
      tx("pf","readonly",function(s){return s.getAll()}),
      tx("ev","readonly",function(s){return s.getAll()})
    ]).then(function(r){
      var pf=r[0]||[],ev=(r[1]||[]).sort(function(a,b){return b.created_at-a.created_at});
      pf.slice(-MAXPROF).forEach(function(e){try{var d=JSON.parse(e.content);if(d&&typeof d==="object"&&!profiles[e.pubkey])profiles[e.pubkey]=d}catch(_){}});
      ev.forEach(function(e){try{addCard(e)}catch(_){}});
      status();
    }).catch(function(){});
  }
  /* ---- شريط الحالة ---- */
  var bar=document.createElement("div");bar.id="netbar";bar.hidden=true;bar.setAttribute("role","status");
  document.body.appendChild(bar);
  function relaysUp(){return typeof socks!=="undefined"&&socks.some(function(w){return w.readyState===1})}
  var t0=Date.now(),upOnce=false;
  function status(){
    var online=navigator.onLine!==false,up=relaysUp();if(up)upOnce=true;
    var hasCards=!!document.querySelector("#feed .card");
    var msg="";
    if(!online)msg="لا يوجد اتصال بالإنترنت"+(hasCards?" — تُعرض آخر المنشورات المحفوظة":"");
    else if(!up&&Date.now()-t0>7000)msg="تعذّر الاتصال بالمرحّلات — جارٍ إعادة المحاولة"+(hasCards?" (تُعرض منشورات محفوظة)":"");
    bar.textContent=msg;bar.hidden=!msg;document.body.classList.toggle("kx-off",!!msg);
    var em=document.getElementById("empty");
    if(em&&!em.dataset.fixed){
      if(!online)em.textContent="لا يوجد اتصال بالإنترنت الآن. اتصل بالشبكة وسيتحدّث المحتوى تلقائياً.";
      else if(!up&&Date.now()-t0>7000)em.textContent="تعذّر الوصول إلى المرحّلات. تحقق من الشبكة أو جرّب لاحقاً.";
      else if(up&&Date.now()-t0>9000)em.textContent="لا توجد منشورات بعد. سجّل الدخول وانشر أول منشور.";
      else em.textContent="kalimat — جارٍ الاتصال بالمرحّلات…";
    }
  }
  function reconnect(){
    try{RELAYS.forEach(function(u){
      if(!socks.some(function(w){return w.url&&w.url.replace(/\/$/,"")===u.replace(/\/$/,"")&&w.readyState<=1}))open1(u)
    })}catch(_){}
    setTimeout(status,1500);
  }
  window.addEventListener("online",function(){retry&&Object.keys(retry).forEach(function(k){retry[k]=0});reconnect();status()});
  window.addEventListener("offline",status);
  document.addEventListener("visibilitychange",function(){if(!document.hidden){if(navigator.onLine!==false&&!relaysUp())reconnect();status()}});
  setInterval(status,2000);
  /* يُحمَّل قبل main.js كي لا يفوته أي حدث؛ نستعيد المحفوظ حالما يصبح التطبيق جاهزاً */
  var tries=0,iv=setInterval(function(){
    var ready=false;try{ready=typeof addCard==="function"&&typeof profiles!=="undefined"}catch(_){}
    if(ready){clearInterval(iv);restore()}else if(++tries>200)clearInterval(iv);
  },50);
  status();
})();
