# Inbound webhooks

Webhooks are package-centered and the HTTP sibling of
[email primitives](./email-primitives.md): vendors (Sentry, GitHub, Stripe) and
trusted clients (gateways, CLIs) POST to a minted URL, and each delivery runs
the bound export as its enabler.

1. Declare in `package.json#kody.webhooks` (one name binds one export; no `*`).
2. `webhookUrlMint` returns an opaque `handle`, `url_host` and `approval_url`,
   never the URL or `url_secret`.
3. Register with `webhookUrlApply`, or the owner copies the URL from
   [package settings](#manage-webhook-urls-in-package-settings). Treat the URL
   as a credential.
4. A person opens `approval_url` and clicks Approve, turning it on for them and
   mapping its credentials.

| Endpoint state                     | Delivery answer                                         |
| ---------------------------------- | ------------------------------------------------------- |
| No approval yet                    | **409** `enablement_not_on` with link                   |
| Paused enablement                  | **409** with its approval link                          |
| Only `off` enablements             | **404**, before rate limiting                           |
| Orphaned (not in serving manifest) | rejected ([remove it](#remove-an-orphaned-webhook-url)) |

Remint or rotate never changes who an existing enablement runs as.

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

| Field                        | Values and rules                                                                                                                                                                                                 |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`                       | Slug unique in the package                                                                                                                                                                                       |
| `export`                     | A declared `package.json#exports` entry (checked at save/publish)                                                                                                                                                |
| `responseMode`               | `ack` (default) or `sync`                                                                                                                                                                                        |
| `inputMode`                  | `request` (default, vendors) or `params` ([trusted clients](#trusted-clients))                                                                                                                                   |
| `rateLimitPerMinute`         | Default **60**, max **600**; no unlimited setting                                                                                                                                                                |
| `verification.type`          | `hmac-sha256`, `hmac-sha1`, [`oidc-jwt`](#oidc-jwt-senders-oidc-jwt), or [`url-secret`](#senders-that-cannot-sign-url-secret). `secretName`, `encoding`, `prefix`, `signedPayload`, `profile` apply to HMAC only |
| `verification.signedPayload` | `'body'` (default), `'timestamp.body'` (`` `${timestamp}.${rawBody}` ``), or `'url.form-sorted'` ([URL and sorted form fields](#url-and-sorted-form-fields))                                                     |
| `challenge`                  | Platform answers ownership quizzes on the same URL without running the export ([Subscription challenges](#subscription-challenges))                                                                              |
| `replay`                     | Timestamp window and/or delivery id. Without it, body-only HMAC is **replayable**. Trusted clients send `Idempotency-Key` instead                                                                                |

**`verification.secretName`** is optional. Omit it for GitHub-style hooks: mint
stores package-owned HMAC on the URL record (not in account secrets, no host
Allow). Set it only for provider-issued secrets (Sentry, Stripe) as a
`kody.credentials` need with `kind: "secret"`, then pick the Key in the
package's **Credentials > Triggers** or set an org default (the need is inferred
if it is not declared). For another URL under the same webhook, use **Mint
another URL** in Settings, then pick the verification and challenge Keys on that
URL's card in Triggers. Those saves leave the new URL off and do not change
other URLs. Click **Approve this URL** when the picks are ready. The endpoint
mapping beats the org default. An absent mapping, explicit **None**, or an
unusable mapping
[rejects verification](../../packages/worker/src/webhooks/secret-needs.ts)
without looking up a Key by name. Delivery returns 401 and records
`verification_secret_unmapped:<key>`. With a usable mapping, verification tries
the mapped Key, the previous signing value during rotation grace, then any
stored HMAC copy. Never inline a secret value.

Declaring a webhook does **not** open ingress.

## Mint a handle

1. Publish the package with `kody.webhooks`.
2. Provider-issued HMAC only: store the Key and map it to the `secretName` need.
   Hooks using `{{webhookSecret}}` on apply omit `secretName`.
3. `webhookUrlMint` with the scoped name (or `package_id`) and `webhookName`.
4. `webhookUrlApply` with the `handle` and a `type: "http"` destination
   (`{{webhookUrl}}` substitution, for example GitHub
   `POST /repos/{owner}/{repo}/hooks`), or copy from
   `/@<username>/<packageKodyId>/settings#webhooks`.

Also: `webhookList` (declarations including `verification`, `replay`,
`challenge`, joined with handle and approval state), `webhookUrlRotate`,
`webhookDeliveryList` (metadata only; bodies are never stored, also on
[Activity](./activity.md)), and
[`webhookSyntheticDispatch`](#synthetic-smoke-test). None return the URL.

### Remove an orphaned webhook URL

A minted URL whose webhook left the serving manifest is orphaned and
[rejected](../../packages/worker/src/webhooks/http.ts). `webhookList` returns it
in `orphaned_endpoints`; settings shows "No longer declared" with Remove URL.
Remove with `webhookEndpointDelete` (`packageId` or `kodyId`, plus `endpointId`)
or `DELETE /v1/webhooks/endpoints/{endpointId}?kodyId=<packageKodyId>`: the URL
stops resolving, enablements turn off, and the audit log records it.
[Declared webhooks cannot be removed](../../packages/worker/src/webhooks/service.node.test.ts);
turn them off or rotate. Restoring a declaration before removal reuses its URL.

## Manage webhook URLs in package settings

The owner manages URLs at `/@<username>/<packageKodyId>/settings`, **Webhooks**
section (for example `/@kentcdodds/raycast/settings#webhooks`), one card per
declared webhook:

- **Mint URL**: first credential, shown once.
- **Reveal URL**: shows it again with copy; each reveal is audit-logged. Mints
  before encrypted storage cannot be shown; Rotate them.
- **Rotate URL**: new secret; the old URL stays live **24 hours** or until the
  new URL's first accepted delivery ("Previous URL active until …"). Re-run
  `webhookUrlApply` (same handle) or re-paste. Rotate does not change on/off.
- **Turn off** (Triggers tab): answers 404; the HMAC secret stays. Re-enable
  rules:
  [Turning triggers on in an org](../guides/triggers.md#turning-triggers-on-in-an-org)
  (`endpointId` when several URLs are live).

Agents get the handle and `url_host`, then apply or ask the owner to copy.
`/@<slug>/-/webhooks` is a read-only index linking to each package's section.

### Apply a handle to a destination

`webhookUrlApply` (interactive MCP only; package runtimes cannot use it) sends
one HTTPS request with `{{webhookUrl}}` (required) and optional
`{{webhookSecret}}` substituted server-side into `url`, header values or `body`
(form bodies re-encoded), and returns only
`{ ok, url_host, http_status, remote_id, error }`, redacting echoed URLs. Docs
examples space the braces (`{ {webhookUrl} }`); remove the spaces.

**Approval.** A model-chosen destination could leak the credential, so the first
call returns `approval_url` to `/connect/webhook-apply` showing method, URL,
injection sites, headers, body and auth mode (with credential id). The owner (an
org member with Write on the package; `?org=<slug>` grants nothing alone) clicks
**Allow**, then the agent retries. The grant pins the destination shape and the
**stable credential id**: rotating a value keeps it; deleting and recreating a
name needs a new Allow.

**Rules.** `https://` only; redirects are not followed. Auth is `secretName` or
`integration` (Bearer, host-approved), or a caller `Authorization` header, not
both; these authorize the request and are not the HMAC secret. Header names use
HTTP token syntax, and values must pass the
[request-header validator](../../packages/worker/src/outbound/request-header-validation.ts)
after placeholder substitution
([request building](../../packages/worker/src/webhooks/apply.ts)).
`{{webhookSecret}}` is package-owned HMAC on the URL record; with
`verification.secretName`, mint or rotate copies the Key value there once, and
apply never looks it up live. The placeholder fails clearly when verification is
undeclared or the HMAC is missing.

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
// On approval_url: owner Allows, then retry the same call.
```

GitHub repo hooks: declare HMAC `verification` without `secretName`, then:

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

Use one `http` request rather than per-vendor adapters. Ownership quizzes (X
CRC, WebSub/YouTube, Meta, Slack) use a declared
[`challenge`](#subscription-challenges), not a shim Worker.

## Ingress URL

`GET|POST https://<origin>/@<username>/webhooks/<packageKodyId>/<webhookName>/<urlSecret>`

| Response | When                                                                                                                            |
| -------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **404**  | Unknown, unminted, renamed, wrong secret (indistinguishable), or only `off` enablements (before rate limiting, no delivery row) |
| **405**  | `GET` without a GET-capable [`challenge`](#subscription-challenges)                                                             |
| **413**  | Payload over **1 MB**                                                                                                           |
| **409**  | No or paused enablement: `{ "ok": false, "error": { "code": "enablement_not_on", "message", "details": { "approvalUrl" } } }`   |
| **429**  | Over `rateLimitPerMinute` (default 60, max 600)                                                                                 |
| **202**  | `ack`: `{ "ok": true }` once recorded and queued ([lifecycle](#ack-delivery-lifecycle))                                         |
| **503**  | `ack`: temporary queue failure, so the provider retries                                                                         |
| **502**  | `sync` export failure: `{ "ok": false, "error": { "code", "message" }, "runId" }`                                               |

- `sync` returns the export JSON. Failure bodies never carry package internals;
  `runId` names the Activity run (omitted if unrecorded).
- `code` is `invocation_failed`, or `credential_placement_refused` when the
  fetch gateway refused a credential placeholder (wrong host, plain HTTP, in the
  URL host or userinfo, or outside its fill placement). `error.slot` names a
  single slot (never a value; omitted for Basic pairs and vault refs);
  `error.part` names a refused part. Ack deliveries record the same code.
- Ack bodies spill to ephemeral storage when large; Activity duration measures
  consumer plus export time; failed deliveries keep diagnostic logs.

### Ack delivery lifecycle

Every 202 delivery has a `webhookDeliveryList` and Activity row with one id
across retries:

| `state`     | `outcome`   | Meaning                                                                                               |
| ----------- | ----------- | ----------------------------------------------------------------------------------------------------- |
| `accepted`  | `pending`   | Recorded before the 202, waiting on the shared queue.                                                 |
| `queued`    | `pending`   | Waiting to retry (`error` holds the reason) or for the per-account limit (no `error`).                |
| `started`   | `pending`   | Attempt running: payload hydration, package load, export. `attempts` counts them.                     |
| `succeeded` | `delivered` | The export returned.                                                                                  |
| `failed`    | `failed`    | Export failed, a prior step failed for good, retries ran out, or the attempt was killed. Has `error`. |
| `rejected`  | `rejected`  | Refused at ingress (signature, enablement, size, replay). Never queued.                               |

- **Latency.** Usually seconds; the queue is shared, so `accepted` can last
  minutes under load. Ack is at-least-once and eventual; use `sync` when the
  caller needs the result.
- **Execution context.** Activity updates the running delivery row as routing
  changes. When the export queues on a machine, follow its attached run record
  for the machine outcome. The terminal delivery row does not attribute the
  export to a machine that only queued it.
- **Per-account limit.** 4 concurrent ack deliveries; extras wait (a few seconds
  up to 5 minutes between checks) without using retries or delaying others.
- **Retries.** Failures before the export (payload storage, package load, crash,
  platform kill) retry about every 30 seconds, 10 times, then `failed` with
  `invocation_retry_exhausted`. Stuck rows (about an hour queued, 10 minutes
  started) turn `failed` as interrupted; a late real outcome replaces it.
- **Dedupe.** With `replay.deliveryIdHeader` (GitHub `X-GitHub-Delivery`), the
  export runs at most once per delivery id; repeats get rows that finish
  `succeeded` with the original result (or wait in `queued` while it runs).
  GitHub "Redeliver" reuses the id, so send a fresh event for a second run.
  Without the header every POST runs. Retries reuse the idempotency key.
- **Budgets.** Ack exports get 5 minutes on every plan; `sync` keeps ~90 seconds
  and the response stops waiting at 30 seconds. Timeouts fail explicitly; split,
  checkpoint or hand off to a [workflow](./workflows.md).

## Subscription challenges

Providers that quiz URL ownership (HMAC a token, echo a hub challenge, return a
JSON field) get answered by the platform on the minted URL: the export never
runs, and nothing mutates state, calls MCP or fetches outbound. Declare
`challenge` next to `verification` (or alone when events are not signed). Later
POSTs still need the URL secret and any HMAC.

### Generic `subscription-challenge`

| Knob        | Role                                                                                                                                      |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `method`    | `GET` or `POST`                                                                                                                           |
| `challenge` | Where the token arrives: `{ in: "query" \| "json", key }`                                                                                 |
| `when`      | Filters (`query` / `json`). GET mismatch → **400**; POST mismatch is not a quiz (delivery continues). **Required for POST** (`when.json`) |
| `prove`     | `none`, `verify-token` (query secret match), `hmac` (CRC of token), or `request-hmac` (sign the request). Omitted: echo without check     |
| `respond`   | `text` echo, `json` echo under `key`, or `json-hmac` (CRC response)                                                                       |

`prove.*.secretName` names a credential need like `verification.secretName`
(pick the Key at Approve; both may share one need; no inline values). A proof
without a usable mapping returns 401 with `verification_secret_unmapped:<key>`.
Configure providers with knobs or presets, not vendor type ids
([0054](../contributing/decisions/0054-no-vendor-specific-platform-logic.md)).

### Presets (copy into `challenge`)

Hub echo as `text/plain` (Meta, Facebook, WhatsApp):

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

- **Strava**: same, with `"respond": { "as": "json", "key": "hub.challenge" }`.
  Store the `verify_token` you pass on subscription create and register the URL
  as `callback_url`.
- **WebSub / YouTube**: same without `prove` (add `verify-token` when the hub
  sends `hub.verify_token`) and
  `"when": { "query": { "hub.mode": ["subscribe", "unsubscribe"] } }`.

Slack Events (JSON body challenge with request signature):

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

### X Activity (CRC) example for `@kentcdodds/x`

CRC GETs never invoke the export; activity POSTs do after HMAC. Map
`xConsumerSecret` to the X consumer secret Key, mint, then register with X.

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

The export reads `input.request.json` and returns JSON such as `{ ok: true }`.

## Signature verification examples

### Signing presets

Every webhook should declare `verification`. "Omit `secretName`" means mint
stores package-owned HMAC for `{ {webhookSecret} }` on apply.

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
| Any OIDC JWT sender                  | `oidc-jwt` with `issuer`, `jwksUrl`, `audience`, and `sub` or `email` (see [OIDC JWT senders](#oidc-jwt-senders-oidc-jwt))               | None: the issuer's public keys                 |
| A sender that cannot sign            | `{ "type": "url-secret" }` (see [Senders that cannot sign](#senders-that-cannot-sign-url-secret))                                        | The URL itself                                 |

X Account Activity's `verification` block is on the
[CRC example](#x-activity-crc-example-for-kentcdoddsx), next to its challenge.

Not verifiable yet; declare `url-secret`:

- **Discord interactions** sign with Ed25519 (`X-Signature-Ed25519` over
  `X-Signature-Timestamp` + body) and test that bad signatures are rejected, so
  point Discord at a verifying bot or gateway that forwards here.
- **Slack Events** sign `v0:{timestamp}:{body}`, unsupported for deliveries.
- **Telegram** sends a static `X-Telegram-Bot-Api-Secret-Token`.
- **Microsoft Graph** (`clientState`), **Azure DevOps** (basic auth),
  **PostHog** (Standard Webhooks).

### Sentry Integration Platform webhook

Signs the raw body with the integration client secret. Project Service Hooks use
a different secret and are not verified by this block.

```json
{
	"type": "hmac-sha256",
	"header": "sentry-hook-signature",
	"secretName": "sentryWebhookSecret",
	"encoding": "hex"
}
```

### GitHub

Omit `secretName` (mint stores package-owned HMAC; apply `{ {webhookSecret} }`).
HMAC covers the body only, so add `replay.deliveryIdHeader` to skip re-runs of a
replayed `X-GitHub-Delivery`:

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

Stripe signs `` `${t}.${rawBody}` `` and sends `t=<unix>` plus the HMAC in
`Stripe-Signature`:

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

Missing, unparseable or older-than-`toleranceSeconds` (default 300) timestamps
get the same generic 401 as a bad HMAC.

### URL and sorted form fields

`url.form-sorted` signs `request.url` exactly as the Worker received it (scheme,
host, non-default port, path, query; explicit default ports drop). `Forwarded` /
`X-Forwarded-*` are ignored, so URL-rewriting proxies are unsupported. The body
must be `application/x-www-form-urlencoded` (parameters like `charset=UTF-8`
allowed; other types 401 with `unsupported_content_type`). Kody decodes the form
(`+` and percent escapes), sorts names by UTF-16 code unit, and appends each
name then value with no separators. `formFields: "received"` (default) appends
repeated names once per value in received order; `"dedupe"` appends once per
distinct value, sorted. `formFields` requires `url.form-sorted`. An empty form
signs just the URL. `inputMode: "params"` is not allowed (it needs JSON).
`bodySHA256` query verification is deferred.

**Limits.** No separators means a captured delivery can shift characters between
a name and value: validate fields in the handler, and keep the URL and key
secret. No timestamp is required and no headers are signed. With
`replay.deliveryIdHeader` (a header, not a form field; for example
`X-Message-Sid`), a blank header is 401 and the ID becomes an idempotency key
per owner, package and webhook unless an `Idempotency-Key` is sent. It dedupes
retries but not a captured request with a changed ID; check provider state for
stronger guarantees
([header check](../../packages/worker/src/webhooks/http.ts#L746-L751),
[key selection](../../packages/worker/src/webhooks/http.ts#L924-L958),
[dedupe test](../../packages/worker/src/webhooks/http.workers.test.ts#L1476-L1521)).

**Two needs.** A package that also calls the API maps `apiFetch` to a Key with
an inject rule (`(await credential('apiFetch')).fetch(...)`; Basic with a
literal username uses
`{ kind: 'basic', valueAs: 'password', other: 'account-id' }`) and `webhookHmac`
to the verifying Key. Use `login` only for session-token exchange. Twilio
example (`dedupe` matches its helper):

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

### Standard Webhooks

For a symmetric [Standard Webhooks](https://www.standardwebhooks.com/) sender,
save the issued key as a Key and use the profile (rename headers if the sender
differs). Kody verifies a v1 signature over body, delivery ID and timestamp,
decodes the `whsec_` key, and dedupes by delivery ID. Replay tolerance up to 300
seconds.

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

### Bitbucket Cloud

Omit `secretName`; register `{ {webhookSecret} }` as the webhook secret.
Bitbucket sends `X-Hub-Signature: sha256=<hex HMAC-SHA256 of the raw body>`:

```json
{
	"type": "hmac-sha256",
	"header": "X-Hub-Signature",
	"encoding": "hex",
	"prefix": "sha256="
}
```

### Your own caller

Omit `secretName`. Sign each request with
`x-kody-signature: sha256=<lowercase hex HMAC-SHA256 of the raw body>` using the
secret `webhookUrlApply` delivered as `{ {webhookSecret} }`. Package code never
sees secret plaintext, so package-to-webhook calls use `url-secret`.

```json
{
	"type": "hmac-sha256",
	"header": "x-kody-signature",
	"encoding": "hex",
	"prefix": "sha256="
}
```

### OIDC JWT senders: `oidc-jwt`

For any issuer with a JWKS that sends `Authorization: Bearer <jwt>`:

```json
{
	"type": "oidc-jwt",
	"issuer": "https://idp.example.com",
	"jwksUrl": "https://idp.example.com/.well-known/jwks.json",
	"audience": "https://hooks.example.com/acme-pubsub-push",
	"sub": "push-sender-123"
}
```

- `issuer`, `jwksUrl` (public host), and `audience` are required absolute
  `https` URLs. `iss` must equal `issuer`; `aud` must equal or contain
  `audience`.
- `audience` is never derived from the request. Use the same stable value on the
  sender and in the manifest. Never include the minted URL or its secret.
- Prefer `sub`: OIDC Core requires it in every ID token, and Kody matches it
  exactly. You can pin `email` if the issuer provides it. Kody matches email
  case insensitively and refuses explicitly unverified email claims. If you pin
  both, both must match.
- Validate and publish require a sender pin on new or changed OIDC verification.
  Already-published webhooks with unchanged unpinned verification keep running
  and show a warning until you publish a sender pin.
- Kody accepts `RS256` and `ES256` only and checks `exp` (required), `nbf`, and
  `iat` with 60 seconds of skew.
- Kody caches JWKS per `Cache-Control: max-age` (1 minute to 24 hours, 1 hour
  default). An unknown `kid` refreshes at most once a minute. Responses must be
  under 64 KB; Kody reads at most 20 keys.

Bad or missing tokens get 401 with no URL-secret fallback; a valid token on a
wrong URL is 404. `Authorization` is not forwarded to the export.

### Google Pub/Sub push

Authenticated push subscriptions (including Gmail `users.watch`):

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

Enable authentication with the `email` service account and override the default
audience (the push URL, which carries the secret) with the same `audience`.

### Senders that cannot sign: `url-secret`

A permanent, supported type for senders that cannot sign or that Kody cannot
verify yet ([Signing presets](#signing-presets)). The URL secret is the only
credential; signature headers are ignored, and the export runs after any
`replay` checks (matching `challenge` POSTs are answered without it).

```json
{
	"name": "events",
	"export": "./handle-events",
	"verification": { "type": "url-secret" }
}
```

HMAC and `oidc-jwt` never fall back to the URL secret (401). Omitting
`verification` means `url-secret` and still publishes; declare it anyway so the
manifest says how the webhook authenticates.

## Synthetic smoke test

After mint, smoke the export from **interactive MCP** with
`webhookSyntheticDispatch` (owner-only; not from package runtimes; never returns
the URL):

```json
{
	"kodyId": "@you/sentry-bridge",
	"webhookName": "sentry",
	"request": {
		"json": { "action": "created" }
	}
}
```

`inputMode: "params"` webhooks pass `params` instead of `request`. It skips the
URL and HMAC, marks the run `synthetic: true`, and counts as automation usage.
**Side effects are real.** Unrelated to a package's own `dryRun` field; sibling
fields like `route` and `dryRun` are preserved.

## Trusted clients

First-party callers (gateway proxy, WebSub worker, Raycast extension) POST JSON
to a minted URL with no `Authorization: Bearer`, one webhook per export called
(no `*`).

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

- `sync` when the caller needs the JSON (or a **409**); `ack` for acceptance
  only (same idempotency ledger).
- `inputMode: "params"`: a JSON object is the export's first argument. An invoke
  envelope `{ "params": { … } }` (optional `idempotencyKey` as non-empty string,
  `source` / `topic` as string or null) is unwrapped; any other object passes
  as-is. Arrays and non-objects are **400** `invalid_params`. `request` mode
  passes `{ webhook, request }`.
- Send `Idempotency-Key` (or JSON `idempotencyKey` in `params` mode). Same key
  and payload replays; on `sync`, a different payload is **409**
  `idempotency_mismatch`, an in-progress key **409** `invocation_in_progress`.
  Caller keys hash the payload (first argument, or JSON body in `request` mode
  so `receivedAt` does not matter); delivery-id keys match by id alone.

## Lifecycle

- Removing or renaming a webhook in a republish deactivates it (404).
- `enablementDisable` turns it off (404, no delivery row) without deleting the
  mint; re-enable rules are in
  [Turning triggers on](../guides/triggers.md#turning-triggers-on-in-an-org).
  Deleting the URL revokes the approval.
- `webhookUrlRotate` after a possible leak, then re-apply with the same handle
  (24-hour overlap, see [settings](#manage-webhook-urls-in-package-settings)).
- Changing `secretName` or rotating its value keeps the old signing key valid 24
  hours (retired early by a delivery verifying under the new key).

## Related

- [Packages](./packages.md)
- [Inbound webhooks architecture](../contributing/architecture/webhooks.md)
- [Secrets and host approval](./secrets-and-values.md)
