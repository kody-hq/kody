# Email primitives

Use email capabilities to read an org inbox, notify yourself, or reply to stored
messages. For automation,
[enable a subscription for a sender](#who-an-inbound-email-runs-as). For
operators, see [Admin events](../guides/admin-events.md).

The platform mail domain is `USER_EMAIL_DOMAIN` or `inbox.` plus the
`APP_BASE_URL` hostname.

## Addressing model

- Inbound `{handle}@<platform domain>` routes to the owning org. Personal
  inboxes are provisioned at signup; other org inboxes are created on first
  delivery.
- `{handle}+{tag}` routes by base handle; the stored `to_addresses` preserves
  the tag so a handler can branch on it. Reserved and unknown handles are
  rejected. A tag resembling a system local still routes to the base org handle.
- Apex addresses are system-only. Transactional `kody@<apex>` defaults Reply-To
  to `support@<apex>`; `team@<apex>` is inbound-only and aliases support. Other
  allowed system locals are defined by `systemEmailLocals`.
- Outbound mail uses the acting person's verified, provisioned address,
  including from a team org. Optional `from` is the person's address or a plus
  alias. The
  [From validator](../../packages/worker/src/mcp/capabilities/email/email-reply.ts)
  enforces allowed overrides.
- Replies default to the exact owned alias the message reached, or the base
  address if none; legacy domains map to the canonical domain. A plus From
  defaults Reply-To to that alias. Explicit `reply_to` on `emailSend` wins.
  Replies retain `In-Reply-To` and deduplicated `References`.

## Reply-all

Call `emailReply({ message_id, reply_all: true, ... })`. To comes from stored
Reply-To (or From) plus To; Cc stays Cc. Remove any local inbox aliases and
ignore Bcc. `drop_recipients` can remove stored recipients only; callers cannot
add To, Cc, or Bcc. At least one To must remain.

One message in the thread must come from a verified destination of the inbox
owner, authenticate its From (DMARC pass or aligned SPF), and include this
inbox's address in To or Cc. A team inbox needs its own address, not a member's.
Once established, later messages in the thread qualify too. Otherwise
`reply_all_not_allowed` leaves reply-to-sender available and uses no send quota.

Limit: five attempts per thread per rolling 24h, including failures and deleted
replies (`reply_all_thread_limit`). Sends also count against
`email_sends_per_day`. Inspect stored To/Cc with `emailMessageGet` or the
`send_requested` event.

## Capabilities

Discover parameters in the [Open API schema](../guides/open-api.md) or MCP
detail.
[Inbox authorization](../../packages/worker/src/email/authorize-email-message.node.test.ts)
checks permissions on the specified inbox or message. List and search without
`inbox_id` span readable inboxes; inboxless messages require org-wide
permissions. Reply requires `email:read` and `email:send`.

| Task                         | Operations and behavior                                                                                                                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Find inbox addresses         | `emailInboxList`                                                                                                                                                                                        |
| Manage verified destinations | `emailDestinationList`, `emailDestinationAdd`, `emailDestinationSetDefault`, `emailDestinationRemove`. Identity email is always present; up to five extra destinations.                                 |
| Send to yourself             | `emailSend` sends only to your verified destinations; omitted `to` uses the default. Any unverified explicit recipient fails the whole send.                                                            |
| Reply to external mail       | `emailReply` defaults to stored Reply-To or From. Release a quarantined or spam original first (`quarantined_inbound_reply`). The same gate applies to `email.reply` in package code.                   |
| Send or receive attachments  | Send/reply accept up to ten `{ filename, content_type, content_base64 }` attachments within `email_message_bytes`, including decoded bytes and bodies. `emailAttachmentGet` reads retained attachments. |
| Browse mail                  | `emailMessageList` and `emailMessageSearch` return metadata; search matches subject, From, and envelope sender case-insensitively. Use `emailMessageGet` for bodies, headers, threads, and attachments. |
| Triage or delete             | `emailMessageClassify` (including archive), `emailMessageDelete`. The latter frees a storage slot.                                                                                                      |
| Manage rules                 | `emailSenderRuleList`, `emailSenderRuleSet`, `emailSenderRuleDelete`. See [Spam controls](#spam-controls).                                                                                              |
| Check delivery or quotas     | `emailDeliveryEventList` and `usageGet`. `processing_status: "sent"` means accepted by the send path, not delivered.                                                                                    |

Manage destinations in `/@<slug>/-/email`. `emailDestinationAdd` saves a pending
address and sends verification from your platform address. Prior unused links
last until expiry or verification. Accounts must be 24h old; verification
requests are capped at 3 per account per 15 minutes, 10 per account per rolling
24h, and 3 per recipient per rolling 24h across accounts. Follow the error's UTC
retry time or try a different address when the recipient cap applies.
`adminEmailDestinationVerify` verifies a saved address without sending; contact
support if needed.

## Quotas

Use `usageGet` for effective `email_sends_per_day`, `email_receives_per_day`,
`stored_email_messages`, and `email_message_bytes`.

| Plan                  | Sends/day | Receives/day | Stored messages | Per message |
| --------------------- | --------: | -----------: | --------------: | ----------: |
| Free (signup default) |        10 |           10 |             100 |     256 KiB |
| Standard              |       200 |        1,000 |          10,000 |     768 KiB |
| Pro                   |       500 |        2,000 |          25,000 |     768 KiB |
| Max (operator only)   |    10,000 |       20,000 |         100,000 |     768 KiB |

Over-quota inbound mail is rejected at routing and does not fire a subscription.
Delete in the inbox or call `emailMessageDelete` to free slots; retention does
not prevent hitting the Free cap. Unverified accounts and wire bodies above 25
MiB are rejected before daily receive quota. Transient storage failures refund
that quota.

Above the persist cap but within the wire cap, Kody retains text and HTML and
marks omitted attachments unavailable. At or below the cap it stores raw MIME in
R2 for later extraction. Rejections (quota, size, unverified) keep five detail
events per inbox per UTC day, then aggregate. Parse failures keep one event per
attempt because they already count against daily receives.

## Safety model

Verify your account email in `/account` to receive mail or use MCP. Cloudflare
Email Routing applies SPF/DKIM and DMARC before Kody sees mail. Kody stores
display From, envelope sender, and authentication separately; see
[Spam controls](#spam-controls) and
[sender authorization](#who-an-inbound-email-runs-as).

One complaint or at least five bounces in a UTC day pauses outbound sends, not
receives. Contact the operator for review. Inspect delivery outcomes and SMTP
details with `emailDeliveryEventList`.

System mail has separate fixed send/receive caps, admin-only inboxes, and 90-day
inbound retention. `adminSystemEmailSend` is audited and does not use a user
mailbox or entitlement. `adminMarketingEmailSend` sends from `news@` to one
recipient using a separate counter; the newsletter preference is opt-in, with
admin-only list, send, and consent changes.

Stored mail is the source for package subscriptions. Handlers use ordinary
package storage and capability approvals. They receive metadata and load content
or attachments only as needed.

## Spam controls

Inbound mail is classified at receive time. Each stored message carries
`classification` and an optional human-readable `classification_reason`.
Receive-time classification is always `accepted` or `quarantined`; `spam` is
only ever set by a person or an admin (see
[Spam and archive](#spam-and-archive)). Decision order:

1. **Authentication-Results verdict** - On the Email Worker `message.headers`,
   Kody checks the first stamp in `Authentication-Results`, then the first in
   `ARC-Authentication-Results` if the former is absent or untrusted. A stamp
   must have a `cloudflare.net` authserv-id or a subdomain; Kody
   [ignores stamps after the first comma in either header](../../packages/worker/src/email/auth-verdict.node.test.ts).
   DMARC `fail`, or both SPF and DKIM `fail`/`softfail` with no recognized DMARC
   result (`none` or `unknown`), marks the message suspect and stores it as
   quarantined with reason `Failed sender authentication.` If neither header
   supplies a trusted stamp, the auth verdict is not suspect; the other
   classification rules still apply.
2. **Per-org sender rules** - at classification time, rules match the RFC5322
   From address (exact address or domain, including subdomains; address beats
   domain). Early SMTP `block` still uses the envelope sender. Effects:
   - `block` rejects at SMTP before any receive quota is charged (envelope
     match), and quarantines at classification when From matches.
   - `quarantine` stores the message as quarantined.
   - `allow` stores the message as accepted and overrides auto-quarantine for
     failed sender authentication.
3. **Default** - when no sender rule decides the outcome, suspect mail is
   quarantined and everything else is accepted. Owners release quarantined mail
   with `emailMessageClassify` (`classification: "accepted"`) or Not spam in the
   inbox UI.

Each org may store at most 200 sender rules. Manage them with
`emailSenderRuleList`, `emailSenderRuleSet` (kind / value / effect / note), and
`emailSenderRuleDelete`. Reclassify a stored inbound message with
`emailMessageClassify`, or filter `emailMessageList` by `view`.

On `/@<slug>/-/email`, quarantined and spam messages show a badge (with the
reason as tooltip/secondary text), the list filters by view, and inbound
messages offer Mark as spam / Not spam actions that call the same
reclassification path.

Subscription dispatch uses the receive-time classification exactly once:
accepted mail fires `email.message.received`; quarantined mail fires
`email.message.quarantined` instead. Later reclassification never retroactively
dispatches either topic.

### Spam and archive

Spam and archive are non-destructive triage. Neither deletes mail, attachments,
or delivery history, and neither frees a `stored_email_messages` slot (delete
does).

- **Mark as spam** sets `classification: "spam"` with reason `Marked as spam.`
- **Not spam** sets `classification: "accepted"` and clears the reason. It also
  releases quarantined mail.
- **Archive / Unarchive** sets or clears `archived_at`. Archive is independent
  of classification, so unarchiving spam keeps it spam.

List views partition every message into `inbox`, `archived`, and `spam`:

| `view`        | Shows                                          |
| ------------- | ---------------------------------------------- |
| `inbox`       | Not spam and not archived (default).           |
| `accepted`    | Accepted, not archived.                        |
| `quarantined` | Quarantined, not archived. Visible in `inbox`. |
| `spam`        | Spam, archived or not.                         |
| `archived`    | Archived, not spam.                            |
| `all`         | Everything.                                    |

Reply blocking treats spam like quarantined (`quarantined_inbound_reply`).
Marking spam never adds a sender rule. After Mark as spam, the web inbox offers
a one-click **Block sender**, which creates an `address` / `block` sender rule
for the stored From address only when you click it.

```ts
// Mark spam, then archive separately (or pass both at once).
await emailMessageClassify({ message_id, classification: 'spam' })
await emailMessageClassify({ message_id, archived: true })
// Not spam / restore.
await emailMessageClassify({ message_id, classification: 'accepted' })
// See what the default inbox hides.
await emailMessageList({ view: 'spam' })
```

Each triage change is audit logged (`emailMessageClassify`, category `account`).

## Who an inbound email runs as

Enable a package for a sender from a message at `/@<slug>/-/email` using Owner
or `email:read` access. The approval page prefills `sender_kind` and
`sender_value`. `enablementEnable` can only resume an unchanged, approved email
sender rule. Accepted and quarantined subscriptions each need their own rule.

From must authenticate with DMARC pass or aligned SPF, not DKIM alone:

| Sender                                                                      | Which enabled rules match                                            |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Verified authenticated current org member                                   | `member` with their ID, on packages they can run (`package:execute`) |
| Authenticated non-member, including a former member or outside collaborator | Exact address, domain, or `any_authenticated`                        |
| Unauthenticated, spoofed, or unverified/suspended member                    | None, even if a classification allow rule stored the mail            |

Unmatched mail stays in the inbox. A missing verdict may still permit storage;
check `inbound-email-sender-unverified` logs. A personal org can keep an
`any_authenticated` catch-all or narrow it on **Triggers** or from a stored
message. Rules are independent. Team orgs start with no email enablements; a
ruleless row matches nothing.

Runs use the enabler's live identity, credentials, and access, without fallback.
Usage bills the inbox org. See [Triggers](../guides/triggers.md).

## `email.message.received` package subscription

Accepted stored inbound email dispatches the package subscription topic
`email.message.received` after the message and attachment metadata are stored.
Quarantined mail uses `email.message.quarantined` instead (same payload shape,
different event name). Packages subscribe in `package.json#kody.subscriptions`:

```json
{
	"kody": {
		"subscriptions": {
			"email.message.received": {
				"handler": "./src/on-email-message-received.ts",
				"description": "Process stored inbound mail."
			}
		}
	}
}
```

Handlers receive a metadata-first payload:

```ts
type EmailMessageReceivedEvent = {
	event: 'email.message.received'
	message: {
		id: string
		inbox_id: string | null
		from_address: string | null
		envelope_from: string | null
		to_addresses: Array<string>
		cc_addresses: Array<string>
		reply_to_addresses: Array<string>
		subject: string | null
		message_id_header: string | null
		in_reply_to_header: string | null
		references: Array<string>
		processing_status: 'stored' | 'sent' | 'failed'
		received_at: string | null
		created_at: string
	}
	attachments: Array<{
		id: string
		filename: string | null
		content_type: string | null
		content_id: string | null
		disposition: string | null
		size: number
		storage_kind: string
		storage_key: string | null
		created_at: string
	}>
}
```

The event does not include parsed bodies or attachment bytes. Fetch those only
when the handler needs them with `emailMessageGet`, `emailAttachmentGet`, or the
package runtime `email` helper. Use `packageSubscriptionsList` with
`topic: "email.message.received"` or `topic: "email.message.quarantined"` to
discover which saved packages subscribe for the signed-in user.

## `email.message.quarantined` package subscription

Quarantined stored inbound email dispatches `email.message.quarantined` instead
of `email.message.received`. The payload shape matches
`EmailMessageReceivedEvent` with `event: 'email.message.quarantined'`. Packages
that should react to spam or suspect mail subscribe to this topic; packages that
only want trusted inbound mail stay on `email.message.received`. `email.reply`
and `emailReply` refuse a quarantined message (`quarantined_inbound_reply`)
until it is released with `emailMessageClassify` (`classification: "accepted"`)
or Not spam on `/@<slug>/-/email`.

## `email.message.delivery.updated` package subscription

Cloudflare Email Sending lifecycle events dispatch
`email.message.delivery.updated` after Kody correlates the provider message id,
stores the event idempotently, and updates the outbound message's latest
delivery status. Email Routing events are not part of this topic.

The metadata-first payload contains the owned Kody message and the provider
delivery event:

```ts
type EmailMessageDeliveryUpdatedEvent = {
	event: 'email.message.delivery.updated'
	message: {
		id: string
		inbox_id: string | null
		thread_id: string | null
		from_address: string | null
		to_addresses: Array<string>
		subject: string | null
		processing_status: 'stored' | 'sent' | 'failed'
		provider_message_id: string | null
		delivery_status:
			| 'delivered'
			| 'deferred'
			| 'bounced'
			| 'failed'
			| 'rejected'
			| 'complained'
			| null
		delivery_status_at: string | null
		sent_at: string | null
		created_at: string
	}
	delivery: {
		event_id: string
		status: NonNullable<
			EmailMessageDeliveryUpdatedEvent['message']['delivery_status']
		>
		terminal: boolean
		sender: string
		recipient: string
		delivery: Record<string, unknown>
		bounce: Record<string, unknown> | null
		failure: Record<string, unknown> | null
		rejection: Record<string, unknown> | null
		complaint: Record<string, unknown> | null
		occurred_at: string
	}
}
```

`deferred` means Cloudflare still has delivery retries pending; handlers should
not independently resend the message. Cloudflare automatically suppresses hard
bounces and spam complaints. Out-of-order events remain in delivery history but
do not dispatch after a newer delivery state has already been stored.

## `email.system-message.received` package subscription (admins)

See
[Admin events](../guides/admin-events.md#email.system-message.received-admins)
for delivery and payload. `adminSystemEmailGet` or `admin_url` reads content;
the user `email` runtime helper is not the system inbox.

Use `adminSystemEmailSenderRuleList` / `Set` / `Delete` for system rules.
`adminSystemEmailList` and `/admin/system-email` share the
[triage views](#spam-and-archive); `adminSystemEmailClassify` edits
classification or archive. `adminSystemEmailDelete` removes attachments, charged
delivery rows, blobs, and empty threads. It tombstones the fingerprint for 48h
so provider retries cannot recreate it.

## `email.system-message.sent` package subscription (admins)

Use the
[admin sent-event topic](../guides/admin-events.md#email.system-message.sent-admins)
to archive full outbound content; it is best-effort. Each send records a
`system_email_sends` row per recipient. `adminSystemEmailSendList` reports
provider IDs and matched lifecycle events. Review blocked recipients with
`adminEmailSuppressionList` and `adminEmailSuppressionClear`; see
[suppression levels](../contributing/architecture/authentication.md).

Custom headers must meet
[Cloudflare's header rules](https://developers.cloudflare.com/email-service/reference/headers/).
Reserved or invalid headers fail before quota. Cloudflare HTTP 400 codes
`10001`, `10200`, `10201`, and `10202` are caller errors and refund the counter.
401/403/429/5xx are server failures. Synthetic dispatch can still test a named
handler.

## Local inbound testing

Run the worker locally with `APP_BASE_URL` set, sign up a user, then post raw
MIME to Wrangler's email test endpoint addressed to
`{username}@inbox.<APP_BASE_URL hostname>` (or `{username}@<USER_EMAIL_DOMAIN>`
when the override is set). The local worker defaults to port `3742` unless you
set `PORT`:

```sh
curl --request POST \
  'http://localhost:3742/cdn-cgi/handler/email?from=sender@example.com&to=username@inbox.example.com' \
  --data-raw 'From: Sender <sender@example.com>
To: Username <username@inbox.example.com>
Subject: Hello
Message-ID: <hello@example.com>

Hello from local email routing.'
```

Then inspect the message with `emailMessageList`, `emailMessageSearch`, and
`emailMessageGet`.
