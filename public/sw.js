// Makes it installable and lets the page open on a poor connection. Only this site's own files (and the pinned,
// versioned Firebase libraries) are kept: nothing from your PC is ever cached here.
// Updates: the network is tried first (3.5 seconds), only then the copy; every release changes CACHE, which
// throws every older cache away, and a file is kept only if it came back as it should (status 200, the right kind).
const CACHE = "nova-v4";
const SHELL = ["/", "/app.js", "/logic.js", "/applock.js", "/alerts.js", "/crypto.js", "/firebase.js", "/boot.js",
               "/theme.js", "/style.css", "/icon-192.png", "/manifest.webmanifest"];
const LIBRARY = "https://www.gstatic.com/firebasejs/12.19.0/";  // one fixed version: its files never change
const KIND = { "/": /html/, "/app.js": /javascript/, "/logic.js": /javascript/, "/applock.js": /javascript/,
  "/alerts.js": /javascript/, "/crypto.js": /javascript/, "/firebase.js": /javascript/, "/boot.js": /javascript/,
  "/theme.js": /javascript/, "/style.css": /css/, "/icon-192.png": /image\/png/, "/manifest.webmanifest": /json/ };
const WAIT = 3500;
// alerts.js registers this file once more for each PC that sends alerts, under /alerts/<PC>/
const PC = (self.registration.scope.match(/\/alerts\/([\w-]{1,64})\/$/) || [])[1];

const good = (answer, kind) => answer && answer.status === 200 && (answer.type === "basic" || answer.type === "cors")
  && (!kind || kind.test(answer.headers.get("content-type") || ""));

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (event) => event.waitUntil(
  caches.keys().then((names) => Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name))))
    .then(() => self.clients.claim())));

function fromNetworkFirst(request, kind) {
  const copy = () => caches.match(request, { cacheName: CACHE });  // only this release's cache, never an older one
  const timer = new Promise((done) => setTimeout(() => done(null), WAIT));
  const net = fetch(request).then((answer) => {
    if (good(answer, kind)) {
      const keep = answer.clone();
      caches.open(CACHE).then((cache) => cache.put(request, keep));
    }
    return answer;
  });
  // a slow network loses to the copy, but is still allowed to finish and refresh it
  return Promise.race([net, timer.then(() => copy().then((found) => found || net))]).catch(() => copy().then((found) => found || Response.error()));
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin === location.origin) {
    if (url.search || !SHELL.includes(url.pathname)) return;
    return event.respondWith(fromNetworkFirst(request, KIND[url.pathname]));
  }
  if (request.url.startsWith(LIBRARY)) {  // the pinned Firebase files: the copy first, they cannot change
    event.respondWith(caches.match(request, { cacheName: CACHE }).then((found) => found || fetch(request).then((answer) => {
      if (good(answer, /javascript/)) {
        const keep = answer.clone();
        caches.open(CACHE).then((cache) => cache.put(request, keep));
      }
      return answer;
    })));
  }
});

// An alert from the PC. It carries no words, so it says the same every time and the app shows what it is about.
// It must always be shown: browsers, iPhone most of all, withdraw alerts from a site that stays silent.
self.addEventListener("push", (event) => event.waitUntil(self.registration.showNotification("Nova needs you", {
  body: "Tap to see what your PC wants.", icon: "/icon-192.png", tag: "nova-" + (PC || "pc"), renotify: true
})));

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((open) => {
    if (!open.length) return self.clients.openWindow(PC ? "/#pc=" + PC : "/");
    if (PC) open[0].postMessage({ openPc: PC });
    return open[0].focus();
  }));
});
