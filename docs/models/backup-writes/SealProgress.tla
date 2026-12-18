------------------------------ MODULE SealProgress ------------------------------
(* seal-full-backup.ts: two runs read the same batch checkpoint from
   staging. The scheduled scan writes after the operator or vice versa.
   A second hash list invalidates an old position, even at equal length. *)
EXTENDS Naturals
CONSTANTS CompareVersion, MatchList
VARIABLES index, kind, pending, regressed, reused
vars == <<index, kind, pending, regressed, reused>>
Init == /\ index = 0 /\ kind = "old" /\ pending = {1,2}
        /\ regressed = FALSE /\ reused = FALSE
Save(n) == /\ n \in pending /\ pending' = pending \ {n}
           /\ index' = IF ~CompareVersion \/ index = 0 THEN n ELSE index
           /\ regressed' = (regressed \/ index' < index)
           /\ UNCHANGED <<kind, reused>>
Restart == /\ index > 0 /\ kind = "old" /\ kind' = "other"
           /\ reused' = ~MatchList
           /\ UNCHANGED <<index, pending, regressed>>
Next == Restart \/ (\E n \in {1,2} : Save(n))
Spec == Init /\ [][Next]_vars
TypeOK == /\ index \in 0..2 /\ pending \subseteq {1,2} /\ kind \in {"old","other"}
          /\ regressed \in BOOLEAN /\ reused \in BOOLEAN
NeverRewind == ~regressed
SameList == ~reused
=============================================================================
