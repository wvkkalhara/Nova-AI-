import { account, store } from "./firebase.js";
import { cleanCode, makeKey, seal, unseal, keys } from "./crypto.js";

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
let listening = null;      // speech recognition while the mic is on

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
  await keys.clear();  // a signed-out phone forgets every PC code
  leave();
  await account.signOut();
});

store.clock((value) => { offset = value; });

account.watch((who) => {
  user = who;
  leave();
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

function stopListening() {
  if (!listening) return;
  listening.onresult = null;  // what it was still hearing must not refill the box
  listening.abort();
}

function leave() {
  stopListening();
  stops.forEach((stop) => stop());
  stops = [];
  current = null;
  pending.forEach((entry) => clearTimeout(entry.timer));
  pending.clear();
  shownLog = new Set();
  closeShot();
  $("ask").hidden = true;
  $("log").replaceChildren($("empty"));
  $("empty").hidden = false;
}

function openControl(id, key) {
  leave();
  current = { id, key, state: {}, renderedAsk: null };
  show("control");
  $("pcName").textContent = devices[id].name || "PC";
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
    await keys.delete(user.uid + "/" + mine.id);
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
}

function renderAsk(ask) {
  if (!ask) {
    $("ask").hidden = true;
    current.renderedAsk = null;
    return;
  }
  if (current.renderedAsk === ask.id) return;
  current.renderedAsk = ask.id;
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
    const mine = current;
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
    const box = el("input", "input");
    box.maxLength = 1000;
    box.placeholder = "Or answer in your own words";
    const send = el("button", "btn small primary", "Answer");
    form.append(box, send);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (box.value.trim()) answer(box.value.trim());
    });
    row.appendChild(form);
  }
  $("ask").hidden = false;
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
  const id = crypto.randomUUID();
  const sealed = await seal(mine.key, mine.id, "inbox", { ...body, id, at: serverNow() });
  if (body.kind === "say") {
    const node = bubble("user", body.text);
    node.classList.add("sending");
    const timer = setTimeout(() => {
      if (pending.has(id)) bubble("note", "Your PC has not taken this yet. It will run it only if it comes online within 5 minutes.");
    }, 15000);
    pending.set(id, { node, timer });
  }
  try {
    await store.push(path("inbox", mine.id), { e: sealed, at: store.now() });
    return true;
  } catch (_) {
    bubble("note", "That could not be sent.");
    return false;
  }
}

function say(text) {
  if (!text || !current) return;
  buzz();
  $("log").classList.remove("instant");
  order({ kind: "say", text });
}
$("composer").addEventListener("submit", (event) => {
  event.preventDefault();
  stopListening();
  const text = $("text").value.trim();
  $("text").value = "";
  say(text);
});
for (const chip of $("chips").querySelectorAll("button")) chip.addEventListener("click", () => say(chip.textContent));
$("stop").addEventListener("click", () => { if (current) { buzz(); order({ kind: "stop" }); } });
$("resume").addEventListener("click", () => current && order({ kind: "resume" }));
$("newChat").addEventListener("click", () => {
  if (!current) return;
  order({ kind: "new" });
  pending.forEach((entry) => clearTimeout(entry.timer));
  pending.clear();
  $("log").replaceChildren($("empty"));
  $("empty").hidden = false;
});

/* ---------- the PC's screen ---------- */
function askForShot() {
  if (!current) return;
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
  $("shotImage").src = shot.image;
  $("shotTime").textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  $("shotLabel").textContent = "See screen";
  $("shotBox").hidden = false;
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
  if (!current) return;
  await keys.delete(user.uid + "/" + current.id);
  leave();
  openDevices();
});

/* ---------- speaking the order ---------- */
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
if (Recognition) {
  $("mic").hidden = false;
  $("mic").addEventListener("click", () => {
    if (listening) return listening.stop();
    listening = new Recognition();
    listening.lang = navigator.language || "en-US";
    listening.interimResults = true;
    listening.onresult = (event) => {
      $("text").value = Array.from(event.results, (r) => r[0].transcript).join("");
    };
    listening.onend = () => { listening = null; $("mic").setAttribute("aria-pressed", "false"); };
    listening.onerror = listening.onend;
    $("mic").setAttribute("aria-pressed", "true");
    buzz();
    listening.start();
  });
}

const connection = () => { $("offline").hidden = navigator.onLine; };
addEventListener("online", connection);
addEventListener("offline", connection);
connection();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
