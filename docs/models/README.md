# State-machine models

These small TLA+ models check how concurrent requests, retries, and Durable
Object sessions can interleave in Kody.

- [Background work and recovery](./background.md) covers job alarms, ownership,
  backup and restore checkpoints, inventory pages, alert retries, dead-letter
  replay and status probes.
- [Publish pointer](./model-notes.md#publish-pointer): concurrent publishes and
  same-commit retries.
- [Factory ledger](./model-notes.md#factory-ledger): concurrent claims, PR
  links, and lease expiry.
- [Move card](./model-notes.md#move-card): dry runs and concurrent status
  changes.
- [Guest claim](./model-notes.md#guest-claim): code and social-login claims.
- [Integration refresh](./model-notes.md#integration-refresh): concurrent token
  refreshes.
- [Files transfer](./model-notes.md#files-transfer): models FileStore and
  FileRoom fencing and D1 cutover in `filesTransferApply`. The guarded protocol
  drains writers, checks attempt evidence, and aborts before releasing expired
  fences; all three negative controls fail.

See [Check a model](./model-notes.md#check-a-model) for the command and how to
read its results. The [tla-hunt skill](../../.agents/skills/tla-hunt/SKILL.md)
describes the modeling method.
