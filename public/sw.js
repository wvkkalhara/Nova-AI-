// Makes it installable and lets the page open on a poor connection. The network is always tried first, so an
// update is never held back. Only this site's own files are kept: nothing from your PC is ever cached here.
const CACHE = "nova-v3";
const SHELL = ["/", "/app.js", "/alerts.js", "/crypto.js", "/firebase.js", "/style.css", "/icon-192.png",
               "/manifest.webmanifest"];
// alerts.js registers this file once more for each PC that sends alerts, under /alerts/<PC>/
const PC = (self.registration.scope.match(/\/alerts\/([\w-]{1,64})\/$/) || [])[1];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== location.origin || !SHELL.includes(url.pathname) || url.search) return;
  event.respondWith(fetch(event.request).then((answer) => {
    if (answer.ok) {
      const copy = answer.clone();
      caches.open(CACHE).then((cache) => cache.put(event.request, copy));
    }
    return answer;
  }).catch(() => caches.match(event.request)));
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
