/* PDF Workbench service worker: makes the editor load fast and work offline.
   Pages and scripts: network first (so a new release shows up at once and pages and scripts never
   mismatch), cached copy when offline.
   Fonts and icons: served from cache and refreshed in the background.
   Text-recognition engine from jsDelivr: cached after first use so scanned-page editing works offline.
   Documents are never fetched or cached: they are opened from the user's disk. */
var VERSION = "pw-v7";
var CORE = [
  "./", "index.html", "privacy.html", "terms.html", "about.html", "manifest.webmanifest",
  "vendor/pdf.min.js", "vendor/pdf.worker.min.js", "vendor/pdf-lib.min.js",
  "fonts/bricolage-grotesque.woff2", "fonts/instrument-sans-latin-400-normal.woff2",
  "fonts/instrument-sans-latin-500-normal.woff2", "fonts/instrument-sans-latin-600-normal.woff2",
  "fonts/instrument-sans-latin-700-normal.woff2", "fonts/dancing-script-latin-600-normal.woff2",
  "icons/icon.svg", "icons/icon-192.png",
  "studio.js", "tools.js", "loads.js", "vendor/fontkit.min.js", "vendor/qrcode.js", "vendor/jszip.min.js", "vendor/docx-preview.min.js",
  "vendor/fonts/NotoSans-400Regular.ttf", "vendor/fonts/NotoSans-700Bold.ttf"
];

self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(VERSION).then(function (c) { return c.addAll(CORE); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== VERSION && k !== "pw-ocr"; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET") return;
  var url = new URL(req.url);

  if (url.origin === "https://cdn.jsdelivr.net") {
    e.respondWith(caches.open("pw-ocr").then(function (c) {
      return c.match(req).then(function (hit) {
        return hit || fetch(req).then(function (res) { if (res.ok) c.put(req, res.clone()); return res; });
      });
    }));
    return;
  }
  if (url.origin !== self.location.origin) return;

  if (req.mode === "navigate" || /\.(html?|js|webmanifest)$/.test(url.pathname) || url.pathname.endsWith("/")) {
    e.respondWith(fetch(req).then(function (res) {
      if (res.ok) { var copy = res.clone(); caches.open(VERSION).then(function (c) { c.put(req, copy); }); }
      return res;
    }).catch(function () {
      return caches.match(req, { ignoreSearch:true }).then(function (hit) { return hit || (req.mode === "navigate" ? caches.match("index.html") : Response.error()); });
    }));
    return;
  }

  e.respondWith(caches.open(VERSION).then(function (c) {
    return c.match(req, { ignoreSearch:true }).then(function (hit) {
      var net = fetch(req).then(function (res) { if (res.ok) c.put(req, res.clone()); return res; }).catch(function () { return hit; });
      return hit || net;
    });
  }));
});
