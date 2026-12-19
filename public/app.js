import { account, store } from "./firebase.js";
import { cleanCode, makeKeys, seal, seal2, unsealAny, keys } from "./crypto.js";
import * as alerts from "./alerts.js";
import * as applock from "./applock.js";
import {
  PROTO, SEND_WAIT, presence, agoWords, clock, dayKey, linkify, continues, newer, phraseOk, choices, countdown,
  authMessage, safeChoice, linkParams, matchDigits, helloProof, phoneLabel, spokenText, clip, taskRows, stepRows, elapsed,
  reminderWhen, pcInfo, lineKey, dbMessage
} from "./logic.js";

window.__novaBooted = true;  // boot.js says "taking long" if this never happens

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;  // never as HTML: these words come from outside
  return node;
};
const attr = (node, name, value) => node.setAttribute(name, value);
const WORDS = { idle: "Ready", listening: "Ready", thinking: "Thinking", working: "Working", speaking: "Ready",
                waiting: "Waiting for your answer", paused: "Paused: someone is using the PC" };

// storage that may be blocked (private mode): every use is allowed to fail
const mem = {
  get(name) { try { return localStorage.getItem(name); } catch (_) { return null; } },
  set(name, value) { try { localStorage.setItem(name, value); } catch (_) { /* blocked */ } },
  del(name) { try { localStorage.removeItem(name); } catch (_) { /* blocked */ } },
  tab: {
    get(name) { try { return sessionStorage.getItem(name); } catch (_) { return null; } },
    set(name, value) { try { sessionStorage.setItem(name, value); } catch (_) { /* blocked */ } },
    del(name) { try { sessionStorage.removeItem(name); } catch (_) { /* blocked */ } }
  }
};

let user = null;
let devices = {};
let devicesLoaded = false;
let offset = 0;            // server time minus this device's
let current = null;        // the open PC: {id, keys, state, stateMeta, renderedAsk, ...}
let stops = [];            // listeners to drop when leaving it
let devicesStop = null;
let drawn = "";            // the PC list as last drawn, so it is not rebuilt (and re-animated) for nothing
const pending = new Map(); // orders sent but not yet taken by the PC
let shownLog = new Set();
let shotRef = null;        // the picture this phone asked for
let listening = null;      // the mic session while it is on
let alertsOn = false;      // the open PC alerts this device
let appLocked = applock.enabled();
let hiddenAt = 0;
const drafts = new Map();  // PC -> the order half written for it

// ----- who this phone is, to the PC's list of phones: a random id and a label it chose itself
let pid = mem.get("nova-pid");
if (!/^[a-f0-9]{16}$/.test(pid || "")) {
  pid = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
  mem.set("nova-pid", pid);
}
const label = phoneLabel(navigator.userAgent || "", navigator.maxTouchPoints || 0);

// The PC opens /?link=PORT&state=SECRET&name=PC to be linked. Read it once, then clear the address bar.
const parsed = linkParams(location.search, navigator.userAgent);
let link = parsed.link;
if (parsed.seen) history.replaceState(null, "", location.pathname);  // Nova is a Windows program: other devices ignore it

// A tapped alert opens /#pc=ID: go straight to the PC that wants you.
let wanted = (location.hash.match(/^#pc=([\w-]{1,64})$/) || [])[1];
if (wanted) history.replaceState(null, "", location.pathname);

function show(view) {
  for (const section of document.querySelectorAll(".screen")) section.hidden = section.id !== "view-" + view;
}
const serverNow = () => Date.now() + offset;
const path = (...parts) => ["users", user.uid, ...parts].join("/");
const buzz = () => { if (navigator.vibrate) navigator.vibrate(8); };

/* ---------- the phone's own connection ---------- */
let linkUp = true;           // the database connection this phone has (not just the browser's idea of "online")
let linkChanged = Date.now();
const phoneOffline = () => navigator.onLine === false || (!linkUp && Date.now() - linkChanged > 4000);
function connection() {
  $("offline").hidden = !phoneOffline();
  if (current) renderState();
}
if (store.connected) {
  store.connected((up) => {
    linkUp = up;
    linkChanged = Date.now();
    setTimeout(connection, 4200);
    connection();
  });
}
addEventListener("online", connection);
addEventListener("offline", connection);

/* ---------- looks ---------- */
const themes = ["auto", "light", "dark"];
function setTheme(name) {
  const root = document.documentElement;
  if (root) {
    if (name === "auto") delete root.dataset.theme; else root.dataset.theme = name;
  }
  const words = "Theme: " + name;
  $("themeBtn").textContent = words;
  $("themeBtn2").textContent = words;
}
let theme = themes.includes(mem.get("nova-theme")) ? mem.get("nova-theme") : "auto";
setTheme(theme);
for (const id of ["themeBtn", "themeBtn2"]) {
  $(id).addEventListener("click", () => {
    theme = themes[(themes.indexOf(theme) + 1) % themes.length];
    mem.set("nova-theme", theme);
    setTheme(theme);
  });
}

// Press once to arm, again to do it. The first press changes the words, and it disarms itself after a few seconds.
function twice(button, armedWords, action, face = button) {
  const first = face.textContent;
  let timer = null;
  button.addEventListener("click", () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
      face.textContent = first;
      return action();
    }
    face.textContent = armedWords;
    timer = setTimeout(() => { timer = null; face.textContent = first; }, 4000);
  });
}

/* ---------- the app lock ---------- */
function lockNow() {
  if (!applock.enabled() || appLocked && !$("view-lock").hidden) return;
  appLocked = true;
  stopListening();
  leave();
  closeDialogs();
  show("lock");
}
$("unlock").addEventListener("click", async () => {
  $("unlockError").textContent = "";
  try {
    await applock.verify();
    appLocked = false;
    route();
  } catch (_) {
    $("unlockError").textContent = "That did not unlock it. Try again.";
  }
});
document.addEventListener("visibilitychange", () => {
  document.documentElement && document.documentElement.classList.toggle("away", document.hidden);
  if (document.hidden) { hiddenAt = Date.now(); return; }
  if (hiddenAt && Date.now() - hiddenAt > 60000) lockNow();  // away from Nova for a minute: ask for the finger again
  hiddenAt = 0;
});
async function showAppLock() {
  const on = applock.enabled();
  $("appLockBtn").setAttribute("aria-pressed", String(on));
  $("appLockBtn").textContent = "App lock: " + (on ? "on" : "off");
}
$("appLockBtn").addEventListener("click", async () => {
  try {
    if (applock.enabled()) {
      await applock.verify();
      applock.disable();
    } else if (applock.supported()) {
      await applock.enable();
    } else {
      return note("This phone cannot lock Nova with a fingerprint or screen lock.");
    }
  } catch (_) {
    note("The app lock was not changed.");
  }
  showAppLock();
});

