# Kody mobile (spike)

A Capacitor shell that loads the Kody website, like the desktop app does, plus
the native pieces a website can't do. Research only: not in the root workspaces,
not built by CI, not shipped.

What it covers:

- **Safe area:** `ios.contentInset: 'always'` keeps pages clear of the status
  bar and home indicator.
- **Sign-in:** `KodyAuthPlugin` runs the desktop PKCE flow (`/desktop/login`
  with the `codes.kody.mobile://auth/callback` callback) in Apple's sign-in
  sheet, then exchanges the code at `/desktop/session` and puts the session
  cookie in the web view. The site sees `window.kodyMobile` and shows "Continue
  in your browser". The native bridge only runs on Kody's origin.
- **Home Screen widget:** `KodyWidget` shows the workspace's recent runs and
  next job from `GET /mobile/widget`. The app gets the widget a read-only
  `job:read` token from `POST /mobile/widget-token` (minted inside the signed-in
  page) and shares it through the `group.codes.kody.mobile` App Group.

## Run on the iOS simulator

Needs Node 26, Xcode and an iOS simulator runtime.

```bash
cd packages/mobile
npm install
# Point at local dev (npm run dev at the repo root); omit for kody.codes.
KODY_MOBILE_APP_URL=http://localhost:3742 npx cap sync ios
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Debug \
  -sdk iphonesimulator -derivedDataPath build/ios \
  CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO build
xcrun simctl install booted build/ios/Build/Products/Debug-iphonesimulator/App.app
xcrun simctl launch booted codes.kody.mobile
```

Ad-hoc signing (`CODE_SIGN_IDENTITY=-`) is what gives the app and widget their
App Group on the simulator.

Debug launch arguments:

- `-KodyWidgetRender YES` renders the widget offscreen with live data to
  `widget-*.png` in the app's tmp directory.
- `-KodySpikeProbe YES` checks the bridge answers across navigations.
- `-KodyDebugEval '<js>'` runs JavaScript after every page load.

## Known gaps before shipping

- The widget token lives in App Group defaults; move it to a shared keychain
  access group.
- Signing out of the site doesn't revoke the widget token until the app next
  loads a page.
- Adding a second account from the app isn't supported.
- Android has no sign-in or widget yet.
- Capacitor documents `server.url` as not intended for production.
