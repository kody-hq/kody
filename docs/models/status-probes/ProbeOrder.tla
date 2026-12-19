------------------------------ MODULE ProbeOrder ------------------------------
(* StatusStore.runProbes. Start down. Two successes are needed to
   recover. A quick retry or DO restart can deliver the same success
   again. An older minute can finish after its successor. *)
EXTENDS Naturals, FiniteSets
CONSTANTS AfterFetch, IgnoreDuplicate
VARIABLES remaining, pending, last, successes, recovered
vars == <<remaining,pending,last,successes,recovered>>
Tickets == {1,2,3}
Minute(i) == IF i = 3 THEN 2 ELSE i
Init == /\ remaining = Tickets /\ pending = {}
        /\ last = 0 /\ successes = {} /\ recovered = FALSE
Start(i) == /\ i \in remaining /\ remaining' = remaining \ {i}
            /\ pending' = IF Minute(i) >= last THEN pending \cup {i} ELSE pending
            /\ UNCHANGED <<last,successes,recovered>>
Finish(i) == /\ i \in pending /\ pending' = pending \ {i}
             /\ IF (AfterFetch /\ Minute(i) < last) \/ (IgnoreDuplicate /\ Minute(i) = last)
                THEN UNCHANGED <<last,successes,recovered>>
                ELSE /\ last' = Minute(i)
                     /\ successes' = successes \cup {Minute(i)}
                     /\ recovered' = (successes # {})
             /\ UNCHANGED remaining
Next == \E i \in Tickets : Start(i) \/ Finish(i)
Spec == Init /\ [][Next]_vars
TypeOK == /\ remaining \subseteq Tickets /\ pending \subseteq Tickets
          /\ last \in 0..2 /\ successes \subseteq {1,2} /\ recovered \in BOOLEAN
LatestRelease == \A m \in successes : m <= last
DistinctMinutes == recovered => Cardinality(successes) >= 2
=============================================================================
