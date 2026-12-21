# موقع NIP-05 لنطاق hassan2026go.github.io

عنوان NIP-05 (مثل kalimat@hassan2026go.github.io) يبحث عن الملف في جذر النطاق:
  https://hassan2026go.github.io/.well-known/nostr.json
ومستودع التطبيق kalimatvideo يُخدَّم تحت /kalimatvideo/ فقط، فلا يستطيع تقديم هذا الملف.

الخطوات:
1. أنشئ في GitHub مستودعاً **عاماً** اسمه بالضبط:  hassan2026go.github.io
2. ارفع إليه محتويات هذا المجلد كلها (بما فيها المجلد المخفي .well-known وملف .nojekyll).
3. فعّل Pages للمستودع (Settings → Pages → Deploy from a branch → main).
4. افتح tools/identity.html من تطبيقك، انشر الهوية، وانسخ الناتج إلى nostr.json (المفتاح hex لا npub).
5. تحقق بفتح الرابط أعلاه في المتصفح: يجب أن يظهر JSON.
(GitHub Pages يرسل ترويسة CORS المطلوبة لتتحقق منها تطبيقات الويب.)
