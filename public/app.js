import { account, store } from "./firebase.js";
import { cleanCode, makeKey, seal, unseal, keys } from "./crypto.js";
import * as alerts from "./alerts.js";

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;  // never innerHTML: these words come from outside
  return node;
};

const ONLINE_MS = 75000;  // the PC says it is there every 25 seconds
const WORDS = { idle: "Ready", listening: "Ready", thinking: "Thinking", working: "Working", speaking: "Ready",
                waiting: "Waiting for your answer", paused: "Paused: someone is using the PC" };

let user = null;
let devices = {};
let offset = 0;            // server time minus this device's
let current = null;        // the open PC: {id, key, state, renderedAsk}
let stops = [];            // listeners to drop when leaving it
let devicesStop = null;
let drawn = "";            // the PC list as last drawn, so it is not rebuilt (and re-animated) for nothing
const pending = new Map(); // orders sent but not yet taken by the PC
let shownLog = new Set();
let wantShot = false;
let listening = null;      // the mic session while it is on
let alertsOn = false;      // the open PC alerts this device
const drafts = new Map();  // PC -> the order half written for it

// The PC opens /?link=PORT&state=SECRET&name=PC to be linked. Read it once, then clear the address bar.
const query = new URLSearchParams(location.search);
let link = null;
if (/^\d{4,5}$/.test(query.get("link") || "") && /^[\w-]{20,80}$/.test(query.get("state") || "")) {
  // Nova is a Windows program: a link like this on a phone did not come from it, so it is ignored.
  if (/Windows NT/.test(navigator.userAgent)) {
    link = { port: Number(query.get("link")), state: query.get("state"), name: (query.get("name") || "This PC").slice(0, 60) };
  }
  history.replaceState(null, "", location.pathname);
}

// A tapped alert opens /#pc=ID: go straight to the PC that wants you.
let wanted = (location.hash.match(/^#pc=([\w-]{1,64})$/) || [])[1];
if (wanted) history.replaceState(null, "", location.pathname);

function show(view) {
  for (const section of document.querySelectorAll(".screen")) section.hidden = section.id !== "view-" + view;
}
const serverNow = () => Date.now() + offset;
const online = (device) => !!device && serverNow() - (device.seen || 0) < ONLINE_MS;
const path = (...parts) => ["users", user.uid, ...parts].join("/");
const buzz = () => { if (navigator.vibrate) navigator.vibrate(8); };

/* ---------- signing in ---------- */
$("signIn").addEventListener("click", async () => {
  $("signInError").textContent = "";
  try {
    await account.signIn();
  } catch (error) {
    if (error && error.code !== "auth/popup-closed-by-user") {
      $("signInError").textContent = "Sign-in did not work (" + (error.code || "unknown") + ").";
    }
  }
});
$("signOut").addEventListener("click", async () => {
  stopListening();
  $("text").value = "";  // nothing half written stays for the next person
  grow($("text"));
  await alerts.offAll().catch(() => {});  // and is no longer alerted
  await keys.clear();  // a signed-out phone forgets every PC code
  leave();
  await account.signOut();
});

store.clock((value) => { offset = value; });

account.watch((who) => {
  user = who;
  leave();
  drafts.clear();
  if (devicesStop) devicesStop();
  devicesStop = null;
  devices = {};
  drawn = "";
  if (!user) return show("signin");
  if (link) {
    $("linkName").textContent = link.name;
    $("linkEmail").textContent = user.email;
    return show("link");
  }
  openDevices();
});

$("linkCancel").addEventListener("click", () => { link = null; openDevices(); });
$("linkGo").addEventListener("click", () => {
  // Sent as a form to Nova on this same computer (127.0.0.1): never to another machine.
  const form = el("form");
  form.method = "post";
  form.action = "http://127.0.0.1:" + link.port + "/link";
  for (const [name, value] of [["state", link.state], ["token", account.refreshToken()]]) {
    const field = el("input");
    field.type = "hidden";
    field.name = name;
    field.value = value;
    form.appendChild(field);
  }
  document.body.appendChild(form);
  link = null;
  form.submit();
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
      if (!$("view-devices").hidden) renderDevices();
      if (current) renderState();
      if (wanted && devices[wanted]) {
        openFromAlert(wanted);
        wanted = null;
      }
    }, () => {
      $("devicesError").textContent = "This Google account is not allowed to use Nova.";
    });
  }
  renderDevices();
}

