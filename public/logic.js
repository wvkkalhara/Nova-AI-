// Small pure functions the page relies on. They touch no page, no network and no storage, so node can test them
// (tests/test_mobile_web.py). The PC's side of anything shared is in remote.py and mobile.py.

export const PROTO = 2;               // what this page speaks; an older PC answers with less, a newer one with more
export const ONLINE_MS = 40000;       // a PC on protocol 2 says it is there every 15 seconds
export const ONLINE_OLD_MS = 80000;   // protocol 1 said it every 25
export const SERIOUS_PHRASE = "yes do it";
export const MAX_ORDER = 2000;

// the letters the PC code is made of: the same cleaning as the PC does (O is 0, I and L are 1)
export const cleanCode = (code) =>
  String(code).toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");

// What to say about a PC: online, or why it is not. `state` is its unlocked state box (or null).
export function presence(device, state, now) {
  if (!device) return { online: false, why: "gone", words: "Not found" };
  const limit = state && state.proto >= 2 ? ONLINE_MS : ONLINE_OLD_MS;
  const seen = device.seen || 0;
  if (seen && now - seen < limit) {
    if (state && state.locked) return { online: true, locked: true, why: "locked", words: "Online, but the screen is locked" };
    if (state && state.listening === false) return { online: true, why: "deaf", words: "Online, but not listening yet" };
    return { online: true, why: "", words: "Online" };
  }
  if (!seen) return { online: false, why: "closed", words: "Offline: Nova is closed or the phone link is off" };
  return { online: false, why: "lost", words: "No contact for " + agoWords(now - seen) + ": asleep, off, or no internet" };
}

export function agoWords(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return s + " seconds";
  const m = Math.round(s / 60);
  if (m < 90) return m + " minutes";
  const h = Math.round(m / 60);
  if (h < 48) return h + " hours";
  return Math.round(h / 24) + " days";
}

// "12:04", with the day when it was not today
export function clock(ms, now, locale) {
  const d = new Date(ms);
  const time = d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  return new Date(now).toDateString() === d.toDateString() ? time : d.toLocaleDateString(locale, { day: "numeric", month: "short" }) + " " + time;
}
export const dayKey = (ms) => new Date(ms).toDateString();

