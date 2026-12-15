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

## How it is protected

- The database rules let only your verified Google account read or write.
- Everything between phone and PC (orders, replies, questions, screenshots) is encrypted with a code your PC
  shows you. The code is never sent anywhere, so a stolen Google password alone cannot command the PC.
- The PC ignores orders older than 5 minutes, repeats, and anything not encrypted with its code.
- Strict content security policy, no third-party scripts beyond Google's sign-in and database libraries.

The keys in `public/firebase.js` are meant to be public; they identify the project and grant nothing on their own.
