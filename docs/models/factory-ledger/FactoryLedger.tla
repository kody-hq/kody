---------------------------- MODULE FactoryLedger ----------------------------
(* The factory ledger is one JSON value in package storage.
   Code (@kody/kody-factory):
     src/lib/ledger-lock.ts   withLock / mutateLedger -> Acquire, Read, Write, Release
                              (20s SQL lease; after a 10s wait the write runs unlocked)
     src/cards/claims.ts      claimCard: a claimer under mutateLedger
     src/exports/link-pr.ts   plain loadJson / saveJson writer (also create, advance,
                              record-outcome, cards/report, refresh-pr, ...) *)
EXTENDS Naturals, FiniteSets

CONSTANTS Claimers,       \* agents calling ./claim on one card
          Link,           \* one ./link-pr call on the same card
          None, Free,
          PlainLinkPr,    \* current: link-pr reads and saves without the lease
          LeaseFallback,  \* current: a writer that waits 10s runs without the lease
          LeaseCanExpire  \* current: a holder slower than the 20s lease loses it

Procs == Claimers \cup {Link}
Ledgers == [claim : Claimers \cup {None}, pr : BOOLEAN]

VARIABLES ledger,   \* the stored ledger (one card: its claim and its PR link)
          lock,     \* factory_locks row for 'ledger'
          held,     \* the writer holds the lease
          pc, local,
          granted,  \* claimers told claimed: true
          linked    \* link-pr returned persisted: true

vars == <<ledger, lock, held, pc, local, granted, linked>>

TypeOK == /\ ledger \in Ledgers
          /\ lock \in Procs \cup {Free}
          /\ held \in [Procs -> BOOLEAN]
          /\ pc \in [Procs -> {"acquire", "read", "write", "release", "done"}]
          /\ local \in [Procs -> Ledgers]
          /\ granted \subseteq Claimers
          /\ linked \in BOOLEAN

Init == /\ ledger = [claim |-> None, pr |-> FALSE]
        /\ lock = Free
        /\ held = [p \in Procs |-> FALSE]
        /\ pc = [p \in Procs |-> "acquire"]
        /\ local = [p \in Procs |-> [claim |-> None, pr |-> FALSE]]
        /\ granted = {}
        /\ linked = FALSE

Locked(p) == p \in Claimers \/ ~PlainLinkPr

\* tryLock succeeds, or the wait deadline passes and fn() runs anyway.
Acquire(p) == /\ pc[p] = "acquire"
              /\ \/ /\ ~Locked(p)
                    /\ UNCHANGED <<lock, held>>
                 \/ /\ Locked(p) /\ lock = Free
                    /\ lock' = p /\ held' = [held EXCEPT ![p] = TRUE]
                 \/ /\ Locked(p) /\ lock # Free /\ LeaseFallback
                    /\ UNCHANGED <<lock, held>>
              /\ pc' = [pc EXCEPT ![p] = "read"]
              /\ UNCHANGED <<ledger, local, granted, linked>>

\* loadJson(LEDGER_KEY)
Read(p) == /\ pc[p] = "read"
           /\ local' = [local EXCEPT ![p] = ledger]
           /\ pc' = [pc EXCEPT ![p] = "write"]
           /\ UNCHANGED <<ledger, lock, held, granted, linked>>

\* claimCard: a live claim by another agent answers claimed: false and saves nothing.
\* link-pr: applyPrLink on its copy, then saveJson of the whole ledger.
Write(p) == /\ pc[p] = "write"
            /\ IF p = Link
                 THEN /\ ledger' = [local[p] EXCEPT !.pr = TRUE]
                      /\ linked' = TRUE
                      /\ UNCHANGED granted
                 ELSE IF local[p].claim \in {None, p}
                        THEN /\ ledger' = [local[p] EXCEPT !.claim = p]
                             /\ granted' = granted \cup {p}
                             /\ UNCHANGED linked
                        ELSE UNCHANGED <<ledger, granted, linked>>
            /\ pc' = [pc EXCEPT ![p] = "release"]
            /\ UNCHANGED <<lock, held, local>>

\* unlock(name, holder) deletes the row only while this writer still holds it.
Release(p) == /\ pc[p] = "release"
              /\ lock' = IF held[p] /\ lock = p THEN Free ELSE lock
              /\ held' = [held EXCEPT ![p] = FALSE]
              /\ pc' = [pc EXCEPT ![p] = "done"]
              /\ UNCHANGED <<ledger, local, granted, linked>>

\* The 20s lease runs out while its holder is still between read and write.
Expire == /\ LeaseCanExpire
          /\ lock # Free
          /\ pc[lock] \in {"read", "write"}
          /\ lock' = Free
          /\ UNCHANGED <<ledger, held, pc, local, granted, linked>>

Next == Expire \/ \E p \in Procs : Acquire(p) \/ Read(p) \/ Write(p) \/ Release(p)

Spec == Init /\ [][Next]_vars
        /\ \A p \in Procs : WF_vars(Acquire(p) \/ Read(p) \/ Write(p) \/ Release(p))

\* Two agents are never both told they hold the card.
OneOwner == Cardinality(granted) <= 1
\* A claim that was granted is still on the card (no release in this model).
ClaimKept == \A c \in granted : ledger.claim = c
\* A PR link that was saved is still on the card.
PrLinkKept == linked => ledger.pr

Terminates == <>(\A p \in Procs : pc[p] = "done")
===============================================================================
