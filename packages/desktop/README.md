# Kody desktop

Kody Desktop loads the Kody website in Electron and runs the CLI execution
context daemon. Website releases update the UI; desktop releases update the
shell and bundled CLI. [Download Kody](https://kody.codes/download), or run
`pnpm install && pnpm run desktop:dev` from this checkout.

- **Set up this machine** after onboarding. Approve the personal CLI login,
  register or adopt the device, then optionally add it to the team chain.
- **Manage setup** under **This machine**. The app and CLI share one runner;
  Pause, Resume, and Restart also control an adopted CLI service.
- **Build or verify** with [packaging checks](#packaging-and-checks). See
  [production releases](#production-releases-and-updates) for installers.

The CLI owns credentials, grants, and host folders. Signing out or forgetting
setup stops the runner but does not revoke the context or delete CLI
credentials. Revoke it on the website to remove access. **Accept new executes**
pauses server routing without disconnecting; a sleeping machine cannot run.
Disable automatic runner updates with `kody daemon auto-update off`.

Use File > New Window (Cmd+N or Ctrl+N) for independent navigation with the same
login and runner. Closing the last window on macOS hides it and preserves its
page; Windows and Linux quit unless background mode is supported and enabled.

## Mac notifications

In **Account > Notifications**, turn on **Notifications on this Mac**. The App
column applies to enabled Macs and phones. Use the conversation bell for
mentions, every message, or mute. A focused Kody window can show a toast with a
quick reply for Chat. **Recent alerts** in Chats or Account > Notifications
opens the same temporary alert list as the phone app. Switch apps or close the
last window to receive macOS notifications instead. Use **Play a sound in
Notification Center** to choose whether native notifications request a sound on
this Mac. Allow Kody in System Settings > Notifications to see banners or hear
sounds. The Dock badge counts unread Chat messages.

**File > Open Kody at Login** starts Kody hidden. **Run in background** also
hides the Dock icon. Quit stops Mac alerts until the next launch.

## Installed package apps

Choose **Install** on a package page for its window and launcher. See
[installed package apps](./installed-package-apps.md) for deep links,
notifications, menu-bar items, and publisher-defined window and menu settings.

## Background mode

On macOS and Windows, choose **Run in background** from the File menu or menu
bar/system tray to keep the runner available after closing the window and hide
the Dock/taskbar icon. Quit stops the app's runner. Opening at login is
separate. Background mode does not keep a sleeping machine awake.

## Platform support

macOS, Windows, and Linux ship for x64 and arm64. Windows on Arm uses x64
workerd under emulation. The app bundles its own CLI and Node runtime; no system
Node is required. For a CLI-only login service, use `kody daemon install`. For
app permissions, see [macOS app automation](#macos-app-automation). Chat in the
app may use the camera and microphone. macOS asks once. If you said no, allow
Kody under System Settings → Privacy & Security → Camera or Microphone.

## Host commands

**This machine > Host commands** requires native confirmation. When enabled,
granted runs can invoke shell commands as your user without per-command
approval. Turning it off stops background commands too. The CLI equivalent is
`kody context commands on|off --context <ecid>`. See
[host commands](../../docs/use/execution-contexts.md#host-commands).

## Packaging and checks

```sh
pnpm run desktop:validate
pnpm run desktop:pack
pnpm --filter @kodycodes/desktop run test:smoke
```

`desktop:pack` writes an unpacked app under `artifacts/desktop/`. The smoke test
needs a graphical desktop and the live sign-in page but does not sign in or
enroll a device. Pass a packaged executable after `--` to check it.

For local UI, start the website with control-kody and use its printed origin:

```sh
pnpm --filter @kodycodes/desktop start --app-url=http://localhost:3743
control-kody login --origin http://localhost:3743
```

Only unpackaged builds accept loopback overrides. The site advertises integrated
navigation and browser login with `X-Kody-Desktop-Navigation: 1` and
`X-Kody-Desktop-Authentication: 1`. Browser login uses a one-time code and
loopback callback; the CLI has its own consent flow. See
[desktop checks](./package.json) for `test:explorer`, `test:browser-login`,
`test:execution-ui`, `test:execution-shell`, and `test:in-app-approval`. Pass
the local origin to the integrated checks. In-app approval needs a local account
that finished onboarding. See
[window lifetime](./test/window-lifetime-smoke.cjs) and
[multiple windows](./test/multiple-windows-smoke.cjs) for window regressions.

## CI binaries

Download test artifacts from
[Desktop binaries](../../.github/workflows/desktop-binaries.yml): DMG/ZIP,
MSIX/App Installer, or AppImage/deb with checksums and source metadata. They
expire after 30 days. macOS builds are unsigned; Windows uses a disposable
signer. The workflow checks the packaged CLI and keyring binding without reading
or writing stored credentials.

When only shared code triggers Desktop binaries, the plan compares the desktop
and bundled CLI inputs with the previous tree. It skips installer jobs only when
those inputs match and no packaging or tooling files changed. Manual runs always
build all six targets.

If GitHub cancels a build because it never acquired a runner, the binaries and
release watchers request one retry of the failed jobs and exit. Each completion
triggers a fresh decision, up to four total attempts. A newer run or a real
build failure stops the retries.

```sh
pnpm --filter @kodycodes/cli run build
pnpm --filter @kodycodes/desktop run dist
pnpm --filter @kodycodes/desktop run test:packaged-cli
```

Build on the target OS. The packaged CLI check accepts an absolute output
directory after `--`.

## Production releases and updates

Install from the
[latest production release](https://github.com/kody-hq/kody-desktop/releases/latest)
or <https://kody.codes/download>. Use `?platform=win&arch=x64` to pick an
installer or `?page=1` for the release page. Users do not need a GitHub token.

macOS and Linux AppImage check on launch and every five minutes, then install on
Quit or **Updates > Restart to update**. Either path stops the runner.
Development builds do not update. Installs without a signed update feed need one
manual install from a published release.

Maintainers: [Desktop release](../../.github/workflows/desktop-release.yml)
defines triggers, signing inputs, and the all-target publication checks. Set up
its `desktop-release` environment with main-only deployment and a Contents-write
token scoped to the
[release repository](https://github.com/kody-hq/kody-desktop). Configure the
Apple Developer ID and notarization credentials and either a Windows PFX or
Azure Artifact Signing Public Trust profile. Keep `DESKTOP_WINDOWS_PUBLISHER`
equal to the signer subject. Use environment secrets, not source or release
notes. Local Mac builds may use `CSC_NAME` and `APPLE_API_KEY` (a local .p8
path), `APPLE_API_KEY_ID`, and `APPLE_API_ISSUER`.

Desktop feature releases require an unreleased commit that changes a desktop
ship path, such as shell code, assets, or `packages/desktop/package.json`, and
has a `feat(desktop): ...` subject or squash body line. Scope lists such as
`feat(cli,desktop): ...` also work. Fixes and bundled CLI changes ride along
with the next desktop release. For an urgent desktop fix, add a
`Client-Release: desktop` commit trailer. A trailer does not require a desktop
shell change, but the ship-input fingerprint still applies. The workflow's
`force` input bypasses the fingerprint, not the intent requirement. Re-run
failed jobs or dispatch the same source to resume a matching draft. A draft from
a different source reserves its version but cannot supply assets for the new
release. Publishing a newer version automatically deletes older drafts. If the
listed feed hash is wrong for a complete target, fix the mismatch, remove the
draft, then dispatch again. Runner starvation retries are handled by
[Desktop release watch](../../.github/workflows/desktop-release-watch.yml) and
[Desktop binaries watch](../../.github/workflows/desktop-binaries-watch.yml).
Verify a signed-to-signed update on each supported installer path before relying
on automatic updates.

### Linux install and updates

- **AppImage:** install FUSE 2 (on Ubuntu 24.04, `libfuse2t64`), make the file
  executable, then launch it. This format auto-updates.
- **Debian/Ubuntu:** run `sudo apt install ./Kody-*.deb`. Updates opens the
  download page; install the newer deb the same way. Its executable is
  `kody-desktop`, not `kody`.

Choose x64 or arm64. Linux builds are not code signed; checksums are on the
[release page](https://github.com/kody-hq/kody-desktop/releases/latest).

### Windows install and updates

Use App Installer for
[x64](https://github.com/kody-hq/kody-desktop/releases/latest/download/Kody-win-x64.appinstaller)
or
[arm64](https://github.com/kody-hq/kody-desktop/releases/latest/download/Kody-win-arm64.appinstaller).
For a sideload-signed release, download `Kody-win-signer.cer` from that same
release and trust it once in administrator PowerShell:

```powershell
Import-Certificate -FilePath .\Kody-win-signer.cer -CertStoreLocation Cert:\LocalMachine\TrustedPeople
```

Open the App Installer link and choose **Install**. App Installer updates the
MSIX on launch. Changing the publisher identity (for example, switching to a
publicly trusted signer) requires uninstalling and reinstalling.

### macOS app automation

The signed app asks per target app before its own runner can send Apple Events.
Reading the Messages database also needs Full Disk Access. Adopted CLI runners
keep their launcher's permissions. To use Kody.app's runner instead, use
`kody daemon uninstall --no-unregister` for a CLI service or `kody daemon stop`
for a terminal runner, then resume **This machine**. See
[macOS app control](../../docs/use/execution-contexts.md#macos-app-control).

### Universal links

macOS opens allowed `kody.codes` links from other apps or other Safari sites in
Kody Desktop. The
[served allowlist](https://kody.codes/.well-known/apple-app-site-association)
excludes docs, sign-in, and static assets. For links that stay in a Mac browser,
choose **Open in Kody** from the account menu. Use **Open in browser** to bypass
the app.

Enable Associated Domains for bundle ID `codes.kody.desktop`, create a Developer
ID provisioning profile matching the release certificate, and store the base64
profile as `DESKTOP_MAC_PROVISIONING_PROFILE_BASE64` in the release environment.
Without the profile the build does not opt in. After installing, verify the
associated-domains entitlement with
`codesign -d --entitlements - /Applications/Kody.app` and the CDN copy with
`swcutil dl -d kody.codes`. Click an account link from Notes; a docs link should
still open the browser. Apple's CDN may take a day to refresh.

### Contacts access

The app's own signed runner can use macOS Contacts after the user grants
Contacts consent. This is separate from Full Disk Access and Automation. Adopted
runners need permission under their own launcher.
