// An optional lock for this phone's copy of Nova: the phone's own fingerprint, face or screen lock (WebAuthn,
// platform authenticator) before the app opens or after it was away. It is checked by the phone only, nothing goes
// to a server. It stops a person who picks up your unlocked phone from using Nova; it is not a defence against
// someone who can change the page itself.
const KEY = "nova-lock";
const random = (n) => crypto.getRandomValues(new Uint8Array(n));
const text = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const bytes = (value) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));

export const supported = () => !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.create);
export const enabled = () => { try { return !!localStorage.getItem(KEY); } catch (_) { return false; } };

export async function enable() {
  const made = await navigator.credentials.create({ publicKey: {
    challenge: random(32), rp: { name: "Nova", id: location.hostname },
    user: { id: random(16), name: "nova", displayName: "Nova" },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "discouraged" },
    timeout: 60000
  } });
  localStorage.setItem(KEY, text(made.rawId));
}

export async function verify() {
  const id = localStorage.getItem(KEY);
  if (!id) return true;
  await navigator.credentials.get({ publicKey: {
    challenge: random(32), rpId: location.hostname, userVerification: "required", timeout: 60000,
    allowCredentials: [{ type: "public-key", id: bytes(id) }]
  } });
  return true;
}

export const disable = () => { try { localStorage.removeItem(KEY); } catch (_) { /* nothing to remove */ } };
