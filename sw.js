// Service Worker: アプリ本体をキャッシュしてオフラインでも起動できるようにする。
// 方針: ネットワーク優先（常に最新）→ 失敗したらキャッシュ。ファイルを追加したら SHELL と VERSION を更新する。
const VERSION = 'tm-v1.0.17';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest',
  'css/style.css', 'css/planner.css', 'css/money.css', 'css/journal.css', 'css/album.css', 'css/works.css', 'css/book.css', 'css/slideshow.css', 'css/vlog.css', 'css/gallery.css', 'css/map.css', 'css/settings.css', 'css/stay.css',
  'js/app.js', 'js/db.js', 'js/ui.js', 'js/exif.js', 'js/backup.js', 'js/sample.js', 'js/about.js', 'js/legal.js', 'js/pwa.js', 'js/native.js', 'js/ads.js', 'js/ads-config.js',
  'js/i18n.js',
  'js/locales/en/common.js', 'js/locales/en/plan.js', 'js/locales/en/journal.js', 'js/locales/en/works.js', 'js/locales/en/movie.js',
  'js/locales/zh-Hant/common.js', 'js/locales/zh-Hant/plan.js', 'js/locales/zh-Hant/journal.js', 'js/locales/zh-Hant/works.js', 'js/locales/zh-Hant/movie.js',
  'js/locales/zh-Hans/common.js', 'js/locales/zh-Hans/plan.js', 'js/locales/zh-Hans/journal.js', 'js/locales/zh-Hans/works.js', 'js/locales/zh-Hans/movie.js',
  'js/locales/ko/common.js', 'js/locales/ko/plan.js', 'js/locales/ko/journal.js', 'js/locales/ko/works.js', 'js/locales/ko/movie.js',
  'js/views/planner.js', 'js/views/money.js', 'js/views/journal.js', 'js/views/journal/quick.js', 'js/views/journal/home-shot.js', 'js/views/album.js', 'js/views/works.js', 'js/views/book.js',
  'js/views/book/plan.js', 'js/views/book/themes.js', 'js/views/book/render.js', 'js/views/book/pdf.js', 'js/views/slideshow.js',
  'js/views/gallery.js', 'js/views/map.js', 'js/views/settings.js', 'js/views/stay.js',
  'js/views/vlog.js', 'js/views/vlog/engine.js', 'js/views/vlog/export.js', 'js/views/vlog/auto.js', 'js/views/vlog/bgm.js',
  'fonts/MPLUSRounded1c-500.woff2', 'fonts/MPLUSRounded1c-800.woff2',
  'fonts/ZenOldMincho-600.woff2', 'fonts/ShipporiMincho-500.woff2', 'fonts/ZenKakuGothicNew-500.woff2', 'fonts/ZenKakuGothicNew-700.woff2',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/favicon.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return; // 外部（Google マップ等）は触らない
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    try {
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return res;
    } catch {
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      if (req.mode === 'navigate') return cache.match('index.html');
      return Response.error();
    }
  })());
});