// words and web addresses of a message: [{t: "text"} | {t: "text", href: "https://..."}]. Only http and https.
export function linkify(text) {
  const out = [];
  let last = 0;
  const re = /https?:\/\/[^\s<>"]+/g;
  let m;
  while ((m = re.exec(String(text)))) {
    let url = m[0].replace(/[.,;:!?)\]}'"]+$/, "");
    let ok = null;
    try {
      const parsed = new URL(url);
      ok = parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null;
      // an address with a name in front of the @, a look-alike (punycode) name, or hidden-direction marks is shown as
      // plain words: what is written and where it goes must be the same thing
      if (ok && (parsed.username || parsed.password || /(^|\.)xn--/i.test(parsed.hostname)
                 || /[\u0000-\u001f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/.test(url))) ok = null;
    } catch (_) { ok = null; }
    if (!ok) continue;
    if (m.index > last) out.push({ t: text.slice(last, m.index) });
    out.push({ t: url, href: ok });
    last = m.index + url.length;
    re.lastIndex = last;
  }
  if (last < text.length) out.push({ t: text.slice(last) });
  return out.length ? out : [{ t: String(text) }];
}

// Long replies come in pieces: {part: [2, 3]} follows {part: [1, 3]}. Is this one the next piece of the open one?
export function continues(open, entry) {
  return !!(open && entry.part && entry.part[0] > 1 && open.role === entry.role
    && open.total === entry.part[1] && open.next === entry.part[0]);
}

// A state older than the one already shown is a copy someone replayed (or a stale cache): ignore it. `at` is the PC's
// clock in ms and keeps growing across restarts (the counter `n` starts again then), so it decides; `n` is the fallback.
export function newer(have, state) {
  if (!state || typeof state !== "object") return false;
  if (!have) return true;
  if (typeof state.at === "number" && typeof have.at === "number") return state.at >= have.at;
  if (typeof state.n === "number" && typeof have.n === "number") return state.n >= have.n;
  return true;
}

// A choice that only backs out never needs the typed words (the PC's mobile.py safe_choice says the same)
export const safeChoice = (value) => /^\s*(?:no|nope|cancel|don['\u2019]?t|stop|keep|skip|leave|never|not|abort|back|later|wait)(?:[\s,]+(?:the|this|that|it|one|them|both|all|these|those|now|yet|thanks|please|files?|copy|copies|version|original|existing|everything|for|mind|off|problem)){0,4}[\s.!]*$/i.test(String(value || "").slice(0, 200));

// Is what was typed enough to allow a serious question?
export const phraseOk = (typed, wanted) =>
  String(typed || "").toLowerCase().split(/\s+/).filter(Boolean).join(" ").replace(/^[\s.!]+|[\s.!]+$/g, "") === (wanted || SERIOUS_PHRASE);

// The buttons for a question. A kind this page does not know still gets Allow and Don't.
export function choices(ask) {
  if (!ask) return [];
  if (ask.kind === "approve") return [["Allow", "yes", "primary"], ["Don't", "no", ""]];
  if (ask.kind === "plan") return [["Go", "go", "primary"], ["Cancel", "cancel", ""]];
  const options = (ask.options || []).map((o) => [o, o, ""]);
  if (options.length) return options;
  return ask.kind && ask.kind !== "ask" && ask.kind !== "question" && ask.kind !== "text" ? [["Allow", "yes", "primary"], ["Don't", "no", ""]] : [];
}

export const countdown = (exp, now) => (exp ? Math.max(0, Math.round((exp - now) / 1000)) : null);

export function authMessage(code) {
  const known = {
    "auth/network-request-failed": "No connection. Check your internet and try again.",
    "auth/popup-blocked": "Your browser blocked the sign-in window. Allow pop-ups for this site and try again.",
    "auth/cancelled-popup-request": "",
    "auth/popup-closed-by-user": "",
    "auth/operation-not-allowed": "Google sign-in is not turned on for this app.",
    "auth/unauthorized-domain": "This address is not allowed to sign in yet.",
    "auth/too-many-requests": "Too many tries. Wait a minute and try again.",
    "auth/user-disabled": "This account is disabled.",
    "auth/web-storage-unsupported": "This browser blocks storage, which sign-in needs. Turn off private mode or allow cookies."
  };
  return code in known ? known[code] : "Sign-in did not work (" + (code || "unknown") + "). Try again.";
}

// ?link=PORT&state=SECRET&name=PC from the PC. Only a Windows computer opens this, so any other device is ignored.
export function linkParams(search, userAgent) {
  const q = new URLSearchParams(search);
  const port = q.get("link") || "";
  const state = q.get("state") || "";
  if (!/^\d{4,5}$/.test(port) || !/^[\w-]{20,80}$/.test(state)) return { link: null, seen: false };
  const link = /Windows NT/.test(userAgent || "")
    ? { port: Number(port), state, name: (q.get("name") || "This PC").slice(0, 60) } : null;
  return { link, seen: true };
}

// 4 numbers both Nova and this page work out from the link's secret (remote.py match_digits)
export async function matchDigits(state, subtle) {
  const hash = new Uint8Array(await subtle.digest("SHA-256", new TextEncoder().encode(state)));
  const number = ((hash[0] << 24) | (hash[1] << 16) | (hash[2] << 8) | hash[3]) >>> 0;
  return String(number % 10000).padStart(4, "0");
}

// seconds to wait before trying again: 1, 2, 4 ... up to a minute
export const backoff = (tries) => Math.min(60, 2 ** Math.max(0, tries));

// What kind of device is this, in two or three words. Only for the PC's list of phones.
export function phoneLabel(ua, touches) {
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touches > 1)) return "iPad";
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? "Android phone" : "Android tablet";
  if (/Windows/.test(ua)) return "Windows browser";
  if (/Macintosh/.test(ua)) return "Mac browser";
  return "Phone";
}

// A reply to speak aloud: no web addresses, no long runs of symbols.
export function spokenText(text) {
  return String(text).replace(/https?:\/\/\S+/g, "a link").replace(/[*_`#>]+/g, "").replace(/\s+/g, " ").trim().slice(0, 600);
}

// Text for orders: the page never sends more than the PC reads
export const clip = (text) => String(text).slice(0, MAX_ORDER);

// The task list the PC sent, safe to draw
export function taskRows(state) {
  const states = ["queued", "running", "done", "stopped", "failed"];
  return (Array.isArray(state && state.tasks) ? state.tasks : []).slice(-6).map((t) => ({
    id: String(t.id || "").slice(0, 64), text: String(t.text || "").slice(0, 80),
    state: states.includes(t.state) ? t.state : "done"
  }));
}

export const stepRows = (state) =>
  (Array.isArray(state && state.steps) ? state.steps : []).slice(0, 12).map((s) => ({
    t: String(s.t || "").slice(0, 120), s: ["pending", "active", "done", "failed"].includes(s.s) ? s.s : "pending"
  }));

// elapsed time as m:ss
export function elapsed(since, now) {
  if (!since) return "";
  const s = Math.max(0, Math.round((now - since) / 1000));
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
}

// What only the real listener on the link's port can answer (remote.py hello_proof)
export async function helloProof(state, subtle) {
  const hash = new Uint8Array(await subtle.digest("SHA-256", new TextEncoder().encode("nova-hello|" + state)));
  return Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("");
}

// One line of the conversation has a number and a time from the PC. The same pair twice is one line sent twice
// (a write that timed out and was tried again), so the second is not shown. A line with no number is always shown.
export const lineKey = (entry) => entry && typeof entry.n === "number" ? entry.n + ":" + (entry.at || 0) : null;

// What a failed read of the database means for the person, from the error the Firebase library gives
export function dbMessage(error) {
  const code = String((error && (error.code || error.message)) || "").toUpperCase();
  if (/PERMISSION[_ ]DENIED/.test(code)) return "This Google account is not allowed to use Nova.";
  if (/QUOTA|LIMIT|PAYMENT|RESOURCE/.test(code)) return "Nova's free database is used up for now. It starts again by itself; try later.";
  if (/NETWORK|DISCONNECT|UNAVAILABLE|OVERRIDDEN/.test(code)) return "No connection to the database. It will try again by itself.";
  return "Nova could not read from the database (" + (code.slice(0, 40) || "unknown") + "). Try again later.";
}

// Orders only wait this long for the database before the page says "still sending"
export const SEND_WAIT = 8000;

// A line of reminder text: "2026-12-19T09:00" -> "19 Dec 09:00" (the PC's own clock, no time zone)
export function reminderWhen(at) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(String(at));
  if (!m) return String(at).slice(0, 16);
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return Number(m[3]) + " " + (names[Number(m[2]) - 1] || "") + " " + m[4] + ":" + m[5];
}

// Which kind of PC is this by what it says: the words under its name in the list
export const pcInfo = (state) => state && state.proto >= 2 ? "Nova protocol " + state.proto : "Older Nova: update it on the PC";
