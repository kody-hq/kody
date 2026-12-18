------------------------------ MODULE AlertWindow ------------------------------
(* package-owner-error-spike.ts: two distinct healthy hours are required
   to rearm an alert. An ambiguous enqueue can replay either hour after
   another one has run. This models sequential KV reads and writes only. *)
EXTENDS Naturals, FiniteSets
CONSTANTS SkipReplay, SkipOlder
Hours == {1,2}
VARIABLES recorded, count, observed
vars == <<recorded, count, observed>>
Init == /\ recorded = 0 /\ count = 0 /\ observed = {}
Deliver(h) == /\ count < 2 /\ (h # recorded \/ ~SkipReplay) /\ (h >= recorded \/ ~SkipOlder)
              /\ recorded' = h /\ count' = count + 1
              /\ observed' = observed \cup {h}
Next == \E h \in Hours : Deliver(h)
Spec == Init /\ [][Next]_vars
TypeOK == /\ recorded \in 0..2 /\ count \in 0..2 /\ observed \subseteq Hours
DistinctHours == count <= Cardinality(observed)
LatestWindow == \A h \in observed : h <= recorded
=============================================================================
