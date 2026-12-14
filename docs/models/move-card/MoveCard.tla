------------------------------- MODULE MoveCard -------------------------------
(* ./move-card on one work item.
   Code (@kody-ops/kody-factory):
     src/exports/move-card.ts  moveWorkItem: Validate (plain loadJson + validateMove), then
                               Apply (updateLedgerItem: fresh read under the ledger lease)
     src/core/board.ts         VALID_MOVES
   Agents are told "move it with move-card" (src/cards/lifecycle.ts, src/wakes/digest.ts)
   and do not pass dryRun: false; dryRun defaults to true. *)
EXTENDS Naturals, FiniteSets

CONSTANTS Movers,             \* each mover is named by the column it moves the card to
          Start,
          Revalidate,         \* fix: validateMove again on the fresh read under the lease
          DryRunSaysMoved,    \* current: a dry run answers moved: true, persisted: false
          AgentsPassDryRun    \* the agent passes dryRun: false

\* VALID_MOVES in src/core/board.ts (agent moves).
Valid == {<<"intake", "triaged">>, <<"intake", "needs-kent">>, <<"intake", "dropped">>,
          <<"triaged", "planned">>, <<"triaged", "needs-kent">>, <<"triaged", "dropped">>,
          <<"planned", "needs-kent">>, <<"planned", "dropped">>,
          <<"needs-kent", "intake">>, <<"needs-kent", "triaged">>,
          <<"needs-kent", "planned">>, <<"needs-kent", "dropped">>,
          <<"dropped", "intake">>}
Columns == {"intake", "triaged", "planned", "needs-kent", "dropped"}

VARIABLES state, pc, told, applied
vars == <<state, pc, told, applied>>

TypeOK == /\ state \in Columns
          /\ pc \in [Movers -> {"validate", "apply", "done"}]
          /\ told \subseteq Movers      \* answered moved: true
          /\ applied \subseteq Movers   \* the move reached the ledger

Init == /\ state = Start
        /\ pc = [m \in Movers |-> "validate"]
        /\ told = {}
        /\ applied = {}

\* loadJson + validateMove(from, to) outside the lease.
Validate(m) == /\ pc[m] = "validate"
               /\ IF <<state, m>> \in Valid
                    THEN IF AgentsPassDryRun
                           THEN /\ pc' = [pc EXCEPT ![m] = "apply"]
                                /\ UNCHANGED told
                           ELSE /\ pc' = [pc EXCEPT ![m] = "done"]   \* the dry-run answer
                                /\ told' = IF DryRunSaysMoved THEN told \cup {m} ELSE told
                    ELSE /\ pc' = [pc EXCEPT ![m] = "done"]          \* moved: false
                         /\ UNCHANGED told
               /\ UNCHANGED <<state, applied>>

\* updateLedgerItem(id, buildNext): buildNext sets state on the fresh copy.
Apply(m) == /\ pc[m] = "apply"
            /\ IF Revalidate /\ <<state, m>> \notin Valid
                 THEN UNCHANGED <<state, told, applied>>
                 ELSE /\ state' = m
                      /\ told' = told \cup {m}
                      /\ applied' = applied \cup {m}
            /\ pc' = [pc EXCEPT ![m] = "done"]

Next == \E m \in Movers : Validate(m) \/ Apply(m)
Spec == Init /\ [][Next]_vars /\ \A m \in Movers : WF_vars(Validate(m) \/ Apply(m))

\* Every column change follows VALID_MOVES.
OnlyValidMoves == [][state' = state \/ <<state, state'>> \in Valid]_vars
\* "moved: true" means the card moved.
ToldMeansMoved == told \subseteq applied

Terminates == <>(\A m \in Movers : pc[m] = "done")
===============================================================================
