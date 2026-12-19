// The only file that talks to Firebase. The keys below are meant to be public: what protects your data is the
// database's rules (only your account) and the PC code (only your devices).
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.19.0/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signOut
} from "https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js";
import {
  getDatabase, ref, onValue, push, remove, query, limitToLast, serverTimestamp
} from "https://www.gstatic.com/firebasejs/12.19.0/firebase-database.js";

const app = initializeApp({
  apiKey: "AIzaSyDvCUZ7h6Jw4D5Rj7Rw8RG8u9J4jjRjyww",
  authDomain: "k-ai-ed4db.firebaseapp.com",
  databaseURL: "https://k-ai-ed4db-default-rtdb.firebaseio.com",
  projectId: "k-ai-ed4db",
  appId: "1:1069053863000:web:6902b4bd11528556c4562d"
});
const auth = getAuth(app);
const db = getDatabase(app);

export const account = {
  watch: (callback) => onAuthStateChanged(auth, callback),
  signIn() {
    const google = new GoogleAuthProvider();
    google.setCustomParameters({ prompt: "select_account" });
    return signInWithPopup(auth, google);
  },
  signOut: () => signOut(auth),
  refreshToken: () => auth.currentUser.refreshToken
};

export const store = {
  now: serverTimestamp,
  watch(path, callback, failed, last) {
    const at = ref(db, path);
    return onValue(last ? query(at, limitToLast(last)) : at, (snapshot) => callback(snapshot.val()), failed);
  },
  push: (path, value) => push(ref(db, path), value),
  // how far the database's clock is from this device's, so a wrong phone clock does not spoil orders
  clock: (callback) => onValue(ref(db, ".info/serverTimeOffset"), (snapshot) => callback(snapshot.val() || 0)),
  // true while this phone has a live connection to the database (false with no signal, even if the browser says online)
  connected: (callback) => onValue(ref(db, ".info/connected"), (snapshot) => callback(snapshot.val() === true)),
  remove: (path) => remove(ref(db, path))
};
