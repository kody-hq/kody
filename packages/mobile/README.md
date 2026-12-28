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
- **Apps** opens hosted apps in sandboxed frames. **Open in browser** calls
  `openAppInBrowser` with the Kody `/@owner/packages/name/open` path or
  `/@owner/packages/name%40admin/open` for a named app like `admin`. Both shells
  validate the path and use their configured origin. Android opens apps in the
  browser if WebView uses the legacy bridge. Older shells keep ordinary links
  until updated.
- The bridge sends two cancelable events: `kody:open` (a tapped notification or
  link) and `kody:back` (Android's back button). An arriving push is a separate,
  non-cancelable `kody:notification` event with `{ id, title, body, url }` in
  `detail`.
- [`startMobileApp`](../worker/start/mobile-app-events.ts) handles opens and
  back presses and uses the page's query client to refresh the Chat inbox on
  incoming Chat alerts for the signed-in person. The foreground alert listener
  stops when the app handler is torn down.

| Native piece                     | iOS                     | Android           |
| -------------------------------- | ----------------------- | ----------------- |
| Sign-in in the system browser    | `KodyAuthPlugin.swift`  | `KodyAuthPlugin`  |
| Settings, badge, haptics, bridge | `KodyShellPlugin.swift` | `KodyShellPlugin` |
| Downloads                        | `KodyNavigation.swift`  | `KodyDownloads`   |
| Keyboard, launch screen, back    | `CapacitorView.swift`   | `MainActivity`    |
| Badge while closed               | `KodyNotifications`     | the launcher      |
| Home Screen widget               | `KodyWidget`            | none yet          |

Sign-in is the desktop PKCE flow (`/desktop/login`, then `/desktop/session`)
with the callback `<app ID>://auth/callback`. The session cookie goes straight
into the web view and never to JavaScript. After an exchange, both shells remove
the previous visit's renewal cookies, recovery cookies and saved account
recovery copy for that Kody host. They keep the shared saved account list.

The app sells nothing and shows no prices, because both stores take a cut of
plans sold inside an app and reject links around that. `AppPurchaseGate` hides
those pages.

## Foreground alerts

Alerts can appear as toasts while Kody is visible. Open **Recent alerts** from
Chats or Account → Notifications to reopen or dismiss an alert, choose **Reply**
when offered, or **Clear all**. Quick reply opens a reply field without
navigating away. This panel is shared with the Mac app and keeps a temporary
list for the current session, not notification history.

## Run it

Use Node 26 and run `pnpm run dev` at the repo root. The mobile app uses npm.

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
(cd android && ./gradlew assembleStoreDebug)
adb reverse tcp:3742 tcp:3742
adb install -r android/app/build/outputs/apk/store/debug/app-store-debug.apk
```

`packages/mobile` is outside the root workspaces, and CI doesn't build it yet.
`e2e/mobile-app.spec.ts` covers the page's side of the bridge.

To check Android frame navigation, open a hosted app that shows previews in
iframes using a web URL, `srcdoc`, a `blob:` URL and a `data:` URL. All four
should render inside Kody. **Open in browser** should open the app in the
phone's browser.

Before a phone release, check that only the main Kody page can use native
sign-in, shell and notification plugins. In Capacitor 9.2.0, iOS checks the
frame and origin in `WebViewDelegationHandler`. Android checks the frame in
`MessageHandler` when it uses
[WebMessageListener](https://developer.android.com/reference/androidx/webkit/WebViewCompat.WebMessageListener).
Check that a hosted app loads with that listener and opens in the system browser
on a WebView that uses the legacy interface. The phone cases in
`e2e/workspace-apps.spec.ts` run the shipped bridge script with both interfaces.

## Kody Beta

Kody Beta is its own app, `codes.kody.mobile.beta`, so it installs beside Kody.
Apple only transfers apps that have been released, and an app ID stays with the
account that first uploads it. Never upload `codes.kody.mobile` from an account
that won't own the released app.

- iOS: `npm run ios:beta` archives it for TestFlight, signed by the Apple team
  in `ios/Beta.xcconfig`.
- Android: `npm run android:beta` builds
  `android/app/build/outputs/apk/beta/release/app-beta-release.apk`, to share
  directly. Set `kodyBetaKeystore` and `kodyBetaKeystorePassword` in
  `~/.gradle/gradle.properties`. Phones only update to a build signed with the
  same key.

Both build scripts load kody.codes unless `KODY_MOBILE_APP_URL` is set. Push for
Android goes through `android/app/src/beta/google-services.json`.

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