function renderDevices() {
  const ids = Object.keys(devices).sort((a, b) => (devices[b].seen || 0) - (devices[a].seen || 0));
  $("noDevices").hidden = ids.length > 0;
  const now = JSON.stringify(ids.map((id) => [id, devices[id].name, online(devices[id])]));
  if (now === drawn) return;
  drawn = now;
  const list = $("devices");
  list.replaceChildren();
  for (const id of ids) {
    const there = online(devices[id]);
    const open = el("button", "device");
    open.type = "button";
    const orb = el("span", "orb");
    orb.dataset.state = there ? "idle" : "offline";
    orb.append(el("b"));
    const words = el("span", "grow");
    words.append(el("strong", null, devices[id].name || "PC"),
                 el("span", there ? "online" : "muted", there ? "Online" : "Offline: keep the PC on with Nova running"));
    open.append(orb, words, chevron());
    open.addEventListener("click", () => choose(id));
    const row = el("li");
    row.appendChild(open);
    list.appendChild(row);
  }
}
function chevron() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
  line.setAttribute("d", "M9 5l7 7-7 7");
  svg.appendChild(line);
  return svg;
}
setInterval(() => {
  if (user && !$("view-devices").hidden) renderDevices();
  if (current) renderState();
}, 10000);

/* ---------- one PC ---------- */
async function choose(id) {
  const key = await keys.get(user.uid + "/" + id);
  if (key) return openControl(id, key);
  $("codeName").textContent = devices[id].name || "your PC";
  $("code").value = "";
  $("codeError").textContent = "";
  $("codeForm").dataset.device = id;
  show("code");
  $("code").focus();
}
$("codeBack").addEventListener("click", openDevices);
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
  const key = await makeKey($("code").value, id);
  const state = devices[id] && devices[id].s;
  if (!state || !(await unseal(key, id, "state", state))) return wrong("That code does not match this PC.");
  await keys.set(user.uid + "/" + id, key);
  $("code").value = "";
  openControl(id, key);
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
  closeShot();
  $("ask").hidden = true;
  $("alerts").hidden = true;
  $("log").replaceChildren($("empty"));
  $("empty").hidden = false;
}

function openControl(id, key) {
  leave();
  current = { id, key, state: {}, renderedAsk: null };
  show("control");
  $("pcName").textContent = devices[id].name || "PC";
  $("text").value = drafts.get(id) || "";
  grow($("text"));
  const mine = current;
  let chain = Promise.resolve();  // one at a time, so messages keep their order
  let first = true;
  stops.push(store.watch(path("log", id), (value) => {
    const old = first;  // what is already there appears at once; new messages slide in
    first = false;
    chain = chain.then(() => renderLog(mine, value || {}, old));
  }, () => {}, 80));
  stops.push(store.watch(path("screen", id), (value) => renderShot(mine, value), () => {}));
  renderState();
}

async function renderState() {
  const mine = current;
  const device = devices[mine.id];
  if (!device) { leave(); return openDevices(); }
  const state = device.s ? await unseal(mine.key, mine.id, "state", device.s) : null;
  if (mine !== current) return;
  if (device.s && !state) {  // Nova made a new code
    await alerts.turnOff(mine.id).catch(() => {});  // and a new key for alerts
    await keys.delete(user.uid + "/" + mine.id);
    if (mine !== current) return;
    leave();
    return choose(mine.id);
  }
  mine.state = state || {};
  const there = online(device);
  const status = mine.state.status || "idle";
  const busy = there && (status === "working" || status === "thinking");
  const line = busy && mine.state.line ? " · " + mine.state.line : "";
  $("pcStatus").textContent = there ? (WORDS[status] || "Ready") + line : "Offline";
  $("pcStatus").className = "status" + (there ? " on" : "");
  $("pcOrb").dataset.state = $("heroOrb").dataset.state = there ? status : "offline";
  $("resume").hidden = !(there && status === "paused");
  typing(busy);
  renderAsk(there ? mine.state.ask : null);
  $("alerts").hidden = !mine.state.push;  // an older Nova cannot send any
  await showAlerts(mine);
}

