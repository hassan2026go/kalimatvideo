/* config.js — إعدادات المشروع التي تتغير بتغيّر المالك.
   ADMIN_NPUB: المعرّف العام (npub) للمشرف. هو عام وآمن للنشر؛ المفتاح الخاص لا يوضع هنا أبداً.
   لتغيير المشرف: أنشئ مفتاحاً جديداً، انسخ npub الخاص به، والصقه هنا، ثم انشر. */
window.KALIMAT_CONFIG = {
  ADMIN_NPUB: "npub1rvrsxzqxca27x60qqlrryhjpqrdn3ztws6kn2myr4jctsnc8refswagqy4",
  /* عنوان بوابة الإشعارات (Cloudflare Worker)، مثل: "https://kalimat-push.NAME.workers.dev"
     اتركه فارغاً لتعطيل الإشعارات الفورية. الشرح في worker/README.md */
  PUSH_URL: "https://kalimat-push.non1975-com.workers.dev"
};