/* ---------- signing in ---------- */
$("signIn").addEventListener("click", async () => {
  $("signInError").textContent = "";
  try {
    await account.signIn();
  } catch (error) {
    $("signInError").textContent = authMessage(error && error.code);
  }
});
$("signOut").addEventListener("click", async () => {
  stopListening();
  $("text").value = "";  // nothing half written stays for the next person
  grow($("text"));
  await alerts.offAll().catch(() => {});  // and is no longer alerted
  await keys.clear();  // a signed-out phone forgets every PC code
  drafts.clear();
  leave();
  await account.signOut();
});

store.clock((value) => { offset = value; });

function route() {
  if (!user) return show("signin");
  if (appLocked) return show("lock");
  if (link) {
    $("linkName").textContent = link.name;
    $("linkEmail").textContent = user.email;
    $("linkMatch").value = "";
    $("linkError").textContent = "";
    $("linkWait").hidden = true;
    $("linkGo").disabled = false;
    return show("link");
  }
  openDevices();
}

account.watch((who) => {
  user = who;
  leave();
  drafts.clear();
  if (devicesStop) devicesStop();
  devicesStop = null;
  devices = {};
  devicesLoaded = false;
  drawn = "";
  route();
});

/* ---------- linking this PC ---------- */
$("linkCancel").addEventListener("click", () => { link = null; route(); });
$("linkGo").addEventListener("click", async () => {
  const mine = link;
  if (!mine) return;
  const say = (words) => { $("linkError").textContent = words; $("linkWait").hidden = true; $("linkGo").disabled = false; };
  $("linkError").textContent = "";
  if ($("linkMatch").value.trim() !== await matchDigits(mine.state, crypto.subtle)) {
    return say("Those are not the numbers Nova shows on your PC. If you did not press “Link this PC” in Nova, "
               + "close this page.");
  }
  $("linkGo").disabled = true;
  $("linkWait").hidden = false;
  const base = "http://127.0.0.1:" + mine.port;
  const timer = AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined;
  try {
    // 1. who is listening? Only Nova on this computer can prove it knows the link's secret.
    const hello = await fetch(base + "/hello", { mode: "cors", cache: "no-store", signal: timer }).then((r) => r.json());
    if (hello.proof !== await helloProof(mine.state, crypto.subtle)) {
      return say("Something other than Nova answered on this computer, so nothing was sent.");
    }
    // 2. hand over the sign-in, to that listener only
    const form = new URLSearchParams({ state: mine.state, token: account.refreshToken() });
    const answer = await fetch(base + "/link", { method: "POST", mode: "cors", cache: "no-store", body: form, signal: timer });
    const done = await answer.json();
    if (!done.ok) return say(done.message || "Nova did not link.");
  } catch (_) {
    return say("Could not reach Nova on this computer. Is Nova running, and did you press “Link this PC” less than "
               + "5 minutes ago? Press it again in Nova, then try once more.");
  }
  link = null;
  openDevices();
  $("who").textContent = "Linked. On your PC open Settings and press Show PC code, then open it below and type the code.";
});

/* ---------- the list of PCs ---------- */
function openDevices() {
  show("devices");
  $("who").textContent = "Signed in as " + user.email;
  drawn = "";
  if (!devicesStop) {
    $("devicesError").textContent = "";
    devicesStop = store.watch(path("devices"), (value) => {
      devices = value || {};
      devicesLoaded = true;
      if (!$("view-devices").hidden) renderDevices();
      if (current) renderState();
      if (wanted && devices[wanted]) {
        openFromAlert(wanted);
        wanted = null;
      }
    }, (error) => {
      $("devicesError").textContent = dbMessage(error);
    });
  }
  renderDevices();
}

function renderDevices() {
  const ids = Object.keys(devices).sort((a, b) => (devices[b].seen || 0) - (devices[a].seen || 0));
  $("devicesLoading").hidden = devicesLoaded;
  $("noDevices").hidden = !devicesLoaded || ids.length > 0;
  const rows = ids.map((id) => [id, devices[id].name, presence(devices[id], null, serverNow()).words]);
  const now = JSON.stringify(rows);
  if (now === drawn) return;
  drawn = now;
  const list = $("devices");
  list.replaceChildren();
  for (const [id, name, words] of rows) {
    const there = presence(devices[id], null, serverNow()).online;
    const open = el("button", "device");
    open.type = "button";
    const orb = el("span", "orb");
    orb.dataset.state = there ? "idle" : "offline";
    orb.append(el("b"));
    const text = el("span", "grow");
    text.append(el("strong", null, name || "PC"), el("span", there ? "online" : "muted", words));
    open.append(orb, text, chevron());
    open.addEventListener("click", () => choose(id));
    const row = el("li");
    row.appendChild(open);
    list.appendChild(row);
  }
}
function chevron() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  attr(svg, "viewBox", "0 0 24 24");
  const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
  attr(line, "d", "M9 5l7 7-7 7");
  svg.appendChild(line);
  return svg;
}
setInterval(() => {
  if (document.hidden) return;
  if (user && !$("view-devices").hidden) renderDevices();
  if (current) renderState();
}, 10000);
setInterval(() => {  // the clock of the task in progress
  if (document.hidden || !current || $("now").hidden) return;
  $("nowTime").textContent = elapsed(current.state.since, serverNow());
}, 1000);

/* ---------- one PC ---------- */
async function choose(id) {
  const key = await keys.get(user.uid + "/" + id);
  if (key) return openControl(id, key);
  askCode(id, "");
}
function askCode(id, why) {
  $("codeName").textContent = (devices[id] && devices[id].name) || "your PC";
  $("code").value = "";
  $("codeError").textContent = why;
  $("codeForm").dataset.device = id;
  show("code");
  $("code").focus();
}
$("codeBack").addEventListener("click", openDevices);

// The newest state box this phone can read: version 2 with the version 2 key, else the old one.
async function readState(id, device, pair) {
  if (device.s2 && pair.k2) {
    const got = await unsealAny({ k2: pair.k2 }, id, "state", device.s2);
    if (got) return got.value;
  }
  if (device.s && pair.k1) {
    const got = await unsealAny({ k1: pair.k1 }, id, "state", device.s);
    if (got) return got.value;
  }
  return null;
}

$("codeForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = $("codeForm");
  const id = form.dataset.device;
  const wrong = (words) => {
    $("codeError").textContent = words;
    form.classList.remove("wrong");
    void form.offsetWidth;  // lets the shake play again
    form.classList.add("wrong");
  };
  if (cleanCode($("code").value).length !== 20) return wrong("The code has 20 letters and numbers.");
  const device = devices[id];
  if (!device || (!device.s && !device.s2)) {
    return wrong("This PC has not reported yet. Check that Nova is running on it, wait a few seconds, and try again.");
  }
  const pair = await makeKeys($("code").value, id);
  if (!(await readState(id, device, pair))) return wrong("That code does not match this PC. Check it in Nova on the PC.");
  await keys.set(user.uid + "/" + id, pair);
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  $("code").value = "";
  openControl(id, pair);
});

