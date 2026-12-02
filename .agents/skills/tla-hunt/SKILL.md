---
name: tla-hunt
description:
  Find the implicit state machines in a codebase, model the risky ones in TLA+,
  and check them with everystate to find ordering bugs. Use for races, retries,
  leases, locks, Durable Object sessions, partial failures, or "can these steps
  happen in a bad order?".
---

# Hunt for state-machine bugs with TLA+

A model checker tries every order of steps in a small model. Use it on
lifecycles where concurrent requests, retries, alarms, or a reset Durable Object
can interleave.

## Steps

1. **Inventory.** List the lifecycles with a status, pointer, lease, or claim:
   column values, `*_commit` pointers, `claimed_at`, leases, and seals.
   `packages/worker/src/state-machines.ts` lists the explicit machines. The
   implicit ones are spread across read-then-write code.
2. **Rank by risk**, using user harm times likelihood: how many writers touch
   the state, whether a writer reads and then writes without a guard, and
   whether retries run in a new session or isolate.
3. **Map from the code.** For each top candidate, write down the states, every
   writer, and every guard (`WHERE ... = ?`, leases, batches). Mark which steps
   are atomic. A read followed by a write is two steps unless a transaction, a
   compare-and-set, or a lease makes it one.
4. **Model the steps.** Use one variable per piece of stored state and one
   action per atomic step, with the code's names and a comment naming the
   function. Include the failures: a throw after a partial write, a lease
   running out, and a retry in a new session. Keep the bounds small, such as 2
   writers and 3 commits.
5. **State the promise.** Start with `TypeOK`. Then write the user-facing
   promise as an `INVARIANT`, add an action property for allowed transitions,
   and add `<>Done` with fairness.
6. **Check it with everystate.**
   `npx everystate@0.4.1 -json -workers auto -config X.cfg Spec.tla`. Use
   `-simulate` for large models and `everystate pcal` for PlusCal. A `.cfg`
   takes plain values. Put tuples, functions, and per-process constants in an
   `MC*.tla` module and override them with `Name <- MCName`.
7. **Confirm every trace against the code.** Retell the trace in the code's
   words, then find the lines that allow each step. A step the code cannot take
   is a model bug. Fix the model and rerun.
8. **See it fail and see it pass.** Keep a config for the current code, one for
   the fix, and one for each mutation of a guard that works today. A check that
   never fails proves nothing.
9. **Use real runs where you have them.**
   `everystate conform -trace run.jsonl Spec.tla` checks that a recorded run,
   one JSON line per step, is a behavior the model allows.
10. **Report.** For each confirmed bug, file one factory card with the trace and
    the fix through `kody:@kody/kody-factory/reports/post`. Ship clear fixes one
    PR per theme. Product decisions and high-risk fixes go to a human.

Commit the models under `docs/models/`, with a README row for each model that
gives its code, its promise, and its result. Each spec's header names the
functions its actions stand for.
