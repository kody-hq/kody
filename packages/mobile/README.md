# Kody for iOS and Android

One app per platform around the live Kody website, like the desktop app. Every
screen is the website; native code covers only what a page can't do. A website
deploy updates both apps, and a store release is only needed when the native
part changes.

## How it fits together

- The app opens `/account/chat`: every conversation, across workspaces.
- The user agent ends in `KodyMobile/0`. `public/page-init.js` turns that into
  `data-kody-app` before first paint, and
  [`mobile-app.tsx`](../worker/start/components/mobile-app.tsx) lays out the app
  frame and tabs from it in CSS.
- [`www/kody-mobile.js`](./www/kody-mobile.js) defines `window.kodyMobile`, on
  Kody's own main frame only.
  [`mobile-shell.ts`](../worker/start/mobile-shell.ts) types it. Installed apps
  outlive deploys: keep every part optional, and never rename one.
- Two events come back, both cancelable: `kody:open` (a tapped notification or
  link) and `kody:back` (Android's back button).

| Native piece                     | iOS                     | Android           |
| -------------------------------- | ----------------------- | ----------------- |
| Sign-in in the system browser    | `KodyAuthPlugin.swift`  | `KodyAuthPlugin`  |
| Settings, badge, haptics, bridge | `KodyShellPlugin.swift` | `KodyShellPlugin` |
| Downloads                        | `KodyNavigation.swift`  | `KodyDownloads`   |
| Keyboard, launch screen, back    | `CapacitorView.swift`   | `MainActivity`    |
| Badge while closed               | `KodyNotifications`     | the launcher      |
| Home Screen widget               | `KodyWidget`            | none yet          |

Sign-in is the desktop PKCE flow (`/desktop/login`, then `/desktop/session`)
with the callback `codes.kody.mobile://auth/callback`. The session cookie goes
straight into the web view and never to JavaScript.

The app sells nothing and shows no prices, because both stores take a cut of
plans sold inside an app and reject links around that. `AppPurchaseGate` hides
those pages.

## Run it

Needs Node 26. Run Kody locally first (`npm run dev` at the repo root), then:

```bash
cd packages/mobile
npm install
export KODY_MOBILE_APP_URL=http://localhost:3742 # omit for kody.codes
```

iOS needs Xcode and a simulator:

```bash
npx cap sync ios
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Debug \
  -sdk iphonesimulator -derivedDataPath build/ios CODE_SIGN_IDENTITY=- build
xcrun simctl install booted build/ios/Build/Products/Debug-iphonesimulator/App.app
xcrun simctl launch booted codes.kody.mobile
```

`xcrun simctl push booted codes.kody.mobile alert.json` tests a notification.
Launching with `-KodyWidgetRender YES` writes the widget to `widget-*.png` in
the app's tmp directory.

Android needs a JDK 21 and the Android SDK:

```bash
npx cap sync android
(cd android && ./gradlew assembleDebug)
adb reverse tcp:3742 tcp:3742
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

`packages/mobile` is outside the root workspaces, and CI doesn't build it yet.
`e2e/mobile-app.spec.ts` covers the page's side of the bridge.

## Before the first store release

- Deploy the website first. The app opens `/account/chat`, which must exist.
- Set the Apple team, and the push keys in
  [environment variables](../../docs/contributing/environment-variables.md#phone-push-apple-and-google).
  The team also belongs in `desktop-app-links.ts`, for kody.codes links.
- Add `android/app/google-services.json` from Firebase. Without it the Android
  app leaves notifications out.
- Add Android App Links: an `assetlinks.json` route with the Play signing
  certificate, and a verified intent filter for the same paths iOS opens.
- Adding a second account from the app isn't supported yet.