// Stops the mic for good: nothing is sent, the words stay in the box, and late results cannot refill it.
function stopListening() {
  endListening();
}

function leave() {
  stopListening();
  // a half-written order waits for the PC it was meant for: it never turns up in another PC's box
  if (current) drafts.set(current.id, $("text").value);
  $("text").value = "";
  grow($("text"));
  stops.forEach((stop) => stop());
  stops = [];
  current = null;
  pending.forEach((entry) => clearTimeout(entry.timer));
  pending.clear();
  shownLog = new Set();
  shotRef = null;
  closeShot();
  closeDialogs();
  $("alerts").hidden = true;
  $("notice").hidden = true;
  $("now").hidden = true;
  $("quick").hidden = true;
  $("log").replaceChildren($("empty"));
  $("empty").hidden = false;
  if (window.speechSynthesis) speechSynthesis.cancel();
}

function openControl(id, pair) {
  leave();
  current = { id, keys: pair, state: {}, stateMeta: null, sealedSeen: "", renderedAsk: null, drawn: {}, opened: Date.now(),
              lines: new Set() };
  show("control");
  if (history.pushState && !(history.state && history.state.pc === id)) history.pushState({ pc: id }, "");
  $("pcName").textContent = (devices[id] && devices[id].name) || "PC";
  $("text").value = drafts.get(id) || mem.tab.get("draft:" + id) || "";
  grow($("text"));
  const mine = current;
  let chain = Promise.resolve();  // one at a time, so messages keep their order
  let first = true;
  stops.push(store.watch(path("log", id), (value) => {
    const old = first;  // what is already there appears at once; new messages slide in
    first = false;
    chain = chain.then(() => renderLog(mine, value || {}, old)).catch(() => {});  // one bad line never stops the rest
  }, (error) => { if (mine === current) note(dbMessage(error)); }, 80));
  stops.push(store.watch(path("screen", id), (value) => renderShot(mine, value), () => {}));
  renderState();
  order({ kind: "hello" }, true);  // "I just opened": the PC shows the newest state at once
}

function closeDialogs() {
  $("ask").hidden = true;
  $("more").hidden = true;
  inert(false);
  if (current) current.renderedAsk = null;
}
function inert(on) {
  for (const id of ["log", "composer", "quick", "now", "notice"]) {
    if (on) attr($(id), "inert", ""); else $(id).removeAttribute("inert");
  }
}

async function renderState() {
  const mine = current;
  if (!mine) return;
  const device = devices[mine.id];
  if (!device) {
    if (!devicesLoaded) return;
    leave();
    return openDevices();
  }
  const sealed = (device.s2 || "") + "|" + (device.s || "");
  if (sealed !== mine.sealedSeen) {
    const state = sealed === "|" ? null : await readState(mine.id, device, mine.keys);
    if (mine !== current) return;
    if (sealed !== "|" && !state) {  // Nova made a new code, or it only writes boxes this phone cannot read
      // the code is kept until a new one is typed: one unreadable write by somebody else must not make this phone forget
      leave();
      return askCode(mine.id, "Type the PC code again: Nova changed it, or Nova was updated.");
    }
    mine.sealedSeen = sealed;
    if (state && newer(mine.stateMeta, state)) {
      mine.state = state;
      mine.stateMeta = { at: state.at, n: state.n };
    }
  }
  const state = mine.state;
  const here = presence(device, state, serverNow());
  const status = state.status || "idle";
  const busy = here.online && (status === "working" || status === "thinking");
  const line = busy && state.line ? " · " + state.line : "";
  $("pcStatus").textContent = here.online ? (WORDS[status] || "Ready") + line : "Offline";
  $("pcStatus").className = "status" + (here.online ? " on" : "");
  $("pcOrb").dataset.state = $("heroOrb").dataset.state = here.online ? status : "offline";
  $("resume").hidden = !(here.online && status === "paused");
  typing(busy);
  renderNotice(here, state, device);
  renderNow(mine, here, busy);
  renderQuick(mine, here);
  renderAsk(here.online ? state.ask : null);
  renderMore(mine, here, device);
  $("alerts").hidden = !state.push;  // an older Nova cannot send any
  await showAlerts(mine);
}

function renderNotice(here, state, device) {
  let words = "";
  if (phoneOffline()) words = "No connection on this phone, so nothing can be sent right now.";
  else if (!here.online) words = here.words + ". An order sent now runs only if the PC is back within 5 minutes.";
  else if (here.why) words = here.words + ".";
  else if (!(state.proto >= 2)) words = "This PC runs an older Nova. Update Nova on the PC for tasks, quick actions and the security log.";
  else if (state.at && serverNow() - state.at > 120000) words = "The PC has not sent news for " + agoWords(serverNow() - state.at) + ".";
  $("notice").hidden = !words;
  $("notice").textContent = words;
}

// What Nova is doing now: the line, a clock, the steps of its plan, and the orders that came from here.
function renderNow(mine, here, busy) {
  const state = mine.state;
  const tasks = taskRows(state).filter((t) => t.state === "queued" || t.state === "running");
  const on = here.online && (busy || tasks.length > 0 || (state.queued || 0) > 0);
  $("now").hidden = !on;
  if (!on) return;
  $("nowLine").textContent = busy ? (state.line || WORDS[state.status] || "Working") : "Waiting to start";
  $("nowTime").textContent = busy ? elapsed(state.since, serverNow()) : "";
  const steps = stepRows(state);
  const signature = JSON.stringify([steps, tasks, state.queued]);
  if (signature !== mine.drawn.now) {
    mine.drawn.now = signature;
    $("steps").replaceChildren(...steps.map((s) => el("li", "step " + s.s, s.t)));
    $("tasks").replaceChildren(...tasks.map((t) => el("li", "task " + t.state, (t.state === "running" ? "Doing: " : "Waiting: ") + t.text)),
      ...(state.queued > tasks.length ? [el("li", "task queued", (state.queued - tasks.length) + " more waiting")] : []));
  }
  const open = $("nowHead").getAttribute && $("nowHead").getAttribute("aria-expanded") === "true";
  $("steps").hidden = !open || steps.length === 0;
  $("tasks").hidden = !open || $("tasks").children.length === 0;
}
$("nowHead").addEventListener("click", () => {
  const open = $("nowHead").getAttribute("aria-expanded") !== "true";
  attr($("nowHead"), "aria-expanded", String(open));
  if (current) renderNow(current, { online: true }, true);
});

