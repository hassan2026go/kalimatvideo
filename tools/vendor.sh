#!/usr/bin/env sh
# يجلب مكتبات الطرف الثالث بإصدارات ثابتة من npm إلى vendor/ ليخدمها موقعك بنفسه (بلا CDN وقت التشغيل).
# التشغيل: sh tools/vendor.sh   (يحتاج node/npm)
set -eu
cd "$(dirname "$0")/.."
NOSTR=2.10.4
HLS=1.5.13
rm -rf vendor .vtmp && mkdir -p vendor .vtmp
cd .vtmp
npm pack "nostr-tools@$NOSTR" --silent >/dev/null
tar xzf "nostr-tools-$NOSTR.tgz" && cp package/lib/nostr.bundle.js ../vendor/nostr.bundle.js
rm -rf package
npm pack "hls.js@$HLS" --silent >/dev/null
tar xzf "hls.js-$HLS.tgz" && cp package/dist/hls.min.js ../vendor/hls.min.js
cd .. && rm -rf .vtmp
ls -l vendor
