// Alerts: this device is told that Nova needs you, even with the page closed (Web Push). An alert is empty, so
// nothing about your PC goes through the browser's push service. PC side: push.py.
// Each PC signs its alerts with its own key, and a browser allows one key per service worker, so each PC gets its
// own service worker registration, told apart by its "scope".
const scope = (device) => "/alerts/" + device + "/";

export const supported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

// iPhone and iPad only allow alerts for a page that was added to the Home Screen
export const needsInstall = () =>
  (/iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1))
  && !navigator.standalone && !matchMedia("(display-mode: standalone)").matches;

const bytes = (text) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const same = (buffer, wanted) => {
  const have = new Uint8Array(buffer || []);
  return have.length === wanted.length && have.every((value, i) => value === wanted[i]);
};

// the short print of an address that the PC lists for the phones it alerts
export async function mark(endpoint) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  return Array.from(new Uint8Array(hash).slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function registration(device) {
  const found = await navigator.serviceWorker.getRegistration(scope(device));
  // without one of its own, the browser answers with the site's main one
  return found && found.scope === location.origin + scope(device) ? found : null;
}

export async function subscription(device) {
  const found = await registration(device);
  return found && found.pushManager ? found.pushManager.getSubscription() : null;
}

function ready(found) {
  if (found.active) return Promise.resolve(found);
  const worker = found.installing || found.waiting;
  return new Promise((done, failed) => {
    const check = () => {
      if (worker.state === "activated") done(found);
      else if (worker.state === "redundant") failed(new Error("not installed"));
    };
    worker.addEventListener("statechange", check);
    check();
  });
}

// null when the person said no. Call it straight from a tap: iPhone and Firefox ignore the question otherwise.
export async function turnOn(device, pushKey) {
  if ((await Notification.requestPermission()) !== "granted") return null;
  const found = await ready(await navigator.serviceWorker.register("/sw.js", { scope: scope(device) }));
  const key = bytes(pushKey);
  let sub = await found.pushManager.getSubscription();
  if (sub && !same(sub.options && sub.options.applicationServerKey, key)) {  // made for a key the PC no longer has
    await sub.unsubscribe();
    sub = null;
  }
  return sub || found.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
}

async function drop(found) {
  const sub = found.pushManager ? await found.pushManager.getSubscription() : null;
  if (sub) await sub.unsubscribe();
  await found.unregister();
  return sub ? sub.endpoint : null;
}

// the address the PC should forget, or null when there was none
export async function turnOff(device) {
  if (!("serviceWorker" in navigator)) return null;
  const found = await registration(device);
  return found ? drop(found) : null;
}

export async function offAll() {
  if (!("serviceWorker" in navigator)) return;
  for (const found of await navigator.serviceWorker.getRegistrations()) {
    if (found.scope.startsWith(location.origin + "/alerts/")) await drop(found);
  }
}
