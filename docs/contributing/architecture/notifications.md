# Notifications

Each person picks which notification kinds reach them on which channel from
**Account → Notifications** (`/account/notifications`).

The
[account settings service](../../../packages/worker/src/app/account-notifications.ts)
loads those choices, browser devices, and phones. It applies preference edits,
registers or replaces browser subscriptions, and registers, toggles or removes
app push devices. Delivery uses the separate [send-time check](#the-one-check).

## Model

- The catalog lives in `packages/worker/universal/notification-catalog.ts`:
  categories, kinds, channel copy, and each cell's default. A cell is `on`,
  `off`, `locked` (always sends, cannot be turned off), or `na` (the kind is not
  offered on that channel).
- `notification_preferences` stores one row per person, kind, and channel for
  optional cells only. A missing row means the catalog default.
- Channels: `email`, `app`, `browser`, `agent`. Account and security kinds never
  offer Agent, so codes, reset links, and sign-in secrets cannot reach an agent.
- Category switches set every optional cell in the category. Locked cells stay
  on. A category with some optional cells on reads as mixed (`role="checkbox"`,
  `aria-checked="mixed"`).

## The one check

`isNotificationEnabled` in `packages/worker/src/notifications/preferences.ts` is
the check every path uses. Locked cells skip storage, unavailable cells are
always off, and a storage failure falls back to the default.

- Transactional email: `sendGatedTransactionalEmail` maps the email kind to a
  notification kind, drops recipients with Email off after the existing
  suppression and cooldown gates, and sends web push to accounts with Browser
  on. `marketing_confirm` stays required.
- Newsletter: `sendNewsletterEmail` refuses accounts with the newsletter Email
  preference off. The tips unsubscribe link and one-click header turn every tips
  kind's Email off.
- Agent: machine notices, the onboarding search line, and the execute plan limit
  heads-up check the Agent channel. Delivery stays once per change per surface
  and dismissal is unchanged. The heads-up also needs the org's usage warnings
  switch (`planLimitAgentHeadsUpEnabled`).
- Machine notices on Email and Browser: when a notice is newly raised,
  `deliverRaisedMachineNotice` sends the `machine_*` email kinds through
  `sendGatedTransactionalEmail` to the person the notice is for (the grantee for
  access warnings, the operator for misconfiguration and open shell), which also
  sends the web push for accounts with Browser on.
- App: notices that reach Browser also reach phones running the Kody app.
  Enabled Macs use the same App preferences.

The Waiting page is not part of this system.

## Web push

- `packages/worker/src/push/web-push.ts`: VAPID (RFC 8292) and aes128gcm
  (RFC 8291) on WebCrypto.
- `VAPID_PRIVATE_KEY` is a base64url 32-byte P-256 scalar Worker secret, with
  optional `VAPID_SUBJECT`. Production syncs both from GitHub Actions secrets,
  each preview generates a key on its first deploy and keeps it across
  redeploys, and local dev sets one in `packages/worker/.env` to try push.
  Without it, browser push is off and the Browsers section says so. Changing the
  key invalidates every browser subscription; the Notifications page
  resubscribes this browser on the next visit.
- `browser_push_subscriptions` holds one row per browser profile with a
  per-device switch. The Browser column is the account-level switch per kind.
- `public/push-sw.js` shows the notification and opens same-origin URLs only.

## Phone push

- The phone apps are a shell around this website
  ([packages/mobile](../../../packages/mobile/README.md)). The page asks the app
  for a push token after an explained tap (`start/mobile-push.ts`), registers it
  again daily, and removes it once the phone is signed out.
- `app_push_devices` holds one row per phone and app (Kody or Kody Beta) with a
  per-device switch. A token belongs to whoever signed in on that phone last.
- `packages/worker/src/push/app-push.ts` sends to Apple (APNs) and Google (FCM).
  Each platform works alone: `APNS_PRIVATE_KEY`, `APNS_KEY_ID` and
  `APNS_TEAM_ID` for iOS, `FCM_SERVICE_ACCOUNT` for Android. Without keys, that
  platform is skipped.
- A token that Apple or Google calls gone is deleted. Any other refusal keeps
  it, so a wrong key can't unregister everyone.
- Alerts never include what was said. The app opens the exact message, under the
  account the alert was for.
- The number on the iOS icon is the inbox's unread count while Kody is open, and
  goes up by one per alert while it is closed.

## Foreground alerts

Phones and enabled Macs share the
[foreground alert listener](../../../packages/worker/start/mobile-alerts.ts).
The phone bridge dispatches `kody:notification` when a push arrives; the Mac
renderer dispatches the same event when the native bridge selects foreground
delivery. The
[alert parser tests](../../../packages/worker/start/mobile-alerts.node.test.ts)
cover rejecting external URLs and alerts without a matching account hint before
they reach foreground UI. The listener skips hidden pages and duplicates,
refreshes the Chat inbox for Chat alerts, and skips the toast if the target
message is already fully visible in the conversation.

The
[Recent alerts panel](../../../packages/worker/start/components/mobile-alert-panel.tsx)
uses the same
[row controls](../../../packages/worker/start/components/notification-row.tsx)
as an actionable toast: open, dismiss, and Reply when offered. **Clear all**
empties the panel. **Quick reply** opens the message and reply field in the
panel without leaving the current page. The list holds up to 40 foreground
alerts in memory and is cleared when the listener stops; it is not notification
history.

## Mac delivery

The
[signed-in desktop connector](../../../packages/worker/start/desktop-alerts.ts)
connects to `/desktop-alerts` while alerts are enabled on the Mac. Turning on
alerts registers an installation for the signed-in person. The
[DesktopAlerts Durable Object](../../../packages/worker/src/push/desktop-alerts.ts)
stores a hash of the installation's random ID and checks it on each connection.
Turning alerts off removes the registration and closes its sockets.
[Registration](../../../packages/worker/start/server/notification-settings.ts)
records consent based on the authenticated person and desktop client headers; it
does not verify the hardware.

The per-person object sends a random offer ID and an idle-delivery flag to one
socket at a time, preferring a focused window. The
[claim endpoint](../../../packages/worker/start/server/notification-settings.ts)
checks the authenticated person before returning the alert and receipt token.
The
[receipt test](../../../packages/worker/src/push/desktop-alerts.workers.test.ts)
checks that only the selected socket with that token can acknowledge the offer.
Each offer expires after three seconds. Pending alert data is held in memory;
only installation hashes are persisted by the object.

For Chat, a `shown` receipt suppresses duplicate phone and browser pushes. For
foreground delivery, that receipt means the renderer dispatched the in-app
event, not that a toast was visibly confirmed. The object can try a second
connected window after a non-`shown` receipt. After a minute of Mac inactivity,
other enabled devices get priority. The
[push dispatcher](../../../packages/worker/src/push/deliver.ts) offers the alert
to idle Macs again only if the desktop result was `away` and neither phone nor
browser push reported a send. Account notices keep independent delivery. The Mac
app must be running to receive these alerts; its window can be hidden.
