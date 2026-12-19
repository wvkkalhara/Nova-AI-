// End-to-end locking. Orders, replies and screenshots are encrypted with a key made from the PC code, which
// never goes to any server. Without it nobody, not even someone inside the Google account, can read them or
// give the PC an order. pc side: seal.py, which must match this exactly.
// Version 1 (SHA-256 key, "iv.ciphertext") is still read, so a PC that has not updated keeps working. Version 2
// (HKDF key, "2.iv.ciphertext", padded) is what a PC on protocol 2 asks for.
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

const SALT = encoder.encode("nova-remote-salt-v2");
// both generations of one code: {k1, k2}
export async function makeKeys(code, device) {
  const k1 = await makeKey(code, device);
  const base = await crypto.subtle.importKey("raw", encoder.encode(cleanCode(code)), "HKDF", false, ["deriveKey"]);
  const k2 = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: SALT, info: encoder.encode("nova-remote|v2|" + device) },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  return { k1, k2 };
}

const pad = (bytes) => {
  const step = bytes.length <= 4096 ? 256 : 4096;
  const out = new Uint8Array(bytes.length + ((step - (bytes.length % step)) % step)).fill(32);
  out.set(bytes);
  return out;
};
const params2 = (iv, device, channel) => ({ name: "AES-GCM", iv, additionalData: encoder.encode(device + "|" + channel + "|2") });

export async function seal2(key, device, channel, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(params2(iv, device, channel), key, pad(encoder.encode(JSON.stringify(value))));
  return "2." + toBase64(iv) + "." + toBase64(new Uint8Array(sealed));
}

export async function unseal2(key, device, channel, text) {
  try {
    const [label, iv, sealed] = String(text).split(".");
    if (label !== "2") return null;
    const plain = await crypto.subtle.decrypt(params2(fromBase64(iv), device, channel), key, fromBase64(sealed));
    return JSON.parse(decoder.decode(plain));
  } catch (_) {
    return null;
  }
}

// {value, version}, or null when it was not sealed with this code for this PC and this channel. `keys` is {k1, k2}
// (either may be missing: a phone linked before version 2 has only k1).
export async function unsealAny(keys, device, channel, text) {
  if (!keys || typeof text !== "string") return null;
  if (text.startsWith("2.")) {
    const value = keys.k2 ? await unseal2(keys.k2, device, channel, text) : null;
    return value === null ? null : { value, version: 2 };
  }
  const value = keys.k1 ? await unseal(keys.k1, device, channel, text) : null;
  return value === null ? null : { value, version: 1 };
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
  // what is stored is {k1, k2}; a key saved by the first version is a bare key and becomes {k1}
  async get(name) {
    const found = await keyStore("readonly", (s) => s.get(name)).catch(() => undefined);
    if (!found) return undefined;
    return found.k1 || found.k2 ? found : { k1: found, k2: null };
  },
  set: (name, pair) => keyStore("readwrite", (s) => s.put(pair, name)).catch(() => undefined),
  delete: (name) => keyStore("readwrite", (s) => s.delete(name)).catch(() => undefined),
  clear: () => keyStore("readwrite", (s) => s.clear()).catch(() => undefined)
};