// The buttons the PC offers. A button is a name only: the PC decides what it does.
function renderQuick(mine, here) {
  const list = here.online && Array.isArray(mine.state.quick) ? mine.state.quick.slice(0, 12) : [];
  const signature = JSON.stringify(list);
  if (signature === mine.drawn.quick) return;
  mine.drawn.quick = signature;
  const make = (item) => {
    const button = el("button", "btn small chip", item.label);
    button.type = "button";
    const fire = () => { buzz(); order({ kind: "do", key: String(item.id) }); };
    if (item.confirm) twice(button, "Tap again to " + item.label.toLowerCase(), fire);
    else button.addEventListener("click", fire);
    return button;
  };
  $("quick").replaceChildren(...list.filter((i) => !i.confirm).slice(0, 5).map(make));
  $("quick").hidden = $("quick").children.length === 0;
  $("moreQuick").replaceChildren(...list.map(make));
}

function renderAsk(ask) {
  const mine = current;
  if (!ask) {
    $("ask").hidden = true;
    inert(false);
    mine.renderedAsk = null;
    return;
  }
  if (mine.renderedAsk === ask.id) return tickAsk(ask);
  mine.renderedAsk = ask.id;
  // the sheet covers the order box: what is being said or typed there must not go out unseen
  stopListening();
  $("text").blur();
  $("more").hidden = true;
  $("askTitle").textContent = ask.title || "Nova asks";
  $("askQuestion").textContent = ask.question || "";
  $("askDetail").textContent = ask.detail || "";
  $("askDetail").hidden = !ask.detail;
  const guarded = ask.serious === true;
  $("askSerious").hidden = !guarded;
  const row = $("askButtons");
  row.replaceChildren();
  const sheet = { ask, buttons: [], phrase: null };
  mine.sheet = sheet;
  const answer = async (value) => {
    buzz();
    const sent = await order({ kind: "answer", ask: ask.id, value, ...(sheet.phrase ? { phrase: sheet.phrase.value } : {}) });
    if (sent && mine === current && mine.renderedAsk === ask.id) {
      $("ask").hidden = true;  // only when it really went: otherwise the question stays
      inert(false);
    }
  };
  if (guarded) {
    const typed = el("input", "input code");
    typed.autocomplete = "off";
    typed.autocapitalize = "none";
    typed.placeholder = ask.phrase || "yes do it";
    attr(typed, "aria-label", "Type “" + (ask.phrase || "yes do it") + "” to allow");
    sheet.phrase = typed;
    row.appendChild(typed);
  }
  for (const [words, value, kind] of choices(ask)) {
    const button = el("button", "btn" + (kind ? " " + kind : ""), words);
    button.type = "button";
    // Allow and Go, and for any other kind of question every choice that is not a way of backing out
    const allows = value === "yes" || value === "go" || (guarded && ask.kind !== "approve" && ask.kind !== "plan" && !safeChoice(value));
    button.addEventListener("click", () => answer(value));
    sheet.buttons.push({ button, allows });
    row.appendChild(button);
  }
  if (ask.kind !== "approve") {  // a typed answer, or what should be different about the plan
    const form = el("form", "composer grow");
    const box = el("textarea", "input");
    box.rows = 1;
    box.maxLength = 1000;
    box.placeholder = ask.kind === "plan" ? "Or say what should be different" : "Or answer in your own words";
    attr(box, "aria-label", "Your answer");
    attr(box, "enterkeyhint", "send");
    attr(box, "autocomplete", "off");
    // half typed, then the PC went quiet for a moment or the send failed: it is still there
    if (mine.draft && mine.draft.ask === ask.id) box.value = mine.draft.text;
    box.addEventListener("input", () => { mine.draft = { ask: ask.id, text: box.value }; });
    const send = el("button", "btn small primary", "Answer");
    form.append(box, send);
    writingBox(box, send);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const words = box.value.trim();
      if (!words) return;
      if (guarded && ask.kind !== "plan" && !safeChoice(words) && !phraseOk(sheet.phrase.value, ask.phrase)) {
        $("askClock").textContent = "Type “" + (ask.phrase || "yes do it") + "” in the box above first.";
        return;
      }
      answer(words);
    });
    row.appendChild(form);
    row.appendChild(el("p", "muted", "Do not type passwords here. Use the PC for those."));
  }
  if (sheet.phrase) sheet.phrase.addEventListener("input", () => tickAsk(ask));
  $("ask").hidden = false;
  inert(true);
  const first = row.querySelector && row.querySelector("button");
  if (first && first.focus) first.focus();
  const box = row.querySelector && row.querySelector("textarea");
  if (box) grow(box);  // it has a height only once it can be seen
  tickAsk(ask);
}
// the clock on the question, and which buttons may be used
function tickAsk(ask) {
  const sheet = current && current.sheet;
  if (!sheet || sheet.ask.id !== ask.id) return;
  const left = countdown(ask.exp, serverNow());
  const expired = (ask.kind === "approve" || ask.kind === "plan") && left === 0;
  const typedOk = !sheet.phrase || phraseOk(sheet.phrase.value, ask.phrase);
  $("askClock").textContent = expired ? "This is too old to allow from the phone. Answer it at the PC."
    : left === null || ask.kind !== "approve" && ask.kind !== "plan" ? ""
    : "Can be allowed from the phone for " + Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0") + " more.";
  for (const { button, allows } of sheet.buttons) button.disabled = allows && (expired || !typedOk);
}
setInterval(() => { if (current && current.state.ask && !$("ask").hidden) tickAsk(current.state.ask); }, 1000);
$("askStop").addEventListener("click", () => { if (current) { buzz(); order({ kind: "stop" }); stoppingNote(); } });

function typing(on) {
  const old = $("log").querySelector(".typing");
  if (!on) { if (old) old.remove(); return; }
  if (old || !$("empty").hidden) return;
  const dots = el("div", "typing");
  dots.append(el("i"), el("i"), el("i"));
  $("log").appendChild(dots);
  $("log").scrollTop = $("log").scrollHeight;
}

/* ---------- the conversation ---------- */
let lastDay = "";
const dayLabel = (at) => dayKey(at) === dayKey(serverNow()) ? "Today"
  : new Date(at).toLocaleDateString([], { day: "numeric", month: "short" });
