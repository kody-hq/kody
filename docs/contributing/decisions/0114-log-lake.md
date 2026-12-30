# 0114: Logs move to an append-only log lake

- **Status:** proposed
- **Date:** 2026-12-30

## Context

`AUDIT_DB` was 6.57 GB on 2026-12-29. D1 stops at 10 GB, which it could reach
between January 18 and 27. About 96% of `org_audit_events` is written by Kody
itself as credentials and MCP servers are used. D1 also charges per row written,
and so do Durable Objects, where run logs are the largest cost.

## Decision

Append-only logs go to a Cloudflare Basin stream. A pipeline writes them as
Iceberg tables in R2, and Basin SQL reads them.

- **One stream, one shape.** A stream's schema cannot change and an account has
  20 streams. Every log uses
  [the same record](../../../packages/worker/src/log-lake/record.ts). `kind`
  routes it to its own table and `details` holds the rest.
- **Checked before sending.** The pipeline drops a record that does not match
  the schema without telling the sender, so Kody checks first.
- **People and orgs appear only as random ids.** Basin SQL cannot change or
  delete rows. `log_subject_links` in `AUDIT_DB` maps each id, and account
  deletion replaces the person's link with a hashed marker, so a late event
  cannot add another. Usernames and IP hashes are not sent.
- **Readers count distinct `event_id`s.** A retry can store a record twice.
- **Changes people make stay in D1.** They commit with the change through the
  outbox, and product features read them.

`LOG_LAKE_AUDIT_MODE` moves automatic audit rows in steps:

| Mode           | Writes                                  |
| -------------- | --------------------------------------- |
| unset or `off` | `AUDIT_DB`                              |
| `mirror`       | both; `AUDIT_DB` decides success        |
| `primary`      | the lake, or `AUDIT_DB` when it refuses |

Do not set `primary` until `adminLegacyCredentialUsage` reads the lake and a
`mirror` period shows matching counts.

## Set up an environment

Run [the setup tool](../../../tools/log-lake/provision.ts) with a token that can
edit Pipelines and R2. It creates only what is missing and prints the binding
for each Worker that has `AUDIT_DB`. Without `--apply` it only lists the steps.

```sh
node tools/log-lake/provision.ts --env production
node tools/log-lake/provision.ts --env production --apply
```

## Consequences

- New rows can be searched about five minutes after they are written.
- Cloudflare does not document a delivery guarantee between a stream and its
  table. The `mirror` period measures it.
- Rows are not removed by age. Basin has no built-in expiry, so a retention job
  is needed before the lake holds more than a year.
- Moving old rows out of `AUDIT_DB` is separate work. Account deletion
  [relies on](../../../packages/worker/src/orgs/org-audit.ts) that table never
  losing rows.
