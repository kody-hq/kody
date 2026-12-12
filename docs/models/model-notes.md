# Model configurations and results

## Check a model

[everystate](https://github.com/mattzcarey/everystate) is TLC-compatible and
runs without Java. From the model's directory, run:

```sh
npx everystate@0.4.1 -json -workers auto -config <Config>.cfg <Spec>.tla
```

Exit 0 means the check passed. Exit 12 indicates an invariant violation and exit
13 indicates a temporal or action property violation. The JSON `trace` shows the
counterexample.

Each spec's header maps model actions to code. Rerun the model when that code
changes and update the model in the same PR if a step's order or guard changes.
The results below were checked against `46235d424`.

## Publish pointer

[PublishPointer.tla](./publish-pointer/PublishPointer.tla) models finalize in
`repo/external-publish.ts` and pointer updates in `repo/entity-sources.ts`. It
checks snapshot availability, forward-only moves aside from failed-publish
reverts, preservation of reported publishes, and monotonic publish attempts.

- Distinct commits: [the pre-fix config](./publish-pointer/MCPublishPointer.cfg)
  can move the pointer backward;
  [the fixed config](./publish-pointer/MCPublishPointerFixed.cfg) passes.
- Same commit: two runs finalize the same commit, as when a retry runs in a new
  session. [The pre-fix config](./publish-pointer/MCPublishPointerRetry.cfg) can
  delete the snapshot that the other run advertises.
  [The fixed config](./publish-pointer/MCPublishPointerRetryFixed.cfg) passes.

The fixed configs model the attempt-ID guards: a move applies only if the
pointer is unchanged since its read and no other run has taken a newer attempt
ID (see `MovePointer` in the spec). Use
[MCPublishPointer.tla](./publish-pointer/MCPublishPointer.tla) as the checker
entry point for these configs.

## Factory ledger

[FactoryLedger.tla](./factory-ledger/FactoryLedger.tla) models the factory's
`mutateLedger`, `claimCard`, and `link-pr`. It checks that at most one claimer
is told they own the card, saved claims and PR links persist, and writers that
report busy do not also report success.

- [Plain writer](./factory-ledger/FactoryLedgerPlainWriter.cfg): a plain
  `link-pr` save can drop a claim.
- [Unlocked fallback](./factory-ledger/FactoryLedgerFallback.cfg): a writer that
  skips the lock after waiting can grant a second claim.
- [Unfenced expiry](./factory-ledger/FactoryLedgerExpiry.cfg): an expired lease
  holder can save and grant a second claim.
- [No expiry](./factory-ledger/FactoryLedgerFixed.cfg): writers use
  `mutateLedger` and time out with an error; lease expiry is disabled.
- [Fenced expiry](./factory-ledger/FactoryLedgerFixedExpiry.cfg): the
  production-code scenario passes with lease expiry enabled. The model
  represents the 10s lock timeout and a failed pre-save lease renewal as a
  retryable `LedgerBusyError`.

## Move card

[MoveCard.tla](./move-card/MoveCard.tla) models the factory's
`exports/move-card.ts` and `core/board.ts`. It checks whether `moved: true`
means the card moved and whether moves follow `VALID_MOVES`. The default dry run
reports a move without making one, and validation on a stale read lets `dropped`
become `planned`. The fixed configs pass.

## Guest claim

[GuestClaim.tla](./guest-claim/GuestClaim.tla) models `guest/guest-claim.ts`,
`guest/guest-claim-code.ts`, and `app/handlers/auth-provider.ts`. It checks
whether only one claim succeeds and whether the org slug matches the winner's
username. In the failing case both routes succeed and the slug uses the loser's
name. The fixed config passes.

## Integration refresh

[IntegrationRefresh.tla](./integration-refresh/IntegrationRefresh.tla) models
`integrations/token-refresh.ts` and `integrations/repo.ts`. It checks for false
reconnect prompts after a sibling refresh rotates the token. The control passes;
the no-lease and lease-expiry variants fail.

## Files transfer

[FilesTransfer.tla](./files-transfer/FilesTransfer.tla) models the proposed
ordering between FileStore and FileRoom writers and the D1 transfer commit. It
does not model individual ACL checks or object copying.

- [Guarded protocol](./files-transfer/FilesTransfer.cfg): passes with two
  writers, three write versions, and two transfer attempts.
- [Undrained writer](./files-transfer/UndrainedWriter.cfg): a write that starts
  before the fence can finish after commit and be lost.
- [Stale retry](./files-transfer/StaleRetry.cfg): a second attempt can commit
  using the first attempt's staged evidence.
- [Early release](./files-transfer/EarlyRelease.cfg): the fence can disappear
  while the current attempt can still commit.
