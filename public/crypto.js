// End-to-end locking. Orders, replies and screenshots are encrypted with a key made from the PC code, which
// never goes to any server. Without it nobody, not even someone inside the Google account, can read them or
// give the PC an order. pc side: remote.py, which must match this exactly.
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const cleanCode = (code) =>
  String(code).toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");

const toBase64 = (bytes) => {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
};
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export async function makeKey(code, device) {
  const raw = await crypto.subtle.digest("SHA-256", encoder.encode("nova-remote-v1|" + device + "|" + cleanCode(code)));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);  // cannot be read back
}

const params = (iv, device, channel) => ({ name: "AES-GCM", iv, additionalData: encoder.encode(device + "|" + channel) });

export async function seal(key, device, channel, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(params(iv, device, channel), key, encoder.encode(JSON.stringify(value)));
  return toBase64(iv) + "." + toBase64(new Uint8Array(sealed));
}

// null when it was not sealed with this key, for this PC and this channel
export async function unseal(key, device, channel, text) {
  try {
    const [iv, sealed] = String(text).split(".");
    const plain = await crypto.subtle.decrypt(params(fromBase64(iv), device, channel), key, fromBase64(sealed));
    return JSON.parse(decoder.decode(plain));
  } catch (_) {
    return null;
  }
}

/* keys are kept in IndexedDB as objects the page can use but never export */
function database() {
  return new Promise((done, failed) => {
    const request = indexedDB.open("nova", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("keys");
    request.onsuccess = () => done(request.result);
    request.onerror = () => failed(request.error);
  });
}

async function keyStore(mode, work) {
  const db = await database();
  try {
    return await new Promise((done, failed) => {
      const transaction = db.transaction("keys", mode);
      const request = work(transaction.objectStore("keys"));
      transaction.oncomplete = () => done(request.result);
      transaction.onerror = () => failed(transaction.error);
    });
  } finally {
    db.close();
  }
}

export const keys = {
  get: (name) => keyStore("readonly", (s) => s.get(name)).catch(() => undefined),
  set: (name, key) => keyStore("readwrite", (s) => s.put(key, name)).catch(() => undefined),
  delete: (name) => keyStore("readwrite", (s) => s.delete(name)).catch(() => undefined),
  clear: () => keyStore("readwrite", (s) => s.clear()).catch(() => undefined)
};