function bubble(role, text, at) {
  $("empty").hidden = true;
  const log = $("log");
  const day = at ? dayKey(at) : "";
  if (day && day !== lastDay) {
    lastDay = day;
    log.insertBefore(el("p", "bubble note day", dayLabel(at)), log.querySelector(".typing"));
  }
  const node = el("p", "bubble " + role);
  const words = el("span", "words");
  fill(words, role, text);
  node.appendChild(words);
  if (at && role !== "note") node.appendChild(el("span", "when", clock(at, serverNow())));
  if (role === "nova") {
    const copy = el("button", "copy", "Copy");
    copy.type = "button";
    attr(copy, "aria-label", "Copy this reply");
    copy.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(words.textContent); copy.textContent = "Copied"; } catch (_) { copy.textContent = "Not copied"; }
      setTimeout(() => { copy.textContent = "Copy"; }, 1500);
    });
    node.appendChild(copy);
  }
  const low = log.scrollHeight - log.scrollTop - log.clientHeight < 90;
  log.insertBefore(node, log.querySelector(".typing"));
  if (low || role === "user") log.scrollTop = log.scrollHeight;
  return node;
}
// words, with web addresses made tappable (https and http only, in a new tab without the referrer)
function fill(node, role, text) {
  node.replaceChildren();
  if (role !== "nova") { node.textContent = text; return; }
  for (const piece of linkify(text)) {
    if (!piece.href) { node.append(document.createTextNode ? document.createTextNode(piece.t) : piece.t); continue; }
    const a = el("a", null, piece.t);
    a.href = piece.href;
    a.target = "_blank";
    attr(a, "rel", "noopener noreferrer");
    node.appendChild(a);
  }
}
// Something the person has to see. The same words twice in a row are not stacked.
function note(text) {
  const all = $("log").querySelectorAll(".bubble");
  const last = all[all.length - 1];
  if (!last || !last.classList.contains("note") || last.textContent !== text) bubble("note", text);
  $("log").scrollTop = $("log").scrollHeight;
}
function stoppingNote() {
  $("pcStatus").textContent = "Stopping…";
  note("Stopping…");
}

async function renderLog(mine, entries, old) {
  $("log").classList.toggle("instant", old);
  let open = null;  // a long reply that arrives in pieces
  for (const name of Object.keys(entries).sort()) {
    if (mine !== current || shownLog.has(name)) continue;
    const box = entries[name] || {};
    const got = await unsealAny(mine.keys, mine.id, "log", box.e2 && mine.keys.k2 ? box.e2 : box.e);
    if (mine !== current) return;
    shownLog.add(name);
    if (!got || !got.value || typeof got.value.text !== "string") continue;
    const entry = got.value;
    const key = lineKey(entry);
    if (key) {  // the same line sent twice is shown once
      if (mine.lines.has(key)) continue;
      mine.lines.add(key);
    }
    const waiting = entry.ref && entry.role === "user" && pending.get(entry.ref);
    if (waiting) {  // the PC took the order: the faded copy becomes real
      clearTimeout(waiting.timer);
      waiting.node.classList.remove("sending");
      pending.delete(entry.ref);
      continue;
    }
    if (entry.ref && entry.role === "note") clearSending(entry.ref);  // "too old" and the like: the faded copy goes
    if (continues(mine.open, entry)) {
      fill(mine.open.words, entry.role, mine.open.text += entry.text);
      mine.open.next += 1;
      continue;
    }
    const node = bubble(entry.role, entry.text, typeof entry.at === "number" ? entry.at : 0);
    mine.open = entry.part && entry.part[0] === 1
      ? { role: entry.role, total: entry.part[1], next: 2, words: node.querySelector ? node.querySelector(".words") || node : node, text: entry.text }
      : null;
    if (entry.role === "nova" && !old && speaking()) speak(entry.text);
  }
  if (old) $("log").scrollTop = $("log").scrollHeight;
  typing(presence(devices[mine.id], mine.state, serverNow()).online && ["working", "thinking"].includes(mine.state.status));
}
function clearSending(ref) {
  const waiting = pending.get(ref);
  if (!waiting) return;
  clearTimeout(waiting.timer);
  waiting.node.remove();
  pending.delete(ref);
}

/* ---------- sending orders ---------- */
// Seals one order for the PC, in the newest way both sides understand
async function sealOrder(mine, body) {
  const v2 = mine.keys.k2 && (mine.state.proto >= 2 || (devices[mine.id] && devices[mine.id].v >= 2));
  return v2 ? seal2(mine.keys.k2, mine.id, "inbox", body) : seal(mine.keys.k1, mine.id, "inbox", body);
}

// The id of the order once it is on its way, or null. `quiet`: say nothing when it cannot be sent.
async function order(body, quiet) {
  const mine = current;
  if (!mine || !user) return null;
  if (appLocked) return null;
  if (phoneOffline()) {
    if (!quiet && mine === current) note("No connection on this phone, so nothing was sent.");
    return null;
  }
  const id = crypto.randomUUID();
  try {
    const sealed = await sealOrder(mine, { ...body, id, at: serverNow(), pid, label, v: PROTO });
    if (body.kind === "say" && mine === current) {
      const node = bubble("user", body.text);
      node.classList.add("sending");
      const timer = setTimeout(() => {
        if (pending.has(id)) note("Your PC has not taken this yet. It will run it only if it comes online within 5 minutes.");
      }, 15000);
      pending.set(id, { node, timer });
    }
    const sent = store.push(path("inbox", mine.id), { e: sealed, at: store.now() });
    const slow = await Promise.race([sent.then(() => false), new Promise((done) => setTimeout(() => done(true), SEND_WAIT))]);
    if (slow && !quiet && mine === current) note("Still sending: the connection is slow. It will go when it can.");
    sent.catch(() => {  // it was slow, and then the database refused it: the faded copy must not wait for nothing
      if (!pending.has(id)) return;
      clearSending(id);
      if (mine === current) note("That could not be sent. Check your connection and send it again.");
    });
    return id;
  } catch (_) {
    clearSending(id);
    if (!quiet && mine === current) note("That could not be sent.");
    return null;
  }
}

async function say(text) {
  if (!text || !current) return true;
  stopListening();
  buzz();
  $("log").classList.remove("instant");
  const device = devices[current.id];
  const busy = presence(device, current.state, serverNow()).online && ["working", "thinking"].includes(current.state.status);
  const id = await order({ kind: "say", text: clip(text) });
  if (id && busy) note("Nova is busy, so this waits its turn.");
  return !!id;
}

/* ---------- typing ---------- */
// A box grows with a long order. Enter sends and Shift+Enter starts a new line, but never while the keyboard
// is still putting a word together (Japanese, Chinese, Korean and others).
function grow(box) {
  box.style.height = "";
  if (box.value) box.style.height = box.scrollHeight + "px";
}
function writingBox(box, button) {
  box.addEventListener("input", () => grow(box));
  box.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    box.form.requestSubmit();
  });
  // tapping the button must not take the focus, or the phone's keyboard closes after every order
  button.addEventListener("mousedown", (event) => event.preventDefault());
}