function renderAsk(ask) {
  if (!ask) {
    $("ask").hidden = true;
    current.renderedAsk = null;
    return;
  }
  if (current.renderedAsk === ask.id) return;
  const mine = current;
  mine.renderedAsk = ask.id;
  // the sheet covers the order box: what is being said or typed there must not go out unseen
  stopListening();
  $("text").blur();
  $("askTitle").textContent = ask.title || "Nova asks";
  $("askQuestion").textContent = ask.question || "";
  $("askDetail").textContent = ask.detail || "";
  $("askDetail").hidden = !ask.detail;
  const choices = ask.kind === "approve" ? [["Allow", "yes"], ["Don't", "no"]]
    : ask.kind === "plan" ? [["Go", "go"], ["Cancel", "cancel"]]
    : (ask.options || []).map((o) => [o, o]);
  const row = $("askButtons");
  row.replaceChildren();
  const answer = async (value) => {
    buzz();
    $("ask").hidden = true;
    if (!(await order({ kind: "answer", ask: ask.id, value })) && mine === current) {
      mine.renderedAsk = null;  // it did not go: bring the question back
      renderState();
    }
  };
  for (const [label, value] of choices) {
    const button = el("button", "btn" + (value === "yes" || value === "go" ? " primary" : ""), label);
    button.type = "button";
    button.addEventListener("click", () => answer(value));
    row.appendChild(button);
  }
  if (ask.kind !== "approve") {  // a typed answer, or what should be different about the plan
    const form = el("form", "composer grow");
    const box = el("textarea", "input");
    box.rows = 1;
    box.maxLength = 1000;
    box.placeholder = "Or answer in your own words";
    box.setAttribute("aria-label", "Your answer");
    box.setAttribute("enterkeyhint", "send");
    // half typed, then the PC went quiet for a moment or the send failed: it is still there
    if (mine.draft && mine.draft.ask === ask.id) box.value = mine.draft.text;
    box.addEventListener("input", () => { mine.draft = { ask: ask.id, text: box.value }; });
    const send = el("button", "btn small primary", "Answer");
    form.append(box, send);
    writingBox(box, send);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (box.value.trim()) answer(box.value.trim());
    });
    row.appendChild(form);
  }
  $("ask").hidden = false;
  const box = row.querySelector("textarea");
  if (box) grow(box);  // it has a height only once it can be seen
}

function typing(on) {
  const old = $("log").querySelector(".typing");
  if (!on) { if (old) old.remove(); return; }
  if (old || !$("empty").hidden) return;
  const dots = el("div", "typing");
  dots.append(el("i"), el("i"), el("i"));
  $("log").appendChild(dots);
  $("log").scrollTop = $("log").scrollHeight;
}

function bubble(role, text) {
  $("empty").hidden = true;
  const node = el("p", "bubble " + role, text);
  const log = $("log");
  const low = log.scrollHeight - log.scrollTop - log.clientHeight < 90;
  log.insertBefore(node, log.querySelector(".typing"));
  if (low || role === "user") log.scrollTop = log.scrollHeight;
  return node;
}
// Something the person has to see. The same words twice in a row are not stacked.
function note(text) {
  const all = $("log").querySelectorAll(".bubble");
  const last = all[all.length - 1];
  if (!last || !last.classList.contains("note") || last.textContent !== text) bubble("note", text);
  $("log").scrollTop = $("log").scrollHeight;
}

async function renderLog(mine, entries, old) {
  $("log").classList.toggle("instant", old);
  for (const name of Object.keys(entries).sort()) {
    if (mine !== current || shownLog.has(name)) continue;
    const entry = await unseal(mine.key, mine.id, "log", entries[name].e);
    if (mine !== current) return;
    shownLog.add(name);
    if (!entry) continue;
    const waiting = entry.ref && entry.role === "user" && pending.get(entry.ref);
    if (waiting) {  // the PC took the order: the faded copy becomes real
      clearTimeout(waiting.timer);
      waiting.node.classList.remove("sending");
      pending.delete(entry.ref);
    } else {
      bubble(entry.role, entry.text);
    }
  }
  if (old) $("log").scrollTop = $("log").scrollHeight;
  typing(online(devices[mine.id]) && ["working", "thinking"].includes(mine.state.status));
}

async function order(body) {
  const mine = current;
  let id = null;
  try {
    id = crypto.randomUUID();
    const sealed = await seal(mine.key, mine.id, "inbox", { ...body, id, at: serverNow() });
    if (body.kind === "say" && mine === current) {
      const node = bubble("user", body.text);
      node.classList.add("sending");
      const timer = setTimeout(() => {
        if (pending.has(id)) bubble("note", "Your PC has not taken this yet. It will run it only if it comes online within 5 minutes.");
      }, 15000);
      pending.set(id, { node, timer });
    }
    await store.push(path("inbox", mine.id), { e: sealed, at: store.now() });
    return true;
  } catch (_) {
    const waiting = pending.get(id);
    if (waiting) {  // it never left: no faded copy, and no "not taken yet" later
      clearTimeout(waiting.timer);
      waiting.node.remove();
      pending.delete(id);
    }
    if (mine === current) note("That could not be sent.");
    return false;
  }
}

