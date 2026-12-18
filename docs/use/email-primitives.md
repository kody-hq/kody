# Email primitives

Use email capabilities to read an org inbox, notify yourself, or reply to stored
messages. For automation,
[enable a subscription for a sender](#who-an-inbound-email-runs-as). For
operators, see [Admin events](../guides/admin-events.md).

The platform mail domain is `USER_EMAIL_DOMAIN` or `inbox.` plus the
`APP_BASE_URL` hostname.

## Addressing model

Inbound `{handle}@<platform domain>` routes to the owning org. Personal inboxes
provision at signup, others on first delivery. `{handle}+{tag}` routes by base,
even for system-like tags; `to_addresses` preserves the tag. Reserved and
unknown handles fail.

Apex mail is system-only: `kody@<apex>` replies to `support@<apex>` by default;
`team@<apex>` can send system mail, and inbound mail still routes to the support
inbox. See `systemEmailLocals` for other system locals. Outbound uses the acting
person's verified, provisioned address even in team orgs; `from` may be that
address or a plus alias
([validator](../../packages/worker/src/mcp/capabilities/email/email-reply.ts)).
Replies use the addressed owned alias or base address; legacy domains map to
canonical. Plus From defaults Reply-To to that alias unless `emailSend.reply_to`
overrides it. Replies preserve `In-Reply-To` and deduplicated `References`.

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

### Send refusals in package code

When a `kody.*` caller error crosses into a runtime, it keeps its message,
`name`, and any `code`. Narrow a caught value to `Error` and check its code
instead of matching message text.

For `kody.emailSend`, these codes mean the request was refused before calling
the mail provider:

- `email_recipient_invalid` or `email_destination_unverified`: correct the
  address or verify the destination before retrying.
- `email_sender_not_owned`, `email_sender_account_required`,
  `email_sender_username_required`, or `email_sender_reserved`: correct the
  sender or account.
- `email_verification_required`, `email_account_suspended`,
  `email_outbound_paused`, or `email_outbound_delivery_paused`: resolve the
  account or mailbox restriction first.
- `invalid_request`, `email_subject_required`, `email_body_required`, or an
  `email_attachment_*` refusal: correct the request before retrying.

An uncoded error does not establish that no email was sent. In particular, the
mail provider may have accepted the message even if recording the delivery state
failed.

### Destination management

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
inbox retention. `adminSystemEmailSend` is audited and does not use a user
mailbox or entitlement. To reply to a stored system inbox message, call
`adminSystemEmailSend({ reply_to_message_id, from_local: 'team', text })`. Omit
`to` and `subject`: the reply uses the original Reply-To or From and preserves
the thread in both email headers and the system inbox. If you omit `from_local`,
the reply uses the address that received the original when that address can send
operator mail, otherwise `kody@`.

`adminMarketingEmailSend` sends from `news@` to one recipient using a separate
counter; the newsletter preference is opt-in, with admin-only list, send, and
consent changes.

Stored mail is the source for package subscriptions. Handlers use ordinary
package storage and capability approvals. They receive metadata and load content
or attachments only as needed.

## Spam controls

Classification starts `accepted` or `quarantined`, never `spam`. See
[trusted authentication rules](../../packages/worker/src/email/auth-verdict.node.test.ts);
suspect mail defaults to quarantine with `Failed sender authentication.`

Each org can store up to 200 rules via `emailSenderRuleList` / `Set` / `Delete`.
Match the display From by address or domain (subdomains included; address wins).
`block` rejects the envelope sender at SMTP before quota and quarantines a
matching From. `quarantine` stores separately; `allow` overrides auth
quarantine. Use `emailMessageClassify` or **Not spam** to release mail and
`emailMessageList` / inbox views to filter it.

The receive-time outcome dispatches exactly one of `email.message.received` or
`email.message.quarantined`. Reclassification never dispatches either topic.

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

From `/@<slug>/-/email`, an Owner or `email:read` holder approves `sender_kind`
and `sender_value` per accepted/quarantined subscription. `enablementEnable` can
only resume an unchanged approved rule.

From needs DMARC pass or aligned SPF (not DKIM alone). Verified org members
match their `member` rule on packages they can execute; authenticated
non-members match address/domain/`any_authenticated`. Spoofed, unauthenticated,
unverified or suspended senders match nothing, even when stored. Check
`inbound-email-sender-unverified` for a missing verdict.

Personal orgs can keep or narrow an `any_authenticated` catch-all in
**Triggers**. Team orgs start without enablements; a ruleless row matches
nothing. The enabler's live identity and credentials apply, no fallback. The
inbox org pays.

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

See the
[inbound payload producer](../../packages/worker/src/email/package-subscriptions.ts)
(`buildEmailReceiptSubscriptionEnvelope`) for message and attachment metadata
fields.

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

See the
[delivery payload producer](../../packages/worker/src/email/package-subscriptions.ts)
(`dispatchEmailDeliverySubscriptionEvents`) for the `message` and `delivery`
fields.

`deferred` means Cloudflare still has delivery retries pending; handlers should
not independently resend the message. Cloudflare automatically suppresses hard
bounces and spam complaints. Out-of-order events remain in delivery history but
do not dispatch after a newer delivery state has already been stored.

## `email.system-message.received` package subscription (admins)

See [Admin events](../guides/admin-events.md#emailsystem-messagereceived-admins)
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
[admin sent-event topic](../guides/admin-events.md#emailsystem-messagesent-admins)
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
