---
name: tla-hunt
description:
  Model risky state machines in TLA+ and check ordering bugs with everystate.
  Use for races, retries, leases, locks, Durable Object resets or partial
  failures.
---

# Hunt for state-machine bugs with TLA+

Model concurrent requests, retries, alarms and Durable Object resets.

## Steps

1. Inventory status columns, `*_commit` pointers, `claimed_at`, leases and
   seals. Explicit machines: `packages/worker/src/state-machines.ts`. Find
   implicit ones in read-then-write code.
2. Rank by harm × likelihood: writer count, unguarded writes and retries in
   another session or isolate.
3. Map states, every writer, and guards (`WHERE ... = ?`, leases, batches).
   Split reads and writes unless a transaction, compare-and-set or lease makes
   them atomic.
4. Model one variable per stored state and action per atomic step. Use code
   names and name each function. Include partial writes, lease expiry and
   cross-session retries. Start with 2 writers and 3 commits.
5. Start with `TypeOK`, then the user promise as an `INVARIANT`, allowed
   transitions as an action property, and `<>Done` with fairness.
6. Use `bash docs/models/check.sh --list` for an offline inventory. Run
   `bash docs/models/check.sh` for the bounded tla-ts suite. Add a directory
   name to select one group and set `TRACE=1` for traces. Run
   `bash docs/models/check.sh --both` to check with tla-ts and everystate in
   sequence. To inspect one result, run
   `npx everystate@0.4.1 -json -workers 1 -config X.cfg Spec.tla`. Use
   `-simulate` for large models and `everystate pcal` for PlusCal. A `.cfg`
   takes plain values; define tuples, functions and per-process constants in
   `MC*.tla` and override with `Name <- MCName`.
7. Map every trace step to code that can run it. Fix the model and rerun if any
   step is unreachable.
8. Keep configs for current code, the fix, and each working guard mutated.
   Verify the expected failures and passes.
9. Check recorded runs (one JSON line per step):
   `everystate conform -trace run.jsonl Spec.tla`.
10. Group related fixes into one PR. Follow the
    [ship-pr skill](../ship-pr/SKILL.md) for risk, deployment and the factory
    card report. Include each confirmed bug, its trace and its fix.

Commit under `docs/models/`: README row with code, promise and result; spec
header with the functions modeled.