async function sendBox() {
  const box = $("text");
  const mine = current;
  const text = box.value.trim();
  if (!text || !mine) return;
  box.value = "";
  grow(box);
  mem.tab.del("draft:" + mine.id);
  if (await say(text)) return;
  // it did not go: give the words back, before anything typed since
  const back = (since) => since ? text + "\n" + since : text;
  if (current && current.id === mine.id) {
    stopListening();  // the next word heard would write over them
    box.value = back(box.value);
    grow(box);
  } else if (user) {
    drafts.set(mine.id, back(drafts.get(mine.id)));
  }
}
writingBox($("text"), $("send"));
$("text").addEventListener("input", () => { if (current) mem.tab.set("draft:" + current.id, $("text").value); });
$("composer").addEventListener("submit", (event) => {
  event.preventDefault();
  stopListening();
  sendBox();
});
for (const chip of $("chips").querySelectorAll("button")) chip.addEventListener("click", () => say(chip.textContent));
$("stop").addEventListener("click", () => {
  if (!current) return;
  stopListening();
  buzz();
  order({ kind: "stop" });
  stoppingNote();
});
$("resume").addEventListener("click", () => current && order({ kind: "resume" }));
twice($("newChat"), "Sure?", () => {
  if (!current) return;
  stopListening();
  order({ kind: "new" });
  pending.forEach((entry) => clearTimeout(entry.timer));
  pending.clear();
  current.open = null;
  lastDay = "";
  $("log").replaceChildren($("empty"));
  $("empty").hidden = false;
}, $("newLabel"));

/* ---------- the PC's screen ---------- */
async function askForShot() {
  if (!current) return;
  stopForPicture();
  const mine = current;
  $("shotLabel").textContent = "Getting screen…";
  const id = await order({ kind: "screen" });
  if (!id) { $("shotLabel").textContent = "See screen"; return; }
  shotRef = id;
  setTimeout(() => {
    if (mine === current && shotRef === id && $("shotLabel").textContent !== "See screen") {
      $("shotLabel").textContent = "See screen";
      if ($("shotBox").hidden) note("No picture came back. Is the PC on and unlocked?");
    }
  }, 12000);
}
async function renderShot(mine, value) {
  if (!value || !value.e || mine !== current || !shotRef || value.ref !== shotRef) return;
  const got = await unsealAny(mine.keys, mine.id, "screen", value.e);
  if (!got || mine !== current || !got.value || !/^data:image\/jpeg;base64,/.test(got.value.image || "")) return;
  // a picture from a PC on protocol 2 names the request inside its lock and carries its own time: one that does not
  // match is an old picture put back by somebody who can write to the database but cannot open the lock
  if (got.version === 2 && (got.value.ref !== shotRef || Math.abs(serverNow() - Number(got.value.at)) > 120000)) return;
  const shot = got.value;
  shotRef = null;  // this picture is taken in: the PC removes it from the database itself
  if ($("shotBox").hidden) {  // the picture is about to cover the order box
    stopForPicture();
    $("text").blur();
  }
  $("shotImage").src = shot.image;
  $("shotTime").textContent = (shot.hidden ? "Hidden: " + (shot.words || "private window") + " · " : "")
    + new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  $("shotLabel").textContent = "See screen";
  $("shotBox").hidden = false;
  attr($("shotClose"), "tabindex", "0");
  if ($("shotClose").focus) $("shotClose").focus();
}
// nothing is said, and then sent, behind a picture that hides the words
function stopForPicture() {
  if (!listening) return;
  stopListening();
  note("Listening stopped for the picture. Nothing was sent.");
}
function closeShot() {
  shotRef = null;
  $("shotBox").hidden = true;
  $("shotImage").removeAttribute("src");
  $("picture").classList.remove("zoomed");
  $("shotLabel").textContent = "See screen";
}
$("shot").addEventListener("click", askForShot);
$("shotAgain").addEventListener("click", askForShot);
$("shotClose").addEventListener("click", closeShot);
$("shotImage").addEventListener("click", () => $("picture").classList.toggle("zoomed"));

function goBack() {
  leave();
  if (user && !appLocked) openDevices();
}
$("back").addEventListener("click", () => {
  if (history.state && history.state.pc && history.back) history.back();  // the Back button and this one agree
  else goBack();
});
addEventListener("popstate", () => { if (current) goBack(); });
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (!$("more").hidden) closeMore();
  else if (!$("shotBox").hidden) closeShot();
});

/* ---------- the More sheet ---------- */
function openMore() {
  if (!current) return;
  $("more").hidden = false;
  inert(true);
  showAppLock();
  renderMore(current, presence(devices[current.id], current.state, serverNow()), devices[current.id]);
  if ($("moreClose").focus) $("moreClose").focus();
}
function closeMore() {
  $("more").hidden = true;
  if ($("ask").hidden) inert(false);
}
$("moreBtn").addEventListener("click", openMore);
$("moreClose").addEventListener("click", closeMore);

function renderMore(mine, here, device) {
  if ($("more").hidden) return;
  const state = mine.state;
  const signature = JSON.stringify([state.reminders, state.phones, state.events, here.online]);
  if (signature !== mine.drawn.more) {
    mine.drawn.more = signature;
    const reminders = Array.isArray(state.reminders) ? state.reminders : [];
    $("reminders").replaceChildren(...(reminders.length ? reminders.map((r) => {
      const row = el("li", "item");
      const words = el("span", "grow");
      words.append(el("strong", null, String(r.text || "").slice(0, 100)),
                   el("span", "muted", reminderWhen(r.at) + (r.repeat ? " · repeats " + r.repeat : "")));
      const later = el("button", "btn small", "+10 min");
      later.type = "button";
      later.addEventListener("click", () => order({ kind: "snooze", rid: r.id, minutes: 10 }));
      const cancel = el("button", "btn small stop", "Cancel");
      cancel.type = "button";
      cancel.addEventListener("click", () => order({ kind: "cancel_reminder", rid: r.id }));
      row.append(words, later, cancel);
      return row;
    }) : [el("li", "muted", state.proto >= 2 ? "No reminders waiting." : "Update Nova on the PC to see reminders here.")]));

    const phones = Array.isArray(state.phones) ? state.phones : [];
    $("phones").replaceChildren(...(phones.length ? phones.map((p) => {
      const mineToo = p.pid === pid;
      const row = el("li", "item");
      const words = el("span", "grow");
      words.append(el("strong", null, String(p.label || "Phone").slice(0, 40) + (mineToo ? " (this phone)" : "")),
                   el("span", "muted", (p.blocked ? "Blocked · " : "") + (p.last ? "last order " + clock(p.last, serverNow()) : "no orders yet")));
      row.append(words);
      if (!mineToo && /^[a-f0-9]{16}$/.test(p.pid || "")) {
        const block = el("button", "btn small" + (p.blocked ? "" : " stop"), p.blocked ? "Allow again" : "Block");
        block.type = "button";
        block.addEventListener("click", () => order({ kind: "phone", op: p.blocked ? "unblock" : "block", target: p.pid }));
        const forget = el("button", "btn small", "Forget");
        forget.type = "button";
        forget.addEventListener("click", () => order({ kind: "phone", op: "forget", target: p.pid }));
        row.append(block, forget);
      }
      return row;
    }) : [el("li", "muted", "No phone has given an order yet.")]));

    const events = Array.isArray(state.events) ? state.events.slice().reverse() : [];
    $("events").replaceChildren(...(events.length ? events.map((e) =>
      el("li", "muted", (typeof e.at === "number" ? clock(e.at, serverNow()) + " · " : "") + String(e.what || "").slice(0, 120)))
      : [el("li", "muted", "Nothing to report.")]));
  }
  $("pcInfo").textContent = ((device && device.name) || "PC") + " · " + pcInfo(state)
    + (state.call ? " · a live call is on" : "")
    + (device && device.seen ? " · last contact " + agoWords(Math.max(0, serverNow() - device.seen)) + " ago" : "");
  $("forgetPc").hidden = here.online;
}