async function say(text) {
  if (!text || !current) return true;
  stopListening();
  buzz();
  $("log").classList.remove("instant");
  return order({ kind: "say", text });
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
$("composer").addEventListener("submit", (event) => {
  event.preventDefault();
  stopListening();
  sendBox();
});
for (const chip of $("chips").querySelectorAll("button")) chip.addEventListener("click", () => say(chip.textContent));
$("stop").addEventListener("click", () => { if (current) { stopListening(); buzz(); order({ kind: "stop" }); } });
$("resume").addEventListener("click", () => current && order({ kind: "resume" }));
$("newChat").addEventListener("click", () => {
  if (!current) return;
  stopListening();
  order({ kind: "new" });
  pending.forEach((entry) => clearTimeout(entry.timer));
  pending.clear();
  $("log").replaceChildren($("empty"));
  $("empty").hidden = false;
});

/* ---------- the PC's screen ---------- */
function askForShot() {
  if (!current) return;
  stopForPicture();
  wantShot = true;
  const mine = current;
  $("shotLabel").textContent = "Getting screen…";
  order({ kind: "screen" });
  setTimeout(() => {
    if (mine === current && $("shotLabel").textContent !== "See screen") {
      $("shotLabel").textContent = "See screen";
      if ($("shotBox").hidden) bubble("note", "No picture came back. Is the PC on and unlocked?");
    }
  }, 12000);
}
async function renderShot(mine, value) {
  if (!value || !value.e || mine !== current) return;
  const shot = await unseal(mine.key, mine.id, "screen", value.e);
  store.remove(path("screen", mine.id)).catch(() => {});  // do not leave pictures of the screen lying online
  if (!shot || !wantShot || mine !== current || !/^data:image\/jpeg;base64,/.test(shot.image)) return;
  if ($("shotBox").hidden) {  // the picture is about to cover the order box
    stopForPicture();
    $("text").blur();
  }
  $("shotImage").src = shot.image;
  $("shotTime").textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  $("shotLabel").textContent = "See screen";
  $("shotBox").hidden = false;
}
// nothing is said, and then sent, behind a picture that hides the words
function stopForPicture() {
  if (!listening) return;
  stopListening();
  note("Listening stopped for the picture. Nothing was sent.");
}
function closeShot() {
  wantShot = false;
  $("shotBox").hidden = true;
  $("shotImage").removeAttribute("src");
  $("picture").classList.remove("zoomed");
  $("shotLabel").textContent = "See screen";
}
$("shot").addEventListener("click", askForShot);
$("shotAgain").addEventListener("click", askForShot);
$("shotClose").addEventListener("click", closeShot);
$("shotImage").addEventListener("click", () => $("picture").classList.toggle("zoomed"));

$("back").addEventListener("click", () => { leave(); openDevices(); });
$("lock").addEventListener("click", async () => {
  const mine = current;
  if (!mine) return;
  stopListening();
  const endpoint = await alerts.turnOff(mine.id).catch(() => null);
  // not awaited: with the phone offline a send never returns, and the code must be forgotten all the same
  if (endpoint && mine === current) order({ kind: "alerts", on: false, endpoint });
  await keys.delete(user.uid + "/" + mine.id);
  if (mine !== current) return;
  leave();
  drafts.delete(mine.id);  // locked: nothing written for it is kept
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
  if (!online(devices[mine.id])) return bubble("note", "Your PC is offline. Press Alerts again when it is online.");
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
  if (!user || link || !devices[id] || (current && current.id === id)) return;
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
let speechLanguage = navigator.language || "en-US";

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
  if (document.hidden || !$("ask").hidden || $("view-control").hidden || $("text").value !== session.shown) return;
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
  if (covered && active && active.closest(".sheet")) active.closest("form").scrollIntoView({ block: "nearest" });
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

const connection = () => { $("offline").hidden = navigator.onLine; };
addEventListener("online", connection);
addEventListener("offline", connection);
connection();
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
  navigator.serviceWorker.addEventListener("message", (event) => {
    if (event.data && event.data.openPc) openFromAlert(event.data.openPc);
  });
}
