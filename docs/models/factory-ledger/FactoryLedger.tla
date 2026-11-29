---------------------------- MODULE FactoryLedger ----------------------------
(* The factory ledger is one JSON value in package storage.
   Code (@kody/kody-factory):
     src/lib/ledger-lock.ts   withLock / mutateLedger -> Acquire, Read, Write, Release
                              (20s SQL lease; a writer that waits 10s fails with
                              LedgerBusyError; the save renews the lease first and
                              fails the same way when the lease was lost)
     src/cards/claims.ts      claimCard: a claimer under mutateLedger
     src/exports/link-pr.ts   plain loadJson / saveJson writer (also create, advance,
                              record-outcome, cards/report, refresh-pr, ...) *)
EXTENDS Naturals, FiniteSets

CONSTANTS Claimers,       \* agents calling ./claim on one card
          Link,           \* one ./link-pr call on the same card
          None, Free,
          PlainLinkPr,    \* current: link-pr reads and saves without the lease
          LeaseFallback,  \* current: a writer that waits 10s runs without the lease
          LeaseCanExpire, \* a holder slower than the 20s lease loses it
          SaveFenced      \* fix: the save lands only while this writer still holds the lease

Procs == Claimers \cup {Link}
Ledgers == [claim : Claimers \cup {None}, pr : BOOLEAN]

VARIABLES ledger,   \* the stored ledger (one card: its claim and its PR link)
          lock,     \* factory_locks row for 'ledger'
          held,     \* the writer holds the lease
          pc, local,
          granted,  \* claimers told claimed: true
          linked,   \* link-pr returned persisted: true
          busy      \* writers that failed with the retryable LedgerBusyError

vars == <<ledger, lock, held, pc, local, granted, linked, busy>>

TypeOK == /\ ledger \in Ledgers
          /\ lock \in Procs \cup {Free}
          /\ held \in [Procs -> BOOLEAN]
          /\ pc \in [Procs -> {"acquire", "read", "write", "release", "done"}]
          /\ local \in [Procs -> Ledgers]
          /\ granted \subseteq Claimers
          /\ linked \in BOOLEAN
          /\ busy \subseteq Procs

Init == /\ ledger = [claim |-> None, pr |-> FALSE]
        /\ lock = Free
        /\ held = [p \in Procs |-> FALSE]
        /\ pc = [p \in Procs |-> "acquire"]
        /\ local = [p \in Procs |-> [claim |-> None, pr |-> FALSE]]
        /\ granted = {}
        /\ linked = FALSE
        /\ busy = {}

Locked(p) == p \in Claimers \/ ~PlainLinkPr

\* tryLock succeeds, or the wait deadline passes while another writer holds the lease:
\* the old code then ran fn() anyway (LeaseFallback); the fix fails with LedgerBusyError.
Acquire(p) == /\ pc[p] = "acquire"
              /\ \/ /\ ~Locked(p)
                    /\ pc' = [pc EXCEPT ![p] = "read"]
                    /\ UNCHANGED <<lock, held, busy>>
                 \/ /\ Locked(p) /\ lock = Free
                    /\ lock' = p /\ held' = [held EXCEPT ![p] = TRUE]
                    /\ pc' = [pc EXCEPT ![p] = "read"]
                    /\ UNCHANGED busy
                 \/ /\ Locked(p) /\ lock # Free /\ LeaseFallback
                    /\ pc' = [pc EXCEPT ![p] = "read"]
                    /\ UNCHANGED <<lock, held, busy>>
                 \/ /\ Locked(p) /\ lock # Free /\ ~LeaseFallback
                    /\ pc' = [pc EXCEPT ![p] = "done"]
                    /\ busy' = busy \cup {p}
                    /\ UNCHANGED <<lock, held>>
              /\ UNCHANGED <<ledger, local, granted, linked>>

\* loadJson(LEDGER_KEY)
Read(p) == /\ pc[p] = "read"
           /\ local' = [local EXCEPT ![p] = ledger]
           /\ pc' = [pc EXCEPT ![p] = "write"]
           /\ UNCHANGED <<ledger, lock, held, granted, linked, busy>>

\* claimCard: a live claim by another agent answers claimed: false and saves nothing.
\* link-pr: applyPrLink on its copy, then saveJson of the whole ledger.
\* SaveFenced: the lease renew (WHERE holder = me) finds no row, so the writer fails and saves nothing.
\* A claimer that answers claimed: false saves nothing, so it never renews.
WouldSave(p) == p = Link \/ local[p].claim \in {None, p}
Fenced(p) == SaveFenced /\ Locked(p) /\ lock # p /\ WouldSave(p)
Write(p) == /\ pc[p] = "write"
            /\ Fenced(p)
            /\ busy' = busy \cup {p}
            /\ held' = [held EXCEPT ![p] = FALSE]
            /\ pc' = [pc EXCEPT ![p] = "done"]
            /\ UNCHANGED <<ledger, lock, local, granted, linked>>
         \/ /\ pc[p] = "write"
            /\ ~Fenced(p)
            /\ UNCHANGED busy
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
              /\ UNCHANGED <<ledger, local, granted, linked, busy>>

\* The 20s lease runs out while its holder is still between read and write.
Expire == /\ LeaseCanExpire
          /\ lock # Free
          /\ pc[lock] \in {"read", "write"}
          /\ lock' = Free
          /\ UNCHANGED <<ledger, held, pc, local, granted, linked, busy>>

Next == Expire \/ \E p \in Procs : Acquire(p) \/ Read(p) \/ Write(p) \/ Release(p)

Spec == Init /\ [][Next]_vars
        /\ \A p \in Procs : WF_vars(Acquire(p) \/ Read(p) \/ Write(p) \/ Release(p))

\* Two agents are never both told they hold the card.
OneOwner == Cardinality(granted) <= 1
\* A claim that was granted is still on the card (no release in this model).
ClaimKept == \A c \in granted : ledger.claim = c
\* A PR link that was saved is still on the card.
PrLinkKept == linked => ledger.pr
\* A writer that failed busy was never told it succeeded.
BusyMeansNoEffect == /\ busy \cap granted = {}
                     /\ (Link \in busy => ~linked)

Terminates == <>(\A p \in Procs : pc[p] = "done")
===============================================================================
