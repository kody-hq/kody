# Synthetic event dispatch

`packageSubscriptionDispatch` is the **interactive MCP** smoke test for **one**
declared `kody.subscriptions` handler on **one** owner-scoped saved package,
after publish. It is a real `subscription` run (`packageStorage()`, secrets,
`kody:runtime`): **side effects are real**. It does not fan out to other
subscribers or enqueue production delivery.

- Confirm topic and handler with `packageSubscriptionsList` first.
- Webhooks use [`webhookSyntheticDispatch`](./webhooks.md#synthetic-smoke-test)
  (not a package-local `dryRun` field); apps use [App fetch](./app-fetch.md).
- Use real events to test end-to-end delivery, admin gates, filters and fan-out.

## Call shape

```json
{
	"kody_id": "@owner/email-automation",
	"topic": "email.message.received",
	"params": {}
}
```

| Field              | Required | Meaning                                                             |
| ------------------ | -------- | ------------------------------------------------------------------- |
| scoped name        | one of   | `@owner/leaf` (or the leaf) as `kody_id`; resolved in the bound org |
| `package_id`       | one of   | Saved-package UUID when the name is not known                       |
| `topic`            | yes      | Exact topic key from `kody.subscriptions`                           |
| `params`           | one of   | Handler fixture; `{}` only if the handler tolerates empty           |
| `email_message_id` | one of   | Stored inbound message id; the platform rebuilds the real envelope  |

Pass exactly one of `params` or `email_message_id`. There is no top-level
`idempotency_key` (the platform generates it); a package-emitted fixture can
still carry `params.idempotency_key` in its envelope.

### Fixture input (`params`)

`params` merges into the envelope before the platform adds `synthetic: true`.

- **Platform topics**: the metadata-first payloads in
  [Package subscriptions](../guides/package-subscriptions.md), with only the
  fields your handler reads.
- **Package-emitted topics** (`@scope/topic.name`): a `PackageEventEnvelope`
  (`event`, `source`, `idempotency_key`, `payload`). Not validated against the
  emitter's schema; supply `source` if the handler reads it.

Minimal `run.error.recorded` fixture:

```json
{
	"kody_id": "@owner/email-automation",
	"topic": "run.error.recorded",
	"params": {
		"event": "run.error.recorded",
		"run": {
			"id": "00000000000000000000000000000001",
			"surface": "job",
			"name": "smoke",
			"started_at": "2026-08-08T12:00:00.000Z",
			"finished_at": "2026-08-08T12:00:01.000Z",
			"duration_ms": 1000,
			"error_name": "Error",
			"error_message": "Synthetic smoke failure"
		},
		"activity_url": "https://kody.codes/@<slug>/-/activity/00000000000000000000000000000001"
	}
}
```

### Stored-mail replay (`email_message_id`)

```json
{
	"kody_id": "@owner/email-automation",
	"topic": "email.message.received",
	"email_message_id": "00000000000000000000000000000001"
}
```

The platform rebuilds the stored envelope from D1 and sets `synthetic: true` and
`replay_of` (the message id).

## Response and Activity

Returns the handler's JSON result; throws and infrastructure failures are
structured MCP errors. Runs appear on [Activity](./activity.md) (`subscription`
surface) with `synthetic: true` and `replay_of`. Handler failures do **not**
emit `run.error.recorded` (recursion guard).

## Semantics

- Needs a published handler bundle for the topic.
- Ignores `filters`; put matching fields in `params`.
- Admin-only topics gate production fan-out only; synthetic dispatch runs the
  handler directly.
- The platform sets `synthetic` and `replay_of`; real dispatch strips
  caller-supplied copies and synthetic callers cannot forge them. Run records
  match the handler payload.
- Treat synthetic events like production; use a visible guard for irreversible
  effects.

## Related

- [Package subscriptions guide](../guides/package-subscriptions.md)
- [Verify your publish](../guides/package-authoring.md#verify-your-publish)
- [Package reuse](./packages.md#package-reuse)
- Decision:
  [Synthetic package requests](../contributing/decisions/0013-synthetic-package-requests.md)
