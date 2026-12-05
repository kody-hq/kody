# Inbound webhooks

Kody inbound webhooks are **package-centered**: you declare them in
`package.json#kody.webhooks`, mint an opaque handle with `webhookUrlMint`, then
register the credential with `webhookUrlApply` (generic HTTPS, including the
GitHub Hooks API) or copy the URL yourself from the package's
[settings page](#manage-webhook-urls-in-package-settings). MCP and execute never
return the credential URL or `url_secret`. Each delivery invokes the bound
package export as its enabler.

Minting does not turn a webhook on. Mint and rotate return `approval_url` while
the endpoint has no enablement that is on or paused; a person opens it and
clicks Approve, which turns the webhook on for them and maps the credentials it
uses in the same step. Before the first approval, deliveries answer **409**
`enablement_not_on` with that link; a paused enablement also answers **409**
with its approval link. An endpoint with only `off` enablements answers **404**
before rate limiting. An existing enablement is left alone; remint or rotate
never changes who the webhook runs as.

This is the HTTP sibling of [email primitives](./email-primitives.md). Webhooks
are the external HTTP knock: vendor providers (Sentry, GitHub, Stripe) and
first-party trusted clients (gateway proxies, CLIs) both POST to a minted URL.

There is no `*` / multi-export URL. One declared webhook name binds one export.

Treat every minted URL as a **credential**. Mint and rotate return an opaque
`handle` (and `url_host`), never the URL or `url_secret`. Register the URL with
`webhookUrlApply` so the credential stays inside Kody, or open the package's
[settings page](#manage-webhook-urls-in-package-settings) and copy it yourself
for providers without an apply adapter. MCP and execute never return the URL;
the owner does that from package settings.

## Declare a webhook in the package manifest

```json
{
	"name": "@you/sentry-bridge",
	"exports": {
		"./handle-sentry-webhook": "./src/handle-sentry-webhook.ts"
	},
	"kody": {
		"id": "sentry-bridge",
		"description": "Forward Sentry webhooks into automations",
		"webhooks": [
			{
				"name": "sentry",
				"export": "./handle-sentry-webhook",
				"responseMode": "ack",
				"verification": {
					"type": "hmac-sha256",
					"header": "sentry-hook-signature",
					"secretName": "sentryWebhookSecret",
					"encoding": "hex"
				}
			}
		]
	}
}
```

Rules:

- `name` is a slug unique within the package.
- `export` must reference a declared `package.json#exports` entry (validated at
  save/publish). One webhook name ↔ one export. There is no wildcard export.
- `responseMode` is `ack` (default) or `sync`.
- `inputMode` is `request` (default) or `params`. Vendor handlers stay on
  `request`. First-party trusted clients that send invoke-shaped JSON use
  `params` (see [Trusted clients](#trusted-clients)).
- `rateLimitPerMinute` is optional. Default **60**. Maximum **600** (gateway
  fan-in). A leaked URL is still bounded; there is no unlimited setting.
- `verification.type` is `hmac-sha256`, `hmac-sha1`, `oidc-jwt` for senders that
  sign each delivery with an OIDC bearer JWT (see
  [OIDC JWT senders](#oidc-jwt-senders-oidc-jwt)), or `url-secret` for senders
  that cannot sign (see
  [Senders that cannot sign](#senders-that-cannot-sign-url-secret)). The
  `secretName`, `encoding`, `prefix`, `signedPayload`, and `profile` fields
  apply to the HMAC types only.
- `verification.secretName` is **optional**. Omit it for GitHub-style hooks
  where Kody mints package-owned HMAC onto the webhook URL record at
  `webhookUrlMint` (not listed in account secrets, no host Allow). Set it only
  for **provider-issued** signing secrets that must live in the secret store
  (for example Sentry or Stripe). Use a `kody.credentials` need key with
  `kind: "secret"`, then select the signing Key when approving the webhook or
  set the package's org default. Kody can infer the need for an older manifest.
  The endpoint's mapping takes precedence over the org default; an explicit
  **None** or unusable mapping rejects verification. During the migration, only
  an absent mapping can use the temporary name lookup, which will be removed.
  With a usable mapping, verification tries the mapped Key, the previous Key
  during rotation grace, then any stored HMAC copy on the endpoint. Never put an
  inline secret value in the manifest.
- `verification.signedPayload` is `'body'` (default), `'timestamp.body'`, or
  `'url.form-sorted'`. Use `'timestamp.body'` when the provider HMAC covers
  `` `${timestamp}.${rawBody}` ``, or `'url.form-sorted'` for a signature over
  [the delivery URL and sorted form fields](#url-and-sorted-form-fields).
- `challenge` is optional. When set, the platform answers the provider's
  ownership quiz on the **same minted URL** (GET CRC / hub challenge, or Slack
  `url_verification` POST) without invoking your export. See
  [Subscription challenges](#subscription-challenges).
- `replay` is optional. Without it, body-only HMAC is **replayable**: anyone who
  observes one legitimate signed delivery can POST it again. Opt in per webhook
  with a timestamp window and/or a unique delivery id. Trusted clients send
  `Idempotency-Key` instead of `replay.deliveryIdHeader`.

Declaring a webhook does **not** open ingress by itself.

## Mint a handle

Use the MCP `webhooks` domain:

1. Save/publish the package with `kody.webhooks`.
2. For provider-issued HMAC only, store the secret as a Key, then map it to the
   need named in `verification.secretName`. GitHub-style hooks that use
   `{ {webhookSecret} }` on apply should **omit** `verification.secretName` —
   Kody mints package-owned signing material when you mint the URL.
3. Call `webhookUrlMint` with the scoped package name (or `package_id` when the
   name is not known) and `webhookName`.
4. Call `webhookUrlApply` with the returned `handle` and a `type: "http"`
   destination. Kody POSTs/PUTs the minted URL into any HTTPS registration
   endpoint via `{ {webhookUrl} }` substitution (for example GitHub's
   `POST /repos/{owner}/{repo}/hooks`). The owner can copy the URL from the
   package's [settings page](#manage-webhook-urls-in-package-settings)
   (`/@<username>/<packageKodyId>/settings#webhooks`) when that is simpler.

Other capabilities: `webhookList` (declarations — including `verification`,
`replay`, and `challenge` — joined with minted handle / approval state),
`webhookUrlRotate`, `webhookDeliveryList` (metadata only; bodies are never
stored), and `webhookSyntheticDispatch` (interactive-MCP smoke test for a minted
webhook — see [Synthetic smoke test](#synthetic-smoke-test)). The same delivery
history also appears under [Activity](./activity.md) (`/@<slug>/-/activity` and
the `runs` capabilities). List, mint, rotate, apply, and synthetic dispatch
never return the credential URL.

### Remove an orphaned webhook URL

A minted URL whose webhook is absent from the serving manifest is orphaned. The
[webhook handler](../../packages/worker/src/webhooks/http.ts) rejects delivery
to it. `webhookList` returns orphaned URLs in `orphaned_endpoints`, and the
package's settings page lists them under Webhooks as "No longer declared" with a
Remove URL button. Remove one with `webhookEndpointDelete` (`packageId` or
`kodyId`, plus `endpointId`), or
`DELETE /v1/webhooks/endpoints/{endpointId}?kodyId=<packageKodyId>` on the Open
API (`packageId` works in place of `kodyId`). The URL stops resolving, any
enablement for it is turned off, and the removal is written to the audit log.
[Removal rejects URLs for declared webhooks](../../packages/worker/src/webhooks/service.node.test.ts);
turn those off from Triggers or rotate them. Publishing a version that restores
a missing declaration lets you reuse its saved URL if you have not removed it.

## Manage webhook URLs in package settings

Webhooks belong to the package that declares them, so the signed-in owner
manages their URLs on that package's settings page:
`/@<username>/<packageKodyId>/settings`, **Webhooks** section (for example
`/@kentcdodds/raycast/settings#webhooks`). The section lists every webhook the
package declares, joined with its minted state, one card per webhook:

- **Mint URL** issues the first credential for a declared webhook and shows the
  URL once so you can paste it into the provider.
- **Reveal URL** shows a minted URL again, with a copy button. Each reveal is
  written to the account audit log.
- **Rotate URL** replaces the secret. The previous URL stays active for **24
  hours**, or until the first accepted delivery arrives on the new URL. Rerun
  `webhookUrlApply` (same handle) or paste the new URL into the provider. The
  card shows “Previous URL active until …” during that overlap.
- **Turn off** is available from the package's Triggers tab. The URL remains
  minted but answers 404. Its enabler can turn it back on with
  `enablementEnable` (for example from a package app's toggle): no new approval
  is needed while its URL, credential picks, apply destination, and the
  package's capabilities and credential needs match what was approved. When a
  webhook name has multiple live URLs, pass `endpointId` to pick which URL to
  turn on (omitting it fails instead of guessing). Otherwise Approve the same
  URL again; the refusal says what changed. The HMAC secret stays the same.

Rotate changes the URL secret, not whether the webhook is on. A webhook with no
enablement or a paused enablement answers 409 `enablement_not_on` with its
approval link; one with only off enablements answers 404 before rate limiting.

The URL is the human path. Agents get the handle and `url_host` through MCP and
either apply the handle (`type: "http"`) or ask the owner to copy the URL from
package settings. Mints that predate encrypted secret storage cannot be shown;
the card offers Rotate for those.

`/@<slug>/-/webhooks` (account rail → Webhooks) is a read-only index of every
webhook across your packages. Each row links to the owning package's Webhooks
section; nothing is minted or revealed from the index.

### Apply a handle to a destination

To register a callback with a vendor HTTPS API:

1. Call `webhookUrlMint` and keep the returned handle.
2. Call `webhookUrlApply` with that handle and a `type: "http"` destination. Use
   the vendor's registration method, HTTPS URL, and body field (for example,
   `callback_url`). Put `{ {webhookUrl} }` in that field instead of revealing
   the URL. Placeholder examples in this guide are spaced; remove the spaces
   between the braces in the actual request.
3. If the response includes `approval_url`, have the owner review the exact
   destination request and select **Allow**, then retry the same call.

`webhookUrlApply` resolves the handle inside Kody and registers the URL through
an outbound HTTPS request (`type: "http"`). The model never sees the secret:
Kody injects the minted URL server-side via `{ {webhookUrl} }` and returns only
`{ ok, url_host, http_status, remote_id, error }`. Remote bodies that echo the
hook URL are redacted.

Owner rationale: the signed-in owner can already reveal and paste the URL from
package settings. Opaque apply exists so agents can register that same
credential without pulling plaintext into model context — including at
caller-chosen HTTPS endpoints. Settings reveal/paste is owner consent. Silent
model-chosen apply to an arbitrary URL is not: prompt injection could POST the
long-lived credential to an attacker endpoint. Generic `http` therefore requires
an interactive hard confirm that surfaces the exact destination before the
outbound request runs.

Generic HTTPS (`type: "http"`) — Kody sends the request and substitutes
`{ {webhookUrl} }` (and optional `{ {webhookSecret} }`) into `url`, header
values, and/or `body` (form bodies are decoded/re-encoded). `{ {webhookUrl} }`
is required. `{ {webhookSecret} }` injects **package-owned HMAC signing
material** stored on the minted webhook URL record (not a user secrets-list
entry, and not host-gated). When a package declares `verification.secretName`,
reminting (or rotating) the URL copies the resolved Key's value onto the
endpoint if it holds no signing secret yet — apply never does a live lookup of
the verification need for `{ {webhookSecret} }` (so changing the mapping after
destination Allow cannot swap credentials). Destination `secretName` /
`integration` Bearer auth requires host approval / integration allowlists.
Destination URLs must be `https://`. Redirects are not followed. Auth is
optional via `secretName` or `integration` (Bearer), or a caller-supplied
`Authorization` header — not both. Destination `secretName` / `integration`
authorize the outbound request; they are not the webhook HMAC signing secret.
Owner destination approvals pin that auth to the **stable credential id** the
name resolves to (same idea as credential grants), plus the destination shape
(method, URL/host, headers, body). Rotating the credential's value keeps the
approval; deleting and recreating the same name requires a fresh Allow.

That path is **interactive MCP only** and reuses the same **account owner
approval flow** as secret host approval (`/@<org-slug>/-/connect/secrets`),
secret package grants, and locked-package publish approval: the capability
returns an `approval_url` to `/connect/webhook-apply` with the exact method,
URL, `{ {webhookUrl} }` / `{ {webhookSecret} }` injection sites, headers, body
template, and auth mode (including the credential id when `secretName` /
`integration` is set). A team org's link names the org (`?org=<slug>`); the
page, Allow, and Reject re-check that the signed-in person is a member with
Write on the webhook's package, so the query alone grants nothing. The signed-in
owner Allows on the website (writing a durable destination grant); the agent
then retries and the outbound request runs. Package runtimes cannot use `http`
apply. Agents never grant access and never see the webhook credential.

```ts
await kody.webhooks.webhookUrlApply({
	handle,
	destination: {
		type: 'http',
		url: 'https://hooks.example/register',
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: '{"webhookUrl":"{ {webhookUrl} }"}',
		secretName: 'hooksRegistrationToken',
	},
})
// If approval is required, send the owner approval_url (/connect/webhook-apply),
// wait for Allow, then retry the same call.
```

GitHub repository hooks use the same `http` path against the Hooks API
(`POST https://api.github.com/repos/{owner}/{repo}/hooks`). Put
`{ {webhookUrl} }` in `config.url`, include `User-Agent: kody` (GitHub requires
a User-Agent), send the GitHub Accept / API-Version headers, and authorize with
`integration: 'github'` (or a host-approved token via `secretName`). Declare
HMAC `verification` **without** `secretName` so mint stores package-owned
signing material, and put `{ {webhookSecret} }` in `config.secret`:

```ts
await kody.webhooks.webhookUrlApply({
	handle,
	destination: {
		type: 'http',
		url: 'https://api.github.com/repos/acme/api/hooks',
		method: 'POST',
		headers: {
			Accept: 'application/vnd.github+json',
			'Content-Type': 'application/json',
			'User-Agent': 'kody',
			'X-GitHub-Api-Version': '2022-11-28',
		},
		body: JSON.stringify({
			name: 'web',
			active: true,
			events: ['push', 'pull_request'],
			config: {
				url: '{ {webhookUrl} }',
				content_type: 'json',
				insecure_ssl: '0',
				secret: '{ {webhookSecret} }',
			},
		}),
		integration: 'github',
	},
})
```

`{ {webhookSecret} }` injects package-owned HMAC from the webhook URL record (or
a value copied from `verification.secretName` at mint/rotate). If the
placeholder is present but verification is undeclared, or package-owned HMAC is
missing, apply fails with a clear error. Omit `{ {webhookSecret} }` when the
webhook has no HMAC verification. For hooks where the recipient accepts a
Kody-generated signing Key, omit `verification.secretName` when declaring the
webhook.

Prefer `http` for Workers and any provider API that accepts a callback URL
field. Providers that need an ownership quiz (X Activity CRC, WebSub / YouTube,
Meta, Slack URL verification) use a declared
[`challenge`](#subscription-challenges) on the webhook — you do not need a shim
Worker for those. Do not invent per-vendor apply adapters when a single HTTPS
registration request is enough. The owner can also reveal and paste the URL from
package settings.

## Ingress URL

`GET|POST https://<origin>/@<username>/webhooks/<packageKodyId>/<webhookName>/<urlSecret>`

- Unknown / unminted / renamed-away / wrong secret → **404** (no distinction).
- An endpoint with only `off` enablements → **404** before rate limiting; no
  delivery row is recorded.
- `GET` is allowed only when the webhook declares a GET-capable
  [`challenge`](#subscription-challenges); otherwise **405**.
- Payload > **1 MB** → **413**.
- No enablement or a paused enablement → **409**
  `{ "ok": false, "error": { "code": "enablement_not_on", "message", "details": { "approvalUrl" } } }`.
  The message says which, and includes the approval link.
- Rate limit per minted webhook → **429**. Default **60**/min; override with
  `rateLimitPerMinute` up to **600**.
- `ack`: **202** `{ "ok": true }` after Kody records the delivery and durably
  queues it; the export runs in the background. See
  [Ack delivery lifecycle](#ack-delivery-lifecycle) for states, latency, and
  retries. Bodies use the same **1 MB** cap as sync; oversized queue messages
  spill to ephemeral storage until the consumer runs. A temporary queue failure
  returns **503** so the provider can retry without Kody claiming acceptance.
  Activity duration for ack deliveries measures queue consumer + export time
  (ingress receive time is kept as metadata). Failed deliveries keep diagnostic
  logs, including when the export never reached user code.
- `sync`: waits for the export JSON result (**502** on failure). The failure
  body is `{ "ok": false, "error": { "code", "message" }, "runId" }` and never
  carries package internals. `runId` names the delivery's Activity run, where
  the owner sees the full error; it is omitted when the run could not be
  recorded. `code` is `invocation_failed` unless the fetch gateway refused the
  package's request because a credential placeholder was bound for a host the
  credential does not allow, went over plain HTTP, sat in the URL host or user
  info, or sat in a request part (header, query, path, or body) outside the
  credential's fill placement: then it is `credential_placement_refused`. When
  the refusal concerns one named slot, `error.slot` carries that slot name
  (never a value); a Basic Auth pair or a vault reference omits it. A fill
  placement refusal also sets `error.part` to the refused part. Ack deliveries
  record the same code in Activity.

### Ack delivery lifecycle

Every ack delivery Kody answers with **202** already has a row in
`webhookDeliveryList` and Activity, with the same id across every retry. Its
`state` moves through:

| `state`     | `outcome`   | Meaning                                                                                                                                           |
| ----------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `accepted`  | `pending`   | Recorded at ingress before the 202, then waiting on the shared dispatch queue.                                                                    |
| `queued`    | `pending`   | Waiting to retry after an attempt failed before your export finished (`error` holds that attempt's reason), or waiting for the per-account limit. |
| `started`   | `pending`   | A consumer attempt is running: payload hydration, package load, then your export. `attempts` counts them.                                         |
| `succeeded` | `delivered` | The export returned.                                                                                                                              |
| `failed`    | `failed`    | The export failed, a step before it failed for good, retries ran out, or the attempt was killed. Has `error`.                                     |
| `rejected`  | `rejected`  | Refused at ingress (signature, enablement, size, replay). Never queued.                                                                           |

Latency: a delivery usually starts within seconds, but ack work shares one queue
across all accounts, so under load `accepted` can last several minutes. Treat
ack mode as at-least-once and eventually-run, not real-time; use `sync` when the
caller must see the result.

Per-account limit: one account runs at most 4 ack deliveries at a time. More
than that wait in `queued` (no `error`) and start as earlier ones finish, with a
wait that grows from a few seconds up to 5 minutes between checks. Waiting this
way does not use up retries. A burst from one account does not delay other
accounts' deliveries.

Retries: failures before your export runs (payload storage, artifact or package
load, a crashed attempt) put the delivery back in `queued` and retry about every
30 seconds, up to 10 times, then mark it `failed` with
`invocation_retry_exhausted`. An attempt killed by the platform (memory or time
limit) is retried the same way. A delivery that stays `accepted`, `queued`, or
`started` past its hold (about an hour queued, about 10 minutes started) turns
`failed` with an interrupted error; if a late attempt finishes, its real outcome
replaces that.

Dedupe: with `replay.deliveryIdHeader` (for GitHub, `X-GitHub-Delivery`), the
export runs at most once per provider delivery id. Every POST still gets its own
row; a repeat of an id that already ran finishes `succeeded` with the original
result instead of running again, and a repeat that arrives while the first is
still running waits in `queued` until it can replay. Queue retries reuse the
same key too. GitHub's "Redeliver" reuses the original delivery id, so it is
deduped; send a fresh event if you need a second run. Without a delivery id
header, every POST runs the export.

Background delivery retries keep the same idempotency key, so a transient
platform persistence failure does not duplicate a completed export. Ack (queued)
deliveries run the export with a 5-minute budget on every plan. `sync`
deliveries keep the interactive ~90-second budget, and the HTTP response stops
waiting after 30 seconds. Exports that exceed their budget receive an explicit
timeout failure and should split or checkpoint their work, or hand long work to
a [workflow](./workflows.md).

## Subscription challenges

Some providers prove URL ownership with a fixed quiz before they send events:
HMAC a challenge token, echo a hub challenge, or return a JSON challenge field.
Kody answers those on the minted webhook URL **in the platform** — the bound
export never runs for the quiz, and challenge handling does not mutate account
state, call MCP, or fetch outbound.

Declare one `challenge` object next to (or instead of, when the provider has no
POST HMAC) `verification`. Use the generic `subscription-challenge` type with
knobs, or copy a documented preset below.

### Generic `subscription-challenge`

| Knob        | Role                                                                                                                                                                                     |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `method`    | `GET` or `POST`                                                                                                                                                                          |
| `challenge` | Where the token arrives: `{ in: "query" \| "json", key }`                                                                                                                                |
| `when`      | Optional filters (`query` / `json`). GET mismatch → **400**; POST mismatch → not a quiz (delivery continues). **Required for POST** (`when.json`) so ordinary event bodies fall through. |
| `prove`     | `none`, `verify-token` (query secret match), `hmac` (CRC of token), or `request-hmac` (sign the request)                                                                                 |
| `respond`   | `text` echo, `json` echo under `key`, or `json-hmac` (CRC response)                                                                                                                      |

`prove.*.secretName` names a credential need, just like
`verification.secretName`. Select a Key for that need in Approve. Both fields
may use the same need if the sender uses the same Key — neither field accepts an
inline value. Later provider POSTs still go through normal URL-secret + optional
HMAC verification; only verified deliveries reach the export.

Platform schema stays vendor-agnostic
([0054](../contributing/decisions/0054-no-vendor-specific-platform-logic.md)):
configure providers with knobs or documented presets, not new `foo-hub` type
ids.

### Presets (copy into `challenge`)

**Hub echo as `text/plain` (Meta / Facebook / WhatsApp-style):**

```json
{
	"type": "subscription-challenge",
	"method": "GET",
	"challenge": { "in": "query", "key": "hub.challenge" },
	"when": { "query": { "hub.mode": "subscribe" } },
	"prove": {
		"kind": "verify-token",
		"in": "query",
		"key": "hub.verify_token",
		"secretName": "metaVerifyToken"
	},
	"respond": { "as": "text" }
}
```

**Hub echo as JSON `{ "hub.challenge" }` (Strava-style):**

```json
{
	"type": "subscription-challenge",
	"method": "GET",
	"challenge": { "in": "query", "key": "hub.challenge" },
	"when": { "query": { "hub.mode": "subscribe" } },
	"prove": {
		"kind": "verify-token",
		"in": "query",
		"key": "hub.verify_token",
		"secretName": "stravaVerifyToken"
	},
	"respond": { "as": "json", "key": "hub.challenge" }
}
```

Store the same `verify_token` value you pass when creating the Strava push
subscription. Mint the webhook, register the revealed URL as `callback_url`, and
pass that secret as `verify_token` on create.

**WebSub / YouTube hub (optional verify token; allows unsubscribe):**

```json
{
	"type": "subscription-challenge",
	"method": "GET",
	"challenge": { "in": "query", "key": "hub.challenge" },
	"when": { "query": { "hub.mode": ["subscribe", "unsubscribe"] } },
	"respond": { "as": "text" }
}
```

Add a `prove.verify-token` block with `secretName` when the hub sends
`hub.verify_token`.

**CRC of query token → JSON HMAC field (X Account Activity-style):**

```json
{
	"type": "subscription-challenge",
	"method": "GET",
	"challenge": { "in": "query", "key": "crc_token" },
	"prove": {
		"kind": "hmac",
		"secretName": "xConsumerSecret",
		"algorithm": "hmac-sha256",
		"encoding": "base64",
		"prefix": "sha256="
	},
	"respond": { "as": "json-hmac", "key": "response_token" }
}
```

**JSON body challenge + optional request signature (Slack Events-style):**

```json
{
	"type": "subscription-challenge",
	"method": "POST",
	"challenge": { "in": "json", "key": "challenge" },
	"when": { "json": { "type": "url_verification" } },
	"prove": {
		"kind": "request-hmac",
		"secretName": "slackSigningSecret",
		"algorithm": "hmac-sha256",
		"encoding": "hex",
		"prefix": "v0=",
		"timestampHeader": "x-slack-request-timestamp",
		"signatureHeader": "x-slack-signature",
		"signedPayload": "v0.timestamp.body"
	},
	"respond": { "as": "json", "key": "challenge" }
}
```

When `prove` is omitted, the platform echoes without a signature check. Event
POSTs still use the normal delivery path — declare a matching `verification`
block when those deliveries must also verify request signing.

### X Activity (CRC) example for `@kentcdodds/x`

```json
{
	"name": "activity-event",
	"export": "./activity-event",
	"challenge": {
		"type": "subscription-challenge",
		"method": "GET",
		"challenge": { "in": "query", "key": "crc_token" },
		"prove": {
			"kind": "hmac",
			"secretName": "xConsumerSecret",
			"algorithm": "hmac-sha256",
			"encoding": "base64",
			"prefix": "sha256="
		},
		"respond": { "as": "json-hmac", "key": "response_token" }
	},
	"verification": {
		"type": "hmac-sha256",
		"header": "X-Twitter-Webhooks-Signature",
		"secretName": "xConsumerSecret",
		"encoding": "base64",
		"prefix": "sha256="
	}
}
```

Map the `xConsumerSecret` need to the Key holding the X consumer secret, mint
the webhook, then register the URL with X. CRC GETs never invoke
`./activity-event`; activity POSTs do, after HMAC verification.

## Payload shape seen by the package export

```ts
{
	webhook: {
		packageKodyId: string
		name: string
		receivedAt: string // ISO timestamp
	}
	request: {
		method: string
		contentType: string | null
		headers: Record<string, string> // safe allowlisted subset, lowercase keys
		body: string // raw text
		json: unknown | null
	}
}
```

Example export:

```js
export async function handleSentryWebhook(input) {
	const event = input.request.json
	// ... automate ...
	return { ok: true }
}
```

## Signature verification examples

### Signing presets

Every webhook should declare `verification`. Match your sender in the table,
then copy the JSON from its section. Omit `secretName` where the table says so:
mint then stores a package-owned signing secret on the URL record, and
`webhookUrlApply` can hand it to the sender as `{ {webhookSecret} }`.

| Sender                               | `verification`                                                                                                                           | Secret                                         |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Stripe                               | `hmac-sha256`, header `Stripe-Signature`, `hex`, `signedPayload: "timestamp.body"`, plus `replay` (see [Stripe](#stripe))                | `secretName` (Stripe's signing secret)         |
| Twilio (form deliveries)             | `hmac-sha1`, header `X-Twilio-Signature`, `base64`, `signedPayload: "url.form-sorted"` (see [form signing](#url-and-sorted-form-fields)) | `secretName` (Twilio auth token)               |
| GitHub                               | `hmac-sha256`, header `x-hub-signature-256`, `hex`, prefix `sha256=`                                                                     | Omit `secretName`; apply `{ {webhookSecret} }` |
| Sentry Integration Platform webhook  | `hmac-sha256`, header `sentry-hook-signature`, `hex`                                                                                     | `secretName` (Sentry's client secret)          |
| X Account Activity                   | `hmac-sha256`, header `X-Twitter-Webhooks-Signature`, `base64`, prefix `sha256=`                                                         | `secretName` (consumer secret)                 |
| Bitbucket Cloud                      | `hmac-sha256`, header `X-Hub-Signature`, `hex`, prefix `sha256=` (see [Bitbucket Cloud](#bitbucket-cloud))                               | Omit `secretName`; apply `{ {webhookSecret} }` |
| Your own caller (script, server, CI) | `hmac-sha256`, header `x-kody-signature`, `hex`, prefix `sha256=` (see [Your own caller](#your-own-caller))                              | Omit `secretName`; apply `{ {webhookSecret} }` |
| Google Pub/Sub push (OIDC token)     | `oidc-jwt`, Google issuer and JWKS URL, your audience, push service account `email` (see [Google Pub/Sub push](#google-pubsub-push))     | None: the issuer's public keys                 |
| Any OIDC JWT sender                  | `oidc-jwt` with `issuer`, `jwksUrl`, `audience`, optional `email` (see [OIDC JWT senders](#oidc-jwt-senders-oidc-jwt))                   | None: the issuer's public keys                 |
| A sender that cannot sign            | `{ "type": "url-secret" }` (see [Senders that cannot sign](#senders-that-cannot-sign-url-secret))                                        | The URL itself                                 |

X Account Activity's `verification` block is on the
[CRC example](#x-activity-crc-example-for-kentcdodds-x), next to its challenge.

Kody cannot verify these senders yet. Declare `url-secret` for them (Discord
also needs a relay):

- **Discord interactions (Ed25519).** Discord signs with an Ed25519 key pair
  (`X-Signature-Ed25519` over `X-Signature-Timestamp` + body), and
  `verification` supports only HMAC. Discord also checks that an interactions
  endpoint rejects bad signatures, so point Discord at a bot or gateway that
  verifies them and forwards to the webhook, rather than at the minted URL.
- **Slack Events.** Slack signs `v0:{timestamp}:{body}`; that payload format is
  not supported for delivery verification.
- **Telegram.** Bots send a static `X-Telegram-Bot-Api-Secret-Token` header, not
  an HMAC.
- **Microsoft Graph** (`clientState`), **Azure DevOps service hooks** (basic
  auth), and **PostHog** (Standard Webhooks; not yet verifiable).

### Sentry Integration Platform webhook

Integration Platform webhooks sign the raw body with the integration client
secret and send it in `sentry-hook-signature`. Project Service Hooks differ:
they use the hook secret from registration, so this block does not verify them.

```json
{
	"type": "hmac-sha256",
	"header": "sentry-hook-signature",
	"secretName": "sentryWebhookSecret",
	"encoding": "hex"
}
```

### GitHub

Omit `secretName` so `webhookUrlMint` stores package-owned HMAC on the URL
record (not in account secrets). Use `{ {webhookSecret} }` on apply:

```json
{
	"type": "hmac-sha256",
	"header": "x-hub-signature-256",
	"encoding": "hex",
	"prefix": "sha256="
}
```

GitHub HMAC covers the raw body only. Add `replay.deliveryIdHeader` so a
replayed `X-GitHub-Delivery` is acknowledged without running the export again:

```json
{
	"name": "github",
	"export": "./handle-github-webhook",
	"verification": {
		"type": "hmac-sha256",
		"header": "x-hub-signature-256",
		"encoding": "hex",
		"prefix": "sha256="
	},
	"replay": {
		"deliveryIdHeader": "X-GitHub-Delivery"
	}
}
```

### Stripe

Stripe signs `` `${t}.${rawBody}` `` and sends both the unix timestamp and HMAC
in `Stripe-Signature`. Declare `signedPayload: "timestamp.body"` and a timestamp
window:

```json
{
	"name": "stripe",
	"export": "./handle-stripe-webhook",
	"verification": {
		"type": "hmac-sha256",
		"header": "Stripe-Signature",
		"secretName": "stripeWebhookSecret",
		"encoding": "hex",
		"signedPayload": "timestamp.body"
	},
	"replay": {
		"timestampHeader": "Stripe-Signature",
		"timestampFormat": "stripe-signature",
		"toleranceSeconds": 300
	}
}
```

`stripe-signature` reads `t=<unix>` from the header. Deliveries whose timestamp
is missing, unparseable, or older than `toleranceSeconds` (default 300) are
rejected with the same generic 401 as a bad HMAC.

### URL and sorted form fields

`url.form-sorted` signs `request.url` verbatim as received by the Worker,
including its scheme, host, non-default port, path, and query. URL parsing drops
explicit default ports. Kody does not reconstruct the URL from `Forwarded` or
`X-Forwarded-*`; proxies that rewrite the URL before it reaches the Worker are
unsupported.

The body must be `application/x-www-form-urlencoded` (parameters such as
`charset=UTF-8` are allowed). Kody decodes the raw form bytes (including `+` as
space and percent escapes), sorts decoded names by UTF-16 code-unit order, and
appends each name followed by its value, with no separators. With the default
`formFields: "received"`, repeated names are appended once per value in received
order. Set `formFields: "dedupe"` to append each name once per distinct decoded
value, sorting the values by UTF-16 code-unit order. `formFields` is only valid
with `signedPayload: "url.form-sorted"`. An empty form signs just the URL. Other
content types return 401 (`unsupported_content_type` in the delivery log). JSON
verification using a `bodySHA256` query parameter is deferred. Form-signed
webhooks receive the request; `inputMode: "params"` is not allowed because it
requires a JSON body.

The signature does not prove field boundaries. With no separators, someone who
captures a signed delivery can shift characters between a field's name and value
without changing the signed string. Validate expected field names and values in
your handler. Keep the ingress URL and HMAC signing key secret: delivery still
requires the secret URL and a valid HMAC, but a captured signature can be reused
without knowing the signing key.

For a package that makes API calls and receives signed form deliveries, declare
two separate needs. Map `apiFetch` to the ID of a Key with an inject rule and
use `(await credential('apiFetch')).fetch(...)` for outbound requests. For Basic
auth with a literal username, set the Key's inject rule to
`{ kind: 'basic', valueAs: 'password', other: 'account-id' }`. Map `webhookHmac`
to the ID of the Key used to verify incoming signatures. Use a `login`
credential only when exchanging a credential for a session token, not for Basic
auth or HMAC.

This package manifest uses Twilio as the example sender. The `dedupe` mode
matches its signing helper's treatment of repeated values.

```json
{
	"name": "@example/form-deliveries",
	"exports": { "./handle-form-webhook": "./src/handle-form-webhook.ts" },
	"kody": {
		"description": "Makes API calls and handles signed form deliveries.",
		"credentials": {
			"apiFetch": {
				"kind": "secret",
				"description": "Key for outbound API calls."
			},
			"webhookHmac": {
				"kind": "secret",
				"description": "Key for verifying inbound signatures."
			}
		},
		"webhooks": [
			{
				"name": "inbound",
				"export": "./handle-form-webhook",
				"verification": {
					"type": "hmac-sha1",
					"header": "X-Twilio-Signature",
					"secretName": "webhookHmac",
					"encoding": "base64",
					"signedPayload": "url.form-sorted",
					"formFields": "dedupe"
				}
			}
		]
	}
}
```

This mode does not require a timestamp, and its HMAC covers no headers. When
`replay.deliveryIdHeader` is configured, a missing or blank header is rejected
with 401. A nonblank ID becomes an idempotency key scoped to the owner, package,
and webhook, unless the caller supplies an `Idempotency-Key`, which takes
precedence. Without `replay.deliveryIdHeader`, there is no provider-ID
deduplication. For example, if the sender provides an `X-Message-Sid` header
with a stable ID per message, set
`"replay": { "deliveryIdHeader": "X-Message-Sid" }` in the webhook declaration.
This setting reads a header, not a form field; a `MessageSid` in the body alone
does not supply the header.

A stable delivery ID deduplicates provider retries and unchanged replays, but
does not stop someone with a captured request and the ingress URL from changing
the ID. Check provider-side event state if you need stronger replay guarantees.
See the
[ingress header check](../../packages/worker/src/webhooks/http.ts#L746-L751),
[key selection](../../packages/worker/src/webhooks/http.ts#L924-L958), and the
[form delivery-ID-only deduplication test](../../packages/worker/src/webhooks/http.workers.test.ts#L1476-L1521).

### Standard Webhooks

For a symmetric [Standard Webhooks](https://www.standardwebhooks.com/) sender,
save its issued signing key as a Key and select the `standard-webhooks` profile:

```json
{
	"verification": {
		"type": "hmac-sha256",
		"profile": "standard-webhooks",
		"header": "webhook-signature",
		"encoding": "base64",
		"secretName": "incomingWebhookKey"
	},
	"replay": {
		"deliveryIdHeader": "webhook-id",
		"timestampHeader": "webhook-timestamp",
		"timestampFormat": "unix-seconds"
	}
}
```

Use the sender's header names if they differ. Kody verifies a version 1
signature against the original body bytes, the delivery ID, and the timestamp.
The profile decodes the issued `whsec_` key and deduplicates retries by the
signed delivery ID. Set a replay tolerance of up to 300 seconds.

### Bitbucket Cloud

Omit `secretName` so `webhookUrlMint` stores package-owned HMAC on the URL
record (not in account secrets). Bitbucket Cloud sends
`X-Hub-Signature: sha256=<hex HMAC-SHA256 of the raw body>`. Put
`{ {webhookSecret} }` in the webhook secret when you register the URL:

```json
{
	"type": "hmac-sha256",
	"header": "X-Hub-Signature",
	"encoding": "hex",
	"prefix": "sha256="
}
```

### Your own caller

Omit `secretName`. A caller you control signs each request with
`x-kody-signature: sha256=<lowercase hex HMAC-SHA256 of the raw request body>`,
keyed by the secret `webhookUrlApply` delivered as `{ {webhookSecret} }`:

```json
{
	"type": "hmac-sha256",
	"header": "x-kody-signature",
	"encoding": "hex",
	"prefix": "sha256="
}
```

Kody package code cannot compute that signature (packages never see secret
plaintext), so package-to-webhook calls use `url-secret`.

### OIDC JWT senders: `oidc-jwt`

Declare `oidc-jwt` when the sender puts a signed OIDC token in
`Authorization: Bearer <jwt>` on each delivery. It works with any issuer that
publishes a JWKS; there is no per-vendor type.

```json
{
	"type": "oidc-jwt",
	"issuer": "https://idp.example.com",
	"jwksUrl": "https://idp.example.com/.well-known/jwks.json",
	"audience": "https://hooks.example.com/acme-pubsub-push",
	"email": "sender@example.com"
}
```

- `issuer`, `jwksUrl`, and `audience` are required absolute `https` URLs.
  `jwksUrl` must be a public host. The token's `iss` must equal `issuer` exactly
  and its `aud` must equal (or, for an array, contain) `audience`.
- `audience` is never derived from the request URL. Pick a stable value, set the
  same value on the sender, and do not put the minted webhook URL (or its secret
  path segment) in it: the manifest is not a secret.
- `email` is optional for most issuers. When set, the token's `email` claim must
  match it (case insensitive), and a token with `email_verified: false` is
  refused even if the email matches. Set it whenever the issuer signs tokens for
  more than one sender, so only your sender's identity is accepted. Google is
  such an issuer: it signs tokens for every service account with any audience
  the caller asks for, so a Google `oidc-jwt` webhook without `email` accepts
  tokens minted for service accounts you do not own. Publish checks require
  `email` for new Google verification settings. Existing webhooks with unchanged
  unpinned verification keep running and show a warning until you publish a
  pinned `email`.
- Kody accepts `RS256` and `ES256` only, and checks `exp`, `nbf`, and `iat` with
  60 seconds of clock skew. `exp` is required.
- Keys come from `jwksUrl`, cached per `Cache-Control: max-age` (at least 1
  minute, at most 24 hours, 1 hour when absent). A token whose `kid` is not in
  the cached set triggers one refresh, at most once a minute. The JWKS response
  must be under 64 KB, and Kody reads at most its first 20 keys.

Ingress checks the token before the export runs. A missing, malformed, or
failing token is refused with 401 and never falls back to the URL secret. The
URL secret still gates the route, so a valid token on a wrong URL is 404. The
`Authorization` header is not forwarded to the export: the package does not need
to re-verify the token.

### Google Pub/Sub push

Pub/Sub push subscriptions with authentication enabled (including Gmail
`users.watch` notifications) send a Google-signed OIDC token. Configure the
general `oidc-jwt` type with Google's issuer and JWKS:

```json
{
	"name": "pubsub-push",
	"export": "./handle-pubsub-push",
	"verification": {
		"type": "oidc-jwt",
		"issuer": "https://accounts.google.com",
		"jwksUrl": "https://www.googleapis.com/oauth2/v3/certs",
		"audience": "https://hooks.example.com/acme-pubsub-push",
		"email": "pubsub-push@acme-project.iam.gserviceaccount.com"
	}
}
```

On the subscription, enable authentication, choose the service account named in
`email`, and set its audience to the same `audience` string. Pub/Sub defaults
the audience to the push endpoint URL; override it, because the minted URL
carries the webhook's secret.

### Senders that cannot sign: `url-secret`

Declare `url-secret` when the sender has no way to sign requests, or signs in a
way Kody cannot verify yet (Telegram, Microsoft Graph, Azure DevOps, PostHog, a
cron service; see [Signing presets](#signing-presets)). Senders that send an
OIDC bearer JWT, such as Google Pub/Sub push, use
[`oidc-jwt`](#oidc-jwt-senders-oidc-jwt) instead. The URL secret is then the
only credential and signature headers are ignored: a POST to the minted URL runs
the export once it passes any declared `replay` checks (a matching `challenge`
POST is answered without running it). This is a supported, permanent
verification type:

```json
{
	"name": "events",
	"export": "./handle-events",
	"verification": { "type": "url-secret" }
}
```

A webhook that declares an HMAC type or `oidc-jwt` never falls back to the URL
secret: a request without a valid signature or token is refused with 401, even
on the right URL. Prefer a signed type whenever the sender can sign.

A webhook that omits `verification` is treated as `url-secret`, and publish
accepts it. Declare a type so the manifest says how the webhook authenticates:
`url-secret` when the sender cannot sign, an HMAC type or `oidc-jwt` when it
can.

Either way, the webhook runs as its enabler, the person who turned it on. Only
`off` enablements answer 404 before rate limiting; no enablement or a paused
enablement answers 409 `enablement_not_on` with the approval link.

## Synthetic smoke test

After mint, smoke-test the bound export from **interactive MCP** with
`webhookSyntheticDispatch` instead of POSTing a real provider delivery to
yourself. Search the `webhooks` domain, then call:

```json
{
	"kodyId": "@you/sentry-bridge",
	"webhookName": "sentry",
	"request": {
		"json": { "action": "created" }
	}
}
```

For `inputMode: "params"` webhooks, pass `params` (the first-arg object) instead
of `request`. The platform skips the public URL and HMAC path, marks the
Activity webhook run `synthetic: true`, and counts the invoke against automation
usage like a normal delivery. **Side effects are real.** The capability is
owner-only and unavailable from package jobs, subscriptions, webhooks, or other
package runtimes. It never returns `url` / `url_secret`.

Do not confuse platform synthetic dispatch with a package-local `dryRun` field
on trusted-client POSTs — those are unrelated contracts. Sibling fields such as
`route` and `dryRun` on `params`-mode fixtures are preserved for the export; the
platform only sets top-level `synthetic: true`.

## Trusted clients

A first-party caller (Discord gateway proxy, YouTube WebSub worker, Raycast
extension, social-launch client) mints a webhook URL and POSTs JSON. No
`Authorization: Bearer`. One webhook per export they actually call.

```json
{
	"name": "message-created",
	"export": "./dispatch-message-created",
	"responseMode": "sync",
	"inputMode": "params",
	"rateLimitPerMinute": 600,
	"verification": { "type": "url-secret" }
}
```

Use `sync` when the caller needs the export JSON (or a **409** idempotency
conflict). Use `ack` when the caller only needs acceptance; the queue consumer
applies the same idempotency ledger.

`inputMode: "params"` passes a JSON object as the export's **first argument**.
If the body is the invoke envelope (`{ "params": { … } }` with optional
`idempotencyKey`, `source`, and `topic`), the platform unwraps `params`.
`idempotencyKey` counts only as a non-empty string, and `source` / `topic` only
as a string or null. A top-level JSON object that is not that envelope is the
first argument as-is, so sibling fields such as `route` and `dryRun` stay
visible even when a nested `params` object is present. Arrays and non-objects
are **400** `invalid_params`. Default `inputMode: "request"` passes
`{ webhook, request }` as the export's first argument.

Send **`Idempotency-Key`** (standard header). In `params` mode, JSON
`idempotencyKey` is accepted when the header is absent. Same key + same payload
replays the stored result. On `sync`, a different payload is **409**
`idempotency_mismatch` and an in-progress key is **409**
`invocation_in_progress`. `ack` still returns **202** after enqueue; the
consumer records the ledger outcome. This works without HMAC: the URL secret is
the credential.

Caller keys use the same package-invocation idempotency ledger as
`replay.deliveryIdHeader`. Delivery-id keys still match by id alone (vendor
retries change `receivedAt`). Caller keys hash the payload: in `params` mode
that is the export first argument; in `request` mode it is the JSON body so
`receivedAt` does not break retries.

Do not declare a `*` webhook. A client that calls several exports gets one
webhook declaration per export.

## Lifecycle

Republishing a package that removes or renames a webhook deactivates that
ingress (unknown name → 404). Turn a webhook off with `enablementDisable`
without deleting the mint; the URL answers 404 before rate limiting and without
recording a delivery. Its enabler turns it back on with `enablementEnable` when
nothing changed since Approve (same URL, credential picks, apply destination,
package capabilities and needs, and scopes); otherwise Approve that same URL
again. Deleting the URL revokes the approval. The HMAC secret is unchanged.
Rotate the URL secret with `webhookUrlRotate` when a credential may have leaked,
then call `webhookUrlApply` again with the same handle so providers get the new
URL. The [settings card](#manage-webhook-urls-in-package-settings) describes the
24-hour / first-accepted-delivery overlap. Changing `verification.secretName` or
rotating the secret value it names keeps the previous signing key valid for the
same 24-hour window (a delivery that verifies under the new key retires it
early). A webhook that declares HMAC still never falls back to the URL secret.
Rotate does not change whether the webhook is on.

## Related

- Packages: [Packages](./packages.md)
- Architecture: [Inbound webhooks](../contributing/architecture/webhooks.md)
- Secrets: [Secrets and host approval](./secrets-and-values.md)
