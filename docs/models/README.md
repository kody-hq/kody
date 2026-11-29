# State-machine models

Small TLA+ models of Kody lifecycles where steps from concurrent requests,
retries, and Durable Object sessions can interleave. Each model checks one
promise the code makes. [everystate](https://github.com/mattzcarey/everystate)
checks them. It is a TLC-compatible checker and needs no Java.

```sh
cd docs/models/<dir>
npx everystate@0.4.1 -json -workers auto -config <Config>.cfg <Spec>.tla
```

Exit 0 means every reachable state passed. 12 is an invariant violation, 13 a
temporal or action property, and the JSON `trace` is the shortest
counterexample. Every model has a config for the current code and one for the
proposed fix. Checking each takes under a second.

| Model                                                               | Code                                                                                 | Promise                                                                                            | Current code                                                                                                                                                 | Fix config                                                                                                                                                                          |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [publish-pointer](./publish-pointer/PublishPointer.tla)             | `repo/external-publish.ts` finalize, `repo/entity-sources.ts`                        | `published_commit` always has its snapshot, only moves forward, and a reported publish stays       | fails: two finalizes move the pointer backward; a failed retry deletes the snapshot the other run advertises                                                 | passes for distinct commits; two runs of the same commit still need a per-source publish lease                                                                                      |
| [factory-ledger](./factory-ledger/FactoryLedger.tla)                | factory `lib/ledger-lock.ts`, `cards/claims.ts`, `exports/link-pr.ts`                | one claim owner; saved claims and PR links stay; a busy writer reports failure and changes nothing | fails before the fixes: a plain `link-pr` save drops a claim; the unlocked fallback grants two owners; an unfenced save after lease expiry grants two owners | `FactoryLedgerFixedExpiry.cfg` (current code) passes: every writer on `mutateLedger`, a 10s lock wait fails with a retryable `LedgerBusyError`, and the save renews the lease first |
| [move-card](./move-card/MoveCard.tla)                               | factory `exports/move-card.ts`, `core/board.ts`                                      | `moved: true` means the card moved; moves follow `VALID_MOVES`                                     | fails: the default dry run answers `moved: true`; validation on a stale read lets `dropped` become `planned`                                                 | passes                                                                                                                                                                              |
| [guest-claim](./guest-claim/GuestClaim.tla)                         | `guest/guest-claim.ts`, `guest/guest-claim-code.ts`, `app/handlers/auth-provider.ts` | one claim wins; the org slug is the username                                                       | fails: a code claim and a social-login claim both succeed, and the slug ends up as the loser's name                                                          | passes                                                                                                                                                                              |
| [integration-refresh](./integration-refresh/IntegrationRefresh.tla) | `integrations/token-refresh.ts`, `integrations/repo.ts`                              | no false "reconnect" after a sibling rotates the token                                             | passes (control)                                                                                                                                             | the no-lease and lease-expiry mutations fail, as they should                                                                                                                        |

Each spec's header comment names the functions that its actions stand for. When
you change that code, rerun the model. If you change a step's order or guard,
change the model in the same PR. Last checked against the code at `origin/main`
46235d424.

The method is in [the tla-hunt skill](../../.agents/skills/tla-hunt/SKILL.md).