$("speakBtn").addEventListener("click", () => {
  const on = !(mem.get("nova-speak") === "1");
  mem.set("nova-speak", on ? "1" : "0");
  showSpeak();
  if (on) speak("Replies will be read aloud.");
  else if (window.speechSynthesis) speechSynthesis.cancel();
});
const speaking = () => mem.get("nova-speak") === "1" && !!window.speechSynthesis;
function showSpeak() {
  const on = mem.get("nova-speak") === "1";
  $("speakBtn").setAttribute("aria-pressed", String(on));
  $("speakBtn").textContent = "Speak replies: " + (on ? "on" : "off");
  $("speakBtn").hidden = !window.speechSynthesis;
}
function speak(text) {
  try {
    const utterance = new SpeechSynthesisUtterance(spokenText(text));
    utterance.lang = navigator.language || "en-US";
    speechSynthesis.speak(utterance);
  } catch (_) { /* a browser without speech */ }
}
showSpeak();

// This phone's way out of this PC: forget its code and its alerts (the PC itself is not told to change anything)
twice($("lock"), "Tap again to lock this phone out", async () => {
  const mine = current;
  if (!mine) return;
  stopListening();
  const endpoint = await alerts.turnOff(mine.id).catch(() => null);
  // not awaited: with the phone offline a send never returns, and the code must be forgotten all the same
  if (endpoint && mine === current) order({ kind: "alerts", on: false, endpoint }, true);
  await keys.delete(user.uid + "/" + mine.id);
  if (mine !== current) return;
  leave();
  drafts.delete(mine.id);  // locked: nothing written for it is kept
  mem.tab.del("draft:" + mine.id);
  openDevices();
});
twice($("forgetPc"), "Tap again to remove this PC", async () => {
  const mine = current;
  if (!mine) return;
  await alerts.turnOff(mine.id).catch(() => {});
  for (const part of ["devices", "inbox", "log", "screen"]) await store.remove(path(part, mine.id)).catch(() => {});
  await keys.delete(user.uid + "/" + mine.id);
  if (mine !== current) return;
  leave();
  openDevices();
});

/* ---------- alerts while the app is closed ---------- */
// "on" only when this device is signed up and the PC says it has it
async function showAlerts(mine) {
  let on = false;
  try {
    const sub = await alerts.subscription(mine.id);
    on = !!sub && (mine.state.alerts || []).includes(await alerts.mark(sub.endpoint));
  } catch (_) { /* a browser without alerts */ }
  if (mine !== current) return;
  alertsOn = on;
  $("alerts").setAttribute("aria-pressed", String(on));
  $("alertsLabel").textContent = on ? "Alerts on" : "Alerts";
}

async function switchAlerts() {
  const mine = current;
  if (!mine || !mine.state.push) return;
  buzz();
  if (alerts.needsInstall()) {
    return bubble("note", "On iPhone or iPad, first tap Share, then “Add to Home Screen”. Open Nova from that new icon, "
                  + "sign in, type the PC code once more, then press Alerts.");
  }
  if (!alerts.supported()) return bubble("note", "This browser cannot show alerts. On iPhone it needs iOS 16.4 or newer.");
  if (!presence(devices[mine.id], mine.state, serverNow()).online) {
    return bubble("note", "Your PC is offline. Press Alerts again when it is online.");
  }
  $("alerts").disabled = true;
  try {
    if (alertsOn) {
      const endpoint = await alerts.turnOff(mine.id);
      if (mine !== current) return;
      if (endpoint) order({ kind: "alerts", on: false, endpoint });  // not awaited: it may wait for the network
      bubble("note", "Alerts are off on this device.");
    } else {
      // nothing may be awaited before this: the permission question has to come straight from the tap
      const sub = await alerts.turnOn(mine.id, mine.state.push);
      if (mine !== current) return;
      if (!sub) {
        bubble("note", "Notifications are blocked. Allow them for this site in your browser or phone settings, "
               + "then press Alerts again.");
      } else {
        order({ kind: "alerts", on: true, endpoint: sub.endpoint });
      }
    }
  } catch (_) {
    if (mine === current) bubble("note", "Alerts could not be changed on this device. Press Alerts once more.");
  } finally {
    $("alerts").disabled = false;
  }
  await showAlerts(mine);
}
$("alerts").addEventListener("click", switchAlerts);

function openFromAlert(id) {
  if (!user || link || appLocked || !devices[id] || (current && current.id === id)) return;
  if (current) leave();  // the other PC stops being watched, also while this one asks for its code
  choose(id);
}

/* ---------- speaking the order ---------- */
// Tap the mic and talk: the order is sent when they stop. Phones differ a lot here. Android Chrome may hand
// back each result holding all the words of the one before, iPhones often never notice the silence, and an
// iPhone home-screen app cannot be trusted to listen at all. Nothing fails without saying so.
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
const APPLE = /iPhone|iPad|iPod/.test(navigator.userAgent)
  || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);  // an iPad calls itself a Mac
const QUIET_MS = 2000;  // this long without a new word: they have finished
const KEYBOARD_MIC = "Tap the box, then the microphone on your keyboard, and press Send.";
let speechLanguage = mem.get("nova-lang") || navigator.language || "en-US";

function speechTrouble(code) {
  if (code === "not-allowed") {
    return "The microphone is blocked. Allow it for this site in your browser or phone settings, then tap the mic again.";
  }
  if (code === "service-not-allowed") {
    return APPLE ? "This iPhone would not turn speech into text. Check that Dictation is on (Settings, General, Keyboard), "
                   + "or use the microphone on your keyboard."
                 : "This browser would not turn speech into text. Use the microphone on your keyboard instead.";
  }
  if (code === "audio-capture") return "No microphone could be used. End any call or recording, then tap the mic again.";
  if (code === "network") return "Speech could not reach its service. Check your internet, then tap the mic again.";
  if (code === "no-speech") return "I did not hear anything. Tap the mic and try again.";
  if (code === "aborted") return "Listening was cut off. Tap the mic to try again.";
  if (code === "language-not-supported") {
    if (speechLanguage === "en-US") return "Speech does not work in this browser. " + KEYBOARD_MIC;
    speechLanguage = "en-US";
    return "Speech does not work in your phone’s language. Tap the mic again to speak in English.";
  }
  return "Speech did not work (" + code + "). " + KEYBOARD_MIC;
}

