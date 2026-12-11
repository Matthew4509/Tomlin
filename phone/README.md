# TOMLIN on the phone (Android)

A small Android app that chats with TOMLIN on the home PC over the owner's own Tailscale network
(`PLAN-TAILSCALE.md`, phases 3 and 4). The first screen has two choices only, **New chat** and **Recent chats**.
No settings, no updates, no network scanning, no models to load: answers come from the model already loaded in
TOMLIN on the PC.

- **Add home PC:** scan the QR code TOMLIN shows (Settings, Allow remote connections, Tailscale tab) or type its
  address, such as `https://z240.your-tailnet.ts.net`. The address must be https. It is asked `hello` before it is kept.
- **PIN pad** (or a password field when TOMLIN asks for a password). Wrong tries count down in TOMLIN's own words;
  after five, remote use is paused until it is allowed again at the home PC.
- **New chat / Recent chats / Chat:** the reply streams in as it is written, Stop shows while it answers, stopped and
  failed answers are shown plainly. A chat started here shows in TOMLIN on the PC.
- **Lock** in the top bar. The app also locks itself after 15 minutes with nothing asked, as the home PC does.
- **Kept on the phone:** the home PC's address only, in the phone's secure store (`expo-secure-store`). The PIN and
  the session are held in memory only. Android backup is switched off for the app.
- **Android package:** `app.tomlin.phone`, version 0.1.0 (version code 1).

## Files

| File | What it is |
|---|---|
| `src/door.ts` | The door client: address cleaning, every door, the line splitter for the streamed reply, typed errors, the session and its idle clock. No React Native in it; the tests run it under plain Node (`../test/phonedoor.test.ts`). |
| `src/xhr.ts` | The transport the app uses: XMLHttpRequest, because React Native's fetch cannot read a reply while it streams. |
| `src/saved.ts` | The address in the secure store. |
| `src/ui.tsx` | The page, top bar, buttons and error line every screen shares. |
| `src/screens/*.tsx` | Add home PC, Scan, PIN, Home (the two choices), Recent chats, Chat. |
| `App.tsx`, `index.ts` | Which screen shows, the Back key and the idle lock; the entry point. |
| `app.json`, `eas.json` | The app's name, package, camera permission (no microphone), and the APK build profile. |

## Versions

Expo SDK 58 (`expo ~58.1.2`), React Native 0.88.2, React 19.3.0, `expo-camera ~58.0.14`, `expo-secure-store ~58.0.4`,
`expo-status-bar ~58.0.6`, TypeScript ~6.0.3, as `npx expo install --fix` set them on 12 Dec 2026. There is no
safe-area package: its generated C++ makes folder paths too long for Windows to build, so `src/ui.tsx` pads the page
by the status bar's height instead.

## Building the .apk on Windows

Built this way on 12 Dec 2026 (a debug build, 64-bit ARM only):

1. **Tools:** Node 22 or later; Android Studio (its Java is in `C:\Program Files\Android\Android Studio\jbr`); the
   Android SDK (here `C:\Users\<you>\Android\Sdk`, with platform-tools; Gradle fetches the platform and build-tools
   it needs once the SDK licences are accepted).
2. **A short folder.** Windows' 260-character path limit breaks the C++ part of the build from a deep folder, or one
   with a space in its name. Copy this folder, without `node_modules` and `android`, to a short path such as `C:\tp`
   (`robocopy <this folder> C:\tp /E /XD node_modules android .expo`), and build there. A drive letter made with
   `subst` is not enough: the build still writes under the real path.
3. **In `C:\tp`:** `npm ci`, `npx expo prebuild -p android --no-install`, then in `android`, with `JAVA_HOME` and
   `ANDROID_HOME` set: `gradlew.bat assembleDebug -PreactNativeArchitectures=arm64-v8a`.
   The file is `android\app\build\outputs\apk\debug\app-debug.apk` (about 57 MB).
4. **A build to share** needs `assembleRelease` with a signing key of your own; not done yet.
5. **On the phone:** copy the .apk over and open it (allow installs from that source when Android asks). Install
   Tailscale and sign in to the same network as the PC. In TOMLIN on the PC, switch the Tailscale tab on (it shows the
   address and the QR code), then open the app and scan it.

## What was not run

- The app has not been installed on a phone, and its screens have not been seen on a device.
- The type check (`npx tsc --noEmit`) passes. The door client (`src/door.ts`) is tested under Node against a real
  remote door on this PC: `node --test test/phonedoor.test.ts` from TOMLIN's folder.
- App icon and splash are Expo's defaults until pictures are added (`icon`, `android.adaptiveIcon` in `app.json`).
