------------------------------ MODULE SyntheticBudget ------------------------------
(* StatusStore.refreshExecuteHealth. Two regular probe cycles in
   one rolling hour read stale organic evidence. An attempt costs one
   unit even if it fails or its worker is replaced before writing back. *)
EXTENDS Naturals, FiniteSets
CONSTANTS ReserveFirst
VARIABLES waiting, running, started, reserved
vars == <<waiting,running,started,reserved>>
Ticks == {1,2}
Init == /\ waiting = Ticks /\ running = {} /\ started = {} /\ reserved = FALSE
Begin(i) == /\ i \in waiting /\ ~reserved /\ waiting' = waiting \ {i}
            /\ running' = running \cup {i} /\ started' = started \cup {i}
            /\ reserved' = ReserveFirst
End(i) == /\ i \in running /\ running' = running \ {i}
          /\ reserved' = TRUE /\ UNCHANGED <<waiting,started>>
Reset == /\ running # {} /\ running' = {}
         /\ UNCHANGED <<waiting,started,reserved>>
Next == Reset \/ \E i \in Ticks : Begin(i) \/ End(i)
Spec == Init /\ [][Next]_vars
TypeOK == /\ waiting \subseteq Ticks /\ running \subseteq Ticks
          /\ started \subseteq Ticks /\ reserved \in BOOLEAN
HourlyBudget == Cardinality(started) <= 1
=============================================================================