// Everything heard so far, with no word twice. A new piece either says the earlier words over again (Android
// Chrome does, sometimes with one corrected) or carries on from them, and then both are kept.
function sayAgain(said, part) {
  const before = said.toLowerCase().split(/\s+/);
  const now = part.toLowerCase().split(/\s+/);
  const last = before.length - 1;  // the newest word may only have been half heard
  const alike = before.filter((word, i) => word === now[i] || (i === last && !!now[i] && now[i].startsWith(word)));
  return alike.length * 2 >= before.length;
}
function spoken(results) {
  const parts = Array.from(results, (result) => result[0].transcript.trim()).filter(Boolean);
  return parts.reduce((said, part) => !said || sayAgain(said, part) ? part : said + " " + part, "");
}

function micLooks(on) {
  $("mic").setAttribute("aria-pressed", String(on));
  $("mic").setAttribute("aria-label", on ? "Stop listening and send" : "Speak");
  $("text").placeholder = on ? "Listening…" : "Tell your PC what to do";
}

// Forgets the mic session, if there is one, and hands it back.
function endListening() {
  const session = listening;
  if (!session) return null;
  listening = null;
  clearTimeout(session.timer);
  const ear = session.ear;
  ear.onstart = ear.onresult = ear.onerror = ear.onend = null;
  try { ear.abort(); } catch (_) { /* it had already ended */ }
  micLooks(false);
  return session;
}

// They have finished: by going quiet, or by tapping the mic. The last words may still be on their way.
function finishTalking(session) {
  if (session !== listening || session.stopping) return;
  session.stopping = true;
  clearTimeout(session.timer);
  session.timer = setTimeout(() => heard(""), 2500);  // some phones never say they have ended
  try { session.ear.stop(); } catch (_) { heard(""); }
}
function quietAfter(session, ms) {
  clearTimeout(session.timer);
  session.timer = setTimeout(() => finishTalking(session), ms);
}

// The mic is done: send what it heard, or say why not.
function heard(error) {
  const session = endListening();
  if (!session || session.pc !== current) return;
  const words = session.words;
  if (error && !(error === "no-speech" && words)) {
    return note(speechTrouble(error) + (words ? " What I heard is in the box." : ""));
  }
  if (!words) {
    return note(session.started ? speechTrouble("no-speech") : "The microphone did not start. " + KEYBOARD_MIC);
  }
  if (session.draft) return note("Added to what you had typed. Press Send when it is ready.");
  // never send what they cannot see, or what is no longer just what was said
  if (document.hidden || !$("ask").hidden || !$("more").hidden || $("view-control").hidden || $("text").value !== session.shown) return;
  sendBox();
}

function listen() {
  const box = $("text");
  if (!Recognition || navigator.standalone) {  // navigator.standalone: an iPhone or iPad home-screen app
    box.focus();  // straight from the tap, so the keyboard opens
    return note("Nova cannot listen here. " + KEYBOARD_MIC);
  }
  box.blur();  // the keyboard would only be in the way
  const session = { pc: current, draft: box.value.trim(), words: "", shown: box.value, started: false, stopping: false };
  try {
    const ear = session.ear = new Recognition();
    ear.lang = speechLanguage;
    ear.interimResults = true;
    ear.onstart = () => {
      session.started = true;
      if (!session.words && !session.stopping) quietAfter(session, 10000);
    };
    ear.onresult = (event) => {
      const words = spoken(event.results);
      if (!words || words === session.words) return;  // the same again is not them still talking
      session.started = true;
      session.words = words;
      session.shown = box.value = session.draft ? session.draft + " " + words : words;
      grow(box);
      box.scrollTop = box.scrollHeight;
      if (!session.stopping) quietAfter(session, QUIET_MS);
    };
    ear.onerror = (event) => heard(event.error || "unknown");
    ear.onend = () => heard("");
    listening = session;
    micLooks(true);
    quietAfter(session, 20000);  // time to answer the permission question
    ear.start();
  } catch (_) {
    endListening();
    note("The microphone could not start. Tap the mic again, or use the one on your keyboard.");
  }
}

$("mic").addEventListener("click", () => {
  if (listening) return finishTalking(listening);
  buzz();
  listen();
});
// touching or typing in the box takes over: nothing is sent by itself after that
for (const type of ["pointerdown", "keydown", "input"]) $("text").addEventListener(type, stopListening);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden || !listening) return;
  stopListening();
  note("Listening stopped when you left Nova. Nothing was sent.");
});
addEventListener("pagehide", stopListening);

/* ---------- the phone's keyboard ---------- */
// Android shrinks the page for it (see the viewport line in index.html). iPhones do not: they lay it over the
// page and push the top away, so the screen is fitted to what can still be seen.
const seen = window.visualViewport;
function fit() {
  const page = document.documentElement;
  const zoomed = seen.scale > 1.01;
  const covered = !zoomed && page.clientHeight - seen.height > 120;
  page.classList.toggle("keyboard", covered);
  page.classList.toggle("short", covered && seen.height <= 320);
  page.classList.toggle("tiny", covered && seen.height < 200);
  page.style.setProperty("--seen", seen.height + "px");
  page.style.setProperty("--seen-top", seen.offsetTop + "px");
  if (!covered && !zoomed && window.scrollY) window.scrollTo(0, 0);  // iPhones can leave the page pushed up
  const active = document.activeElement;
  if (covered && active && active.closest && active.closest(".sheet")) active.closest("form").scrollIntoView({ block: "nearest" });
}
if (seen) {
  seen.addEventListener("resize", fit);
  seen.addEventListener("scroll", fit);
}
// The log stays on the newest message when the keyboard or a growing box takes its room.
let atEnd = true;
$("log").addEventListener("scroll", () => {
  const log = $("log");
  atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 90;
}, { passive: true });
if (window.ResizeObserver) {
  new ResizeObserver(() => {
    if (atEnd && $("empty").hidden) $("log").scrollTop = $("log").scrollHeight;
  }).observe($("log"));
}
addEventListener("resize", () => grow($("text")));  // turned sideways, the lines break elsewhere

/* ---------- the app itself ---------- */
connection();
if ("serviceWorker" in navigator) {
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register("/sw.js").then((reg) => reg.update && reg.update()).catch(() => {});
  navigator.serviceWorker.addEventListener("message", (event) => {
    if (event.data && event.data.openPc) openFromAlert(event.data.openPc);
  });
  // a new copy of the app took over while this page was open: offer to reload, never do it in the middle of a task
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (had) $("update").hidden = false; });
}
$("reload").addEventListener("click", () => location.reload());
