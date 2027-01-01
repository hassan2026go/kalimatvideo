const NT=window.NostrTools;
let RELAYS=["wss://relay.damus.io","wss://nos.lol","wss://relay.primal.net"];
try{const r=JSON.parse(localStorage.getItem("relays")||"null");if(Array.isArray(r)&&r.length)RELAYS=r.filter(u=>/^wss:\/\//.test(u))}catch{}
/* خوادم Blossom: الأول أساسي والبقية نسخ احتياطية (تُنسخ إليها الملفات وتُستعمل عند فشل الأول) */
let BLOSSOMS=["https://blossom.primal.net"];
try{const b=JSON.parse(localStorage.getItem("blossoms")||"null");if(Array.isArray(b)&&b.length)BLOSSOMS=b.filter(u=>/^https:\/\/[^\s/?#]+$/.test(u))}catch{}
if(!BLOSSOMS.length)BLOSSOMS=["https://blossom.primal.net"];
let lastFallbacks=[];
const TAG="kalimat-app";let curTag=null;
const $=s=>document.querySelector(s);
const el=(t,p={},...k)=>{const e=document.createElement(t);Object.assign(e,p);k.forEach(x=>e.append(x));return e};
const LOGO=document.querySelector("#logo").src;
const now=()=>Math.floor(Date.now()/1000);
const hex=b=>[...b].map(x=>x.toString(16).padStart(2,"0")).join("");
let sk=null,pk=null,muted=!(()=>{try{return localStorage.getItem("snd")=="1"}catch{return false}})(),follows=new Set(),cLoaded=false,c3="",c3t=0,tab="all";
const seen=new Set(),subs={},handlers={},socks=[],profiles={},cnt={};
let oldestFeedTime=0,olderFeedCursor=0,olderFeedBusy=false;

/* تفاعلات المتابعين من تطبيقات نوستر الأخرى: تعليقات وردود وإعجابات فقط، وممّن تتابعهم حصراً (بلا وسم kalimat-app).
   لا تظهر منشورات مستقلة من نوستر، ولا أي تفاعل من غير المتابَعين. */
const fAuth=()=>[...follows].filter(x=>/^[0-9a-f]{64}$/.test(x)).slice(0,300);
const fx=f=>{const a=fAuth();return a.length?[{...f,authors:a}]:[]};
const okA=e=>e.pubkey===pk||follows.has(e.pubkey)||e.tags.some(t=>t[0]==="t"&&t[1]===TAG);
/* ---------- relays ---------- */
const retry={},vok=new Map();
/* التحقق من التوقيع مكلف؛ نخزّن (id→sig) للأحداث التي تحققنا منها، ونكتفي عند التكرار بالتأكد أن المحتوى يطابق id وأن sig هو نفسه */
function goodEvent(e){
  if(!e||typeof e.id!=="string")return false;
  const c=vok.get(e.id);
  if(c&&c===e.sig&&typeof NT.getEventHash==="function"){try{return NT.getEventHash(e)===e.id}catch{return false}}
  if(!NT.verifyEvent(e))return false;
  if(vok.size>4000)vok.delete(vok.keys().next().value);
  vok.set(e.id,e.sig);return true;
}
function open1(u){
  let w;try{w=new WebSocket(u)}catch{return}
  w.onopen=()=>{retry[u]=0;Object.values(subs).forEach(s=>w.send(s))};
  /* لا يُقبل أي حدث من مرحّل قبل التحقق من توقيعه وهويته (يمنع انتحال الكتّاب من مرحّل خبيث) */
  w.onmessage=e=>{try{const m=JSON.parse(e.data);if(m[0]=="AUTH"&&window.kxInterop){kxInterop.auth(w,m[1]);return}if(m[0]=="EVENT"&&handlers[m[1]]&&m[2]&&goodEvent(m[2]))handlers[m[1]](m[2])}catch{}};
  w.onclose=()=>{const i=socks.indexOf(w);if(i>-1)socks.splice(i,1);if(!RELAYS.includes(u)&&!(window.kxInterop&&kxInterop.extra.has(u)))return;const n=retry[u]=(retry[u]||0)+1;setTimeout(()=>open1(u),Math.min(60000,3000*2**Math.min(n,5)))};
  socks.push(w);
}
function sub(id,filters,cb){
  subs[id]=JSON.stringify(["REQ",id,...filters]);handlers[id]=cb;
  socks.forEach(w=>w.readyState==1&&w.send(subs[id]));
}
function publish(ev){const m=JSON.stringify(["EVENT",ev]);socks.forEach(w=>w.readyState==1&&w.send(m));if(window.kxInterop)kxInterop.onPublish(ev)}

/* ---------- identity ---------- */
async function sign(t){
  if(sk)return NT.finalizeEvent(t,sk);
  if(window.nostr)return window.nostr.signEvent(t);
  throw new Error("سجّل الدخول بمفتاح أو بمحفظة أولاً");
}
/* المفتاح لا يُخزَّن هنا؛ التخزين الدائم عبر الخزنة المشفرة (js/vault.js) فقط */
function setKey(s){
  sk=s;pk=NT.getPublicKey(s);
  ui();
}
function logout(){
  if(sk&&!confirm("سيُحذف المفتاح من هذا الجهاز. تأكد أنك نسخت مفتاحك الخاص (nsec) وإلا ستفقد حسابك. المتابعة؟"))return;
  if(window.kxChat)window.kxChat.reset();
  if(ls("pushOn")=="1")disablePush(sk);
  sk=null;pk=null;KVault.clear();KVault.clearDevice();KVault.clearLegacy();KVault.sessionClear();ui();renderLogin()
}
function vDialog(title,...kids){
  const d=el("dialog",{className:"kvd"});
  d.append(el("h2",{textContent:title}),...kids);
  d.addEventListener("close",()=>d.remove());
  document.body.append(d);d.showModal();return d;
}
function askSavePassword(s,note){
  const p1=el("input",{type:"password",placeholder:"كلمة مرور (اختيارية)",autocomplete:"new-password",dir:"ltr"});
  const p2=el("input",{type:"password",placeholder:"أعد كتابة كلمة المرور",autocomplete:"new-password",dir:"ltr"});
  const msg=el("p",{className:"w"});
  const done=d=>{KVault.clearLegacy();KVault.sessionClear();d.close();if($("#dLogin").open)renderLogin()};
  const d=vDialog("البقاء مسجلاً على هذا الجهاز",
    el("p",{textContent:note||"يُحفظ مفتاحك مشفّراً على هذا الجهاز فتبقى مسجلاً حتى تخرج بنفسك. لا تنسَ نسخ مفتاحك الخاص (nsec) احتياطياً."}),
    el("small",{textContent:"للأمان الأعلى: اختر كلمة مرور (8 أحرف فأكثر) وستُطلب عند كل فتح للتطبيق. اتركها فارغة للبقاء مسجلاً دائماً."}),
    p1,p2,
    el("button",{className:"b",textContent:"حفظ",onclick:async e=>{
      const btn=e.currentTarget;
      if(p1.value&&p1.value!==p2.value){msg.textContent="كلمتا المرور غير متطابقتين";return}
      btn.disabled=true;msg.textContent="جارٍ الحفظ…";
      try{
        if(p1.value){await KVault.save(s,pk,p1.value);await KVault.clearDevice()}
        else await KVault.saveDevice(s,pk);
        done(d)
      }catch(err){msg.textContent=err.message||"تعذّر الحفظ";btn.disabled=false}
    }}),
    el("button",{className:"b g",textContent:"هذه الجلسة فقط (لا يُحفظ)",onclick:()=>{KVault.sessionSave(s);KVault.clearLegacy();d.close()}}),
    msg);
}
function askUnlock(){
  const m=KVault.meta();if(!m)return;
  const p=el("input",{type:"password",placeholder:"كلمة المرور",autocomplete:"current-password",dir:"ltr"});
  const msg=el("p",{className:"w"});
  const go=async e=>{
    const btn=e&&e.currentTarget;if(btn)btn.disabled=true;msg.textContent="جارٍ فك التشفير…";
    try{const k=await KVault.unlock(p.value);d.close();setKey(k);if($("#dLogin").open)renderLogin();setTimeout(()=>{if(confirm("هل تريد البقاء مسجلاً دون طلب كلمة المرور في كل مرة؟ (يمكنك إعادة تفعيلها من الإعدادات)"))KVault.saveDevice(k,KVault.meta()&&KVault.meta().pub||pk).then(()=>toast("سيبقى حسابك مفتوحاً على هذا الجهاز")).catch(()=>toast("تعذّر الحفظ"))},400)}
    catch(err){msg.textContent=err.message||"تعذّر الفتح";if(btn)btn.disabled=false}
  };
  p.addEventListener("keydown",e=>{if(e.key==="Enter")go()});
  const d=vDialog("فتح حسابك",
    el("p",{textContent:"الحساب: "+NT.nip19.npubEncode(m.pub).slice(0,20)+"…"}),p,
    el("button",{className:"b",textContent:"فتح",onclick:go}),
    el("button",{className:"b g",textContent:"نسيت كلمة المرور / حذف من الجهاز",onclick:()=>{if(confirm("سيُحذف المفتاح المشفّر من هذا الجهاز. يمكنك الدخول لاحقاً بمفتاحك الخاص (nsec) إن كنت نسخته. المتابعة؟")){KVault.clear();d.close();if($("#dLogin").open)renderLogin()}}}),
    el("button",{className:"b g",textContent:"لاحقاً",onclick:()=>d.close()}),msg);
  setTimeout(()=>p.focus(),50);
}
function ui(){if(pk){loadContacts();wantProfile(pk);startDM();startNotes()}else{follows=new Set()}applyTab();syncSw()}
function loadContacts(){
  cLoaded=false;
  sub("c3",[{kinds:[3],authors:[pk],limit:1}],e=>{if(e.created_at<c3t)return;c3t=e.created_at;c3=e.content;follows=new Set(e.tags.filter(t=>t[0]=="p").map(t=>t[1]));cLoaded=true;applyTab();try{wantCounts()}catch{}});
  setTimeout(()=>{cLoaded=true},5000);
}
function ok(){if(pk)return true;renderLogin();$("#dLogin").showModal();return false}

function renderLogin(){
  const b=$("#loginBody");b.replaceChildren();
  if(pk){
    b.append(el("p",{textContent:"مسجّل الدخول: "+NT.nip19.npubEncode(pk).slice(0,20)+"…"}),
      el("button",{className:"b",textContent:"ملفي الشخصي",onclick:()=>{$("#dLogin").close();openProf(pk)}}),
      el("button",{className:"b g",textContent:"تسجيل الخروج",onclick:logout}));
    return;
  }
  const out=el("div",{id:"out"});
  const inp=el("input",{placeholder:"nsec1… (المفتاح الخاص)",dir:"ltr",type:"password",autocomplete:"off"});
  if(KVault.meta())b.append(el("button",{className:"b",textContent:"فتح الحساب المحفوظ على هذا الجهاز",onclick:askUnlock}));
  b.append(
    el("button",{className:"b",textContent:"الدخول عبر محفظة نوستر",onclick:async()=>{
      if(!window.nostr){out.textContent="لا توجد محفظة في هذا المتصفح. استخدم المفتاح أدناه.";return}
      try{pk=await window.nostr.getPublicKey();sk=null;ui();renderLogin()}catch{out.textContent="تم الرفض"}
    }}),
    el("button",{className:"b g",textContent:"إنشاء مفتاح جديد",onclick:()=>{
      const s=NT.generateSecretKey();setKey(s);KVault.sessionSave(s);
      renderLogin();
      const nsec=NT.nip19.nsecEncode(s);
      $("#loginBody").prepend(el("p",{className:"w",textContent:"احفظ مفتاحك الخاص الآن في مكان آمن، فلا يمكن استرجاعه: "+nsec}),
        el("button",{className:"b g",textContent:"نسخ المفتاح",onclick:e=>{navigator.clipboard.writeText(nsec).then(()=>{e.currentTarget.textContent="تم النسخ ✓"}).catch(()=>{})}}),
        el("button",{className:"b",textContent:"حفظته، تابع لحمايته بكلمة مرور",onclick:()=>askSavePassword(s)}));
    }}),
    inp,
    el("button",{className:"b g",textContent:"الدخول بالمفتاح الخاص",onclick:()=>{
      let d;try{d=NT.nip19.decode(inp.value.trim());if(d.type!="nsec")throw 0}catch{out.textContent="مفتاح غير صالح";return}
      inp.value="";setKey(d.data);renderLogin();askSavePassword(d.data)
    }}),
    el("p",{className:"w",textContent:"تنبيه: لا تُدخل مفتاحك الخاص إلا في نسختك أنت من الموقع. يُحفظ مشفّراً بكلمة مرورك على جهازك فقط ولا يُرسل لأي خادم. والأكثر أماناً استخدام إضافة/محفظة نوستر."}),
    out);
}

/* ---------- feed ---------- */
const obs=new IntersectionObserver(es=>es.forEach(e=>{
  const v=e.target.querySelector("video");if(!v)return;
  if(e.intersectionRatio>=.65){pauseOthers(v);load(v);v.muted=muted;v.play().catch(()=>{})}else v.pause();
}),{threshold:.65});

const obs2=new IntersectionObserver(es=>es.forEach(e=>{
  if(e.isIntersecting)return;
  const v=e.target.querySelector("video");
  if(v&&v.dataset.l)unload(v);
}),{rootMargin:"200% 0px 200% 0px"});
const unobs=c=>{obs.unobserve(c);obs2.unobserve(c)};
function unload(v){
  try{v.pause()}catch{}
  if(v._h){try{v._h.destroy()}catch{}v._h=null}
  v.removeAttribute("src");try{v.load()}catch{}
  delete v.dataset.l;
}
function pauseOthers(v){document.querySelectorAll("#feed video").forEach(x=>{if(x!==v&&!x.paused)x.pause()})}
document.addEventListener("play",e=>{if(e.target&&e.target.tagName==="VIDEO")pauseOthers(e.target)},true);
function load(v){
  if(v.dataset.l)return;v.dataset.l=1;const u=v.dataset.src;
  if(/\.m3u8/i.test(u)&&window.Hls&&Hls.isSupported()){const h=new Hls();v._h=h;h.loadSource(u);h.attachMedia(v)}
  else v.src=u;
}
function media(ev){
  if(window.kxVoice&&kxVoice.audioOf(ev))return [null,"t"];
  for(const t of ev.tags){
    if(t[0]=="imeta"){
      const u=(t.find(x=>x.startsWith("url "))||"").slice(4),m=(t.find(x=>x.startsWith("m "))||"").slice(2);
      if(u)return [u,ev.kind==20||/^image/.test(m)?"i":"v",t.filter(x=>x.startsWith("fallback ")).map(x=>x.slice(9)).filter(x=>/^https:\/\//.test(x))];
    }
    if(t[0]=="url")return [t[1],ev.kind==20?"i":"v"];
  }
  let m=ev.content.match(/https?:\/\/\S+\.(mp4|webm|mov|m3u8)\S*/i);if(m)return [m[0],"v"];
  m=ev.content.match(/https?:\/\/\S+\.(jpe?g|png|gif|webp)\S*/i);if(m)return [m[0],"i"];
  return [null,"t"];
}
function addCard(ev,rp){
  if(ev.kind==6||ev.kind==16){try{const o=JSON.parse(ev.content);if(o&&o.id&&NT.verifyEvent(o)&&!isBlocked(ev.pubkey)&&!(window.kxMod&&kxMod.blockedEvent(o))){addCard(o,ev);if(window.kxCache&&!ev.__cached)window.kxCache.put(ev)}}catch{}return}
  if(isBlocked(ev.pubkey)||(window.kxMod&&kxMod.blockedEvent(ev)))return;
if(seen.has(ev.id))return;
  if(!ev.tags.some(t=>t[0]=="t"&&t[1]==TAG))return;
  if(isDel(ev.id,ev.pubkey))return;
  if(window.kxNI&&kxNI.has(ev.id))return;
  {const ex=ev.tags.find(t=>t[0]=="expiration");if(ex&&Number(ex[1])>0&&Number(ex[1])<=now())return}
  if(curTag&&!ev.tags.some(t=>t[0]=="t"&&t[1]==curTag))return;
  if(ev.kind==1&&(ev.tags.some(t=>t[0]=="e")||!ev.content.trim()))return;
  if(Number.isFinite(ev.created_at)&&ev.created_at>0){if(!oldestFeedTime||ev.created_at<oldestFeedTime)oldestFeedTime=ev.created_at;}
  const [u,ty,mfb]=media(ev);
  if(u&&!/^https:/.test(u))return;
  if(u&&window.kxLinks&&!kxLinks.check(u).ok)return;
  const T=u?ty:"t";
  seen.add(ev.id);
  if(window.kxCache&&!rp)window.kxCache.put(ev);
  const cap=ev.content.replace(/https?:\/\/\S+/g,"").trim();
  let m;
  if(T=="v"){
    m=el("video",{loop:true,playsInline:true,muted:true,preload:"metadata"});m.dataset.src=u;const vfb=(mfb||[]).slice();
    m.addEventListener("error",()=>{const n=vfb.shift();if(n){m.src=n;m.load();return}if(!m.dataset.mediaError){m.dataset.mediaError="1";toast("تعذّر تشغيل الفيديو. قد يكون الرابط غير مباشر أو الصيغة غير مدعومة.")}});
  }else if(T=="i"){const ifb=(mfb||[]).slice();m=el("img",{src:u,loading:"lazy",alt:"",className:"mi"});m.addEventListener("error",()=>{const n=ifb.shift();if(n){m.src=n;return}m.alt="تعذّر تحميل الصورة؛ تحقق من رابط الملف";m.style.objectFit="contain";m.style.background="#071b2c";});}
  else{
    m=el("div",{className:"tx"});
    const box=el("div",{className:"txb"},el("span",{textContent:cap}));
    const va=window.kxVoice&&kxVoice.audioOf(ev);if(va)box.append(kxVoice.player(va.url,va.dur));
    if(window.kxLinks){const L=[...new Set(kxLinks.urls(ev.content))].filter(x=>!(va&&x===va.url)).slice(0,4);if(L.length){const w=el("div",{className:"lks"});let ne=0;L.forEach(x=>{const cd=ne<2&&window.kxEmbeds?kxEmbeds.card(x):null;if(cd)ne++;w.append(cd||kxLinks.chip(x))});box.append(w)}}
    m.append(box);
  }
  const like=el("button",{className:"ib lk",ariaLabel:"إعجاب بالمنشور"},el("span",{className:"ic",textContent:"♡"}),el("small",{className:"lc",textContent:"0"}));
  let lp=0,lt;
  like.onpointerdown=()=>{lp=0;lt=setTimeout(()=>{lp=1;openRx(ev)},480)};
  like.onpointerup=like.onpointerleave=like.onpointercancel=()=>clearTimeout(lt);
  like.onclick=()=>{if(lp){lp=0;return}if(!ok())return;if(myRx(ev.id).size)openRx(ev);else sendRx(ev,"+")};
  like.oncontextmenu=e=>e.preventDefault();
  const com=el("button",{className:"ib comment-action",ariaLabel:"التعليقات والردود",onclick:()=>openCom(ev)},
    el("span",{className:"ic",innerHTML:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 11.5a8 8 0 0 1-8.2 8 9 9 0 0 1-3.7-.8L3 20l1.4-4.3a7.7 7.7 0 0 1-2-5.2 8 8 0 0 1 8.2-8 8 8 0 0 1 9.9 9z"/></svg>'}),el("small",{className:"cc",textContent:"0"}));
  const share=el("button",{className:"ib share-action",ariaLabel:"مشاركة المنشور",onclick:()=>openShare(ev)},
    el("span",{className:"ic",innerHTML:'<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.7 10.7 6.6-4.2M8.7 13.3l6.6 4.2"/></svg>'}),el("small",{textContent:"مشاركة"}));
  const savedPosts=loadSavedPosts();
  const save=el("button",{className:"ib save-action"+(savedPosts.has(ev.id)?" on":""),ariaLabel:savedPosts.has(ev.id)?"إزالة من المحفوظات":"حفظ المنشور"},
    el("span",{className:"ic",innerHTML:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3.5h12a1 1 0 0 1 1 1V21l-7-4-7 4V4.5a1 1 0 0 1 1-1z"/></svg>'}),el("small",{textContent:savedPosts.has(ev.id)?"محفوظ":"حفظ"}));
  save.onclick=()=>toggleSavedPost(ev.id,save);
  const fb=el("button",{className:"fb",textContent:"+",ariaLabel:"متابعة"});
  fb.onclick=()=>follow(ev.pubkey,fb);
  const rl=rp?el("small",{className:"rpl",textContent:"↻ أعاد نشره "+nmOf(rp.pubkey)}):null;if(rl){rl.dataset.rp=rp.pubkey;wantProfile(rp.pubkey)}
  const mb=el("button",{className:"ib mb",textContent:"⋯",ariaLabel:"خيارات المنشور",onclick:()=>postMenu(ev)});mb.style.display="none";
  const card=el("section",{className:"card"},m,
    el("div",{className:"side"},el("div",{className:"avw"},el("img",{className:"av",alt:"",src:LOGO,onclick:()=>openProf(ev.pubkey)}),fb),like,com,share,save,mb),
    el("div",{className:"info"},el("b",{className:"nm",textContent:"@"+NT.nip19.npubEncode(ev.pubkey).slice(5,13),onclick:()=>openProf(ev.pubkey)}),el("small",{className:"dt",textContent:fdate(ev.created_at)}),...(rl?[rl]:[]),capEl(T=="t"?"":(cap||ev.tags.find(t=>t[0]=="title")?.[1]||""))));
  {const cwt=ev.tags.find(t=>t[0]==="content-warning");
   if(cwt){
     const ov=el("div",{className:"cw"},el("b",{textContent:"⚠️ محتوى حساس"}),el("small",{textContent:(cwt[1]&&cwt[1]!=="محتوى حساس")?cwt[1]:"قد لا يناسب بعض المشاهدين"}),el("button",{type:"button",className:"b",textContent:"عرض المحتوى"}));
     const mp=(m&&typeof m.play==="function")?m.play.bind(m):null;if(mp)m.play=()=>Promise.resolve();
     ov.lastChild.onclick=e=>{e.stopPropagation();ov.remove();if(mp)m.play=mp};
     card.append(ov);
   }}
  if(T==="v"){
    const play=el("button",{type:"button",ariaLabel:"تشغيل الفيديو",textContent:"▶"});
    const sound=el("button",{type:"button",ariaLabel:"كتم الصوت",textContent:"🔇"});
    const full=el("button",{type:"button",ariaLabel:"عرض الفيديو بملء الشاشة",title:"ملء الشاشة",textContent:"⛶"});
    play.onclick=()=>{if(m.paused){load(m);m.play().then(()=>{play.textContent="Ⅱ";play.setAttribute("aria-label","إيقاف الفيديو")}).catch(()=>{});}else{m.pause();play.textContent="▶";play.setAttribute("aria-label","تشغيل الفيديو")}};
    sound.onclick=()=>{muted=!muted;document.querySelectorAll("video").forEach(x=>x.muted=muted);sound.textContent=muted?"🔇":"🔊";sound.setAttribute("aria-label",muted?"إلغاء كتم الصوت":"كتم الصوت")};
    full.onclick=async(e)=>{e.preventDefault();e.stopPropagation();load(m);try{if(document.fullscreenElement){await document.exitFullscreen();return}if(card.requestFullscreen){await card.requestFullscreen()}else if(m.requestFullscreen){await m.requestFullscreen()}else{toast("ملء الشاشة غير متاح في هذا المتصفح")}}catch(err){toast("تعذّر فتح ملء الشاشة؛ جرّب تحديث المتصفح")}};
    m.addEventListener("play",()=>{play.textContent="Ⅱ"});m.addEventListener("pause",()=>{play.textContent="▶"});
    card.append(el("div",{className:"vcontrols"},play,sound,full));
  }
  card.dataset.pk=ev.pubkey;card.dataset.t=rp?rp.created_at:ev.created_at;card.dataset.id=ev.id;
  {const h=hidd.get(ev.id);if(h&&h.pk==ev.pubkey&&h.on)card.dataset.hid="1"}
  const f=$("#feed");$("#empty")&&$("#empty").remove();
  let next=null;
  for(let c=f.lastElementChild;c;c=c.previousElementSibling){if(+c.dataset.t<ev.created_at)next=c;else break}
  f.insertBefore(card,next);obs.observe(card);obs2.observe(card);wantProfile(ev.pubkey);applyCard(card);wantCounts();
  try{window.kxOnCard&&kxOnCard(ev,card)}catch{}
}
async function follow(p,b){
  if(!ok())return;
  if(p===pk)return;
  if(follows.has(p)){document.querySelectorAll(".follow-profile").forEach(x=>{if(x.dataset.followPk===p)x.remove()});if(b)b.style.display="none";return}
  if(!cLoaded){if(b){b.textContent="جارٍ تحميل المتابعات…";b.disabled=true}
    for(let i=0;i<24&&!cLoaded;i++)await new Promise(resolve=>setTimeout(resolve,250));
    if(!cLoaded){if(b){b.textContent="متابعة";b.disabled=false}toast("تعذّر تحميل قائمة المتابعة؛ تحقق من الاتصال وحاول مجدداً");return}
  }
  if(follows.has(p)){document.querySelectorAll(".follow-profile").forEach(x=>{if(x.dataset.followPk===p)x.remove()});if(b)b.style.display="none";return}
  follows.add(p);if(b){b.textContent="جارٍ حفظ المتابعة…";b.disabled=true}
  try{const ev=await sign({kind:3,created_at:now(),content:c3,tags:[...[...follows].map(x=>["p",x]),["t",TAG]]});publish(ev);c3t=ev.created_at;document.querySelectorAll(".follow-profile").forEach(x=>{if(x.dataset.followPk===p)x.remove()});if(b)b.style.display="none"}
  catch(e){follows.delete(p);if(b){b.disabled=false;b.textContent="متابعة"}toast("تعذّرت المتابعة؛ حاول مجدداً")}
  applyTab();
}
function applyCard(c){
  const f=follows.has(c.dataset.pk);
  c.style.display=(tab=="fol"&&!f)||(c.dataset.hid&&c.dataset.pk!=pk)?"none":"";
  const b=c.querySelector(".fb");if(b)b.style.display=f||c.dataset.pk==pk?"none":"";
}
function applyTab(){
  document.querySelectorAll(".card").forEach(c=>{
    const f=follows.has(c.dataset.pk);
    c.style.display=(tab=="fol"&&!f)||(c.dataset.hid&&c.dataset.pk!=pk)?"none":"";
    const b=c.querySelector(".fb");if(b)b.style.display=f||c.dataset.pk==pk?"none":"";
    const mb=c.querySelector(".mb");if(mb)mb.style.display="";
  });
}
function openCom(ev){
  const L=$("#cl");L.replaceChildren();$("#dCom").showModal();
  const got=new Set(),add=t=>L.append(el("p",{className:"cm",textContent:t}));
  sub("cm",[{kinds:[1],"#e":[ev.id],"#t":[TAG],limit:50}],e=>{if(!got.has(e.id)){got.add(e.id);add(e.content)}});
  $("#cs").onclick=async()=>{
    if(!ok())return;const c=$("#ci").value.trim();if(!c)return;
    try{const r=await sign({kind:1,created_at:now(),content:c,tags:[["e",ev.id,"","root"],["p",ev.pubkey],["t",TAG]]});publish(r);got.add(r.id);bump(ev.id,"c",r.id);add(c);$("#ci").value=""}catch{}
  };
}

const SAVED_POSTS_KEY="kalimat_saved_posts_v1";
function loadSavedPosts(){
  try{return new Set(JSON.parse(localStorage.getItem(SAVED_POSTS_KEY)||"[]"))}catch{return new Set()}
}
function toggleSavedPost(id,button){
  const s=loadSavedPosts();
  if(s.has(id)){s.delete(id);toast("أزيل المنشور من المحفوظات")}
  else{s.add(id);toast("تم حفظ المنشور")}
  try{localStorage.setItem(SAVED_POSTS_KEY,JSON.stringify([...s]))}catch{}
  if(button){
    const yes=s.has(id);button.classList.toggle("on",yes);
    button.setAttribute("aria-label",yes?"إزالة من المحفوظات":"حفظ المنشور");
    const ic=button.querySelector(".ic"),label=button.querySelector("small");
    if(ic)ic.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3.5h12a1 1 0 0 1 1 1V21l-7-4-7 4V4.5a1 1 0 0 1 1-1z"/></svg>';if(label)label.textContent=yes?"محفوظ":"حفظ";
  }
}

const cset=new Set();let ct;
function paint(id){
  const c=cnt[id]||{l:0,c:0};
  document.querySelectorAll(`[data-id="${id}"]`).forEach(d=>{
    d.querySelector(".lc").textContent=c.l;d.querySelector(".cc").textContent=c.c;
    const m=[...myRx(id)],k=d.querySelector(".lk"),l=m[m.length-1];
    k.classList.toggle("on",m.length>0);k.querySelector(".ic").textContent=m.length?(l=="+"?"♥":l):"♡";
  });
}
function bump(id,k,uid){
  if(uid){if(cset.has(uid))return;cset.add(uid)}
  (cnt[id]=cnt[id]||{l:0,c:0})[k]++;paint(id);
}
function wantCounts(){
  clearTimeout(ct);
  ct=setTimeout(()=>{
    const ids=[...document.querySelectorAll(".card")].map(c=>c.dataset.id).slice(0,150);
    sub("cnt",[{kinds:[7,1],"#e":ids,"#t":[TAG],limit:500},{kinds:[1111],"#E":ids,"#t":[TAG],limit:500},...fx({kinds:[7,1],"#e":ids,limit:500}),...fx({kinds:[1111],"#E":ids,limit:500})],e=>{
      if(!okA(e))return;
      const t=e.tags.find(x=>x[0]==(e.kind==1111?"E":"e"));if(!t)return;
      if(e.kind==7){if(e.content!="-")react(t[1],e.content||"+",e.pubkey)}else bump(t[1],"c",e.id);
    });
  },700);
}
function capEl(t){
  const p=el("p");
  t.split(/(#[\p{L}\p{N}_]+)/u).forEach(x=>{
    if(x[0]=="#")p.append(el("span",{className:"ht",textContent:x,onclick:()=>showTag(x.slice(1).toLowerCase())}));
    else p.append(x);
  });
  return p;
}
function resetFeed(msg){
  document.querySelectorAll(".card").forEach(c=>c.remove());seen.clear();oldestFeedTime=0;olderFeedCursor=0;olderFeedBusy=false;
  const oldEmpty=$("#empty");if(oldEmpty)oldEmpty.remove();
  $("#feed").append(el("div",{id:"empty",textContent:msg}));
}
function loadOlderPosts(){
  if(olderFeedBusy)return;
  const boundary=olderFeedCursor||oldestFeedTime;if(!boundary)return;
  olderFeedBusy=true;
  const until=Math.max(1,boundary-1);olderFeedCursor=until;
  const filter={kinds:[1,6,16,20,21,22],"#t":[TAG],until,limit:100};
  sub("feedOlder",[filter],ev=>{addCard(ev);});
  setTimeout(()=>{olderFeedBusy=false;},3500);
}
// Load older feed items automatically when the user scrolls near the end.
const feedScroller=document.getElementById("feed");
if(feedScroller)feedScroller.addEventListener("scroll",()=>{
  if(feedScroller.scrollHeight-feedScroller.scrollTop-feedScroller.clientHeight<700)loadOlderPosts();
},{passive:true});
function showTag(t){
  curTag=t;resetFeed("جارٍ البحث عن #"+t+"…");
  const b=$("#tagbar");b.hidden=false;
  b.replaceChildren(el("button",{className:"chip",textContent:"#"+t+"  ✕",onclick:clearTag}));
  sub("feed",[{kinds:[1,6,16,20,21,22],"#t":[TAG],limit:120}],addCard);
  $("#dS").close();$("#dP").close();
}
function clearTag(){
  curTag=null;resetFeed("kalimat — جارٍ جلب المنشورات…");$("#tagbar").hidden=true;
  sub("feed",[{kinds:[1,6,16,20,21,22],"#t":[TAG],limit:50}],addCard);
}
function openPeopleList(p,mode){
  const isFollowers=mode==="followers";
  const title=isFollowers?"المتابعون":"يتابع";
  const box=el("div",{className:"people-list"});
  const found=new Set();
  const renderPerson=q=>{
    if(!q||found.has(q)||isBlocked(q))return;
    found.add(q);wantProfile(q);
    const d=profiles[q]||{};
    const avatar=el("img",{className:"people-avatar",alt:"",src:okp(d.picture)?d.picture:LOGO});
    const name=el("span",{className:"people-name",textContent:nmOf(q)});
    const row=el("button",{className:"people-row",type:"button",onclick:()=>openProf(q)},avatar,el("span",{className:"people-meta"},name,el("small",{textContent:"عرض الملف والمنشورات"})),el("span",{className:"people-arrow",textContent:"‹"}));
    box.append(row);
    setTimeout(()=>{const latest=profiles[q]||{};name.textContent=latest.display_name||latest.name||nmOf(q);if(okp(latest.picture))avatar.src=latest.picture},1800);
  };
  page(title,[el("p",{className:"people-help",textContent:isFollowers?"اضغط على أي شخص لفتح صفحته ومشاهدة منشوراته والتفاعل معه.":"هذه الحسابات التي يتابعها هذا المستخدم. اضغط على أي حساب لفتح صفحته."}),box,el("small",{className:"people-status",textContent:"جارٍ تحميل القائمة من الشبكة…"})]);
  const status=pg.querySelector(".people-status");
  const subId="people_"+mode+"_"+Date.now();
  sub(subId,isFollowers?[{kinds:[3],"#p":[p],"#t":[TAG],limit:500}]:[{kinds:[3],authors:[p],"#t":[TAG],limit:10}],e=>{
    if(isFollowers){if(e.tags.some(t=>t[0]==="p"&&t[1]===p))renderPerson(e.pubkey)}
    else if(e.pubkey===p)e.tags.filter(t=>t[0]==="p"&&t[1]&&t[1]!==p).forEach(t=>renderPerson(t[1]));
    if(status)status.textContent=found.size?"عدد الحسابات الظاهرة: "+found.size:"جارٍ انتظار نتائج المرحّلات…";
  });
  setTimeout(()=>{if(status&&status.isConnected)status.textContent=found.size?"عدد الحسابات الظاهرة: "+found.size:"لم تصل نتائج بعد. تحقق من الاتصال بالإنترنت أو جرّب مرة أخرى."},7000);
}
function openProf(p){
  const b=$("#pb");b.replaceChildren();const d=profiles[p]||{};
  const im=el("img",{className:"av",alt:""});im.style.cssText="width:72px;height:72px";
  if(/^(https:|data:image\/)/.test(d.picture||""))im.src=d.picture;
  b.append(im,el("h2",{textContent:d.display_name||d.name||NT.nip19.npubEncode(p).slice(0,16)+"…"}),
    el("p",{className:"cm",textContent:d.about||"لا يوجد وصف بعد"}));
  if(/^https:\/\//.test(d.banner||""))b.prepend(el("img",{className:"pbanner",alt:"",src:d.banner,referrerPolicy:"no-referrer"}));
  if(d.website&&window.kxLinks&&kxLinks.check(d.website).ok)b.append(kxLinks.chip(d.website));
  if(p==pk){
    const n=el("input",{placeholder:"الاسم",value:d.name||""}),a=el("textarea",{rows:2,placeholder:"نبذة عنك",value:d.about||""});
    const web=el("input",{placeholder:"موقعك (https://…) اختياري",value:d.website||""});
    const bpic=el("input",{type:"file",accept:"image/*"});bpic.className="file-picker-accessible";
    const pic=el("input",{type:"file",accept:"image/*"}),st=el("div",{id:"st"});
    pic.className="file-picker-accessible";pic.onchange=()=>{if(pic.files[0])im.src=URL.createObjectURL(pic.files[0])};im.onclick=()=>pic.click();
    b.append(el("button",{className:"b g",textContent:"📷 تغيير الصورة من المعرض",onclick:()=>pic.click()}),pic,el("button",{className:"b g",textContent:"🖼️ تغيير صورة الغلاف",onclick:()=>bpic.click()}),bpic,n,a,web,
      el("button",{className:"b",textContent:"حفظ الملف الشخصي",onclick:async()=>{
        try{
          st.textContent="جارٍ الحفظ…";let u=d.picture;if(pic.files[0]){st.textContent="جارٍ رفع الصورة…";u=await upload(pic.files[0])}
          let bu=d.banner;if(bpic.files[0]){st.textContent="جارٍ رفع الغلاف…";bu=await upload(bpic.files[0])}
          const w=web.value.trim();
          if(w&&!/^https:\/\/[^\s]+$/.test(w))throw new Error("الموقع يجب أن يبدأ بـ https://");
          const nd={...d,name:n.value.trim(),display_name:n.value.trim(),about:a.value.trim(),picture:u,banner:bu,website:w||undefined};
          const ev=await sign({kind:0,created_at:now(),content:JSON.stringify(nd),tags:[]});
          publish(ev);profiles[p]=nd;st.textContent="تم الحفظ";
          document.querySelectorAll(`[data-pk="${p}"] .nm`).forEach(x=>x.textContent="@"+nd.name);
          if(u)document.querySelectorAll(`[data-pk="${p}"] .av`).forEach(x=>x.src=u);
        }catch(e){st.textContent="تعذّر الحفظ: "+(e&&e.message||e)}
      }}),st,el("button",{className:"b g",textContent:"⚙ الإعدادات",onclick:()=>{$("#dP").close();openSet()}}));
  }else b.append(
    ...(follows.has(p)?[]:[el("button",{className:"b follow-profile",textContent:"متابعة",dataset:{followPk:p},onclick:e=>follow(p,e.currentTarget)})]),
    el("button",{className:"b g",textContent:"رسالة خاصة",onclick:()=>{$("#dP").close();openDM(p)}}));
  const stat=el("div",{className:"pstat"}),sp=el("span",{textContent:"المنشورات 0"}),sf=el("span",{textContent:"يتابع …"}),sr=el("span",{textContent:"متابِعون …"});
  stat.append(sp,sf,sr);b.append(stat);
  const g=el("div",{className:"gr"});b.append(g);
  let np=0;
  const tileOf=e=>{
    const [u,ty]=media(e);
    const t=u&&ty=="i"&&/^https:/.test(u)?el("img",{src:u,loading:"lazy",alt:""}):el("div",{textContent:u?"▶":(window.kxVoice&&kxVoice.audioOf(e))?"🎙️":(e.content||"").slice(0,40)});
    t.onclick=()=>{$("#dP").close();showEv(e,null)};return t;
  };
  sub("pp",[{kinds:[1,20,21,22],authors:[p],"#t":[TAG],limit:30}],e=>{
    if(e.kind==1&&e.tags.some(t=>t[0]=="e"))return;
    if(window.kxMod&&kxMod.blockedEvent(e))return;
    np++;sp.textContent="المنشورات "+np+(np>=30?"+":"");g.append(tileOf(e));
  });
  sub("pf1",[{kinds:[3],authors:[p],limit:1}],e=>{sf.textContent="يتابع "+e.tags.filter(t=>t[0]=="p").length});
  {const fol=new Set();sub("pf2",[{kinds:[3],"#p":[p],limit:500}],e=>{fol.add(e.pubkey);sr.textContent="متابِعون ≥ "+fol.size})}
  sub("pn",[{kinds:[10001],authors:[p],limit:1}],e=>{
    const t=e.tags.find(x=>x[0]=="e");if(!t)return;
    fetchEv(t[1],x=>{if(!x||x.pubkey!==p||(window.kxMod&&kxMod.blockedEvent(x)))return;const tl=tileOf(x);tl.title="منشور مثبّت";g.prepend(el("div",{className:"pin"},tl,el("small",{textContent:"📌"})))});
  });
  wantProfile(p);$("#dP").showModal();
}
/* ---------- الرسائل الخاصة والمجموعات: انظر js/chat.js ---------- */
/* dmIn: نقطة دخول الرسائل المفكوكة؛ extras.js يعترضها لإشارات المكالمات ثم يمرّر الباقي */
function dmIn(r){if(window.kxChat)window.kxChat.add(r)}
function startDM(){if(window.kxChat)window.kxChat.start()}
function openDM(p,draft){if(!ok())return;if(window.kxChat)window.kxChat.open(p||null,draft)}

function shrink(file,n=200){
  return new Promise((res,rej)=>{
    const i=new Image();
    i.onload=()=>{const c=document.createElement("canvas");c.width=c.height=n;const x=c.getContext("2d"),m=Math.min(i.width,i.height);
      x.drawImage(i,(i.width-m)/2,(i.height-m)/2,m,m,0,0,n,n);res(c.toDataURL("image/jpeg",.75))};
    i.onerror=()=>rej(new Error("تعذّرت قراءة الصورة"));
    i.src=URL.createObjectURL(file);
  });
}
const ls=(k,v)=>{try{if(v===undefined)return localStorage.getItem(k);localStorage.setItem(k,v)}catch{}};
const need=new Set(),known=new Set();let pt;
function wantProfile(p){
  if(known.has(p))return;known.add(p);need.add(p);clearTimeout(pt);
  pt=setTimeout(()=>{
    sub("p"+Date.now(),[{kinds:[0],authors:[...need]}],e=>{
      try{
        const d=JSON.parse(e.content);profiles[e.pubkey]=d;if(window.kxCache)window.kxCache.putProfile(e);document.querySelectorAll(`[data-rp="${e.pubkey}"]`).forEach(x=>x.textContent="↻ أعاد نشره "+nmOf(e.pubkey));
        document.querySelectorAll(`[data-pk="${e.pubkey}"]`).forEach(c=>{
          const n=d.display_name||d.name;if(n)c.querySelector(".nm").textContent="@"+n;
          if(d.picture&&/^(https:|data:image\/)/.test(d.picture))c.querySelector(".av").src=d.picture;
        });
      }catch{}
    });
    need.clear();
  },400);
}

/* ---------- publish ---------- */
let selectedMediaBytes=null, selectedMediaFile=null, selectedMediaError="", lastUploadMime="", onUploadProgress=null, lastMeta={};
/* بيانات الوسائط التي تحتاجها تطبيقات نوستر لعرض الصور والفيديو بشكل كامل: الأبعاد والمدة */
async function mediaMeta(blob,type){
  const url=URL.createObjectURL(blob);
  try{
    if(/^image\//.test(type)){const bmp=await createImageBitmap(blob);const m={dim:bmp.width+"x"+bmp.height};if(bmp.close)bmp.close();return m}
    if(/^video\//.test(type))return await new Promise(res=>{
      const v=document.createElement("video");v.preload="metadata";v.muted=true;
      const t=setTimeout(()=>res({}),5000);
      v.onloadedmetadata=()=>{clearTimeout(t);res({dim:v.videoWidth&&v.videoHeight?v.videoWidth+"x"+v.videoHeight:undefined,duration:isFinite(v.duration)?Math.round(v.duration*10)/10:undefined})};
      v.onerror=()=>{clearTimeout(t);res({})};
      v.src=url;
    });
  }catch{}finally{URL.revokeObjectURL(url)}
  return {};
}
async function shrinkImage(buf,type){
  const bmp=await createImageBitmap(new Blob([buf],{type}));
  const sc=Math.min(1,1600/Math.max(bmp.width,bmp.height));
  const w=Math.max(1,Math.round(bmp.width*sc)),h=Math.max(1,Math.round(bmp.height*sc));
  const cv=document.createElement("canvas");cv.width=w;cv.height=h;
  const out=type==="image/jpeg"?"image/jpeg":"image/webp";
  cv.getContext("2d").drawImage(bmp,0,0,w,h);if(bmp.close)bmp.close();
  const b=await new Promise(r=>cv.toBlob(r,out,.85));
  if(!b||b.type!==out)return null;
  return {bytes:await b.arrayBuffer(),type:out};
}
async function snapshotSelectedFile(file){
  selectedMediaBytes=null;selectedMediaFile=file;selectedMediaError="";
  if(!file)return;
  try{
    // Read while the Android document-picker grant is fresh, not later on Publish.
    const buffer=await new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(reader.result);
      reader.onerror=()=>reject(reader.error||new Error("تعذرت قراءة الملف من الهاتف"));
      reader.onabort=()=>reject(new Error("أُلغيت قراءة الملف"));
      reader.readAsArrayBuffer(file);
    });
    selectedMediaBytes=buffer;
  }catch(e){selectedMediaError="تعذرت قراءة الملف من الهاتف. أعد اختياره من المعرض وانتظر اكتمال المعاينة ثم اضغط نشر.";}
}
async function upload(file,opts){
  const raw=!!(opts&&opts.raw);   /* raw: بايتات مشفّرة جاهزة (ملفات الرسائل الخاصة) بلا فحص نوع ولا تصغير */
  if(!file)throw new Error("لم يتم اختيار ملف");
  if(raw){selectedMediaBytes=new Uint8Array(await file.arrayBuffer());selectedMediaFile=file}
  else if(selectedMediaFile!==file||!selectedMediaBytes)await snapshotSelectedFile(file);
  if(!selectedMediaBytes)throw new Error(selectedMediaError||"تعذرت قراءة الملف؛ أعد اختياره من المعرض ثم انتظر المعاينة");
  const ext=(file.name.split(".").pop()||"").toLowerCase();
  const guessedType=file.type||({jpg:"image/jpeg",jpeg:"image/jpeg",png:"image/png",gif:"image/gif",webp:"image/webp",avif:"image/avif",bmp:"image/bmp",mp4:"video/mp4",m4v:"video/mp4",mov:"video/quicktime",webm:"video/webm",ogv:"video/ogg",m3u8:"application/x-mpegURL"}[ext]||"");
  if(!raw&&!/^image\//.test(guessedType)&&!/^video\//.test(guessedType)&&!/^audio\//.test(guessedType)&&guessedType!="application/x-mpegURL")throw new Error("تعذّر تحديد نوع الملف؛ اختر صورة أو فيديو بصيغة معروفة");
  if(file.size>200*1024*1024)throw new Error("حجم الملف أكبر من 200 ميغابايت");
  if(!crypto.subtle)throw new Error("المتصفح لا يدعم التحقق الآمن المطلوب لرفع الملفات؛ افتح المنصة في Chrome");
  let bytes=selectedMediaBytes,outType=raw?"application/octet-stream":guessedType;
  /* تصغير الصور الكبيرة قبل الرفع: يوفر بيانات الرافع والمشاهدين (حتى 1600px، جودة 85%) */
  if(!raw&&/^image\/(jpeg|png)$/.test(guessedType)&&bytes.byteLength>500*1024){
    try{const r=await shrinkImage(bytes,guessedType);if(r&&r.bytes.byteLength<bytes.byteLength*0.9){bytes=r.bytes;outType=r.type}}catch{}
  }
  lastUploadMime=outType;
  const blob=new Blob([bytes],{type:outType});
  const h=hex(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)));
  lastMeta={x:h,size:bytes.byteLength,...await mediaMeta(blob,outType)};
  const auth=await sign({kind:24242,created_at:now(),content:"Upload file to Blossom",tags:[["t","upload"],["x",h],["expiration",String(now()+600)]]});
  const token=btoa(unescape(encodeURIComponent(JSON.stringify(auth))));
  const putTo=srv=>new Promise((resolve,reject)=>{
    const x=new XMLHttpRequest();x.open("PUT",srv+"/upload");
    x.setRequestHeader("Authorization","Nostr "+token);x.setRequestHeader("Content-Type",outType);
    x.upload.onprogress=e=>{if(e.lengthComputable&&onUploadProgress)onUploadProgress(Math.round(e.loaded/e.total*100),srv)};
    x.onerror=()=>reject(new Error("تعذّر الاتصال بخادم الوسائط "+srv));
    x.onabort=()=>reject(new Error("أُلغي الرفع"));
    x.onload=()=>{
      if(x.status<200||x.status>=300)return reject(new Error("رفض الخادم الملف ("+x.status+"). "+String(x.responseText||"").slice(0,180)));
      let data;try{data=JSON.parse(x.responseText)}catch{return reject(new Error("خادم الرفع لم يُرجع رابط الملف"))}
      const u=data.url||data.sha256&&(`${srv}/${data.sha256}`);
      if(!u||!/^https:\/\//i.test(u))return reject(new Error("خادم الرفع لم يُرجع رابط HTTPS صالحاً"));
      resolve(u);
    };
    x.send(blob);
  });
  let url=null,primary=null,lastErr=null;
  for(const srv of BLOSSOMS){
    try{url=await putTo(srv);primary=srv;break}catch(e){lastErr=e}
  }
  if(!url)throw new Error((lastErr&&lastErr.message)||"فشل رفع الملف إلى كل الخوادم");
  /* نسخ احتياطي (BUD-04) إلى بقية الخوادم في الخلفية دون انتظار */
  const ext2=(url.match(/\.[a-z0-9]{2,5}$/i)||[""])[0];
  const others=BLOSSOMS.filter(x=>x!==primary);
  lastFallbacks=others.map(x=>`${x}/${h}${ext2}`);
  others.forEach(srv=>{
    fetch(srv+"/mirror",{method:"PUT",headers:{Authorization:"Nostr "+token,"Content-Type":"application/json"},body:JSON.stringify({url})}).catch(()=>{});
  });
  return url;
}
const mime=u=>{const e=(u.split("?")[0].match(/\.(\w+)$/)||[])[1]||"";
  return /^(jpe?g|png|gif|webp|avif|bmp)$/i.test(e)?"image/"+(e.toLowerCase()=="jpg"?"jpeg":e.toLowerCase()):/webm/i.test(e)?"video/webm":/ogv/i.test(e)?"video/ogg":/mov/i.test(e)?"video/quicktime":/m3u8/i.test(e)?"application/x-mpegURL":"video/mp4"};
function previewFile(input,box){
  const f=input.files&&input.files[0];box.replaceChildren();box.hidden=!f;if(!f)return;
  const kind=(f.type||mime(f.name)).toLowerCase();
  const url=URL.createObjectURL(f);let node;
  if(kind.startsWith("image/"))node=el("img",{src:url,alt:"معاينة الصورة"});
  else if(kind.startsWith("video/")||kind==="application/x-mpegurl"){node=el("video",{src:url,controls:true,playsInline:true,preload:"metadata"});}
  else {box.hidden=true;toast("صيغة الملف غير مدعومة. اختر صورة أو فيديو من المعرض.");input.value="";return}
  box.append(node,el("p",{textContent:f.name+" · "+(f.size/1024/1024).toFixed(1)+" MB"}));
}
$("#f").addEventListener("change",async()=>{
  const input=$("#f"),f=input.files&&input.files[0];
  previewFile(input,$("#postPreview"));
  selectedMediaBytes=null;selectedMediaFile=null;selectedMediaError="";
  if(!f)return;
  $("#st").textContent="جارٍ تجهيز الملف من الهاتف…";
  await snapshotSelectedFile(f);
  $("#st").textContent=selectedMediaBytes?"تم تجهيز الملف. يمكنك نشره الآن.":selectedMediaError;
});
$("#u").addEventListener("input",()=>{if($("#f").files.length){$("#f").value="";$("#postPreview").replaceChildren();$("#postPreview").hidden=true}});
/* ---------- رسائل صوتية ---------- */
let voiceDraft=null;
async function uploadVoice(r){
  const f=new File([r.blob],"voice."+r.ext,{type:r.mime});
  await snapshotSelectedFile(f);
  const url=await upload(f);
  const imeta=["imeta","url "+url,"m "+r.mime,...(lastMeta.x?["x "+lastMeta.x,"size "+lastMeta.size]:[]),"duration "+Math.round(r.duration),...lastFallbacks.map(x=>"fallback "+x)];
  selectedMediaBytes=null;selectedMediaFile=null;
  return {url,imeta};
}
function setVoiceDraft(r){
  voiceDraft=r;const box=$("#voiceBox");box.replaceChildren();box.hidden=!r;
  if(!r)return;
  const a=el("audio",{controls:true,preload:"metadata"});a.src=URL.createObjectURL(r.blob);
  box.append(el("span",{textContent:"🎙️ "+kxVoice.fmt(r.duration)}),a,el("button",{type:"button",textContent:"✕",ariaLabel:"حذف التسجيل",onclick:()=>setVoiceDraft(null)}));
  $("#f").value="";$("#postPreview").replaceChildren();$("#postPreview").hidden=true;$("#u").value="";
}
$("#dPost").addEventListener("close",()=>{$("#cw").checked=false});
$("#vrec").onclick=async()=>{
  const r=await kxVoice.record({max:300,title:"تسجيل صوتي",sendLabel:"استخدام التسجيل"});
  if(r)setVoiceDraft(r);
};
$("#go").onclick=async()=>{
  const st=$("#st");
  try{
    if(voiceDraft){
      const r=voiceDraft,c0=$("#c").value.trim();
      st.textContent="جارٍ رفع التسجيل الصوتي…";onUploadProgress=p=>{st.textContent="جارٍ رفع التسجيل… "+p+"%"};
      let up;try{up=await uploadVoice(r)}finally{onUploadProgress=null}
      if(window.kxLinks){const bad=kxLinks.urls(c0).map(x=>({x,r:kxLinks.check(x)})).find(o=>!o.r.ok);if(bad){st.textContent="يحوي نصك رابطاً مرفوضاً: "+bad.r.reason;return}}
      const hs0=[...new Set(["kalimat",...(c0.match(/#[\p{L}\p{N}_]+/gu)||[]).map(x=>x.slice(1).toLowerCase())])].filter(h=>h!==TAG);
      const HA0=(window.KALIMAT_CONFIG||{}).HANDLER_ADDR;
      const ev0=await sign({kind:1,created_at:now(),content:(c0?c0+"\n":"")+up.url,tags:[["t",TAG],["client","kalimat",...(HA0?[HA0,...(RELAYS[0]?[RELAYS[0]]:[])]:[])],["alt","رسالة صوتية"],up.imeta,...($("#cw").checked?[["content-warning","محتوى حساس"]]:[]),...(window.kxPostTags?(()=>{try{return kxPostTags()}catch{return[]}})():[]),...tagsForMentions(c0),...hs0.map(h=>["t",h])]});
      publish(ev0);addCard(ev0);setVoiceDraft(null);
      st.textContent="تم نشر الرسالة الصوتية";$("#dPost").close();$("#c").value="";
      return;
    }
    let u=$("#u").value.trim();const f=$("#f").files&&$("#f").files[0],c=$("#c").value.trim();
    if(f){st.textContent="جارٍ تجهيز الملف…";onUploadProgress=p=>{st.textContent="جارٍ رفع الملف… "+p+"%"};try{u=await upload(f)}finally{onUploadProgress=null}}
    if(!u&&!c){st.textContent="اكتب نصاً أو أرفق صورة أو فيديو";return}
    let linkOnly=false;
    if(u){
      if(!/^https:\/\//i.test(u)){st.textContent="الرابط يجب أن يبدأ بـ https";return}
      const ck=window.kxLinks?kxLinks.check(u):{ok:true};
      if(!ck.ok){st.textContent="تعذّر قبول الرابط: "+ck.reason;return}
      if(!f&&!/\.(jpe?g|png|gif|webp|avif|bmp|mp4|m4v|mov|webm|ogv|m3u8)(?:[?#]|$)/i.test(u)){
        st.textContent="جارٍ فحص الرابط…";
        const kind=(window.kxEmbeds&&kxEmbeds.match(u))?"link":window.kxLinks?await kxLinks.probe(u):"link";
        if(kind==="link"||kind==="audio")linkOnly=true;else window.__probeMime=kind==="image"?"image/jpeg":"video/mp4";
      }
    }
    let c2=c;
    if(linkOnly){c2=(c?c+"\n":"")+u;u=""}
    if(window.kxLinks){const bad=kxLinks.urls(c2).map(x=>({x,r:kxLinks.check(x)})).find(o=>!o.r.ok);if(bad){st.textContent="يحوي نصك رابطاً مرفوضاً: "+bad.r.reason;return}}
    const hs=[...new Set(["kalimat",...(c.match(/#[\p{L}\p{N}_]+/gu)||[]).map(x=>x.slice(1).toLowerCase())])].filter(h=>h!==TAG);
    const HA=(window.KALIMAT_CONFIG||{}).HANDLER_ADDR;
    const tags=[["t",TAG],["client","kalimat",...(HA?[HA,...(RELAYS[0]?[RELAYS[0]]:[])]:[])],...tagsForMentions(c),...hs.map(h=>["t",h])];
      if($("#cw")&&$("#cw").checked)tags.push(["content-warning","محتوى حساس"]);
      if(window.kxPostTags)try{tags.push(...kxPostTags())}catch{}
    let t={kind:1,created_at:now(),content:c2,tags};
    if(u){const M=f?lastMeta:{};const m=f?(lastUploadMime||((f.type&&f.type!="application/octet-stream")?f.type:mime(f.name))):(window.__probeMime||mime(u));window.__probeMime=null;t={kind:/^image/.test(m)?20:22,created_at:now(),content:c,tags:[["title",c.slice(0,60)],["imeta","url "+u,"m "+m,...(M.x?["x "+M.x,"size "+M.size]:[]),...(M.dim?["dim "+M.dim]:[]),...(f?lastFallbacks.map(x=>"fallback "+x):[])],["alt",c||"media"],...(M.duration?[["duration",String(Math.round(M.duration))]]:[]),["published_at",String(now())],...tags]}}
    const ev=await sign(t);publish(ev);addCard(ev);
    st.textContent="تم إرسال المنشور إلى المرحّلات؛ قد يستغرق ظهوره لحظات";$("#dPost").close();$("#f").value="";selectedMediaBytes=null;selectedMediaFile=null;selectedMediaError="";$("#u").value="";$("#c").value="";$("#postPreview").replaceChildren();$("#postPreview").hidden=true;
  }catch(e){st.textContent="تعذّر النشر: "+(e&&e.message||e)}
};

/* ---------- wiring ---------- */
$("#nHome").onclick=()=>{closePage();if(!$("#tagbar").hidden)clearTag();$("#feed").scrollTo({top:0,behavior:"smooth"})};
$("#nPost").onclick=()=>{if(ok()){$("#st").textContent="";$("#dPost").showModal()}};
$("#nMe").onclick=()=>{if(pk)openProf(pk);else{renderLogin();$("#dLogin").showModal()}};
$("#xLogin").onclick=()=>$("#dLogin").close();
$("#xPost").onclick=()=>$("#dPost").close();

$("#fbx").onclick=()=>$("#dFb").close();$("#dFb").addEventListener("click",e=>{if(e.target===$("#dFb"))$("#dFb").close()});$("#fbRx").onclick=()=>{if(window.__fbEv)openRx(window.__fbEv)};
document.querySelectorAll(".t").forEach(b=>b.onclick=()=>{
  if(b.dataset.t=="fol"&&!ok())return;
  tab=b.dataset.t;document.querySelectorAll(".t").forEach(x=>x.classList.toggle("on",x==b));
  applyTab();$("#feed").scrollTo({top:0});
});
/* ---------- pages ---------- */
const pg=$("#pg"),notes=[];
const ago=t=>{const d=now()-t;return d<60?"الآن":d<3600?"منذ "+Math.floor(d/60)+" د":d<86400?"منذ "+Math.floor(d/3600)+" س":"منذ "+Math.floor(d/86400)+" يوم"};
const nmOf=q=>{const d=profiles[q]||{};return d.display_name||d.name||NT.nip19.npubEncode(q).slice(0,12)+"…"};
const okp=x=>/^(https:|data:image\/)/.test(x||"");
function setNav(id){document.querySelectorAll("nav button").forEach(b=>b.classList.toggle("on",b.id==id))}
function page(title,nodes){
  pg.className = title==="الإشعارات" ? "pg feather-notif" : ((title==="حسابي"||title==="الملف الشخصي") ? "pg feather-profile" : "pg");
  pg.replaceChildren(el("div",{className:"ph"},el("button",{className:"bk",textContent:"›",ariaLabel:"رجوع",onclick:closePage}),el("h2",{textContent:title})),...nodes);
  document.querySelectorAll("#feed video").forEach(v=>v.pause());
  pg.hidden=false;pg.scrollTop=0;
}
function closePage(){pg.hidden=true;pg.replaceChildren();setNav("nHome");document.querySelectorAll(".card").forEach(c=>{unobs(c);obs.observe(c);obs2.observe(c)})}
const sc=id=>{const x=cnt[id]||{l:0,c:0};return x.l+x.c};
const tobs=new IntersectionObserver(es=>es.forEach(e=>{
  if(!e.isIntersecting)return;const v=e.target;tobs.unobserve(v);v.src=v.dataset.src+"#t=0.1"}),{rootMargin:"300px"});
function lazyThumb(u){const v=el("video",{muted:true,preload:"metadata",playsInline:true});v.dataset.src=u;tobs.observe(v);return v}
const CATS=[["تلاوات","تلاوة"],["قرآن","قرآن"],["أناشيد","أناشيد"],["شعر","شعر"],["خواطر","خواطر"],["حكم","حكم"],["تعليم","تعليم"],["فكاهة","فكاهة"],["طبيعة","طبيعة"],["طبخ","طبخ"],["رياضة","رياضة"],["سفر","سفر"]];
function openExplore(){
  setNav("nExplore");let mode="new";
  const si=el("input",{className:"si",placeholder:"ابحث: كلمة، #وسم، اسم شخص، أو npub…",enterKeyHint:"search"});
  const res=el("div",{className:"xres"}),chips=el("div",{className:"xchips"}),trend=el("div",{className:"xchips"});
  const chip=(label,tag)=>el("button",{className:"chip",textContent:label,onclick:()=>{closePage();showTag(tag)}});
  CATS.forEach(([l,t])=>chips.append(chip(l,t)));
  /* وسوم رائجة: عدد الكتّاب المختلفين الذين استعملوا الوسم في آخر 7 أيام */
  const tc=new Map();let tt=0;
  const drawTrend=()=>{trend.replaceChildren();const top=[...tc.entries()].sort((a,b)=>b[1].a.size-a[1].a.size).slice(0,14);
    if(!top.length)trend.append(el("small",{className:"mt",textContent:"لا وسوم رائجة بعد"}));
    top.forEach(([h,m])=>trend.append(chip("#"+h+" · "+m.a.size,h)))};
  sub("trend",[{kinds:[1,20,21,22],"#t":[TAG],since:now()-7*86400,limit:300}],e=>{
    if(isBlocked(e.pubkey)||(window.kxMod&&kxMod.blockedEvent(e)))return;
    if(e.kind==1&&e.tags.some(t=>t[0]=="e"))return;
    e.tags.forEach(t=>{
      if(t[0]!="t")return;const h=String(t[1]||"").toLowerCase();
      if(!h||h==TAG||h=="kalimat"||h.length>30)return;
      let m=tc.get(h);if(!m){m={a:new Set()};tc.set(h,m)}m.a.add(e.pubkey);
    });
    clearTimeout(tt);tt=setTimeout(drawTrend,500);
  });
  setTimeout(()=>{if(!tc.size)drawTrend()},3000);
  /* البحث: نص (مرحّلات NIP-50 + المحمَّل محلياً، مع تصفية عندنا) وأشخاص */
  const tile=e=>{
    const [u,ty]=media(e);
    const th=u&&ty=="i"&&/^https:/.test(u)?el("img",{src:u,loading:"lazy",alt:""}):el("div",{className:"tt",textContent:(e.content||"").replace(/https?:\/\/\S+/g,"").trim().slice(0,90)||(u?"🎬 فيديو":"🎙️ صوت")});
    return el("div",{className:"tile",onclick:()=>showEv(e,null)},th,el("b",{textContent:nmOf(e.pubkey)}));
  };
  const runSearch=q=>{
    const ql=q.toLowerCase(),posts=new Map(),people=new Map();let dt=0;
    const draw=()=>{
      res.replaceChildren();
      res.append(el("h3",{className:"mt",textContent:"أشخاص"}));
      if(!people.size)res.append(el("small",{className:"mt",textContent:"لا نتائج"}));
      [...people.values()].slice(0,8).forEach(([pkx,d])=>{
        const im=el("img",{className:"av",alt:""});im.style.cssText="width:34px;height:34px";if(/^https:/.test(d.picture||""))im.src=d.picture;
        res.append(el("button",{className:"b g",onclick:()=>openProf(pkx)},im,el("span",{textContent:" "+(d.display_name||d.name)})));
      });
      res.append(el("h3",{className:"mt",textContent:"منشورات"}));
      const g2=el("div",{className:"eg"});
      if(!posts.size)res.append(el("small",{className:"mt",textContent:"لا نتائج"}));
      [...posts.values()].sort((a,b)=>b.created_at-a.created_at).slice(0,30).forEach(e=>g2.append(tile(e)));
      res.append(g2);
    };
    const hit=e=>((e.content||"")+" "+((e.tags.find(t=>t[0]=="title")||[])[1]||"")).toLowerCase().includes(ql);
    const take=e=>{if(isBlocked(e.pubkey)||(window.kxMod&&kxMod.blockedEvent(e))||(e.kind==1&&e.tags.some(t=>t[0]=="e"))||!hit(e)||posts.has(e.id))return;posts.set(e.id,e);wantProfile(e.pubkey);clearTimeout(dt);dt=setTimeout(draw,300)};
    sub("xs",[{kinds:[1,20,21,22],"#t":[TAG],search:q,limit:40},{kinds:[1,20,21,22],"#t":[TAG],limit:200}],take);
    sub("xp",[{kinds:[0],search:q,limit:20}],e=>{
      try{const d=JSON.parse(e.content),n=((d.display_name||d.name)||"").toLowerCase();
        if(n.includes(ql)&&!isBlocked(e.pubkey)&&!people.has(e.pubkey)){people.set(e.pubkey,[e.pubkey,d]);clearTimeout(dt);dt=setTimeout(draw,300)}}catch{}
    });
    draw();
  };
  si.onkeydown=e=>{
    if(e.key!="Enter")return;const v=si.value.trim();if(!v)return;
    if(/^(npub1|nprofile1)/.test(v)){try{const d=NT.nip19.decode(v);openProf(d.type=="npub"?d.data:d.data.pubkey)}catch{}}
    else if(/^#/.test(v)){closePage();showTag(v.replace(/^#/,"").toLowerCase())}
    else runSearch(v);
  };
  const g=el("div",{className:"eg"}),tabs=el("div",{className:"xt"});
  const fill=()=>{
    g.replaceChildren();
    const cs=[...document.querySelectorAll(".card")].filter(c=>!(c.dataset.hid&&c.dataset.pk!=pk)).sort((a,b)=>mode=="top"?sc(b.dataset.id)-sc(a.dataset.id):mode=="old"?a.dataset.t-b.dataset.t:b.dataset.t-a.dataset.t);
    if(!cs.length)g.append(el("p",{className:"mt",textContent:"لا منشورات بعد. كن أول من ينشر في kalimat!"}));
    cs.forEach(c=>{
      const m=c.querySelector("video,img.mi"),x=cnt[c.dataset.id]||{l:0,c:0},v=m&&m.tagName=="VIDEO";
      const th=v?lazyThumb(m.dataset.src):m?el("img",{src:m.src,loading:"lazy",alt:""}):el("div",{className:"tt",textContent:c.querySelector(".tx").textContent.slice(0,90)});
      g.append(el("div",{className:"tile",onclick:()=>{closePage();c.scrollIntoView()}},th,el("span",{className:"bd",textContent:v?"فيديو":m?"صورة":"نص"}),el("b",{textContent:"♥ "+x.l+"   ✎ "+x.c})));
    });
  };
  [["new","الأحدث"],["top","الأكثر تفاعلاً"],["old","منشورات أقدم"]].forEach(([k,t])=>tabs.append(el("button",{className:k==mode?"on":"",textContent:t,onclick:e=>{mode=k;[...tabs.children].forEach(y=>y.classList.toggle("on",y==e.target));fill()}})));
  page("استكشاف",[si,res,el("h3",{className:"mt",textContent:"الأقسام"}),chips,el("h3",{className:"mt",textContent:"وسوم رائجة هذا الأسبوع"}),trend,tabs,g]);fill();
}
const READ_NOTES_KEY="kalimat_read_notifications_v1";
function readNotesSet(){try{return new Set(JSON.parse(localStorage.getItem(READ_NOTES_KEY)||"[]"))}catch{return new Set()}}
function saveReadNotes(set){try{localStorage.setItem(READ_NOTES_KEY,JSON.stringify([...set].slice(-500)))}catch{}}
function updateNoteDot(){
  const read=readNotesSet();
  const hasUnread=notes.some(n=>!read.has(n.id));
  const dot=$("#dot");if(dot)dot.hidden=!hasUnread;
}
function markAllNotesRead(){
  const read=readNotesSet();notes.forEach(n=>read.add(n.id));saveReadNotes(read);
  document.querySelectorAll(".nl .nt").forEach(n=>{n.classList.remove("unread");n.classList.add("read")});
  updateNoteDot();toast("تم تحديد الإشعارات كمقروءة");
}
/* ---------- إشعارات الجهاز ---------- */
const NOTE_BOOT=now();
function swReady(){return "serviceWorker" in navigator?navigator.serviceWorker.ready.catch(()=>null):Promise.resolve(null)}
function syncSw(){
  swReady().then(r=>{if(r&&r.active)r.active.postMessage({type:"kx-cfg",pk:pk||null,relays:RELAYS.slice(0,3),since:now()})});
}
function devNotify(e){
  if(!document.hidden||!("Notification" in window)||Notification.permission!=="granted"||e.created_at<NOTE_BOOT-5)return;
  const body=e.kind==7?"تفاعل مع منشورك":e.kind==3?"بدأ بمتابعتك":e.kind==6||e.kind==16?"أعاد نشر منشورك":"علّق على منشورك";
  swReady().then(r=>r&&r.showNotification("kalimat",{body:nmOf(e.pubkey)+" "+body,icon:"icon-192.png",badge:"icon-192.png",tag:"kx-live",renotify:true,lang:"ar",dir:"rtl",data:{url:"./"}}));
}
async function enableDeviceNotes(){
  if(!("Notification" in window))return "هذا المتصفح لا يدعم الإشعارات";
  const perm=Notification.permission==="granted"?"granted":await Notification.requestPermission();
  if(perm!=="granted")return "لم يُمنح إذن الإشعارات";
  const r=await swReady();
  if(!r)return "تعذّر تفعيل خدمة الخلفية";
  syncSw();
  let periodic=false;
  try{if("periodicSync" in r){await r.periodicSync.register("kx-notes",{minInterval:3*3600*1000});periodic=true}}catch{}
  ls("devNotes","1");
  return periodic?"تم التفعيل ✓ (فحص دوري في الخلفية، التوقيت يقرره النظام)":"تم التفعيل ✓ — الإشعارات تصل أثناء عمل التطبيق في الخلفية فقط (متصفحك لا يدعم الفحص الدوري)";
}
/* ---------- إشعارات فورية (Web Push عبر بوابة Cloudflare) ---------- */
function pushUrl(){return((window.KALIMAT_CONFIG||{}).PUSH_URL||"").replace(/\/+$/,"")}
function b64uToU8(b){b=b.replace(/-/g,"+").replace(/_/g,"/");const r=atob(b+"=".repeat((4-b.length%4)%4));return Uint8Array.from(r,c=>c.charCodeAt(0))}
async function pushAuth(endpoint,what,key){
  const t={kind:22242,created_at:now(),tags:[["relay","kalimat-push"],["u",endpoint]],content:what};
  return key?NT.finalizeEvent(t,key):sign(t);
}
async function enablePush(){
  const U=pushUrl();
  if(!U)return "الإشعارات الفورية غير مُعدّة بعد";
  if(!pk)return "سجّل الدخول أولاً";
  if(!("PushManager" in window))return "متصفحك لا يدعم الإشعارات الفورية";
  const perm=Notification.permission==="granted"?"granted":await Notification.requestPermission();
  if(perm!=="granted")return "لم يُمنح إذن الإشعارات";
  const r=await swReady();if(!r)return "تعذّر تفعيل خدمة الخلفية";
  try{
    const v=await(await fetch(U+"/vapid")).json();
    const key=b64uToU8(v.key);
    let sub=await r.pushManager.getSubscription();
    if(sub){
      const cur=sub.options&&sub.options.applicationServerKey?new Uint8Array(sub.options.applicationServerKey):null;
      if(cur&&(cur.length!=key.length||cur.some((x,i)=>x!=key[i]))){await sub.unsubscribe();sub=null}
    }
    if(!sub)sub=await r.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
    const j=sub.toJSON();
    const ev=await pushAuth(j.endpoint,"subscribe");
    const res=await fetch(U+"/subscribe",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({subscription:j,event:ev})});
    if(!res.ok)return "رفضت البوابة الاشتراك ("+res.status+")";
    ls("pushOn","1");
    return "تم التفعيل ✓ — ستصلك الإشعارات والتطبيق مغلق";
  }catch(e){return "تعذّر التفعيل: "+(e&&e.message||e)}
}
async function disablePush(key){
  const U=pushUrl();ls("pushOn","0");
  try{
    const r=await swReady();const sub=r&&await r.pushManager.getSubscription();
    if(sub){
      if(U&&(key||sk||window.nostr)){try{const ev=await pushAuth(sub.endpoint,"unsubscribe",key);await fetch(U+"/unsubscribe",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({endpoint:sub.endpoint,event:ev})})}catch{}}
      await sub.unsubscribe();
    }
  }catch{}
}
function startNotes(){
  if(!pk)return;
  sub("mr",[{kinds:[6,16],authors:[pk],"#t":[TAG],limit:200}],e=>{const t=e.tags.find(x=>x[0]=="e");if(t)myRep.add(t[1])});
  sub("nt",[
    {kinds:[7,1,1111,6,16,20,21,22],"#p":[pk],"#t":[TAG],since:now()-14*86400,limit:300},
    ...fx({kinds:[7,1,1111,20,21,22],"#p":[pk],since:now()-14*86400,limit:300}),
    {kinds:[3],"#p":[pk],since:now()-14*86400,limit:100}
  ],e=>{
    if(e.pubkey==pk||isBlocked(e.pubkey)||delNotesSet().has(e.id)||notes.some(n=>n.id==e.id))return;
    if(e.kind!=3&&!okA(e))return;
    if(e.kind==1&&!e.tags.some(t=>t[0]==="e"))return;
    notes.push(e);wantProfile(e.pubkey);updateNoteDot();devNotify(e);
    if($(".nl"))renderNotes();
  });
  updateNoteDot();
}
/*NT-BEGIN*/
/* فتح الهدف الصحيح من الإشعار: المنشور المُعجَب به أو المُعاد نشره، أو التعليق/الرد نفسه (لا ملف المُرسِل) */
function fetchEv(id,cb){
  let done=false;const fin=x=>{if(done)return;done=true;cb(x)};
  sub("nx",[{ids:[id]}],x=>{if(x&&x.id===id)fin(x)});
  setTimeout(()=>fin(null),5000);
}
function showEv(ev,focusId){
  closePage();addCard(ev);
  setTimeout(()=>{const c=document.querySelector(`.card[data-id="${ev.id}"]`);c&&c.scrollIntoView()},300);
  if(focusId)openCom(ev,focusId);
}
function showThread(rootId,focusId,src){
  closePage();
  fetchEv(rootId,ev=>{
    if(!ev){toast("تعذّر العثور على المنشور");if(src)openProf(src.pubkey);return}
    showEv(ev,focusId);
  });
}
function openNoteTarget(e){
  if(e.kind===3){openProf(e.pubkey);return}
  if(e.kind===20||e.kind===21||e.kind===22){showEv(e,null);return}
  const E=e.tags.filter(t=>t[0]==="e");
  if(e.kind===1111){const r=e.tags.find(t=>t[0]==="E");return r?showThread(r[1],e.id,e):openProf(e.pubkey)}
  if(e.kind===1){const r=E.find(t=>t[3]==="root")||E[0];return r?showThread(r[1],e.id,e):openProf(e.pubkey)}
  if(e.kind===7){
    const rt=E.find(t=>t[3]==="root");
    if(rt&&E.length>1){const c=E.find(t=>t!==rt);return showThread(rt[1],c[1],e)}
  }
  const t=e.kind===7?E[E.length-1]:E[0];
  if(!t)return openProf(e.pubkey);
  closePage();
  fetchEv(t[1],x=>{
    if(!x){toast("تعذّر العثور على المنشور");openProf(e.pubkey);return}
    const isCm=x.kind===1111||(x.kind===1&&x.tags.some(a=>a[0]==="e"));
    if(!isCm)return showEv(x,null);
    const r=x.kind===1111?x.tags.find(a=>a[0]==="E"):(x.tags.find(a=>a[0]==="e"&&a[3]==="root")||x.tags.find(a=>a[0]==="e"));
    r?showThread(r[1],x.id,e):openProf(e.pubkey);
  });
}
/*NT-END*/
const DEL_NOTES_KEY="kalimat_deleted_notifications_v1";
let delNotes=null;
function delNotesSet(){if(!delNotes){try{delNotes=new Set(JSON.parse(localStorage.getItem(DEL_NOTES_KEY)||"[]"))}catch{delNotes=new Set()}}return delNotes}
function saveDelNotes(){try{localStorage.setItem(DEL_NOTES_KEY,JSON.stringify([...delNotesSet()].slice(-3000)))}catch{}}
/* حذف إشعارات يدوياً: تُخفى نهائياً على هذا الجهاز ولا تعود عند المزامنة */
function deleteNotes(pred){
  const d=delNotesSet(),rd=readNotesSet();
  for(let i=notes.length-1;i>=0;i--)if(pred(notes[i],rd)){d.add(notes[i].id);notes.splice(i,1)}
  saveDelNotes();renderNotes();
}
function renderNotes(){
  const L=$(".nl");if(!L)return;L.replaceChildren();
  notes.sort((a,b)=>b.created_at-a.created_at);
  const readSet=readNotesSet();
  if(!notes.length)L.append(el("p",{className:"mt",textContent:"لا إشعارات بعد."}));
  notes.forEach(e=>{
    let k,kindLabel="";
    if(e.kind==6||e.kind==16){k=["↻","أعاد نشر منشورك"];kindLabel="إعادة نشر"}
    else if(e.kind==7){k=["♥","تفاعل مع منشورك أو تعليقك"];kindLabel="تفاعل"}
    else if(e.kind==3){k=["＋","بدأ بمتابعتك"];kindLabel="متابعة"}
    else if(e.kind==9999){k=["🎉",e.content];kindLabel="إنجاز"}
    else if(e.kind==20||e.kind==21||e.kind==22){k=["🎬","ردّ على منشورك بمقطع"];kindLabel="رد بفيديو"}
    else{
      const reply=e.tags.some(t=>t[0]==="e"&&t[3]==="reply");
      const mention=!!(profiles[pk]&&((profiles[pk].name||profiles[pk].display_name))&&e.content.toLowerCase().includes("@"+String(profiles[pk].name||profiles[pk].display_name).toLowerCase()));
      k=mention?["＠","أشار إليك في تعليق"]:reply?["↳","ردّ على تعليق"]:["✎","علّق: "+e.content.slice(0,60)];
      kindLabel=mention?"إشارة":reply?"رد":"تعليق";
    }
    const item=el("div",{className:"nt "+(readSet.has(e.id)?"read":"unread"),onclick:()=>{
      readSet.add(e.id);saveReadNotes(readSet);item.classList.remove("unread");item.classList.add("read");updateNoteDot();openNoteTarget(e);
    }},el("i",{textContent:k[0]}),el("div",{},el("p",{textContent:(e.kind==9999?"":nmOf(e.pubkey)+" ")+k[1]},el("span",{className:"ntype",textContent:kindLabel})),el("small",{textContent:ago(e.created_at)})),
      el("button",{type:"button",className:"ndel",textContent:"✕",ariaLabel:"حذف الإشعار",onclick:ev2=>{ev2.stopPropagation();deleteNotes(n=>n.id===e.id)}}));
    L.append(item);
  });
  updateNoteDot();
}
function openNotif(){
  setNav("nNotif");
  if(!pk){page("الإشعارات",[el("button",{className:"b",textContent:"سجّل الدخول لرؤية إشعاراتك",onclick:()=>{renderLogin();$("#dLogin").showModal()}})]);return}
  page("الإشعارات",[
    el("button",{className:"b g",textContent:"✉ الرسائل الخاصة",onclick:()=>openDM(null)}),
    el("button",{className:"b g",textContent:"✓ تحديد الكل كمقروء",onclick:markAllNotesRead}),
    el("div",{className:"ndelrow"},
      el("button",{className:"b g",textContent:"🗑 حذف المقروءة",onclick:()=>{if(confirm("حذف الإشعارات المقروءة؟"))deleteNotes((n,rd)=>rd.has(n.id))}}),
      el("button",{className:"b g",textContent:"🗑 حذف الكل",onclick:()=>{if(confirm("حذف كل الإشعارات؟"))deleteNotes(()=>true)}})),
    el("div",{className:"nl"})
  ]);
  renderNotes();
}
function openProf(p){
  setNav(p==pk?"nMe":"");
  const me=p==pk;let d=profiles[p]||{};
  const av=el("img",{className:"pav",alt:"",src:okp(d.picture)?d.picture:LOGO});
  const nm=el("h2",{className:"pn"}),bio=el("p",{className:"bio"});
  const fill=()=>{d=profiles[p]||d;nm.textContent=nmOf(p);bio.textContent=d.about||"لا توجد نبذة بعد";if(okp(d.picture))av.src=d.picture};
  fill();wantProfile(p);[1200,3500].forEach(t=>setTimeout(fill,t));
  const sp=el("b",{textContent:"0"}),sf=el("b",{textContent:"0"}),sg=el("b",{textContent:me?follows.size:"0"});
  const statPost=el("div",{className:"stat-item",role:"button",tabIndex:0,onclick:()=>g.scrollIntoView({behavior:"smooth",block:"start"})},sp,el("span",{textContent:"منشورات"}));
  const statFollowers=el("div",{className:"stat-item stat-link",role:"button",tabIndex:0,onclick:()=>openPeopleList(p,"followers")},sf,el("span",{textContent:"متابِعون"}));
  const statFollowing=el("div",{className:"stat-item stat-link",role:"button",tabIndex:0,onclick:()=>openPeopleList(p,"following")},sg,el("span",{textContent:"يتابع"}));
  [ [statPost,()=>g.scrollIntoView({behavior:"smooth",block:"start"})],[statFollowers,()=>openPeopleList(p,"followers")],[statFollowing,()=>openPeopleList(p,"following")] ].forEach(([node,action])=>node.addEventListener("keydown",e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();action()}}));
  const stats=el("div",{className:"stats"},statPost,statFollowers,statFollowing);
  const acts=el("div",{className:"pa"}),g=el("div",{className:"gr"}),form=el("div",{className:"ef",hidden:true});
  const share=()=>{const l=location.href.split("#")[0]+"#u="+NT.nip19.npubEncode(p);navigator.share?navigator.share({url:l}).catch(()=>{}):navigator.clipboard.writeText(l)};
  if(me){
    const n=el("input",{className:"si",placeholder:"الاسم",value:d.name||""}),a=el("textarea",{className:"si",rows:3,placeholder:"نبذة عنك",value:d.about||""});
    const pic=el("input",{type:"file",accept:"image/*",id:"profile-picture-input",name:"profilePicture"});
    const picUrl=el("input",{className:"si",type:"url",placeholder:"أو ضع رابط صورة شخصية مباشر https://…",dir:"ltr",value:""});
    const web2=el("input",{className:"si",type:"url",placeholder:"موقعك https://… (اختياري)",dir:"ltr",value:d.website||""});
    const bpic2=el("input",{type:"file",accept:"image/*"});bpic2.className="profile-file-input";
    const bBtn=el("button",{type:"button",className:"b g",textContent:"🖼️ تغيير صورة الغلاف",onclick:()=>bpic2.click()});
    const st=el("div",{className:"profile-status","aria-live":"polite"});
    pic.className="profile-file-input";
    pic.setAttribute("aria-label","اختيار صورة شخصية من المعرض");
    const editPreview=el("img",{className:"pav edit-preview",alt:"معاينة الصورة الشخصية",src:av.src});
    pic.addEventListener("change",()=>{
      const f=pic.files&&pic.files[0];if(!f)return;
      if(!/^image\//i.test(f.type)){st.textContent="الملف المختار ليس صورة. اختر صورة بصيغة JPG أو PNG أو WebP.";pic.value="";return}
      const u=URL.createObjectURL(f);av.src=u;editPreview.src=u;picUrl.value="";
      st.textContent="تم اختيار الصورة. اضغط «حفظ التعديلات» لرفعها.";
    });
    picUrl.addEventListener("input",()=>{const u=picUrl.value.trim();if(/^https:\/\//i.test(u)){av.src=u;editPreview.src=u;if(pic.files.length)pic.value=""}});
    const chooseLabel=el("label",{className:"b g profile-choose-label",htmlFor:"profile-picture-input",textContent:"📷 اضغط هنا لاختيار صورة من المعرض"});
    form.append(el("div",{className:"profile-image-picker"},editPreview,chooseLabel,pic,picUrl),n,a,web2,bBtn,bpic2,
      el("button",{className:"b",textContent:"حفظ التعديلات",onclick:async()=>{
        try{
          st.textContent="جارٍ حفظ الملف الشخصي…";let u=d.picture||"";
          if(pic.files&&pic.files[0]){st.textContent="جارٍ رفع الصورة الشخصية…";u=await upload(pic.files[0])}
          else if(picUrl.value.trim()){if(!/^https:\/\//i.test(picUrl.value.trim()))throw new Error("رابط الصورة يجب أن يبدأ بـ https://");u=picUrl.value.trim()}
          let bu2=d.banner;if(bpic2.files&&bpic2.files[0]){st.textContent="جارٍ رفع الغلاف…";bu2=await upload(bpic2.files[0])}
          const w2=web2.value.trim();
          if(w2&&!/^https:\/\/[^\s]+$/.test(w2))throw new Error("الموقع يجب أن يبدأ بـ https://");
          const nd={...d,name:n.value.trim(),display_name:n.value.trim(),about:a.value.trim(),picture:u,banner:bu2,website:w2||undefined};
          const ev=await sign({kind:0,created_at:now(),content:JSON.stringify(nd),tags:[]});
          profiles[p]=nd;fill();
          try{publish(ev);st.textContent="تم حفظ الملف وإرسال التحديث ✓"}catch{st.textContent="تم حفظ التعديل محلياً لكن تعذّر إرساله إلى المرحّلات"}
          document.querySelectorAll(`[data-pk="${p}"] .nm`).forEach(x=>{if(x)x.textContent="@"+(nd.name||"kalimat")});
          if(okp(u))document.querySelectorAll(`[data-pk="${p}"] .av`).forEach(x=>{if(x)x.src=u});
        }catch(e){st.textContent="تعذّر الحفظ: "+(e&&e.message||e)}
      }}),st);
    acts.append(el("button",{className:"p",textContent:"تعديل الحساب",onclick:()=>{form.hidden=!form.hidden;if(!form.hidden)form.scrollIntoView({behavior:"smooth",block:"nearest"})}}),el("button",{textContent:"مشاركة الملف",onclick:share}),
      el("button",{className:"w",textContent:"⚙ إعدادات الهوية والبيانات",onclick:openSet}),el("button",{className:"w",textContent:"✉ الرسائل الخاصة",onclick:()=>openDM(null)}));
  }else acts.append(...(follows.has(p)?[]:[(()=>{const fb=el("button",{className:"p follow-profile",textContent:"متابعة",onclick:e=>follow(p,e.currentTarget)});fb.dataset.followPk=p;return fb})()]),el("button",{textContent:"رسالة خاصة",onclick:()=>openDM(p)}),el("button",{className:"w",textContent:"مشاركة الملف",onclick:share}),el("button",{className:"w",textContent:blocked.has(p)?"إلغاء الحظر":"🚫 حظر المستخدم",onclick:e=>{if(blocked.has(p)){unblock(p);e.target.textContent="🚫 حظر المستخدم"}else if(confirm("حظر هذا المستخدم؟")){block(p);e.target.textContent="إلغاء الحظر"}}}));
  const fs=new Set(),ps=new Set();
  sub("fl",[{kinds:[3],"#p":[p],"#t":[TAG],limit:500}],e=>{fs.add(e.pubkey);sf.textContent=fs.size});
  if(!me)sub("fg",[{kinds:[3],authors:[p],"#t":[TAG],limit:1}],e=>{sg.textContent=e.tags.filter(t=>t[0]=="p").length});
  sub("pp",[{kinds:[1,20,21,22],authors:[p],"#t":[TAG],limit:60}],e=>{
    if(ps.has(e.id)||isDel(e.id,e.pubkey)||isBlocked(e.pubkey)||(window.kxMod&&kxMod.blockedEvent(e))||(hidd.get(e.id)&&hidd.get(e.id).on&&e.pubkey!=pk)||(e.kind==1&&e.tags.some(t=>t[0]=="e")))return;ps.add(e.id);sp.textContent=ps.size;
    const [u,ty]=media(e);
    g.append(u&&ty=="i"&&/^https:/.test(u)?el("img",{src:u,loading:"lazy",alt:""}):el("div",{textContent:u?"▶":e.content.slice(0,40)}));
  });
  page(me?"حسابي":"الملف الشخصي",[el("div",{className:"cover"}),av,nm,el("div",{className:"hd",textContent:"@"+NT.nip19.npubEncode(p).slice(5,13)}),bio,stats,acts,form,g]);
  if(me){const ph=pg.querySelector(".ph");if(ph&&!isKalimatInstalled())ph.append(makeInstallBtn())}
}
function openSet(){
  setNav("nMe");
  const row=(t,s,f)=>el("button",{className:"sr",onclick:f},el("span",{textContent:t}),el("small",{textContent:s||"›"}));
  const grp=(t,...r)=>el("div",{className:"sg"},el("div",{className:"stt",textContent:t}),...r);
  const acc=[];
  if(pk){
    acc.push(row("المعرّف العام","نسخ",e=>{navigator.clipboard.writeText(NT.nip19.npubEncode(pk));e.currentTarget.lastChild.textContent="تم النسخ ✓"}),row("الملف الشخصي وتعديله","›",()=>openProf(pk)));
    if(sk){const o=el("small",{});acc.push(row("نسخة احتياطية من المفتاح الخاص","عرض",()=>{if(confirm("لا تشاركه مع أحد. هل تريد عرضه؟"))o.textContent=NT.nip19.nsecEncode(sk)}),el("div",{className:"sr"},o))}
    acc.push(row("تسجيل الخروج","",()=>{logout();closePage()}));
  }else acc.push(row("تسجيل الدخول","›",()=>{renderLogin();$("#dLogin").showModal()}));
  const devRow=row("تفعيل إشعارات الجهاز",("Notification" in window&&Notification.permission==="granted")?"مفعّل":"تفعيل",async e=>{const t=e.currentTarget.lastChild;t.textContent="…";t.textContent=await enableDeviceNotes()});
  const pushRow=pushUrl()&&pk?row("إشعارات فورية (والتطبيق مغلق)",ls("pushOn")=="1"?"إيقاف":"تفعيل",async e=>{const t=e.currentTarget.lastChild;const on=ls("pushOn")=="1";t.textContent="…";if(on){await disablePush();t.textContent="تفعيل"}else{t.textContent=await enablePush()}}):null;
  const secRow=sk?(KVault.meta()?row("كلمة المرور على هذا الجهاز","إزالة والبقاء مسجلاً",async()=>{try{await KVault.saveDevice(sk,pk);toast("سيبقى حسابك مفتوحاً");openSet()}catch{toast("تعذّر الحفظ")}}):row("حماية بكلمة مرور","إضافة",()=>askSavePassword(sk,"اختر كلمة مرور لحماية مفتاحك. ستُطلب عند كل فتح للتطبيق."))):null;
  const blk=[...blocked].map(q=>row(nmOf(q),"إلغاء الحظر",()=>{unblock(q);openSet()}));
  const snd=row("تشغيل الصوت تلقائياً",ls("snd")=="1"?"مفعّل":"متوقف",e=>{const on=ls("snd")!="1";ls("snd",on?"1":"0");muted=!on;e.currentTarget.lastChild.textContent=on?"مفعّل":"متوقف"});
  const net=RELAYS.map(u=>row(u,"حذف",()=>{if(RELAYS.length<2)return;RELAYS=RELAYS.filter(x=>x!=u);ls("relays",JSON.stringify(RELAYS));openSet()}));
  const ri=el("input",{className:"si",placeholder:"wss://… مرحّل جديد",dir:"ltr"});
  net.push(el("div",{className:"sr"},ri),row("إضافة مرحّل","+",()=>{const v=ri.value.trim();if(/^wss:\/\/\S+$/.test(v)&&!RELAYS.includes(v)){RELAYS.push(v);ls("relays",JSON.stringify(RELAYS));openSet()}}));
  const bl=BLOSSOMS.map((u,i)=>row(u,i?"حذف":"أساسي",()=>{if(!i||BLOSSOMS.length<2)return;BLOSSOMS=BLOSSOMS.filter(x=>x!=u);ls("blossoms",JSON.stringify(BLOSSOMS));openSet()}));
  const bi=el("input",{className:"si",placeholder:"https://… خادم وسائط جديد",dir:"ltr"});
  bl.push(el("div",{className:"sr"},bi),row("إضافة خادم وسائط","+",()=>{const v=bi.value.trim().replace(/\/+$/,"");if(/^https:\/\/[^\s/?#]+$/.test(v)&&!BLOSSOMS.includes(v)){BLOSSOMS.push(v);ls("blossoms",JSON.stringify(BLOSSOMS));openSet()}}));
  page("إعدادات kalimat",[grp("الحساب",...acc),grp("التفضيلات",snd),grp("إشعارات الجهاز",devRow,...(pushRow?[pushRow]:[])),...(secRow?[grp("أمان الحساب",secRow)]:[]),...(window.kxIsAdmin&&window.kxIsAdmin()?[grp("الإشراف",row("لوحة الإشراف","فتح",()=>window.kxAdminEntry()))]:[]),grp("المحظورون",...(blk.length?blk:[row("لا يوجد محظورون","",()=>{})])),grp("شبكة الترحيل (تُطبَّق بعد إعادة فتح الصفحة)",...net),grp("خوادم الوسائط (Blossom) — الأول أساسي والبقية نسخ احتياطية",...bl),grp("حول",row("kalimat — كلمات","YASSER-ALHUSSEN",()=>{}))]);
}
/* ---------- delete / edit / threaded comments ---------- */
const dels=new Map();
const isDel=(id,p)=>!!(dels.get(id)&&dels.get(id).has(p));
function markDel(id,p){if(!dels.has(id))dels.set(id,new Set());dels.get(id).add(p)}
function removeCard(id){document.querySelectorAll(`.card[data-id="${id}"]`).forEach(c=>{unobs(c);c.remove()})}
async function delEv(ev){
  const d=await sign({kind:5,created_at:now(),content:"",tags:[["e",ev.id],["k",String(ev.kind)],["t",TAG]]});
  publish(d);markDel(ev.id,ev.pubkey);removeCard(ev.id);
}
async function editPost(ev,t){
  const tags=ev.tags.filter(x=>!["title","alt"].includes(x[0])&&!(x[0]=="t"&&x[1]!=TAG));
  (t.match(/#[\p{L}\p{N}_]+/gu)||[]).forEach(h=>tags.push(["t",h.slice(1).toLowerCase()]));
  if(ev.kind!=1)tags.push(["title",t.slice(0,60)],["alt",t||"media"]);
  const n=await sign({kind:ev.kind,created_at:ev.created_at,content:t,tags});
  publish(n);await delEv(ev);addCard(n);
}
function postMenu(ev){
  const b=$("#ab");b.replaceChildren();
  const ta=el("textarea",{rows:4,value:ev.content,hidden:true}),st=el("div",{id:"st"});
  const sv=el("button",{className:"b",textContent:"حفظ التعديل",hidden:true,onclick:async()=>{
    const t=ta.value.trim();if(!t&&!media(ev)[0])return;
    try{await editPost(ev,t);$("#dAct").close()}catch(e){st.textContent="تعذّر التعديل: "+(e&&e.message||e)}
  }});
  b.append(el("button",{className:"b g",textContent:"✎ تعديل المنشور",onclick:()=>{ta.hidden=sv.hidden=false}}),ta,sv,
    el("button",{className:"b dl",textContent:"🗑 حذف المنشور",onclick:async()=>{
      if(!confirm("حذف هذا المنشور؟"))return;
      try{await delEv(ev);$("#dAct").close()}catch(e){st.textContent="تعذّر الحذف: "+(e&&e.message||e)}
    }}),st);
  $("#dAct").showModal();
}
function mentionCandidates(){
  return Object.entries(profiles).map(([pub,d])=>({pub,name:(d.display_name||d.name||"").trim()}))
    .filter(x=>x.name && x.pub!==pk);
}
function fillMentionList(){
  const dl=$("#mentionUsers");if(!dl)return;
  dl.replaceChildren();
  mentionCandidates().slice(0,80).forEach(x=>dl.append(el("option",{value:"@"+x.name})));
}
function tagsForMentions(text, exclude=[]){
  const tags=[],seen=new Set(exclude);
  const candidates=mentionCandidates().sort((a,b)=>b.name.length-a.name.length);
  for(const u of candidates){
    if(!u.name||seen.has(u.pub))continue;
    const escaped=u.name.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
    const re=new RegExp("(^|[^\\p{L}\\p{N}_])@"+escaped+"(?=$|[^\\p{L}\\p{N}_])","iu");
    if(re.test(text)){tags.push(["p",u.pub]);seen.add(u.pub)}
  }
  // Allow a direct @npub1... mention when a valid Nostr public key encoding is supplied.
  for(const m of text.matchAll(/@((?:npub1)[a-z0-9]{20,})/giu)){
    try{const pub=NT.nip19.decode(m[1]).data;if(typeof pub==="string"&&!seen.has(pub)){tags.push(["p",pub]);seen.add(pub)}}catch{}
  }
  return tags;
}
function highlightMentions(node,text){
  const parts=text.split(/(@[\\p{L}\\p{N}_.-]+)/gu);
  parts.forEach(part=>{
    if(part.startsWith("@"))node.append(el("span",{className:"mention",textContent:part}));
    else node.append(document.createTextNode(part));
  });
}

function openCom(ev,focusId){
  window.__fbEv=ev;
  let pendingFocus=focusId||null;
  const D=$("#dFb"),L=$("#fbl"),bar=$("#fbr"),inp=$("#fbi"),send=$("#fbs"),sortBtn=$("#fbSort");
  const cms=new Map(),lk=new Map(),open=new Set();
  let rt=null,tm,sortMode="new",likesTimer;
  const SORTS={new:"الأحدث",top:"الأكثر إعجاباً",old:"الأقدم"};
  const av=q=>{const d=profiles[q]||{};return okp(d.picture)?d.picture:LOGO};
  const parent=c=>{if(c.kind===1111){const t=c.tags.find(x=>x[0]=="e"&&x[1]!==ev.id);return t&&t[1]}const t=c.tags.find(x=>x[0]=="e"&&x[3]=="reply");return t&&t[1]};
  const rootOf=c=>{let x=c;while(parent(x)&&cms.has(parent(x)))x=cms.get(parent(x));return x};
  $("#fbav").src=pk?av(pk):LOGO;fillMentionList();inp.value="";send.disabled=true;
  const setRt=c=>{
    rt=c;bar.hidden=!c;bar.replaceChildren();
    if(c)bar.append(el("span",{textContent:"الرد على "+nmOf(c.pubkey)}),el("button",{type:"button",textContent:"✕",ariaLabel:"إلغاء الرد",onclick:()=>setRt(null)}));
    inp.placeholder=c?"اكتب رداً…":"اكتب تعليقاً…";
  };
  setRt(null);
  const setSort=()=>{sortBtn.textContent=SORTS[sortMode]+" ⌄"};setSort();
  sortBtn.onclick=()=>{sortMode=sortMode=="new"?"top":sortMode=="top"?"old":"new";setSort();render()};
  const likeC=async c=>{
    if(!ok())return;
    const s=lk.get(c.id)||new Set();
    if(s.has(pk)){toast("أعجبت بهذا التعليق من قبل");return}
    try{
      const r=await sign({kind:7,created_at:now(),content:"+",tags:[["e",c.id],["e",ev.id,"","root"],["p",c.pubkey],["t",TAG]]});
      publish(r);s.add(pk);lk.set(c.id,s);render();
    }catch(e){toast("تعذّر تسجيل الإعجاب بالتعليق")}
  };
  const delC=async c=>{
    if(!confirm("هل تريد حذف هذا التعليق؟"))return;
    try{const d=await sign({kind:5,created_at:now(),content:"",tags:[["e",c.id],["k",String(c.kind||1)],["t",TAG]]});publish(d);markDel(c.id,pk);render()}
    catch{toast("تعذّر حذف التعليق")}
  };
  const live=r=>!isDel(r.id,r.pubkey)&&!isBlocked(r.pubkey)&&!(window.kxMod&&kxMod.blockedEvent(r));
  const kids=id=>[...cms.values()].filter(r=>parent(r)===id&&live(r)).sort((a,b)=>a.created_at-b.created_at);
  const countAll=id=>kids(id).reduce((n,r)=>n+1+countAll(r.id),0);
  const goProf=q=>{D.close();openProf(q)};
  function item(c,d){
    const s=lk.get(c.id)||new Set(),body=el("p");highlightMentions(body,c.content);
    {const va=window.kxVoice&&kxVoice.audioOf(c);if(va)body.replaceChildren(kxVoice.player(va.url,va.dur))}
    const bub=el("div",{className:"kbub"},el("b",{className:"kfn",textContent:nmOf(c.pubkey),onclick:()=>goProf(c.pubkey)}),body);
    if(s.size)bub.append(el("span",{className:"krc",textContent:"♥ "+s.size}));
    const meta=el("div",{className:"kfm"},el("span",{textContent:ago(c.created_at)}),
      el("button",{type:"button",className:s.has(pk)?"on":"",textContent:"أعجبني",onclick:()=>likeC(c)}),
      el("button",{type:"button",textContent:"رد",onclick:()=>{setRt(c);open.add(rootOf(c).id);render();inp.focus()}}),
      ...(c.pubkey===pk?[el("button",{type:"button",textContent:"حذف",onclick:()=>delC(c)})]:[el("button",{type:"button",textContent:"إبلاغ",onclick:()=>window.kxReport&&kxReport(c)})]));
    const row=el("div",{className:"kc"+(d?" kcr":"")+(s.size?" hr":"")},el("img",{className:"kav",alt:"",src:av(c.pubkey),onclick:()=>goProf(c.pubkey)}),el("div",{className:"kcb"},bub,meta));
    row.dataset.cid=c.id;return row;
  }
  function branch(c,d,out){
    out.push(item(c,d));
    const ks=kids(c.id);if(!ks.length)return;
    if(d===0&&!open.has(c.id)){
      const n=countAll(c.id);
      out.push(el("button",{type:"button",className:"kvr",textContent:n===1?"عرض رد واحد":"عرض "+n+" ردود",onclick:()=>{open.add(c.id);render()}}));
      return;
    }
    ks.forEach(r=>branch(r,1,out));
  }
  function render(){
    L.replaceChildren();
    const all=[...cms.values()].filter(live);
    const tops=all.filter(c=>!parent(c)||!cms.has(parent(c)));
    const sortFn=(a,b)=>{
      if(sortMode==="old")return a.created_at-b.created_at||a.id.localeCompare(b.id);
      if(sortMode==="top"){const k=(lk.get(b.id)||new Set()).size-(lk.get(a.id)||new Set()).size;return k||b.created_at-a.created_at||b.id.localeCompare(a.id)}
      return b.created_at-a.created_at||b.id.localeCompare(a.id);
    };
    tops.sort(sortFn);
    $("#fbCt").textContent=all.length+" تعليق";$("#fbRxN").textContent=(cnt[ev.id]||{l:0}).l;
    if(!all.length){L.append(el("div",{className:"kbe"},el("b",{textContent:"لا توجد تعليقات بعد"}),el("small",{textContent:"كن أول من يعلّق."})));return}
    const out=[];tops.forEach(c=>branch(c,0,out));L.append(...out);
    if(pendingFocus)queueMicrotask(tryFocus);
  }
  function tryFocus(){
    if(!pendingFocus||!cms.has(pendingFocus))return;
    const c=cms.get(pendingFocus),r=rootOf(c);
    if(r.id!==c.id&&!open.has(r.id)){open.add(r.id);render();return}
    const n=L.querySelector('[data-cid="'+pendingFocus+'"]');
    if(n){pendingFocus=null;n.scrollIntoView({block:"center"});n.classList.add("kfocus");setTimeout(()=>n.classList.remove("kfocus"),2800)}
  }
  function refreshCommentLikes(){
    clearTimeout(likesTimer);
    likesTimer=setTimeout(()=>{
      const ids=[ev.id,...cms.keys()];
      sub("cmLikes",[{kinds:[7],"#e":ids,"#t":[TAG],limit:1000},...fx({kinds:[7],"#e":ids,limit:1000})],e=>{
        if(!okA(e))return;
        if(e.content!=="+"&&e.content!=="")return;
        const refs=e.tags.filter(t=>t[0]==="e").map(t=>t[1]);
        const target=refs.find(id=>id!==ev.id&&cms.has(id));
        if(!target)return;
        const set=lk.get(target)||new Set();set.add(e.pubkey);lk.set(target,set);
        clearTimeout(tm);tm=setTimeout(render,180);
      });
    },250);
  }
  render();D.showModal();
  sub("cm",[{kinds:[1],"#e":[ev.id],"#t":[TAG],limit:200},{kinds:[1111],"#E":[ev.id],"#t":[TAG],limit:200},...fx({kinds:[1],"#e":[ev.id],limit:200}),...fx({kinds:[1111],"#E":[ev.id],limit:200})],e=>{
    if(okA(e)&&((e.kind===1&&e.tags.some(t=>t[0]==="e"&&t[1]===ev.id))||(e.kind===1111&&e.tags.some(t=>t[0]==="E"&&t[1]===ev.id)))){
      const isNew=!cms.has(e.id);cms.set(e.id,e);wantProfile(e.pubkey);
      if(isNew)refreshCommentLikes();
      clearTimeout(tm);tm=setTimeout(render,180);
    }
  });
  refreshCommentLikes();setTimeout(render,1800);setTimeout(render,3800);
  const submit=async(voice)=>{
    if(!ok())return;const c=voice?voice.content:inp.value.trim();if(!c)return;
    const wasReply=!!rt;
    const nip22=ev.kind!==1;   /* الصور والفيديو: تعليق NIP-22 (kind 1111) كما يفعل Amethyst */
    let tags;
    if(nip22){
      tags=[["E",ev.id,"",ev.pubkey],["K",String(ev.kind)],["P",ev.pubkey]];
      if(rt)tags.push(["e",rt.id,"",rt.pubkey],["k","1111"],["p",rt.pubkey]);
      else tags.push(["e",ev.id,"",ev.pubkey],["k",String(ev.kind)],["p",ev.pubkey]);
      tags.push(...tagsForMentions(c,[ev.pubkey,rt&&rt.pubkey].filter(Boolean)),["t",TAG]);
    }else{
      tags=[["e",ev.id,"","root"]];
      if(rt)tags.push(["e",rt.id,"","reply"],["p",rt.pubkey]);
      tags.push(["p",ev.pubkey],...tagsForMentions(c,[ev.pubkey,rt&&rt.pubkey].filter(Boolean)),["t",TAG]);
    }
    if(voice)tags.push(voice.imeta);
    try{
      const r=await sign({kind:nip22?1111:1,created_at:now(),content:c,tags});
      publish(r);cms.set(r.id,r);bump(ev.id,"c",r.id);if(!voice){inp.value="";send.disabled=true}
      if(rt)open.add(rootOf(rt).id);setRt(null);render();
      toast(wasReply?"تم إرسال الرد":"تم نشر التعليق");
    }catch(e){toast("تعذّر إرسال التعليق؛ تحقق من تسجيل الدخول والاتصال")}
  };
  send.onclick=()=>submit();inp.oninput=()=>{send.disabled=!inp.value.trim()};
  inp.onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();submit()}};
  const mic=$("#fbm");
  if(mic)mic.onclick=async()=>{
    if(!ok())return;
    const r=await kxVoice.record({max:120,title:rt?"رد صوتي":"تعليق صوتي",sendLabel:"إرسال"});
    if(!r)return;
    toast("جارٍ رفع التسجيل الصوتي…");
    try{const up=await uploadVoice(r);await submit({content:up.url,imeta:up.imeta})}
    catch(e){toast((e&&e.message)||"تعذّر رفع التسجيل الصوتي")}
  };
}
sub("del",[{kinds:[5],"#t":[TAG],limit:300}],e=>{
  e.tags.filter(t=>t[0]=="e").forEach(t=>{
    markDel(t[1],e.pubkey);
    document.querySelectorAll(`.card[data-id="${t[1]}"]`).forEach(c=>{if(c.dataset.pk==e.pubkey){unobs(c);c.remove()}});
  });
});
document.documentElement.style.setProperty("--logo",'url("'+LOGO+'")');
$("#xAct").onclick=()=>$("#dAct").close();
/* ---------- reactions, share/repost, visibility, block ---------- */
const blocked=new Set(JSON.parse(ls("blk")||"[]")),rx={},myRep=new Set(),hidd=new Map();
const fdate=t=>new Date(t*1000).toLocaleString("ar",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"});
function toast(m){const t=el("div",{className:"toast",textContent:m});(document.querySelector("dialog[open]")||document.body).append(t);setTimeout(()=>t.remove(),1900)}
const myRx=id=>{const s=new Set();for(const[k,v]of Object.entries(rx[id]||{}))if(v.has(pk))s.add(k);return s};
function react(id,em,p){
  const o=rx[id]=rx[id]||{},s=o[em]=o[em]||new Set();if(s.has(p))return false;s.add(p);
  (cnt[id]=cnt[id]||{l:0,c:0}).l=Object.values(o).reduce((a,x)=>a+x.size,0);paint(id);return true;
}
async function sendRx(ev,em){
  if(!ok())return;
  if(myRx(ev.id).has(em)){toast("سجّلت هذا التفاعل من قبل");return}
  try{const r=await sign({kind:7,created_at:now(),content:em,tags:[["e",ev.id],["p",ev.pubkey],["k",String(ev.kind)],["t",TAG]]});publish(r);react(ev.id,em,pk)}
  catch(e){toast("تعذّر تسجيل التفاعل؛ تحقق من الاتصال")}
}
function openRx(ev){
  const b=$("#rxb");b.replaceChildren();const mine=myRx(ev.id),o=rx[ev.id]||{},row=el("div",{className:"rxr"});
  ["+","🔥","👏","😂","😮","😢","👍","🙏","✨"].forEach(em=>row.append(el("button",{className:"rxb"+(mine.has(em)?" on":""),textContent:em=="+"?"♥":em,onclick:async()=>{await sendRx(ev,em);openRx(ev)}})));
  const L=el("div",{className:"rxl"});
  Object.entries(o).filter(([,v])=>v.size).sort((a,c)=>c[1].size-a[1].size).forEach(([em,v])=>{
    v.forEach(x=>wantProfile(x));
    L.append(el("div",{className:"cm"},el("span",{textContent:(em=="+"?"♥":em)+" "+v.size}),el("div",{className:"cb"},el("p",{textContent:[...v].slice(0,8).map(nmOf).join("، ")+(v.size>8?"…":"")}))));
  });
  if(!L.children.length)L.append(el("p",{className:"mt",textContent:"لا تفاعلات بعد."}));
  b.append(row,L);if(!$("#dRx").open)$("#dRx").showModal();
}
const SAVE_MIME={mp4:"video/mp4",m4v:"video/mp4",mov:"video/quicktime",webm:"video/webm",ogv:"video/ogg",jpg:"image/jpeg",jpeg:"image/jpeg",png:"image/png",gif:"image/gif",webp:"image/webp",avif:"image/avif"};
const isIOS=()=>/iPad|iPhone|iPod/.test(navigator.userAgent)||(navigator.platform==="MacIntel"&&navigator.maxTouchPoints>1);
/* حفظ صورة/فيديو على الجهاز: أندرويد يحفظه في مجلد التنزيلات فيظهر في المعرض؛ آيفون يفتح قائمة المشاركة لاختيار «حفظ في الصور» */
async function saveMedia(urls){
  const list=[].concat(urls).filter(u=>u&&/^https:\/\//.test(u));
  const files=list.filter(u=>!/\.m3u8(\?|#|$)/i.test(u));
  if(list.length&&!files.length){toast("هذا المقطع بث متقطع (HLS) ولا يمكن حفظه");return}
  if(!files.length){toast("تعذّر حفظ هذا الملف");return}
  toast("جارٍ التنزيل… قد يستغرق الفيديو لحظات");
  for(const u of files){
    try{
      const r=await fetch(u,{mode:"cors"});if(!r.ok)continue;
      let b=await r.blob();
      const ext=(((u.split("?")[0].match(/\.([A-Za-z0-9]{2,5})$/)||[])[1])||(b.type.split("/")[1]||"bin").split(";")[0]).toLowerCase();
      const type=b.type&&b.type!=="application/octet-stream"?b.type:(SAVE_MIME[ext]||b.type);
      b=new Blob([b],{type});
      const name="kalimat-"+Date.now()+"."+ext;
      if(isIOS()&&navigator.canShare){
        const f=new File([b],name,{type});
        if(navigator.canShare({files:[f]})){try{await navigator.share({files:[f]});return}catch(e){if(e&&e.name==="AbortError")return}}
      }
      const a=document.createElement("a"),o=URL.createObjectURL(b);
      a.href=o;a.download=name;document.body.append(a);a.click();a.remove();
      setTimeout(()=>URL.revokeObjectURL(o),20000);
      toast(isIOS()?"تم الحفظ في تطبيق الملفات":"تم الحفظ في التنزيلات، ويظهر في المعرض (ألبوم Download)");
      return;
    }catch{}
  }
  if(files[0]){window.open(files[0],"_blank","noopener");toast("افتح الملف واضغط مطولاً عليه ثم اختر حفظ")}
}
function openShare(ev){
  const b=$("#shb");b.replaceChildren();const link=location.href.split("#")[0]+"#post="+ev.id;
  const m=media(ev),mu=m&&m[0],mfb=(m&&Array.isArray(m[2]))?m[2]:[],txt=(ev.content||"").trim();
  const nev=()=>{try{return NT.nip19.neventEncode({id:ev.id,author:ev.pubkey,kind:ev.kind,relays:RELAYS.slice(0,2)})}catch{return ""}};
  const copy=(t,msg)=>{navigator.clipboard.writeText(t).then(()=>toast(msg)).catch(()=>toast("تعذّر النسخ"));$("#dSh").close()};
  const btn=(label,fn,g)=>el("button",{className:"b"+(g?" g":""),textContent:label,onclick:fn});
  b.append(
    btn("↗ مشاركة خارجية",()=>{navigator.share?navigator.share({url:link,text:txt.slice(0,80)}).catch(()=>{}):navigator.clipboard.writeText(link).then(()=>toast("تم نسخ الرابط"));$("#dSh").close()}),
    btn(myRep.has(ev.id)?"↻ أعدت نشره ✓":"↻ إعادة نشر على kalimat",async()=>{
      if(!ok())return;if(myRep.has(ev.id)){toast("أعدت نشره من قبل");return}
      try{const r=await sign({kind:ev.kind==1?6:16,created_at:now(),content:JSON.stringify(ev),tags:[["e",ev.id],["p",ev.pubkey],["k",String(ev.kind)],["t",TAG]]});publish(r);myRep.add(ev.id);$("#dSh").close();toast("تمت إعادة النشر")}catch{}
    },true),
    btn("✉ إرسال لصديق في رسالة خاصة",()=>{$("#dSh").close();openDM(null,(txt?txt.slice(0,80)+"\n":"")+link)},true),
    btn("🔗 نسخ الرابط",()=>copy(link,"تم نسخ الرابط"),true),
    ...(txt?[btn("📋 نسخ النص",()=>copy(txt,"تم نسخ النص"),true)]:[]),
    ...(mu?[btn(m[1]==="i"?"⬇ حفظ الصورة في المعرض":"⬇ حفظ الفيديو في المعرض",()=>{$("#dSh").close();saveMedia([mu,...mfb])},true)]:[]),
    btn("🌐 نسخ رابط نوستر (nostr:)",()=>copy("nostr:"+nev(),"تم نسخ رابط نوستر"),true),
    btn("🔗 رابط ويب لمن لا يستعمل نوستر (njump.me)",()=>copy("https://njump.me/"+nev(),"تم نسخ الرابط"),true));
  $("#dSh").showModal();
}
function isBlocked(p){return blocked.has(p)||!!(window.kxMod&&kxMod.isBannedPk(p))}
function setHid(id,p,on){
  document.querySelectorAll(`.card[data-id="${id}"]`).forEach(c=>{if(c.dataset.pk==p){if(on)c.dataset.hid="1";else delete c.dataset.hid}});applyTab();
}
async function toggleHid(ev){
  const c=document.querySelector(`.card[data-id="${ev.id}"]`),on=!(c&&c.dataset.hid);
  const r=await sign({kind:30078,created_at:now(),content:on?"1":"0",tags:[["d","kalimat-hide:"+ev.id],["e",ev.id],["t",TAG]]});
  publish(r);hidd.set(ev.id,{pk:pk,t:r.created_at,on});setHid(ev.id,ev.pubkey,on);
}
sub("hid",[{kinds:[30078],"#t":[TAG],limit:500}],e=>{
  const d=(e.tags.find(t=>t[0]=="d")||[])[1]||"";if(!d.startsWith("kalimat-hide:"))return;
  const id=d.slice(13),h=hidd.get(id);if(h&&h.pk==e.pubkey&&h.t>=e.created_at)return;
  const on=e.content=="1";hidd.set(id,{pk:e.pubkey,t:e.created_at,on});setHid(id,e.pubkey,on);
});
function block(p){
  blocked.add(p);ls("blk",JSON.stringify([...blocked]));
  document.querySelectorAll(`.card[data-pk="${p}"]`).forEach(c=>{unobs(c);c.remove()});toast("تم الحظر");
}
function unblock(p){blocked.delete(p);ls("blk",JSON.stringify([...blocked]));clearTag();toast("أُلغي الحظر")}
function postMenu(ev){
  const b=$("#ab");b.replaceChildren();const st=el("div",{id:"st"});
  if(ev.pubkey==pk){
    const ta=el("textarea",{rows:4,value:ev.content,hidden:true});
    const sv=el("button",{className:"b",textContent:"حفظ التعديل",hidden:true,onclick:async()=>{
      const t=ta.value.trim();if(!t&&!media(ev)[0])return;
      try{await editPost(ev,t);$("#dAct").close()}catch(e){st.textContent="تعذّر التعديل: "+(e&&e.message||e)}
    }});
    const c=document.querySelector(`.card[data-id="${ev.id}"]`),hid=!!(c&&c.dataset.hid);
    b.append(el("button",{className:"b g",textContent:"✎ تعديل المنشور",onclick:()=>{ta.hidden=sv.hidden=false}}),ta,sv,
      el("button",{className:"b g",textContent:hid?"👁 إظهار المنشور للجميع":"🙈 إخفاء المنشور عن الآخرين",onclick:async()=>{try{await toggleHid(ev);$("#dAct").close()}catch(e){st.textContent="تعذّر التنفيذ: "+(e&&e.message||e)}}}),
      el("button",{className:"b dl",textContent:"🗑 حذف المنشور",onclick:async()=>{if(!confirm("حذف هذا المنشور؟"))return;try{await delEv(ev);$("#dAct").close()}catch(e){st.textContent="تعذّر الحذف: "+(e&&e.message||e)}}}),st);
  }else b.append(el("button",{className:"b g",textContent:"👤 عرض الملف الشخصي",onclick:()=>{$("#dAct").close();openProf(ev.pubkey)}}),
    el("button",{className:"b dl",textContent:"🚫 حظر المستخدم",onclick:()=>{if(confirm("حظر هذا المستخدم؟ لن ترى منشوراته.")){block(ev.pubkey);$("#dAct").close()}}}));
  {const m=media(ev);if(m&&m[0])b.prepend(el("button",{className:"b",textContent:m[1]==="i"?"⬇ حفظ الصورة في المعرض":"⬇ حفظ الفيديو في المعرض",onclick:()=>{$("#dAct").close();saveMedia([m[0],...(Array.isArray(m[2])?m[2]:[])])}}))}
  $("#dAct").showModal();
}
$("#xRx").onclick=()=>$("#dRx").close();$("#xSh").onclick=()=>$("#dSh").close();
{const m=location.hash.match(/^#post=([0-9a-f]{64}|(?:note|nevent)1[a-z0-9]+)/);let id=m&&m[1];if(id&&!/^[0-9a-f]{64}$/.test(id))try{const d=NT.nip19.decode(id);id=d.type=="note"?d.data:d.data.id}catch{id=null}
  if(id)sub("dl",[{ids:[id]}],e=>{addCard(e);setTimeout(()=>{const c=document.querySelector(`.card[data-id="${e.id}"]`);c&&c.scrollIntoView()},700)})}
{const m=location.hash.match(/^#u=((?:npub|nprofile)1\w+)/);if(m)try{const d=NT.nip19.decode(m[1]);openProf(d.type=="npub"?d.data:d.data.pubkey)}catch{}}
$("#nExplore").onclick=openExplore;$("#tS").onclick=openExplore;$("#nNotif").onclick=openNotif;
document.head.append(el("link",{rel:"icon",href:LOGO}));
$("#sg").onclick=()=>{
  const v=$("#si").value.trim();if(!v)return;
  if(/^npub1/.test(v)){try{$("#dS").close();openProf(NT.nip19.decode(v).data)}catch{}return}
  showTag(v.replace(/^#/,"").toLowerCase());
};

// Install control is available only in the Account/Settings list.
let kalimatInstallPrompt=null;
const KALIMAT_INSTALLED_KEY="kalimat-installed-v1";
function isKalimatStandalone(){
  return window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone===true;
}
function isKalimatInstalled(){
  try{return isKalimatStandalone() || localStorage.getItem(KALIMAT_INSTALLED_KEY)==="1"}catch{return isKalimatStandalone()}
}
function refreshInstallEntry(){
  const entry=document.getElementById("installAccountEntry");
  if(entry)entry.hidden=isKalimatInstalled();
}
async function installKalimatApp(){
  if(isKalimatInstalled()){
    refreshInstallEntry();
    return;
  }
  if(kalimatInstallPrompt){
    kalimatInstallPrompt.prompt();
    try{
      const choice=await kalimatInstallPrompt.userChoice;
      // The entry is hidden only after appinstalled fires or standalone mode is detected.
    }catch{}
    kalimatInstallPrompt=null;
    return;
  }
  diagnoseInstall();
}
window.addEventListener("beforeinstallprompt",event=>{
  event.preventDefault();
  kalimatInstallPrompt=event;try{localStorage.removeItem(KALIMAT_INSTALLED_KEY)}catch{}refreshInstallEntry();
});
window.addEventListener("appinstalled",()=>{
  kalimatInstallPrompt=null;
  try{localStorage.setItem(KALIMAT_INSTALLED_KEY,"1")}catch{}
  refreshInstallEntry();
  if(typeof toast==="function")toast("تم تثبيت تطبيق kalimat");
});
window.addEventListener("pageshow",refreshInstallEntry);
refreshInstallEntry();

async function diagnoseInstall(){
  const rows=[],add=(ok,t,h)=>rows.push([ok,t,h]);
  const get=async u=>{try{return await fetch(u,{cache:"no-store"})}catch{return null}};
  add(location.protocol==="https:","الموقع يعمل عبر https","افتح الموقع من رابط https وليس من ملف على الهاتف");
  let man=null;const mr=await get("manifest.webmanifest");
  if(mr&&mr.ok){try{man=await mr.json()}catch{}}
  add(!!man,"ملف manifest.webmanifest","غير موجود أو غير صالح: ارفعه إلى المجلد الرئيسي بجانب index.html");
  for(const ic of (man&&man.icons)||[{src:"icon-192.png"},{src:"icon-512.png"}]){
    const r=await get(ic.src);
    add(!!(r&&r.ok&&(r.headers.get("content-type")||"").startsWith("image")),"الأيقونة "+ic.src,"غير موجودة: ارفع "+ic.src+" إلى المجلد الرئيسي بنفس الاسم");
  }
  const sr=await get("sw.js");add(!!(sr&&sr.ok),"ملف sw.js","غير موجود: ارفعه إلى المجلد الرئيسي");
  let reg=null,err="";
  try{reg=await navigator.serviceWorker.register("sw.js")}catch(e){err=(e&&e.message)||"تعذّر التسجيل"}
  add(!!reg,"تسجيل خدمة العمل",err);
  const ready=!!kalimatInstallPrompt;
  const bad=rows.filter(r=>!r[0]);
  let d=document.getElementById("dInst");
  if(!d){d=el("dialog",{id:"dInst"});document.body.append(d)}
  d.replaceChildren(el("h2",{textContent:"فحص تثبيت التطبيق"}),
    ...rows.map(([ok,t,h])=>el("div",{className:"cm"},el("div",{className:"cb"},el("p",{textContent:(ok?"✅ ":"❌ ")+t}),...(ok?[]:[el("small",{className:"dt",textContent:h})])))),
    el("p",{className:"w",textContent:bad.length?"أصلح البنود ❌ ثم أعد المحاولة.":ready?"كل شيء سليم. أغلق هذه النافذة واضغط زر التثبيت.":"الملفات سليمة لكن Chrome لم يعرض نافذة التثبيت بعد. أعد تحميل الصفحة وانتظر ثوانٍ ثم اضغط الزر، أو افتح ⋮ واختر «تثبيت التطبيق». وإن لم يظهر فاحذف أي اختصار أو تطبيق kalimat قديم من الشاشة وامسح بيانات الموقع من إعدادات Chrome ثم أعد المحاولة."}),
    el("button",{className:"b g",textContent:"إغلاق",onclick:()=>d.close()}));
  d.showModal();
}
function makeInstallBtn(){
  const b=el("button",{type:"button",id:"installAccountEntry",className:"install-pill",textContent:"⬇ تثبيت التطبيق",ariaLabel:"تثبيت تطبيق kalimat"});
  b.onclick=()=>installKalimatApp();b.hidden=isKalimatInstalled();return b;
}
if("serviceWorker" in navigator&&/^https?:$/.test(location.protocol))(()=>{const r=()=>navigator.serviceWorker.register("sw.js").catch(()=>{});document.readyState==="complete"?r():window.addEventListener("load",r)})();
document.addEventListener("gesturestart",e=>e.preventDefault());
document.addEventListener("touchmove",e=>{if(e.touches&&e.touches.length>1)e.preventDefault()},{passive:false});
RELAYS.forEach(open1);
sub("feed",[{kinds:[1,6,16,20,21,22],"#t":[TAG],limit:50}],addCard);
ui();
/* استعادة الجلسة: خزنة مشفرة → ترحيل مفتاح قديم نصي → جلسة مؤقتة */
(async function bootKey(){
  try{
    if(KVault.meta()){askUnlock();return}
    const dk=await KVault.unlockDevice();
    if(dk){setKey(dk);return}
    const old=KVault.legacy();
    if(old){
      const d=NT.nip19.decode(old);
      if(d.type=="nsec"){setKey(d.data);try{await KVault.saveDevice(d.data,pk);KVault.clearLegacy()}catch{askSavePassword(d.data)}return}
    }
    const t=KVault.sessionLoad();if(t)setKey(t);
  }catch{}
})();
