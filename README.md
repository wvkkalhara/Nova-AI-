# Nova on your phone

A web app to give your own PC orders from anywhere. It runs on Cloudflare Workers (static files only) and uses
Firebase for Google sign-in and for passing messages to the PC.

## Publish it

1. In the Cloudflare dashboard: **Workers & Pages → Create → Import a repository**, pick this one, and keep the
   Worker name `nova-ai`. No build command; the deploy command is `npx wrangler deploy`.
2. Add your address under the Worker's **Settings → Domains & Routes → Add → Custom domain**.

## Set up Firebase (once)

1. **Authentication → Sign-in method**: enable **Google**, and nothing else.
2. **Authentication → Settings → Authorized domains**: add your web address (and the `workers.dev` one if you use it).
3. **Realtime Database → Rules**: paste the rules that only let your own account in. They are kept with the PC
   program (`firebase/database.rules.json`), not here, because they contain your email address.

## Link your PC (once)

1. On the PC, open Nova → **Settings → Use Nova from your phone → Link this PC**. Your browser opens this website:
   sign in with Google and press **Link this PC**.
2. In Nova, press **Show PC code**.
3. On your phone, open the website, sign in with the same Google account, pick the PC and type the code. Add the
   page to your home screen to use it like an app.

The PC must be on and unlocked, with Nova running.

## Alerts

Open a PC and press **Alerts** to be told when it needs you (a question or an approval is waiting, a long task has
ended, a reminder is due), even with this app closed. On iPhone and iPad (iOS 16.4 or newer), first add the page to
the Home Screen and press **Alerts** there. An alert carries no words: it only says that Nova needs you.

## What the phone can do

- Give orders by typing, or with the microphone button (the browser's own speech recognition; where a phone does not
  offer it, the page says so and points to the keyboard's microphone).
- See what Nova is doing now: the current step, the plan, how long it has run, and what is waiting.
- Answer questions from Nova. Anything that could lose something or cost money needs the words “yes do it” typed
  on the phone, and only for a few minutes; saying no is always one tap. Stop is always on screen.
- Quick buttons (volume, play, lock the PC and so on). The PC decides what each one does; the page only sends a name.
- See reminders, snooze them or cancel them. See the phones that use this PC, block one, and read a short security log.
- Look at the PC's screen. Private windows (password managers, banking, private browsing) are hidden, and a locked
  PC gives no picture.
- Read long replies in full, tap links, copy a reply, hear replies read aloud, dark or light look, and an optional
  fingerprint / screen-lock for the app itself.
- Alerts when Nova needs you (see above). Talking to Gemini Live from the phone is **not built yet**; the page says so.

It works with an older Nova on the PC (the page shows what it cannot do), and an older cached page keeps working with a
newer Nova.

## How it is protected

- The database rules let only your verified Google account read or write, accept only the shapes and sizes the app uses,
  and refuse anything dated in the future.
- Everything between phone and PC (orders, replies, questions, screenshots) is encrypted with a code your PC
  shows you. The code is never sent anywhere, so a stolen Google password alone cannot command the PC. Version 2
  uses a separate HKDF key, pads message sizes and numbers every message, so an old copy cannot pass for a new one;
  version 1 is still read for pages that have not updated.
- The PC ignores orders older than 5 minutes, repeats (also after a restart), too many at once, and anything not
  encrypted with its code. A phone order never gets “Full access”, and never changes safety settings or reads keys.
- “Change the phone code” on the PC signs every phone out at once, without signing in to Google again.
- Linking asks you to type 4 numbers shown on the PC, and the page checks that the program answering on your computer is
  Nova before it hands anything over.
- Strict content security policy, no inline code, no third-party scripts beyond Google's sign-in and database libraries,
  and an update strategy that cannot fall back to an older cached copy of the app.

What Google can still see: that a PC exists, when it was last online, and the size and timing of messages (not their
contents). Keep your Google account on a passkey or 2-step verification.

The keys in `public/firebase.js` are meant to be public; they identify the project and grant nothing on their own.
In the Firebase console also restrict the API key to the sign-in APIs, turn on a budget alert, and keep Google as the
only sign-in method.
