/* config.js — إعدادات المشروع التي تتغير بتغيّر المالك.
   ADMIN_NPUB: المعرّف العام (npub) للمشرف. هو عام وآمن للنشر؛ المفتاح الخاص لا يوضع هنا أبداً.
   لتغيير المشرف: أنشئ مفتاحاً جديداً، انسخ npub الخاص به، والصقه هنا، ثم انشر. */
window.KALIMAT_CONFIG = {
  ADMIN_NPUB: "npub1rvrsxzqxca27x60qqlrryhjpqrdn3ztws6kn2myr4jctsnc8refswagqy4",
  /* عنوان بوابة الإشعارات (Cloudflare Worker)، مثل: "https://kalimat-push.NAME.workers.dev"
     اتركه فارغاً لتعطيل الإشعارات الفورية. الشرح في worker/README.md */
  PUSH_URL: "",
  /* عنوان هوية التطبيق على نوستر (NIP-89)، يظهر بعد تشغيل tools/identity.html:
     مثل "31990:<مفتاح-الحساب-الرسمي-hex>:kalimat". اتركه فارغاً قبل ذلك. */
  /* مرحّلات عامة إضافية يُبثّ إليها كل منشور عام (نص/صورة/فيديو) تلقائياً من كل مستخدم، ليراه أكبر عدد ممكن
     في تغذية "Global". الفاشل منها لا يضر. راجع حالتها دورياً في nostr.watch وعدّل القائمة. */
  BROADCAST_RELAYS: ["wss://relay.nostr.band", "wss://offchain.pub", "wss://relay.snort.social", "wss://nostr.mom", "wss://purplerelay.com"],
  /* عنوان خادم الجسر (Cloudflare Worker) الذي يبثّ المنشورات العامة لمرحّلات كثيرة ويعيد نشرها من حساب كلمات.
     مثل "https://kalimat-bridge.NAME.workers.dev" — الشرح في worker/BRIDGE.md. اتركه فارغاً فيبقى البثّ من التطبيق نفسه. */
  BRIDGE_URL: "",
  HANDLER_ADDR: "31990:261da268aca26a25a34d4c7acf3fdeeaa8507bfb1243dc11f737f20b343b2d3f:kalimat"
};
